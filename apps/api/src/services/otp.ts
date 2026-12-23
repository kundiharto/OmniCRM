/**
 * Kode verifikasi (OTP) yang diminta pelanggan sendiri: satu-satunya pesan otomatis yang tetap terkirim
 * setelah pelanggan membalas STOP (ADR-0050). Deterministik, tanpa AI.
 *
 * Pengecualiannya tidak bisa dipinjam pesan lain: pemanggil hanya memberi kode, sedangkan kalimatnya berasal dari template
 * kategori AUTHENTICATION yang disetujui Meta. `sendMessage` memeriksa ulang syarat itu, jadi label "OTP" saja tidak cukup.
 */
import { and, eq, type SQL } from 'drizzle-orm';
import { messageTemplates, type conversations } from '@omni/db';
import { HttpError, db, redis, settings } from '../context.ts';
import { audit } from './audit.ts';
import type { getChannel } from './ingest.ts';
import { optOutState } from './opt-out.ts';
import { sendMessage } from './outbound.ts';

type Conv = typeof conversations.$inferSelect;
export const OTP_STORED_BODY = '🔐 Kode OTP dikirim (isi tidak disimpan)';

export async function sendOtp(o: {
  channel: NonNullable<Awaited<ReturnType<typeof getChannel>>>;
  /** Dipanggil setelah semua syarat lulus, agar OTP yang ditolak tidak membuat kontak */
  conversation: () => Promise<Conv>;
  /** Angka saja (628…) */
  phone: string;
  code: string;
  template: { id?: string; name?: string; language?: string };
  by: { workspaceId: string; id: string; name?: string | null; role?: string | null };
  key: { id: string; name: string };
  /** true = pelaku berhak atas inbox ini, jadi pengecualian STOP boleh berlaku */
  exempt: boolean;
  meta?: Record<string, unknown>;
  api?: { clientId: string; idempotencyKey: string | null };
}) {
  const ws = o.by.workspaceId;
  if (o.channel.type !== 'wa_cloud') throw new HttpError(400, 'OTP hanya lewat WhatsApp Cloud API resmi (ADR-0017). WhatsApp scan-QR tidak dipakai untuk OTP karena berisiko diblokir.');
  if (!o.template.id && !o.template.name) throw new HttpError(400, 'template.id atau template.name wajib');
  const conds: SQL[] = [eq(messageTemplates.channelId, o.channel.id), o.template.id ? eq(messageTemplates.id, o.template.id) : eq(messageTemplates.name, o.template.name!)];
  if (o.template.language) conds.push(eq(messageTemplates.language, o.template.language));
  const [tpl] = await db.select().from(messageTemplates).where(and(...conds)).limit(1);
  if (!tpl) throw new HttpError(404, 'Template tidak ditemukan');
  if (tpl.category !== 'AUTHENTICATION') throw new HttpError(400, 'OTP wajib memakai template kategori AUTHENTICATION');

  const rk = `api:otp:${o.channel.id}:${o.phone}:${Math.floor(Date.now() / 3600_000)}`;
  const n = await redis.incr(rk);
  if (n === 1) await redis.expire(rk, 3700);
  const max = await settings.get(ws, 'api.otpPerRecipientPerHour');
  if (n > max) throw new HttpError(429, `Maksimal ${max} OTP per jam untuk nomor ini`);

  const conv = await o.conversation();
  const stopped = (await optOutState(ws, { contactId: conv.contactId, identityId: conv.identityId, phone: o.phone })).transactional;
  const hasButton = JSON.stringify(tpl.components).includes('"BUTTON');
  const msg = await sendMessage({ type: 'system', user: { id: o.by.id } as never }, conv, { template: { id: tpl.id, params: [o.code], buttonParams: hasButton ? [o.code] : [] }, storedBody: OTP_STORED_BODY }, { meta: { via: 'api', otp: true, ...o.meta }, otp: o.exempt, api: o.api });
  // Tanpa kode dan tanpa nomor: cukup untuk menelusuri siapa memakai pengecualian ini
  await audit(o.by, 'message.otp_sent', 'message', msg.id, null, { api_key_id: o.key.id, api_key: o.key.name, channel_id: o.channel.id, template: tpl.name, stop_exempted: stopped });
  return msg;
}
