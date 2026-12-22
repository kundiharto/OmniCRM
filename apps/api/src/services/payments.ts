/** Pembayaran QRIS pesanan (Fase 31, ADR-0039): buat QR, kirim ke chat, verifikasi ke penyedia, tandai lunas. */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { type Attachment } from '@omni/shared';
import { conversations, orders, payments } from '@omni/db';
import { HttpError, db, log, storage } from '../context.ts';
import { markOrderPaid } from '../routes/crm-plus.ts';
import { sendConversion } from './ad-conversions.ts';
import { generateQris, paymentStatus, qrislyCfg } from './qrisly.ts';
import { sendMessage, type SendActor } from './outbound.ts';

export const rupiahText = (n: number) => `Rp${n.toLocaleString('id-ID')}`;

/** Buat (atau pakai ulang yang masih berlaku) QRIS untuk pesanan. Pesanan draft otomatis menjadi "confirmed". */
export async function createOrderPayment(workspaceId: string, orderId: string) {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.workspaceId, workspaceId)));
  if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan');
  if (['paid', 'shipped', 'completed'].includes(o.status)) throw new HttpError(400, 'Pesanan sudah dibayar');
  if (o.status === 'cancelled') throw new HttpError(400, 'Pesanan dibatalkan');
  const [live] = await db.select().from(payments).where(and(eq(payments.orderId, o.id), eq(payments.status, 'unpaid'), gt(payments.expiresAt, new Date()))).orderBy(desc(payments.createdAt)).limit(1);
  if (live && live.originalAmount === o.total) return { payment: live, reused: true };
  const cfg = await qrislyCfg(workspaceId);
  const g = await generateQris(cfg, o.total);
  if (o.status === 'draft') await db.update(orders).set({ status: 'confirmed', updatedAt: new Date() }).where(eq(orders.id, o.id));
  if (live) await db.update(payments).set({ status: 'cancelled' }).where(eq(payments.id, live.id));
  const [p] = await db.insert(payments).values({ workspaceId, orderId: o.id, conversationId: o.conversationId, externalId: g.historyId, amount: g.finalAmount, originalAmount: g.originalAmount, qrisString: g.qrisString, expiresAt: g.expiresAt }).returning();
  return { payment: p!, reused: false };
}

export async function qrPngAttachment(qrisString: string, name: string): Promise<Attachment> {
  const png = await QRCode.toBuffer(qrisString, { type: 'png', errorCorrectionLevel: 'M', margin: 2, width: 480 });
  const { key, size } = await storage.put(png, { filename: `${name}.png`, mime: 'image/png' });
  return { kind: 'image', key, mime: 'image/png', name: `${name}.png`, size };
}

/** Kirim gambar QR + instruksi ke percakapan pesanan. Ini pesan ke PELANGGAN — hanya dipanggil atas aksi staf/AI yang diizinkan. */
export async function sendPaymentToCustomer(paymentId: string, actor: SendActor) {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p || p.status !== 'unpaid') throw new HttpError(400, 'Pembayaran tidak aktif');
  if (!p.conversationId) throw new HttpError(400, 'Pesanan tidak terhubung ke percakapan');
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, p.conversationId));
  const [o] = await db.select().from(orders).where(eq(orders.id, p.orderId));
  if (!conv || !o) throw new HttpError(404, 'Percakapan tidak ditemukan');
  const until = p.expiresAt ? p.expiresAt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : null;
  const att = await qrPngAttachment(p.qrisString ?? '', `qris-${o.number}`);
  await sendMessage(actor, conv, {
    body: `Pesanan ${o.number}\nTotal bayar: ${rupiahText(p.amount)}${p.amount !== p.originalAmount ? ` (sudah termasuk kode unik ${rupiahText(p.amount - p.originalAmount)})` : ''}\nScan QRIS di atas dengan m-banking/e-wallet.${until ? ` Berlaku sampai ${until} WIB.` : ''}\nPastikan nominal PERSIS sama. Pesanan otomatis kami proses setelah pembayaran terdeteksi.`,
    attachments: [att],
  });
  await db.update(payments).set({ sentAt: new Date() }).where(eq(payments.id, p.id));
}

/** Verifikasi ke penyedia (sumber kebenaran) lalu terapkan. Aman dipanggil berulang. */
export async function refreshPayment(paymentId: string): Promise<typeof payments.$inferSelect | undefined> {
  const [p] = await db.select().from(payments).where(eq(payments.id, paymentId));
  if (!p || p.status !== 'unpaid') return p;
  const cfg = await qrislyCfg(p.workspaceId);
  const s = await paymentStatus(cfg, p.externalId);
  await db.update(payments).set({ lastCheckedAt: new Date() }).where(eq(payments.id, p.id));
  if (s.status === 'unpaid') return p;
  const [row] = await db.update(payments).set({ status: s.status, paidAt: s.status === 'paid' ? (s.paidAt ?? new Date()) : null }).where(and(eq(payments.id, p.id), eq(payments.status, 'unpaid'))).returning();
  if (row && s.status === 'paid') await settlePaid(row);
  return row ?? p;
}

async function settlePaid(p: typeof payments.$inferSelect) {
  const { changed, order } = await markOrderPaid(p.orderId);
  if (changed && order) void sendConversion(p.workspaceId, 'purchase', { contactId: order.contactId, orderId: order.id, value: order.total }).catch(() => undefined);
}

/** Pemeriksaan berkala pembayaran yang masih menunggu (webhook tetap jalur utama). */
export async function pollPendingPayments() {
  const rows = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.status, 'unpaid'), gt(payments.createdAt, new Date(Date.now() - 6 * 3600_000)), sql`(${payments.lastCheckedAt} is null or ${payments.lastCheckedAt} < now() - interval '30 seconds')`)).limit(50);
  for (const r of rows) await refreshPayment(r.id).catch((err) => log.warn({ err: (err as Error).message }, 'cek pembayaran gagal'));
  // yang lewat masa berlaku tanpa kabar dari penyedia → kedaluwarsa
  await db.update(payments).set({ status: 'expired' }).where(and(eq(payments.status, 'unpaid'), sql`${payments.expiresAt} < now() - interval '10 minutes'`));
}
