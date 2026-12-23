/** Status pesan yang dikirim lewat /api/v1 (ADR-0050): bentuk tanpa isi chat, dipakai rekonsiliasi dan webhook `message_status.*`. */
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { messages } from '@omni/db';
import type { Attachment } from '@omni/shared';
import { db } from '../context.ts';
import { webBaseUrl } from './booking-token.ts';

type Row = typeof messages.$inferSelect;
export const conversationUrl = (id: string) => `${webBaseUrl()}/inbox/${id}`;

/** Kode tetap dari teks galat channel. Teks aslinya tidak ikut karena bisa memuat nomor pelanggan. */
export function errorCode(m: Pick<Row, 'deliveryStatus' | 'error' | 'approvalStatus'>): string | null {
  if (m.deliveryStatus !== 'failed') return null;
  if (m.approvalStatus === 'rejected') return 'approval_rejected';
  const e = m.error ?? '';
  const meta = /\(#(\d{1,7})\)/.exec(e);
  if (meta) return `channel_${meta[1]}`;
  if (/tidak terdaftar/i.test(e)) return 'recipient_not_found';
  if (/24 jam|re-engagement/i.test(e)) return 'reply_window_closed';
  if (/STOP/.test(e)) return 'hard_dnc';
  return 'send_failed';
}
export const statusOut = (m: Row) => ({
  message_id: m.id, idempotency_key: m.idempotencyKey, inbox_id: m.channelId, conversation_id: m.conversationId, conversation_url: conversationUrl(m.conversationId), status: m.deliveryStatus, awaiting_approval: m.approvalStatus === 'pending', error_code: errorCode(m),
  sent_at: m.sentAt, delivered_at: m.deliveredAt, read_at: m.readAt, failed_at: m.failedAt, replied_at: m.repliedAt, created_at: m.createdAt, updated_at: m.statusUpdatedAt ?? m.createdAt,
});

const KIND: Record<Attachment['kind'], string> = { image: 'gambar', video: 'video', audio: 'pesan suara/audio', document: 'dokumen', sticker: 'stiker' } as Record<Attachment['kind'], string>;
/** Penanda jenis balasan, bukan ringkasan isi: chat pelanggan tetap hanya ada di Omni CRM. */
export async function replySummary(replyId: string | null): Promise<string | null> {
  if (!replyId) return null;
  const [r] = await db.select({ attachments: messages.attachments, meta: messages.meta }).from(messages).where(eq(messages.id, replyId));
  const meta = (r?.meta ?? {}) as Record<string, unknown>;
  const what = meta.interactiveReplyId ? 'pilihan tombol' : meta.waOrder ? 'keranjang pesanan' : r?.attachments[0] ? (KIND[r.attachments[0].kind] ?? 'lampiran') : 'teks';
  return `Pelanggan membalas dengan ${what}.`;
}

/** Balasan pertama pelanggan: pesan API yang dikutip, atau pesan API terakhir di percakapan (maks. 7 hari). */
export async function markReplied(conversationId: string, reply: { id: string; at: Date; quotedId: string | null }) {
  const base = and(eq(messages.conversationId, conversationId), isNotNull(messages.apiClientId), inArray(messages.deliveryStatus, ['sent', 'delivered', 'read']));
  const [quoted] = reply.quotedId ? await db.select({ id: messages.id, replied: messages.repliedAt }).from(messages).where(and(base, eq(messages.id, reply.quotedId))) : [];
  const [target] = quoted ? [quoted] : await db.select({ id: messages.id, replied: messages.repliedAt }).from(messages).where(and(base, gte(messages.createdAt, sql`now() - interval '7 days'`))).orderBy(desc(messages.createdAt)).limit(1);
  if (target && !target.replied) await db.update(messages).set({ repliedAt: reply.at, repliedByMessageId: reply.id }).where(and(eq(messages.id, target.id), isNull(messages.repliedAt)));
}
