import { Queue } from 'bullmq';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { aiRequests, aiSimulations, apiRequestLog, automationRuns, channels, bookings, groupModerationActions, sessions, tasks, tickets, webhookDeliveries, webhooks, workspaces } from '@omni/db';
import { QUEUES } from '@omni/shared';
import { sha256 } from '@omni/server';
import { userFromToken, SESSION_COOKIE, can } from '../auth.ts';
import { bullConnection, db, log, redis, settings } from '../context.ts';

/**
 * Fase 10 — operasional: health/readiness, metrik Prometheus, retensi data.
 */

const watched = [QUEUES.channelEvents, QUEUES.channelOut, QUEUES.webhookRaw, QUEUES.waControl, 'automation', 'webhooks'];
const queues = new Map<string, Queue>();
const q = (name: string) => queues.get(name) ?? (queues.set(name, new Queue(name, { connection: bullConnection })), queues.get(name)!);

const days = (env: string, def: number) => Math.max(1, Number(process.env[env] ?? def));

/** Retensi opsional per workspace (0 = mati): tugas selesai, tiket selesai, booking lewat. Diekspor agar bisa diuji pada satu workspace. */
export async function purgeOptionalRetention(ws: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const before = (d: number) => new Date(Date.now() - d * 86400_000);
  try {
    const opt = async (key: string) => Number(await settings.get(ws, `retention.${key}`));
    const tDays = await opt('tasksDoneDays');
    if (tDays > 0) out.tasks = (await db.delete(tasks).where(and(eq(tasks.workspaceId, ws), eq(tasks.status, 'done'), lt(tasks.doneAt, before(tDays)))).returning({ id: tasks.id })).length;
    const kDays = await opt('ticketsClosedDays');
    if (kDays > 0) out.tickets = (await db.delete(tickets).where(and(eq(tickets.workspaceId, ws), inArray(tickets.status, ['resolved', 'closed']), lt(tickets.resolvedAt, before(kDays)))).returning({ id: tickets.id })).length;
    const bDays = await opt('bookingsPastDays');
    if (bDays > 0) out.bookings = (await db.delete(bookings).where(and(eq(bookings.workspaceId, ws), lt(bookings.endsAt, before(bDays)))).returning({ id: bookings.id })).length;
  } catch (err) {
    log.error({ err, workspaceId: ws }, 'retensi opsional gagal (tugas/tiket/booking)');
  }
  return out;
}

