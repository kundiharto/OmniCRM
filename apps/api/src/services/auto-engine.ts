import { and, eq, sql } from 'drizzle-orm';
import { autoEvents, autoRules, autoRuns, type AutoAction, type AutoStep } from '@omni/db';
import { db, log, redis, settings } from '../context.ts';
import { HANDLERS, type ActionEnv } from './auto-actions.ts';
import { type AutoCtx, evalFilter, newCtx } from './auto-eval.ts';
import { introspect, modelsFor } from './auto-meta.ts';
import { todayIn, workspaceTz } from './extraction.ts';
import { notifyLater } from './notifications.ts';
import { usersByRole } from './notification-sources.ts';

/**
 * Mesin Aksi Otomatis (ADR-0026): outbox → aturan → kondisi → aksi, dengan proteksi loop,
 * cooldown, batas per jam, log per langkah, "tunggu", pemicu waktu, webhook masuk, dan simulasi.
 */
type Rule = typeof autoRules.$inferSelect;
// Kedalaman rantai: menu Konfigurasi (auto.maxChainDepth)
const nowIso = () => new Date().toISOString();

// ── Cache aturan aktif per (workspace, model) ────────────────────────────────
const ruleCache = new Map<string, { at: number; rules: Rule[] }>();
export const invalidateRules = () => ruleCache.clear();
async function activeRules(ws: string, model: string) {
  const k = `${ws}:${model}`;
  const hit = ruleCache.get(k);
  if (hit && Date.now() - hit.at < 5000) return hit.rules;
  const rules = await db.select().from(autoRules).where(and(eq(autoRules.workspaceId, ws), eq(autoRules.model, model), eq(autoRules.active, true))).orderBy(autoRules.sortOrder, autoRules.createdAt);
  ruleCache.set(k, { at: Date.now(), rules });
  return rules;
}

function triggerMatches(rule: Rule, op: string, changed: string[]) {
  switch (rule.trigger) {
    case 'on_create': return op === 'INSERT';
    case 'on_update': return op === 'UPDATE' && (!rule.triggerFields.length || rule.triggerFields.some((f) => changed.includes(f.split('.')[0]!)));
    case 'on_create_or_update': return op === 'INSERT' || (op === 'UPDATE' && (!rule.triggerFields.length || rule.triggerFields.some((f) => changed.includes(f.split('.')[0]!))));
    case 'on_delete': return op === 'DELETE';
    default: return false;
  }
}

