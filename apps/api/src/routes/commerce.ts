/** Ongkir (RajaOngkir) & pembayaran QRIS (Qrisly) — pengaturan integrasi, ongkir pesanan, QR bayar (Fase 31, ADR-0039). */
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { contacts, orders, payments, workspaceIntegrations } from '@omni/db';
import { assertCanBulkExport, sendCsv } from '../services/csv-export.ts';
import { loadAccessibleConversation, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { assertContactAccess } from '../services/scope.ts';
import { audit } from '../services/audit.ts';
import { loadIntegration, maskKey, removeIntegration, saveIntegration } from '../services/integrations-store.ts';
import { applyOrderShipping, orderWeight } from '../services/shipping.ts';
import { createOrderPayment, pollPendingPayments, refreshPayment, sendPaymentToCustomer } from '../services/payments.ts';
import { COURIERS, COURIER_CODES, calculateCost, rajaongkirCfg, searchDestination, type RajaOngkirCfg } from '../services/rajaongkir.ts';
import { qrislyCfg, uploadQris, type QrislyCfg } from '../services/qrisly.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const baseUrl = (req: { protocol: string; headers: { host?: string } }) => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.headers.host}`).replace(/\/$/, '');
const idOf = (req: { params: unknown }) => {
  const id = (req.params as { id: string }).id;
  if (!UUID.test(id)) throw new HttpError(404, 'Data tidak ditemukan');
  return id;
};
const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });

async function ownOrder(me: AuthUser, id: string) {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, id), eq(orders.workspaceId, me.workspaceId)));
  if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan');
  await assertContactAccess(me, o.contactId);
  return o;
}