export async function purgeOldData() {
  const lock = await redis.set('ops:purge:lock', '1', 'EX', 3600, 'NX');
  if (!lock) return null;
  const before = (d: number) => new Date(Date.now() - d * 86400_000);
  const counts: Record<string, number> = {};
  const add = (name: string, n: number) => (counts[name] = (counts[name] ?? 0) + n);
  // Masa simpan diatur per workspace di menu Konfigurasi (retention.*). Bawaan = nilai env lama / 180·90·30 hari.
  for (const { id: ws } of await db.select({ id: workspaces.id }).from(workspaces)) {
    const d = (key: string) => settings.get(ws, `retention.${key}`).then(before);
    const wh = db.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.workspaceId, ws));
    add('ai_requests', (await db.delete(aiRequests).where(and(eq(aiRequests.workspaceId, ws), lt(aiRequests.createdAt, await d('aiRequestsDays')))).returning({ id: aiRequests.id })).length);
    add('api_request_log', (await db.delete(apiRequestLog).where(and(eq(apiRequestLog.workspaceId, ws), lt(apiRequestLog.createdAt, await d('apiLogDays')))).returning({ id: apiRequestLog.id })).length);
    add('webhook_deliveries', (await db.delete(webhookDeliveries).where(and(inArray(webhookDeliveries.webhookId, wh), lt(webhookDeliveries.createdAt, await d('webhookDeliveriesDays')))).returning({ id: webhookDeliveries.id })).length);
    add('automation_runs', (await db.delete(automationRuns).where(and(eq(automationRuns.workspaceId, ws), lt(automationRuns.createdAt, await d('automationRunsDays')))).returning({ id: automationRuns.id })).length);
    add('group_moderation_actions', (await db.delete(groupModerationActions).where(and(eq(groupModerationActions.workspaceId, ws), lt(groupModerationActions.createdAt, await d('moderationDays')))).returning({ id: groupModerationActions.id })).length);
    for (const [k, n] of Object.entries(await purgeOptionalRetention(ws))) add(k, n);
    add('ai_simulations', (await db.delete(aiSimulations).where(and(eq(aiSimulations.workspaceId, ws), lt(aiSimulations.createdAt, await d('simulationsDays')))).returning({ id: aiSimulations.id })).length);
  }
  // Notifikasi (ADR-0030): sudah dibaca → masa simpan workspace; belum dibaca → dua kalinya
  const purged = await db.execute(sql`
    delete from notifications n using (
      select w.id, coalesce((s.data->>'retentionDays')::int, ${days('RETENTION_NOTIFICATIONS_DAYS', 90)}) as d
      from workspaces w left join notification_settings s on s.workspace_id = w.id
    ) k
    where n.workspace_id = k.id and n.updated_at < now() - make_interval(days => case when n.read_at is null then k.d * 2 else k.d end)
    returning n.id`);
  counts.notifications = purged.length;
  await db.execute(sql`delete from notification_events where created_at < now() - interval '1 day'`);
  await db.execute(sql`delete from notification_mutes where until is not null and until < now()`);
  add('sessions', (await db.delete(sessions).where(lt(sessions.expiresAt, new Date())).returning({ id: sessions.id })).length);
  log.info({ counts }, 'retensi data selesai');
  return counts;
}

export function startRetention() {
  const run = () => void purgeOldData().catch((err) => log.error({ err }, 'retensi gagal'));
  setTimeout(run, 60_000);
  setInterval(run, 6 * 3600_000);
}

async function readiness() {
  const checks: Record<string, { ok: boolean; ms: number; error?: string }> = {};
  const time = async (name: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    try {
      await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
      checks[name] = { ok: true, ms: Date.now() - t };
    } catch (err) {
      checks[name] = { ok: false, ms: Date.now() - t, error: (err as Error).message };
    }
  };
  await Promise.all([time('postgres', () => db.execute(sql`select 1`)), time('redis', () => redis.ping())]);
  return { ok: Object.values(checks).every((c) => c.ok), checks };
}