// ── Batas per jam & cooldown ─────────────────────────────────────────────────
async function allowRun(rule: Rule, recordId: string | null): Promise<string | null> {
  if (rule.cooldownMinutes > 0 && recordId) {
    if (!(await redis.set(`auto:cd:${rule.id}:${recordId}`, '1', 'EX', rule.cooldownMinutes * 60, 'NX'))) return 'cooldown';
  }
  const k = `auto:rate:${rule.id}:${Math.floor(Date.now() / 3_600_000)}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 7200);
  if (n > rule.maxRunsPerHour) {
    // Kemungkinan loop/badai kejadian: jeda aturan & beri tahu admin
    if (n === rule.maxRunsPerHour + 1) {
      await db.update(autoRules).set({ active: false, pausedReason: `Dijeda otomatis: melebihi ${rule.maxRunsPerHour} eksekusi per jam (kemungkinan loop). Periksa lalu aktifkan kembali.` }).where(eq(autoRules.id, rule.id));
      invalidateRules();
      notifyLater({ workspaceId: rule.workspaceId, type: 'automation.paused', userIds: await usersByRole(rule.workspaceId, ['admin']), title: `Aksi otomatis "${rule.name}" dijeda`, body: 'Melebihi batas eksekusi per jam — kemungkinan loop.', link: '/automation/actions', groupKey: `autopaused:${rule.id}` });
      log.warn({ rule: rule.id }, 'aksi otomatis dijeda: melebihi batas per jam');
    }
    return 'rate_limit';
  }
  return null;
}

// ── Eksekusi aturan ──────────────────────────────────────────────────────────
interface ExecOpts {
  dry?: boolean;
  trigger: string;
  occasion?: string;
  resume?: typeof autoRuns.$inferSelect;
}

function snapshot(ctx: AutoCtx) {
  return { record: ctx.record, old: ctx.old, changed: ctx.changed, payload: ctx.payload, chain: ctx.chain };
}

export async function executeRule(rule: Rule, ctx: AutoCtx, opts: ExecOpts): Promise<{ status: string; steps: AutoStep[]; runId?: string }> {
  const dry = !!opts.dry;
  const recordId = (ctx.record?.id ?? ctx.old?.id ?? null) as string | null;
  let run = opts.resume;
  const steps: AutoStep[] = run ? [...run.steps] : [];
  if (!dry && !run) {
    const [row] = await db
      .insert(autoRuns)
      .values({ workspaceId: rule.workspaceId, ruleId: rule.id, model: rule.model, recordId, trigger: opts.trigger, status: 'running', ctx: snapshot(ctx), chain: ctx.chain.join('>'), occasion: opts.occasion ?? null })
      .onConflictDoNothing()
      .returning();
    if (!row) return { status: 'skipped', steps }; // kejadian yang sama sudah diproses
    run = row;
  }
  const env: ActionEnv = { dry, ruleId: rule.id };
  let status: 'success' | 'partial' | 'failed' | 'waiting' = 'success';
  let failures = 0;
  const start = run?.stepIndex ?? 0;
  const actions = rule.actions as AutoAction[];
  for (let i = start; i < actions.length; i++) {
    const a = actions[i]!;
    const step = (s: Omit<AutoStep, 'actionId' | 'type' | 'at'>) => steps.push({ actionId: a.id, type: a.type, at: nowIso(), ...s });
    try {
      if (a.if && !(await evalFilter(a.if, ctx))) {
        step({ status: 'skipped', message: 'Syarat "hanya jika" tidak terpenuhi' });
        continue;
      }
      if (a.type === 'stop') {
        step({ status: 'ok', message: 'Aturan dihentikan' });
        break;
      }
      if (a.type === 'wait') {
        const min = Math.max(1, Math.min(60 * 24 * 90, Number(a.params.minutes) || 1));
        if (dry) {
          step({ status: 'simulated', message: `Akan menunggu ${min} menit` });
          continue;
        }
        step({ status: 'waiting', message: `Menunggu ${min} menit${a.params.recheck ? ' (kondisi dicek ulang setelahnya)' : ''}` });
        await db.update(autoRuns).set({ status: 'waiting', stepIndex: i + 1, resumeAt: new Date(Date.now() + min * 60_000), steps, ctx: { ...snapshot(ctx), recheck: !!a.params.recheck } }).where(eq(autoRuns.id, run!.id));
        return { status: 'waiting', steps, runId: run!.id };
      }
      const h = HANDLERS[a.type];
      if (!h) throw new Error(`Jenis aksi "${a.type}" tidak dikenal`);
      const r = await h(a.params, ctx, env);
      step({ status: r.skipped ? 'skipped' : dry ? 'simulated' : 'ok', message: r.message, output: r.output });
    } catch (err) {
      failures++;
      step({ status: 'failed', message: (err as Error).message.slice(0, 300) });
      if (rule.onError === 'stop') break;
    }
  }
  status = failures ? (failures === steps.filter((s) => s.status !== 'skipped').length ? 'failed' : 'partial') : 'success';
  if (!dry && run) {
    await db.update(autoRuns).set({ status, steps, stepIndex: actions.length, resumeAt: null, finishedAt: new Date(), error: failures ? steps.filter((s) => s.status === 'failed').map((s) => s.message).join('; ').slice(0, 500) : null }).where(eq(autoRuns.id, run.id));
    await db.update(autoRules).set({ lastRunAt: new Date(), runCount: sql`${autoRules.runCount} + 1`, ...(failures ? { failCount: sql`${autoRules.failCount} + 1` } : {}) }).where(eq(autoRules.id, rule.id));
  }
  return { status, steps, runId: run?.id };
}

// ── Pemrosesan event outbox ──────────────────────────────────────────────────
async function processEvent(ev: typeof autoEvents.$inferSelect) {
  const rules = await activeRules(ev.workspaceId, ev.tableName);
  if (!rules.length) return;
  const chain = (ev.runCtx ?? '').split('>').filter(Boolean);
  const metaChain = ((ev.newRow?.meta ?? ev.oldRow?.meta) as { autoRuleChain?: string[] } | undefined)?.autoRuleChain ?? [];
  const fullChain = [...new Set([...chain, ...metaChain])];
  const MAX_DEPTH = await settings.get(ev.workspaceId, 'auto.maxChainDepth');
  for (const rule of rules) {
    if (!triggerMatches(rule, ev.op, ev.changed)) continue;
    // Anti-loop: aturan ini sudah ada di rantai penyebab, atau rantai terlalu dalam
    if (fullChain.includes(rule.id) || fullChain.length >= MAX_DEPTH) continue;
    const ctx = newCtx(ev.workspaceId, ev.tableName, { record: ev.op === 'DELETE' ? ev.oldRow : ev.newRow, old: ev.oldRow, changed: ev.changed, chain: fullChain });
    try {
      if (rule.beforeFilter && ev.op === 'UPDATE') {
        const before = newCtx(ev.workspaceId, ev.tableName, { record: ev.oldRow, old: ev.oldRow, changed: ev.changed, rel: ctx.rel });
        if (!(await evalFilter(rule.beforeFilter, before))) continue;
      }
      if (!(await evalFilter(rule.filter, ctx))) continue;
      const blocked = await allowRun(rule, ev.rowId);
      if (blocked) continue;
      await executeRule(rule, ctx, { trigger: rule.trigger });
    } catch (err) {
      log.error({ err, rule: rule.id }, 'aksi otomatis gagal diproses');
    }
  }
}

async function claimBatch() {
  const rows = await db.execute<typeof autoEvents.$inferSelect & { id: number }>(sql`
    update auto_events set claimed_at = now(), attempts = attempts + 1
    where id in (select id from auto_events where processed_at is null and attempts < 5 and (claimed_at is null or claimed_at < now() - interval '2 minutes') order by id limit 40 for update skip locked)
    returning id, workspace_id as "workspaceId", table_name as "tableName", op, row_id as "rowId", old_row as "oldRow", new_row as "newRow", changed, run_ctx as "runCtx", attempts`);
  return rows as unknown as (typeof autoEvents.$inferSelect)[];
}

let busy = false;
async function eventTick() {
  if (busy) return;
  busy = true;
  try {
    for (let round = 0; round < 5; round++) {
      const batch = await claimBatch();
      if (!batch.length) break;
      await Promise.allSettled(
        batch.map(async (ev) => {
          try {
            await processEvent(ev);
            await db.update(autoEvents).set({ processedAt: new Date(), error: null }).where(eq(autoEvents.id, ev.id));
          } catch (err) {
            await db.update(autoEvents).set({ error: String((err as Error).message).slice(0, 300) }).where(eq(autoEvents.id, ev.id));
          }
        }),
      );
    }
  } finally {
    busy = false;
  }
}

// ── Pemicu waktu ─────────────────────────────────────────────────────────────
const UNIT_SQL = { minutes: sql`interval '1 minute'`, hours: sql`interval '1 hour'`, days: sql`interval '1 day'`, weeks: sql`interval '7 days'`, months: sql`interval '1 month'` } as const;

/** Ekspresi SQL timestamp dari field (kolom biasa atau custom_attrs.<kunci> berformat tanggal). */
function timeExpr(field: string) {
  if (field.startsWith('custom_attrs.')) {
    const k = field.slice(13);
    return sql`(case when ${sql.raw('custom_attrs')} ->> ${k} ~ '^\\d{4}-\\d{2}-\\d{2}' then (custom_attrs ->> ${k})::timestamptz end)`;
  }
  if (!/^[a-z_][a-z0-9_]*$/.test(field)) throw new Error('field waktu tidak valid');
  return sql`${sql.identifier(field)}`;
}

export async function scanTimeRule(rule: Rule, opts: { dryRun?: boolean; now?: Date } = {}) {
  const t = rule.time;
  if (!t) return { candidates: [] as Record<string, unknown>[], ran: 0 };
  const models = await modelsFor(rule.workspaceId);
  const m = models.get(rule.model);
  if (!m) throw new Error(`Model ${rule.model} tidak ditemukan`);
  if (!('column' in m.workspace)) throw new Error('Pemicu waktu hanya untuk model yang punya workspace langsung');
  const now = opts.now ?? new Date();
  const lastKey = `auto:time:last:${rule.id}`;
  const last = Number((await redis.get(lastKey)) ?? 0);
  const since = new Date(Math.max(last || now.getTime() - 5 * 60_000, now.getTime() - t.graceHours * 3_600_000));
  const n = Math.max(0, Number(t.delayValue) || 0);
  const unit = UNIT_SQL[t.delayUnit] ?? UNIT_SQL.days;
  const expr = timeExpr(t.field);
  const table = sql.identifier(rule.model);
  let rows: Record<string, unknown>[];
  if (t.recurrence === 'yearly') {
    // Cocokkan bulan-tanggal (mis. ulang tahun) untuk hari ini (zona workspace), digeser delay hari
    const tz = await workspaceTz(rule.workspaceId);
    const today = todayIn(tz, now);
    const shift = (t.direction === 'before' ? 1 : -1) * Math.round(t.delayUnit === 'weeks' ? n * 7 : t.delayUnit === 'days' ? n : 0);
    const target = new Date(`${today}T00:00:00Z`);
    target.setUTCDate(target.getUTCDate() + shift);
    const md = target.toISOString().slice(5, 10);
    rows = await db.execute<Record<string, unknown>>(sql`select * from ${table} where workspace_id = ${rule.workspaceId} and ${expr} is not null and to_char(${expr}, 'MM-DD') = ${md} limit 3000`);
  } else {
    const lo = t.direction === 'after' ? sql`${since.toISOString()}::timestamptz - ${n} * ${unit}` : sql`${since.toISOString()}::timestamptz + ${n} * ${unit}`;
    const hi = t.direction === 'after' ? sql`${now.toISOString()}::timestamptz - ${n} * ${unit}` : sql`${now.toISOString()}::timestamptz + ${n} * ${unit}`;
    rows = await db.execute<Record<string, unknown>>(sql`select * from ${table} where workspace_id = ${rule.workspaceId} and ${expr} > ${lo} and ${expr} <= ${hi} order by ${expr} limit 3000`);
  }
  const ok: Record<string, unknown>[] = [];
  let ran = 0;
  for (const row of rows) {
    for (const k of Object.keys(row)) if (/(hash|secret|token|password|_enc$|api_key|private_key|signature)/i.test(k)) delete row[k];
    const ctx = newCtx(rule.workspaceId, rule.model, { record: row, old: row });
    if (!(await evalFilter(rule.filter, ctx))) continue;
    ok.push(row);
    if (opts.dryRun) continue;
    const fieldVal = t.field.startsWith('custom_attrs.') ? String(((row.custom_attrs as Record<string, unknown>) ?? {})[t.field.slice(13)] ?? '') : String(row[t.field] ?? '');
    const occasion = t.recurrence === 'yearly' ? `y${todayIn(await workspaceTz(rule.workspaceId), now).slice(0, 4)}:${fieldVal.slice(5, 10)}` : `${t.field}@${fieldVal}`;
    if (await allowRun(rule, String(row.id ?? ''))) continue;
    const r = await executeRule(rule, ctx, { trigger: 'on_time', occasion }).catch((err) => (log.error({ err, rule: rule.id }, 'pemicu waktu gagal'), null));
    if (r && r.status !== 'skipped') ran++;
  }
  if (!opts.dryRun) await redis.set(lastKey, String(now.getTime()));
  return { candidates: ok.slice(0, 50), ran };
}

async function timeTick() {
  const rules = await db.select().from(autoRules).where(and(eq(autoRules.trigger, 'on_time'), eq(autoRules.active, true)));
  for (const rule of rules) {
    if (!(await redis.set(`auto:time:lock:${rule.id}`, '1', 'EX', 50, 'NX'))) continue;
    try {
      // Yearly: sekali sehari saja (mulai jam 06.00 zona workspace)
      if (rule.time?.recurrence === 'yearly') {
        const tz = await workspaceTz(rule.workspaceId);
        const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(new Date())) % 24;
        if (hour < 6 || !(await redis.set(`auto:time:day:${rule.id}:${todayIn(tz)}`, '1', 'EX', 2 * 86400, 'NX'))) continue;
      }
      await scanTimeRule(rule);
    } catch (err) {
      log.error({ err, rule: rule.id }, 'tick pemicu waktu gagal');
    }
  }
}

// ── Lanjutkan run yang menunggu ──────────────────────────────────────────────
async function resumeTick() {
  const due = await db.execute<{ id: string }>(sql`update auto_runs set resume_at = now() + interval '5 minutes' where id in (select id from auto_runs where status = 'waiting' and resume_at <= now() order by resume_at limit 20 for update skip locked) returning id`);
  for (const { id } of due) {
    const [run] = await db.select().from(autoRuns).where(eq(autoRuns.id, id));
    const [rule] = run ? await db.select().from(autoRules).where(eq(autoRules.id, run.ruleId)) : [];
    if (!run || !rule) continue;
    try {
      const snap = run.ctx as { record: Record<string, unknown> | null; old: Record<string, unknown> | null; changed: string[]; payload: Record<string, unknown>; chain: string[]; recheck?: boolean };
      // Muat ulang record agar langkah berikutnya memakai data terbaru
      let record = snap.record;
      if (record?.id && run.model) {
        const m = (await introspect()).get(run.model);
        if (m && 'column' in m.workspace && m.pk.length === 1) {
          const fresh = await db.execute<Record<string, unknown>>(sql`select * from ${sql.identifier(run.model)} where ${sql.identifier(m.pk[0]!)} = ${String(record.id)} and workspace_id = ${run.workspaceId}`);
          record = fresh[0] ?? null;
          if (record) for (const k of Object.keys(record)) if (/(hash|secret|token|password|_enc$|api_key|private_key|signature)/i.test(k)) delete record[k];
        }
      }
      if (!rule.active) {
        await db.update(autoRuns).set({ status: 'skipped', finishedAt: new Date(), error: 'Aturan dinonaktifkan saat menunggu' }).where(eq(autoRuns.id, id));
        continue;
      }
      if (!record) {
        await db.update(autoRuns).set({ status: 'skipped', finishedAt: new Date(), error: 'Record sudah tidak ada' }).where(eq(autoRuns.id, id));
        continue;
      }
      const ctx = newCtx(run.workspaceId, run.model, { record, old: snap.old, changed: snap.changed, payload: snap.payload, chain: snap.chain ?? [] });
      if (snap.recheck && !(await evalFilter(rule.filter, ctx))) {
        await db.update(autoRuns).set({ status: 'skipped', finishedAt: new Date(), error: 'Kondisi tidak lagi terpenuhi setelah menunggu' }).where(eq(autoRuns.id, id));
        continue;
      }
      await executeRule(rule, ctx, { trigger: run.trigger, resume: run });
    } catch (err) {
      log.error({ err, run: id }, 'melanjutkan aksi otomatis gagal');
      await db.update(autoRuns).set({ status: 'failed', error: String((err as Error).message).slice(0, 300), finishedAt: new Date() }).where(eq(autoRuns.id, id));
    }
  }
}

// ── Webhook masuk & jalankan manual ──────────────────────────────────────────
export async function fireWebhook(rule: Rule, payload: Record<string, unknown>) {
  let record: Record<string, unknown> | null = null;
  const lk = rule.webhookLookup;
  if (lk?.field) {
    const val = lk.payloadPath.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), payload);
    if (val != null && /^[a-z_][a-z0-9_]*$/.test(lk.field)) {
      const m = (await introspect()).get(rule.model);
      if (m && 'column' in m.workspace) {
        const rows = await db.execute<Record<string, unknown>>(sql`select * from ${sql.identifier(rule.model)} where workspace_id = ${rule.workspaceId} and ${sql.identifier(lk.field)}::text = ${String(val)} limit 1`);
        record = rows[0] ?? null;
      }
    }
  }
  const ctx = newCtx(rule.workspaceId, rule.model, { record, old: record, payload });
  if (!(await evalFilter(rule.filter, ctx))) return { status: 'skipped' as const, steps: [] };
  const blocked = await allowRun(rule, record ? String(record.id) : null);
  if (blocked) return { status: 'skipped' as const, steps: [], reason: blocked };
  return executeRule(rule, ctx, { trigger: 'on_webhook' });
}

export async function fetchRecord(ws: string, model: string, id: string) {
  const m = (await introspect()).get(model);
  if (!m || !('column' in m.workspace) || m.pk.length !== 1) return null;
  const rows = await db.execute<Record<string, unknown>>(sql`select * from ${sql.identifier(model)} where ${sql.identifier(m.pk[0]!)}::text = ${id} and workspace_id = ${ws}`);
  const row = rows[0] ?? null;
  if (row) for (const k of Object.keys(row)) if (/(hash|secret|token|password|_enc$|api_key|private_key|signature)/i.test(k)) delete row[k];
  return row;
}

/** Simulasi: evaluasi kondisi & jalankan semua aksi dalam mode dry-run (tanpa efek). */
export async function simulate(rule: Rule, recordId: string | null, payload: Record<string, unknown> = {}) {
  const record = recordId ? await fetchRecord(rule.workspaceId, rule.model, recordId) : null;
  if (recordId && !record) throw new Error('Record tidak ditemukan');
  const ctx = newCtx(rule.workspaceId, rule.model, { record, old: record, payload, changed: rule.triggerFields.length ? rule.triggerFields : [] });
  const before = rule.beforeFilter ? await evalFilter(rule.beforeFilter, ctx) : true;
  const cond = await evalFilter(rule.filter, ctx);
  if (!before || !cond) return { matches: false, reason: !before ? 'Kondisi "sebelum diubah" tidak terpenuhi' : 'Kondisi tidak terpenuhi untuk record ini', steps: [] as AutoStep[] };
  const r = await executeRule(rule, ctx, { dry: true, trigger: rule.trigger });
  return { matches: true, reason: null, steps: r.steps };
}

export async function runManual(rule: Rule, recordIds: string[]) {
  const results: { id: string; status: string }[] = [];
  for (const id of recordIds.slice(0, 200)) {
    const record = await fetchRecord(rule.workspaceId, rule.model, id);
    if (!record) {
      results.push({ id, status: 'tidak ditemukan' });
      continue;
    }
    const ctx = newCtx(rule.workspaceId, rule.model, { record, old: record });
    if (!(await evalFilter(rule.filter, ctx))) {
      results.push({ id, status: 'kondisi tidak terpenuhi' });
      continue;
    }
    const r = await executeRule(rule, ctx, { trigger: 'manual' });
    results.push({ id, status: r.status });
  }
  return results;
}

// ── Housekeeping & start ─────────────────────────────────────────────────────
async function cleanup() {
  await db.execute(sql`delete from auto_events where created_at < now() - interval '3 days' and (processed_at is not null or attempts >= 5)`);
  await db.execute(sql`delete from auto_runs where started_at < now() - interval '90 days' and status <> 'waiting'`);
}

export function startAutoEngine() {
  setInterval(() => void eventTick().catch((err) => log.error({ err }, 'eventTick gagal')), 1000);
  setInterval(() => void timeTick().catch((err) => log.error({ err }, 'timeTick gagal')), 60_000);
  setInterval(() => void resumeTick().catch((err) => log.error({ err }, 'resumeTick gagal')), 15_000);
  setInterval(() => void cleanup().catch(() => undefined), 6 * 3_600_000);
  setTimeout(() => void resumeTick().catch(() => undefined), 10_000);
}
