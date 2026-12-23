/**
 * Webhook /api/v1 (ADR-0049). Dua sumber event:
 *  1. trigger database → tabel `webhook_events` (outbox) → diproses di sini: percakapan, kontak, deal, tiket, pesanan, broadcast;
 *  2. pemanggilan langsung `emitV1` untuk pesan & serah terima.
 * Isi `data` memakai bentuk yang sama dengan respons API. Webhook lama (api_version 'legacy') tidak tersentuh.
 */
import { randomUUID } from 'node:crypto';
import { and, arrayOverlaps, eq, inArray, lt, sql } from 'drizzle-orm';
import { assignmentLog, campaigns, contactIdentities, contacts, conversations, deals, messages, orders, tickets, webhookDeliveries, webhookEvents, webhooks } from '@omni/db';
import { encrypt, evaluatePolicy, newToken } from '@omni/server';
import { WEBHOOK_V1_EVENT_KEYS, type HandoverReasonCode, type WebhookV1Event } from '@omni/shared';
import { broadcastOut, contactsOut, conversationsOut, dealOut, e164, handoverOut, messageOut, ordersOut, ticketOut } from '../api-v1/entities.ts';
import { HttpError, db, log } from '../context.ts';
import { conversationUrl, replySummary, statusOut } from './api-status.ts';
import { handoverRecords } from './handover.ts';
import { V1_ATTEMPTS, webhookPolicy, webhookQueue } from './webhooks.ts';

type Data = Record<string, unknown>;
const envelope = (workspaceId: string, event: string, data: Data, at = new Date()) => {
  const id = `evt_${randomUUID().replace(/-/g, '')}`;
  return { id, event_id: id, event, timestamp: at.toISOString(), workspace_id: workspaceId, data };
};

const subscribers = (ws: string, event: string) => db.select({ id: webhooks.id }).from(webhooks).where(and(eq(webhooks.workspaceId, ws), eq(webhooks.active, true), eq(webhooks.apiVersion, 'v1'), arrayOverlaps(webhooks.events, [event, '*'])));

/** jobId = id pengiriman, sehingga mengantrekan ulang aman (tidak dobel). */
export async function enqueueV1(ids: string[]) {
  if (ids.length) await webhookQueue.addBulk(ids.map((id) => ({ name: 'deliver', data: { deliveryId: id }, opts: { jobId: `v1-${id}`, attempts: V1_ATTEMPTS } })));
}

/** Kirim event ke webhook v1 yang berlangganan. `build` hanya dijalankan bila ada pelanggan. Tidak pernah melempar. */
export async function emitV1(workspaceId: string, event: WebhookV1Event, build: () => Promise<Data | null>) {
  try {
    const hooks = await subscribers(workspaceId, event);
    if (!hooks.length) return;
    const data = await build();
    if (!data) return;
    const payload = envelope(workspaceId, event, data);
    const rows = await db.insert(webhookDeliveries).values(hooks.map((h) => ({ webhookId: h.id, event, payload }))).returning({ id: webhookDeliveries.id });
    await enqueueV1(rows.map((r) => r.id));
  } catch (err) {
    log.error({ err, event }, 'antre webhook v1 gagal');
  }
}

/** message.received | message.sent | message.status_updated | message.failed */
export const emitMessage = (workspaceId: string, event: Extract<WebhookV1Event, `message.${string}`>, messageId: string) =>
  emitV1(workspaceId, event, async () => {
    const [r] = await db
      .select({ m: messages, c: { id: contacts.id, name: contacts.name, display: contacts.channelDisplayName, phone: contacts.phone, externalId: contacts.externalId }, identifier: contactIdentities.identifier })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .leftJoin(contactIdentities, eq(contactIdentities.id, conversations.identityId))
      .where(eq(messages.id, messageId));
    // Catatan internal (termasuk kartu serah terima) tidak pernah keluar sebagai event pesan
    if (!r || r.m.isPrivateNote) return null;
    return { message: messageOut(r.m), contact: { id: r.c.id, name: r.c.name ?? r.c.display, phone_e164: e164(r.c.phone), external_id: r.c.externalId, channel_identifier: r.identifier } };
  });