async function metricsText() {
  const lines: string[] = [];
  const m = (name: string, help: string, type: string, rows: [Record<string, string>, number][]) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, v] of rows) lines.push(`${name}${Object.keys(labels).length ? `{${Object.entries(labels).map(([k, x]) => `${k}="${x.replace(/"/g, '')}"`).join(',')}}` : ''} ${v}`);
  };
  const qRows: [Record<string, string>, number][] = [];
  for (const name of watched) {
    const c = await q(name).getJobCounts('waiting', 'active', 'delayed', 'failed');
    for (const [state, n] of Object.entries(c)) qRows.push([{ queue: name, state }, n]);
  }
  m('omni_queue_jobs', 'Jumlah job per antrian & status', 'gauge', qRows);
  const ch = await db.select({ type: channels.type, status: channels.connStatus, n: sql<number>`count(*)::int` }).from(channels).groupBy(channels.type, channels.connStatus);
  m('omni_channels', 'Channel per jenis & status koneksi', 'gauge', ch.map((r) => [{ type: r.type, status: r.status }, r.n]));
  const [msg] = await db.execute<{ inb: number; outb: number; failed: number }>(sql`select count(*) filter (where direction='in')::int as inb, count(*) filter (where direction='out')::int as outb, count(*) filter (where delivery_status='failed')::int as failed from messages where created_at > now() - interval '1 hour'`);
  m('omni_messages_last_hour', 'Pesan 1 jam terakhir', 'gauge', [[{ direction: 'in' }, Number(msg?.inb ?? 0)], [{ direction: 'out' }, Number(msg?.outb ?? 0)], [{ direction: 'failed' }, Number(msg?.failed ?? 0)]]);
  const [ai] = await db.execute<{ n: number; err: number; cost: number }>(sql`select count(*)::int as n, count(*) filter (where status not in ('ok','deduplicated'))::int as err, coalesce(sum(cost_micro_usd),0)::bigint as cost from ai_requests where created_at > now() - interval '1 hour'`);
  m('omni_ai_requests_last_hour', 'Permintaan AI 1 jam terakhir', 'gauge', [[{ result: 'all' }, Number(ai?.n ?? 0)], [{ result: 'error' }, Number(ai?.err ?? 0)]]);
  m('omni_ai_cost_micro_usd_last_hour', 'Biaya AI 1 jam terakhir (mikro-USD)', 'gauge', [[{}, Number(ai?.cost ?? 0)]]);
  // Kesehatan koneksi WhatsApp (ADR-0025)
  const waCh = await db.select({ id: channels.id, name: channels.name }).from(channels).where(sql`${channels.type} = 'wa_baileys' and ${channels.active}`);
  const waRows: [Record<string, string>, number][] = [];
  const rb: [Record<string, string>, number][] = [];
  const st: [Record<string, string>, number][] = [];
  const age: [Record<string, string>, number][] = [];
  for (const c of waCh) {
    const [rebuilds, stalls, snap] = await Promise.all([redis.get(`wa:rebuilds:${c.id}`), redis.get(`wa:stalls:${c.id}`), redis.get(`wa:health:${c.id}`)]);
    rb.push([{ channel: c.name }, Number(rebuilds ?? 0)]);
    st.push([{ channel: c.name }, Number(stalls ?? 0)]);
    const h = snap ? (JSON.parse(snap) as { lastRecvAt: number }) : null;
    if (h) age.push([{ channel: c.name }, Math.round((Date.now() - h.lastRecvAt) / 1000)]);
    waRows.push([{ channel: c.name }, snap ? 1 : 0]);
  }
  m('omni_wa_rebuilds_total', 'Socket WhatsApp dirakit ulang otomatis/manual', 'counter', rb);
  m('omni_wa_send_stalls_total', 'Pengiriman WhatsApp yang macet', 'counter', st);
  m('omni_wa_last_frame_age_seconds', 'Detik sejak data terakhir dari WhatsApp', 'gauge', age);
  m('omni_wa_gateway_reporting', '1 bila gateway melaporkan kesehatan nomor ini', 'gauge', waRows);
  const mem = process.memoryUsage();
  m('omni_api_memory_bytes', 'Memori proses API', 'gauge', [[{ kind: 'rss' }, mem.rss], [{ kind: 'heap_used' }, mem.heapUsed]]);
  m('omni_api_uptime_seconds', 'Uptime proses API', 'gauge', [[{}, Math.round(process.uptime())]]);
  return lines.join('\n') + '\n';
}

export async function opsRoutes(app: FastifyInstance) {
  app.get('/health/ready', async (_req, reply) => {
    const r = await readiness();
    return reply.code(r.ok ? 200 : 503).send(r);
  });

  /** Prometheus. Token: METRICS_TOKEN (Bearer) — atau sesi admin bila token tidak diset. */
  app.get('/metrics', async (req, reply: FastifyReply) => {
    const token = process.env.METRICS_TOKEN;
    const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    let ok = !!token && !!bearer && sha256(bearer) === sha256(token);
    if (!ok && !token) {
      const u = await userFromToken(req.cookies[SESSION_COOKIE]);
      ok = !!u && !u.pending && can(u, 'system.metrics');
    }
    if (!ok) return reply.code(401).send({ error: 'Tidak diizinkan' });
    return reply.header('content-type', 'text/plain; version=0.0.4').send(await metricsText());
  });
}

/** Header keamanan dasar untuk semua respons API. */
export function securityHeaders(app: FastifyInstance) {
  const prod = process.env.NODE_ENV === 'production';
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (!req.url.startsWith('/widget/')) reply.header('x-frame-options', 'DENY');
    if (prod) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
  });
}
