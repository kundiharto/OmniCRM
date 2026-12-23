import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { createHmac, randomUUID } from 'node:crypto';
import { and, arrayOverlaps, eq, sql } from 'drizzle-orm';
import { webhookDeliveries, webhooks } from '@omni/db';
import { DEFAULT_EGRESS_POLICY, EgressBlockedError, decrypt, egressRequest, type EgressPolicy, type NetworkMode } from '@omni/server';
import { bullConnection, db, log } from '../context.ts';

/**
 * Webhook keluar (ADR-0017): event CRM dikirim ke URL milik pengguna,
 * ditandatangani HMAC-SHA256 dengan timestamp, retry eksponensial, lewat Egress Security Layer (ADR-0010).
 */
export const WEBHOOK_EVENTS = [
  'message.received',
  'message.status',
  'conversation.updated',
  'contact.updated',
  'campaign.recipient.updated',
  'group.moderation',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const MAX_ATTEMPTS = 6;
/** Percobaan webhook v1 (backoff 10 dtk, 20, 40, 80); habis → status `failed` (dead-letter) dan bisa dikirim ulang */
export const V1_ATTEMPTS = Math.min(10, Math.max(1, Number(process.env.WEBHOOK_MAX_ATTEMPTS) || 5));
const DISABLE_AFTER = 20; // pengiriman gagal beruntun → webhook dinonaktifkan

export const webhookQueue = new Queue<{ deliveryId: string }>('webhooks', {
  connection: bullConnection,
  defaultJobOptions: { attempts: MAX_ATTEMPTS, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: 1000, removeOnFail: 1000 },
});

/** URL webhook diisi pengguna → default hanya alamat publik + HTTPS. Dev lokal: WEBHOOK_EGRESS_MODE=open. */
export function webhookPolicy(): EgressPolicy {
  const mode = (process.env.WEBHOOK_EGRESS_MODE as NetworkMode | undefined) ?? 'public_only';
  return { ...DEFAULT_EGRESS_POLICY, mode, allowPlainHttp: 'private_only', maxResponseBytes: 64 * 1024, defaultTimeoutMs: Math.min(30_000, Math.max(1000, Number(process.env.WEBHOOK_TIMEOUT_MS) || 10_000)) };
}

export function sign(secret: string, timestamp: number, body: string) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Antrekan event ke semua webhook aktif yang berlangganan. Tidak pernah melempar error ke pemanggil. */
export async function emitWebhook(workspaceId: string, event: WebhookEvent, data: Record<string, unknown>) {
  try {
    const hooks = await db
      .select({ id: webhooks.id })
      .from(webhooks)
      .where(and(eq(webhooks.workspaceId, workspaceId), eq(webhooks.active, true), eq(webhooks.apiVersion, 'legacy'), arrayOverlaps(webhooks.events, [event, '*'])));
    if (!hooks.length) return;
    const payload = { id: randomUUID(), event, createdAt: new Date().toISOString(), data };
    const rows = await db
      .insert(webhookDeliveries)
      .values(hooks.map((h) => ({ webhookId: h.id, event, payload })))
      .returning({ id: webhookDeliveries.id });
    await webhookQueue.addBulk(rows.map((r) => ({ name: 'deliver', data: { deliveryId: r.id } })));
  } catch (err) {
    log.error({ err, event }, 'antre webhook gagal');
  }
}

async function deliver(deliveryId: string, attempt: number) {
  const [row] = await db
    .select({ d: webhookDeliveries, h: webhooks })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(eq(webhookDeliveries.id, deliveryId));
  if (!row || row.d.status === 'delivered') return;
  if (!row.h.active) throw new UnrecoverableError('Webhook nonaktif');

  const body = JSON.stringify(row.d.payload);
  const ts = Math.floor(Date.now() / 1000);
  const secret = decrypt(row.h.secretEnc);
  await db.update(webhookDeliveries).set({ attempts: attempt, lastAttemptAt: new Date() }).where(eq(webhookDeliveries.id, deliveryId));
  const v1 = row.h.apiVersion === 'v1';
  const started = Date.now();
  let snippet: string | null = null;
  try {
    const res = await egressRequest(row.h.url, {
      method: 'POST',
      policy: webhookPolicy(),
      headers: v1 ? {
        'content-type': 'application/json',
        'user-agent': 'OmniCRM-Webhook/1',
        'x-omnicrm-event': row.d.event,
        'x-omnicrm-delivery-id': row.d.id,
        'x-omnicrm-signature': `t=${ts},v1=${sign(secret, ts, body)}`,
      } : {
        'content-type': 'application/json',
        'user-agent': 'OmniCRM-Webhook/1',
        'x-omni-event': row.d.event,
        'x-omni-delivery': row.d.id,
        'x-omni-timestamp': String(ts),
        'x-omni-signature': `v1=${sign(secret, ts, body)}`,
      },
      body,
    });
    // NUL ditolak Postgres; isi respons hanya disimpan sepotong untuk pemeriksaan
    snippet = res.body.toString('utf8').replaceAll('\0', '').slice(0, 1000) || null;
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    await db.update(webhookDeliveries).set({ status: 'delivered', responseStatus: res.status, latencyMs: Date.now() - started, responseBody: snippet, error: null, deliveredAt: new Date() }).where(eq(webhookDeliveries.id, deliveryId));
    await db.update(webhooks).set({ consecutiveFailures: 0 }).where(eq(webhooks.id, row.h.id));
  } catch (err) {
    const msg = (err as Error).message;
    const status = /^HTTP (\d+)/.exec(msg)?.[1];
    await db.update(webhookDeliveries).set({ error: msg.slice(0, 300), responseStatus: status ? Number(status) : null, latencyMs: Date.now() - started, responseBody: snippet }).where(eq(webhookDeliveries.id, deliveryId));
    // URL diblokir kebijakan egress tidak akan berhasil walau diulang
    if (err instanceof EgressBlockedError) throw new UnrecoverableError(`Diblokir kebijakan jaringan: ${msg}`);
    throw err;
  }
}

async function markFailed(deliveryId: string, reason: string) {
  const [d] = await db.update(webhookDeliveries).set({ status: 'failed', error: reason.slice(0, 300) }).where(eq(webhookDeliveries.id, deliveryId)).returning();
  if (!d) return;
  const [h] = await db
    .update(webhooks)
    .set({ consecutiveFailures: sql`${webhooks.consecutiveFailures} + 1` })
    .where(eq(webhooks.id, d.webhookId))
    .returning();
  if (h && h.consecutiveFailures >= DISABLE_AFTER && h.active) {
    await db.update(webhooks).set({ active: false, disabledReason: `Dinonaktifkan otomatis setelah ${DISABLE_AFTER} pengiriman gagal berturut-turut` }).where(eq(webhooks.id, h.id));
    log.warn({ webhookId: h.id }, 'webhook dinonaktifkan otomatis');
  }
}

export function startWebhookWorker() {
  const w = new Worker<{ deliveryId: string }>('webhooks', (job) => deliver(job.data.deliveryId, job.attemptsMade + 1), { connection: bullConnection, concurrency: 8 });
  w.on('failed', (job, err) => {
    if (!job) return;
    const final = err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? MAX_ATTEMPTS);
    if (final) void markFailed(job.data.deliveryId, err.message);
  });
  return w;
}

/** Kirim event uji hanya ke satu webhook. */
export async function queueTestDelivery(webhookId: string) {
  const payload = { id: randomUUID(), event: 'test', createdAt: new Date().toISOString(), data: { message: 'Event uji dari Omni CRM' } };
  const [row] = await db.insert(webhookDeliveries).values({ webhookId, event: 'test', payload }).returning({ id: webhookDeliveries.id });
  await webhookQueue.add('deliver', { deliveryId: row!.id }, { attempts: 1 });
}