/** Serah terima AI → manusia, plus ai.out_of_kb bila alasannya di luar pengetahuan. */
export async function emitHandover(workspaceId: string, recordId: string, code: HandoverReasonCode | null) {
  const build = async () => {
    const [r] = await handoverRecords(and(eq(assignmentLog.id, recordId)), 1);
    if (!r) return null;
    const [conv] = await db.select().from(conversations).where(eq(conversations.id, r.conv.id));
    return { handover: handoverOut(r), conversation: (await conversationsOut([conv!]))[0]! };
  };
  await emitV1(workspaceId, 'conversation.handover_to_human', build);
  if (code === 'out_of_kb') await emitV1(workspaceId, 'ai.out_of_kb', build);
}

// ── Outbox ───────────────────────────────────────────────────────────────────
/** Event aman untuk ERP (ADR-0050): hanya ID, waktu, status, dan penanda. Isi chat tidak pernah ikut. */
async function loadSafe(event: string, id: string, extra: Data): Promise<Data | null | undefined> {
  if (event.startsWith('message_status.')) {
    const [r] = await db.select({ m: messages, contactId: conversations.contactId, externalId: contacts.externalId }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).innerJoin(contacts, eq(contacts.id, conversations.contactId)).where(eq(messages.id, id));
    return r ? { ...statusOut(r.m), contact_id: r.contactId, contact_external_id: r.externalId, reply_summary: event === 'message_status.replied' ? await replySummary(r.m.repliedByMessageId) : null } : null;
  }
  if (event === 'contact.opt_out_changed') {
    const [r] = await db.select().from(contacts).where(eq(contacts.id, id));
    return r ? { contact_id: r.id, contact_external_id: r.externalId, phone_e164: e164(r.phone), marketing_opt_out: extra.level !== 'none', transactional_opt_out: extra.level === 'all' } : null;
  }
  if (event === 'conversation.handover_changed') {
    const [r] = await db.select({ h: assignmentLog, contactId: conversations.contactId, channelId: conversations.channelId }).from(assignmentLog).innerJoin(conversations, eq(conversations.id, assignmentLog.conversationId)).where(eq(assignmentLog.id, id));
    return r ? { handover_id: r.h.id, conversation_id: r.h.conversationId, conversation_url: conversationUrl(r.h.conversationId), inbox_id: r.channelId, contact_id: r.contactId, reason_code: r.h.reasonCode ?? 'ai_decision', assigned_user_id: r.h.toUserId, assigned_team_id: r.h.toTeamId, started_at: r.h.createdAt, ended_at: r.h.releasedAt } : null;
  }
  return undefined;
}
async function load(event: string, id: string, extra: Data): Promise<Data | null> {
  const safe = await loadSafe(event, id, extra);
  if (safe !== undefined) return safe;
  const kind = event.split('.')[0];
  if (kind === 'conversation') { const r = await db.select().from(conversations).where(eq(conversations.id, id)); return r[0] ? { conversation: (await conversationsOut(r))[0] } : null; }
  if (kind === 'contact') { const r = await db.select().from(contacts).where(eq(contacts.id, id)); return r[0] ? { contact: (await contactsOut(r))[0] } : null; }
  if (kind === 'deal') { const [r] = await db.select().from(deals).where(eq(deals.id, id)); return r ? { deal: dealOut(r) } : null; }
  if (kind === 'ticket') { const [r] = await db.select().from(tickets).where(eq(tickets.id, id)); return r ? { ticket: ticketOut(r) } : null; }
  if (kind === 'order') { const r = await db.select().from(orders).where(eq(orders.id, id)); return r[0] ? { order: (await ordersOut(r))[0] } : null; }
  if (kind === 'broadcast') { const [r] = await db.select().from(campaigns).where(eq(campaigns.id, id)); return r ? { broadcast: broadcastOut(r) } : null; }
  return null;
}
const COALESCE = new Set(['contact.updated', 'ticket.updated']);