export async function commerceRoutes(app: FastifyInstance) {
  app.get('/orders/export', async (req, reply) => {
    const me = requirePerm(req, 'orders.export');
    assertCanBulkExport(me);
    const rows = await db
      .select({ nomor: orders.number, status: orders.status, kontak: contacts.name, telepon: contacts.phone, subtotal: orders.subtotal, discount: orders.discount, shipping: orders.shipping, total: orders.total, sumber: orders.source, dibayar: orders.paidAt, selesai: orders.completedAt, dibuat: orders.createdAt })
      .from(orders)
      .leftJoin(contacts, eq(contacts.id, orders.contactId))
      .where(eq(orders.workspaceId, me.workspaceId))
      .orderBy(desc(orders.createdAt))
      .limit(50_000);
    return sendCsv(req, reply, me, 'pesanan', 'order', ['nomor', 'status', 'kontak', 'telepon', 'subtotal', 'diskon', 'ongkir', 'total', 'sumber', 'dibayar', 'selesai', 'dibuat'], rows);
  });

  /** Untuk UI pesanan: apakah ongkir/QRIS siap dipakai (tanpa membuka kredensial) */
  app.get('/commerce/capabilities', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const [ro, qr] = await Promise.all([loadIntegration<RajaOngkirCfg>(me.workspaceId, 'rajaongkir'), loadIntegration<QrislyCfg>(me.workspaceId, 'qrisly')]);
    return { shipping: !!(ro?.apiKey && ro.originId), qris: !!(qr?.apiKey && qr.qrisId) };
  });

  // ── Pengaturan integrasi ────────────────────────────────────────────────
  app.get('/integrations/commerce', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const [ro, qr] = await Promise.all([loadIntegration<RajaOngkirCfg>(me.workspaceId, 'rajaongkir'), loadIntegration<QrislyCfg>(me.workspaceId, 'qrisly')]);
    return {
      couriers: COURIERS,
      rajaongkir: { configured: !!ro?.apiKey, apiKey: maskKey(ro?.apiKey), originId: ro?.originId ?? null, originLabel: ro?.originLabel ?? '', couriers: ro?.couriers ?? ['jne', 'sicepat', 'jnt'], defaultWeightGram: ro?.defaultWeightGram ?? 500 },
      qrisly: { configured: !!qr?.apiKey, apiKey: maskKey(qr?.apiKey), env: qr?.env ?? 'sandbox', qrisReady: !!qr?.qrisId, merchantName: qr?.merchantName ?? '', uniqueAmount: qr?.uniqueAmount ?? true, webhookUrl: qr?._token ? `${baseUrl(req)}/hooks/qrisly/${qr._token}` : null },
    };
  });

  app.put('/integrations/rajaongkir', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const b = z.object({ apiKey: z.string().trim().max(200).optional(), originId: z.number().int().positive().optional(), originLabel: z.string().max(200).optional(), couriers: z.array(z.string()).max(13).optional(), defaultWeightGram: z.number().int().min(1).max(100_000).optional(), baseUrl: z.string().max(100).optional() }).parse(req.body);
    if (b.couriers?.some((c) => !COURIER_CODES.has(c))) throw new HttpError(400, 'Kode kurir tidak dikenal');
    await saveIntegration<Record<string, unknown>>(me.workspaceId, 'rajaongkir', b, ['apiKey'], me.id);
    await audit(actor(me), 'integration.save', 'integration', null, null, { provider: 'rajaongkir', keyChanged: !!b.apiKey }, req.ip);
    return { ok: true };
  });
  app.delete('/integrations/rajaongkir', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await removeIntegration(me.workspaceId, 'rajaongkir');
    return { ok: true };
  });
  /** Uji kunci: cari "jakarta" dan hitung ongkir contoh bila asal sudah dipilih */
  app.post('/integrations/rajaongkir/test', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const cfg = await rajaongkirCfg(me.workspaceId);
    const dest = await searchDestination(cfg.apiKey, 'jakarta', 1, cfg.baseUrl);
    let sample: unknown = null;
    if (cfg.originId && dest[0]) sample = (await calculateCost(cfg, { destinationId: dest[0].id, weightGram: 1000 }).catch((e) => ({ error: (e as Error).message })))?.valueOf();
    return { ok: dest.length > 0, destination: dest[0]?.label ?? null, sample };
  });

  app.put('/integrations/qrisly', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const b = z.object({ apiKey: z.string().trim().max(300).optional(), env: z.enum(['sandbox', 'production']).optional(), uniqueAmount: z.boolean().optional(), baseUrl: z.string().max(100).optional() }).parse(req.body);
    await saveIntegration<Record<string, unknown>>(me.workspaceId, 'qrisly', b, ['apiKey'], me.id, true);
    await audit(actor(me), 'integration.save', 'integration', null, null, { provider: 'qrisly', keyChanged: !!b.apiKey, env: b.env }, req.ip);
    return { ok: true };
  });
  app.delete('/integrations/qrisly', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await removeIntegration(me.workspaceId, 'qrisly');
    return { ok: true };
  });
  app.post('/integrations/qrisly/upload', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const file = await req.file({ limits: { fileSize: 5 * 1024 * 1024 } });
    if (!file) throw new HttpError(400, 'Berkas tidak ada');
    const data = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, 'Gambar QRIS maksimal 5 MB');
    if (!/^image\/(png|jpe?g)$/.test(file.mimetype) || !(data.subarray(0, 4).toString('hex') === '89504e47' || data.subarray(0, 2).toString('hex') === 'ffd8')) throw new HttpError(400, 'Unggah gambar QRIS PNG atau JPG');
    const nameField = (file.fields.name as { value?: string } | undefined)?.value;
    const cfg = await qrislyCfg(me.workspaceId);
    const r = await uploadQris(cfg, nameField?.trim() || 'QRIS Toko', data, file.filename, file.mimetype);
    await saveIntegration<Record<string, unknown>>(me.workspaceId, 'qrisly', { qrisId: r.qrisId, merchantName: r.merchantName, provider: r.provider }, [], me.id, true);
    await audit(actor(me), 'integration.qris_upload', 'integration', null, null, { merchant: r.merchantName }, req.ip);
    return { ok: true, merchantName: r.merchantName };
  });

  // ── Ongkir ──────────────────────────────────────────────────────────────
  app.get('/shipping/destinations', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const { q } = z.object({ q: z.string().trim().min(3).max(60) }).parse(req.query);
    return (async () => { const c = await rajaongkirCfg(me.workspaceId); return searchDestination(c.apiKey, q, 10, c.baseUrl); })();
  });
  /** Pilihan ongkir untuk pesanan ke tujuan tertentu (berat dihitung dari item) */
  app.get('/orders/:id/shipping-options', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const o = await ownOrder(me, idOf(req));
    const { destinationId } = z.object({ destinationId: z.coerce.number().int().positive() }).parse(req.query);
    const cfg = await rajaongkirCfg(me.workspaceId);
    const weightGram = await orderWeight(o.id, cfg.defaultWeightGram);
    return { weightGram, options: await calculateCost(cfg, { destinationId, weightGram }) };
  });
  app.post('/orders/:id/shipping', async (req) => {
    const me = requirePerm(req, 'orders.edit');
    const o = await ownOrder(me, idOf(req));
    const b = z.object({ destinationId: z.number().int().positive(), destinationLabel: z.string().max(200), courier: z.string(), service: z.string().max(40) }).parse(req.body);
    return applyOrderShipping(me.workspaceId, o.id, b);
  });

  // ── Pembayaran QRIS ─────────────────────────────────────────────────────
  app.get('/orders/:id/payments', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const o = await ownOrder(me, idOf(req));
    return db.select({ id: payments.id, status: payments.status, amount: payments.amount, originalAmount: payments.originalAmount, expiresAt: payments.expiresAt, paidAt: payments.paidAt, sentAt: payments.sentAt, createdAt: payments.createdAt }).from(payments).where(eq(payments.orderId, o.id)).orderBy(desc(payments.createdAt));
  });
  app.post('/orders/:id/payment', async (req) => {
    const me = requirePerm(req, 'orders.edit');
    const o = await ownOrder(me, idOf(req));
    const { payment, reused } = await createOrderPayment(me.workspaceId, o.id);
    return { id: payment.id, status: payment.status, amount: payment.amount, originalAmount: payment.originalAmount, expiresAt: payment.expiresAt, reused };
  });
  const ownPayment = async (me: AuthUser, id: string) => {
    const [p] = await db.select().from(payments).where(and(eq(payments.id, id), eq(payments.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Pembayaran tidak ditemukan');
    await ownOrder(me, p.orderId);
    return p;
  };
  app.get('/payments/:id/qr.png', async (req, reply) => {
    const me = requirePerm(req, 'orders.view');
    const p = await ownPayment(me, idOf(req));
    if (!p.qrisString) throw new HttpError(404, 'QR tidak tersedia');
    reply.header('content-type', 'image/png').header('cache-control', 'private, max-age=60');
    return QRCode.toBuffer(p.qrisString, { type: 'png', errorCorrectionLevel: 'M', margin: 2, width: 360 });
  });
  app.post('/payments/:id/send', async (req) => {
    const me = requirePerm(req, 'orders.edit');
    const p = await ownPayment(me, idOf(req));
    if (p.conversationId) await loadAccessibleConversation(me, p.conversationId);
    await sendPaymentToCustomer(p.id, { type: 'user', user: me });
    return { ok: true };
  });
  app.post('/payments/:id/refresh', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const p = await ownPayment(me, idOf(req));
    const r = await refreshPayment(p.id);
    return { status: r?.status ?? p.status };
  });
}

/** Webhook Qrisly (publik; token acak di URL). Isi webhook TIDAK dipercaya — status diverifikasi ulang ke API Qrisly. */
export async function commerceHookRoutes(app: FastifyInstance) {
  app.post('/hooks/qrisly/:token', { logLevel: 'warn' }, async (req) => {
    const token = (req.params as { token: string }).token;
    const [w] = /^[A-Za-z0-9_-]{16,40}$/.test(token) ? await db.select({ workspaceId: workspaceIntegrations.workspaceId }).from(workspaceIntegrations).where(eq(workspaceIntegrations.webhookToken, token)) : [];
    if (!w) throw new HttpError(404, 'Tidak ditemukan');
    const d = ((req.body as { data?: Record<string, unknown> } | undefined)?.data ?? (req.body as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
    const ext = String(d.qris_history_id ?? d.history_id ?? '');
    if (ext) {
      const [p] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.workspaceId, w.workspaceId), eq(payments.externalId, ext)));
      if (p) await refreshPayment(p.id).catch(() => undefined);
    }
    return { success: true, message: 'Webhook received and processed' };
  });
}
export { pollPendingPayments };