/** Pindahkan satu gelombang outbox menjadi pengiriman. SKIP LOCKED: aman bila lebih dari satu proses API berjalan. */
export async function processOutbox(limit = 100) {
  const ids = await db.transaction(async (tx) => {
    const batch = await tx.select().from(webhookEvents).orderBy(webhookEvents.id).limit(limit).for('update', { skipLocked: true });
    if (!batch.length) return null;
    const out: string[] = [];
    const last = new Map(batch.map((b) => [`${b.event}:${b.rowId}`, b.id]));
    for (const b of batch) {
      if (COALESCE.has(b.event) && last.get(`${b.event}:${b.rowId}`) !== b.id) continue;
      const hooks = await subscribers(b.workspaceId, b.event);
      if (!hooks.length) continue;
      const entity = await load(b.event, b.rowId, b.data as Data);
      if (!entity) continue;
      const payload = envelope(b.workspaceId, b.event, { ...entity, ...b.data }, b.createdAt);
      const rows = await tx.insert(webhookDeliveries).values(hooks.map((h) => ({ webhookId: h.id, event: b.event, payload }))).returning({ id: webhookDeliveries.id });
      out.push(...rows.map((r) => r.id));
    }
    await tx.delete(webhookEvents).where(inArray(webhookEvents.id, batch.map((b) => b.id)));
    return { out, n: batch.length };
  });
  if (!ids) return 0;
  await enqueueV1(ids.out);
  return ids.n;
}

/** Pengiriman yang tersimpan tetapi belum sempat masuk antrean (mis. proses mati di antaranya) diantrekan lagi. */
async function sweep() {
  const rows = await db.select({ id: webhookDeliveries.id }).from(webhookDeliveries).innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId)).where(and(eq(webhooks.apiVersion, 'v1'), eq(webhooks.active, true), eq(webhookDeliveries.status, 'pending'), eq(webhookDeliveries.attempts, 0), lt(webhookDeliveries.createdAt, sql`now() - interval '1 minute'`))).limit(200);
  await enqueueV1(rows.map((r) => r.id));
}

export function startWebhookOutbox() {
  let busy = false;
  let tick = 0;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      while ((await processOutbox()) === 100);
      if (++tick % 60 === 0) await sweep();
    } catch (err) {
      log.error({ err }, 'outbox webhook gagal');
    } finally {
      busy = false;
    }
  }, 1000);
  timer.unref();
}

// ── Pengelolaan (dipakai /api/v1/webhooks dan layar Developer) ───────────────
export function assertHookUrl(raw: string) {
  const u = new URL(raw);
  const policy = webhookPolicy();
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(422, 'URL webhook harus http(s)');
  if (u.username || u.password) throw new HttpError(422, 'URL webhook tidak boleh memuat nama pengguna/sandi');
  if (u.protocol === 'http:' && policy.mode === 'public_only') throw new HttpError(422, 'URL webhook harus HTTPS');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (policy.mode === 'public_only' && /(^|\.)(localhost|local|internal)$/i.test(host)) throw new HttpError(422, 'URL webhook tidak boleh mengarah ke jaringan internal');
  if (/^[\d.]+$|:/.test(host)) {
    const d = evaluatePolicy(u, [host], policy);
    if (!d.allow) throw new HttpError(422, `URL webhook ditolak kebijakan jaringan: ${d.reason}`);
  }
}
const newSecret = () => `whsec_${newToken(24)}`;
export const hookOut = (w: typeof webhooks.$inferSelect) => ({ id: w.id, url: w.url, description: w.description, events: w.events, active: w.active, disabled_reason: w.disabledReason, consecutive_failures: w.consecutiveFailures, created_at: w.createdAt });
export const deliveryOut = (d: typeof webhookDeliveries.$inferSelect) => ({ id: d.id, webhook_id: d.webhookId, event: d.event, status: d.status, attempts: d.attempts, response_status: d.responseStatus, latency_ms: d.latencyMs, response_body: d.responseBody, error: d.error, payload: d.payload, replay_of: d.replayOf, last_attempt_at: d.lastAttemptAt, delivered_at: d.deliveredAt, created_at: d.createdAt });

export async function ownHook(ws: string, id: string) {
  const [w] = await db.select().from(webhooks).where(and(eq(webhooks.id, id), eq(webhooks.workspaceId, ws), eq(webhooks.apiVersion, 'v1')));
  if (!w) throw new HttpError(404, 'Webhook tidak ditemukan');
  return w;
}
export interface HookInput { url: string; events: string[]; description?: string | null; active?: boolean }
export async function createHook(ws: string, b: HookInput) {
  assertHookUrl(b.url);
  const secret = newSecret();
  const [w] = await db.insert(webhooks).values({ workspaceId: ws, url: b.url, events: [...new Set(b.events)], description: b.description ?? null, active: b.active ?? true, secretEnc: encrypt(secret), apiVersion: 'v1' }).returning();
  return { ...hookOut(w!), secret };
}
export async function updateHook(ws: string, id: string, b: Partial<HookInput>) {
  await ownHook(ws, id);
  if (b.url) assertHookUrl(b.url);
  const [w] = await db.update(webhooks).set({ ...(b.url ? { url: b.url } : {}), ...(b.events ? { events: [...new Set(b.events)] } : {}), ...(b.description !== undefined ? { description: b.description } : {}), ...(b.active !== undefined ? { active: b.active, ...(b.active ? { consecutiveFailures: 0, disabledReason: null } : {}) } : {}) }).where(eq(webhooks.id, id)).returning();
  return hookOut(w!);
}
export async function rotateHookSecret(ws: string, id: string) {
  await ownHook(ws, id);
  const secret = newSecret();
  await db.update(webhooks).set({ secretEnc: encrypt(secret) }).where(eq(webhooks.id, id));
  return { secret };
}
export async function deleteHook(ws: string, id: string) {
  await ownHook(ws, id);
  await db.delete(webhooks).where(eq(webhooks.id, id));
}
export async function pingHook(ws: string, id: string) {
  const w = await ownHook(ws, id);
  if (!w.active) throw new HttpError(409, 'Webhook nonaktif. Aktifkan dulu sebelum diuji.');
  const [d] = await db.insert(webhookDeliveries).values({ webhookId: w.id, event: 'ping', payload: envelope(ws, 'ping', { message: 'Uji koneksi webhook dari Omni CRM', webhook_id: w.id }) }).returning();
  await webhookQueue.add('deliver', { deliveryId: d!.id }, { jobId: `v1-${d!.id}`, attempts: 1 });
  return deliveryOut(d!);
}
/** Kirim ulang = pengiriman baru dengan isi & id event yang sama, sehingga penerima tetap bisa menghapus duplikat. */
export async function replayDelivery(ws: string, id: string) {
  const [r] = await db.select({ d: webhookDeliveries, h: webhooks }).from(webhookDeliveries).innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId)).where(and(eq(webhookDeliveries.id, id), eq(webhooks.workspaceId, ws), eq(webhooks.apiVersion, 'v1')));
  if (!r) throw new HttpError(404, 'Pengiriman tidak ditemukan');
  if (!r.h.active) throw new HttpError(409, 'Webhook nonaktif. Aktifkan dulu sebelum mengirim ulang.');
  const [d] = await db.insert(webhookDeliveries).values({ webhookId: r.h.id, event: r.d.event, payload: r.d.payload, replayOf: r.d.id }).returning();
  await enqueueV1([d!.id]);
  return deliveryOut(d!);
}
export const HOOK_EVENTS = [...WEBHOOK_V1_EVENT_KEYS, '*'] as const;
