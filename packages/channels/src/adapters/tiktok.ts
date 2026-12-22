import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { header, httpBuffer, httpJson, safeEqual } from '../http.ts';
import { ChannelError, type ChannelRuntime, type HttpChannelAdapter, type InboundDraft, type ParsedWebhook } from '../types.ts';

/**
 * TikTok Business Messaging (Fase 31, ADR-0039) — DM akun bisnis ↔ pengguna.
 * Bentuk API mengikuti dokumentasi publik TikTok for Business yang kami pelajari lewat implementasi referensi sumber terbuka
 * (endpoint `business/message/send|media/upload|media/download`, webhook `Tiktok-Signature: t=…,s=…` = HMAC-SHA256(secret, "t.body")).
 * PENTING: API ini butuh persetujuan akses dari TikTok dan tidak tersedia untuk akun EEA/Swiss/UK; belum diuji dengan akun nyata —
 * kami hanya menguji penguraian webhook, tanda tangan, dan bentuk permintaan dengan server tiruan.
 */
export const tiktokConfig = z.object({
  businessId: z.string().min(5, 'Business ID (open_id) wajib'),
  accessToken: z.string().min(20, 'Access token tidak valid'),
  appSecret: z.string().min(8, 'App secret (client secret) wajib untuk verifikasi webhook'),
  apiVersion: z.string().regex(/^v\d+\.\d+$/).default('v1.3'),
});
type Cfg = z.infer<typeof tiktokConfig>;

export const tiktokBase = () => process.env.TIKTOK_API_BASE_URL ?? 'https://business-api.tiktok.com';
const api = (c: Cfg, path: string) => `${tiktokBase()}/open_api/${c.apiVersion}/${path}`;
const SIG_TOLERANCE_SEC = 60;

async function call<T = any>(c: Cfg, path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await httpJson<{ code?: number; message?: string; data?: T }>(api(c, path), { ...init, headers: { 'Access-Token': c.accessToken, ...(init.headers as Record<string, string> | undefined) } });
  if (res.code !== undefined && res.code !== 0) {
    // 40001/40002: token tidak sah/kedaluwarsa → bukan percobaan ulang
    throw new ChannelError(`TikTok: ${res.code} ${res.message ?? ''}`.trim().slice(0, 300), false, res.code);
  }
  return res.data as T;
}

/** Murni: periksa Tiktok-Signature terhadap body mentah. */
export function verifyTiktokSignature(rawBody: Buffer | undefined, sigHeader: string | undefined, secret: string, nowSec = Math.floor(Date.now() / 1000)) {
  if (!rawBody || !sigHeader) return false;
  const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.s || Math.abs(nowSec - t) > SIG_TOLERANCE_SEC) return false;
  return safeEqual(createHmac('sha256', secret).update(`${t}.${rawBody.toString('utf8')}`).digest('hex'), parts.s);
}

export const tiktokAdapter: HttpChannelAdapter<Cfg> = {
  type: 'tiktok',
  label: 'TikTok DM',
  configSchema: tiktokConfig,
  secretFields: ['accessToken', 'appSecret'],
  usesWebhook: () => true,

  verifySignature(req, cfg) {
    return verifyTiktokSignature(req.rawBody, header(req.headers, 'tiktok-signature'), cfg.appSecret);
  },

  parseWebhook(payload, rt): ParsedWebhook {
    const out: ParsedWebhook = { inbound: [], statuses: [] };
    const ev = payload as { event?: string; user_openid?: string; content?: string | Record<string, any> };
    // Hanya pesan MASUK dari pengguna; gema pesan keluar (im_send_msg) & tanda baca diabaikan — pesan CRM sudah tercatat
    if (ev.event !== 'im_receive_msg') return out;
    if (ev.user_openid && ev.user_openid !== rt.config.businessId) return out;
    let c: Record<string, any>;
    try {
      c = typeof ev.content === 'string' ? JSON.parse(ev.content) : (ev.content ?? {});
    } catch {
      return out;
    }
    const customer = c.from_user?.id as string | undefined;
    const convId = c.conversation_id as string | undefined;
    if (!customer || !convId || !c.message_id || customer === rt.config.businessId) return out;
    const draft: InboundDraft = { externalId: String(c.message_id), identifier: String(customer), replyAddress: String(convId), displayName: c.from ? String(c.from) : undefined, fromMe: false, timestamp: Number(c.timestamp) || Date.now(), quotedExternalId: c.referenced_message_info?.referenced_message_id };
    if (c.type === 'text') draft.text = c.text?.body;
    else if (c.type === 'image' && c.image?.media_id) draft.media = [{ kind: 'image', ref: `${convId}|${c.message_id}|${c.image.media_id}` }];
    else if (c.type === 'share_post') draft.text = `🔗 ${c.share_post?.embed_url ?? 'Postingan dibagikan'}`;
    else if (c.type === 'sticker') draft.text = '[Stiker]';
    else draft.text = '[Jenis pesan belum didukung]';
    if (!draft.text && !draft.media) return out;
    out.inbound.push(draft);
    return out;
  },

  async downloadMedia(ref, rt) {
    const [conversation_id, message_id, media_id] = ref.ref.split('|');
    const d = await call<{ download_url?: string }>(rt.config, 'business/message/media/download/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ business_id: rt.config.businessId, conversation_id, message_id, media_id, media_type: 'IMAGE' }),
    });
    if (!d?.download_url) throw new ChannelError('TikTok tidak memberi URL unduhan media', false);
    const file = await httpBuffer(d.download_url);
    return { data: file.data, mime: file.mime.startsWith('image/') ? file.mime : 'image/jpeg', name: ref.name };
  },

  async send(job, rt) {
    const c = rt.config;
    const post = (body: Record<string, unknown>) =>
      call<{ message?: { message_id?: string } }>(c, 'business/message/send/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ business_id: c.businessId, recipient_type: 'CONVERSATION', recipient: job.to, ...body }),
      });
    let last: string | undefined;
    // TikTok tidak mengizinkan teks + gambar dalam satu pesan; gambar JPG/PNG ≤ 3 MB, satu per pesan
    for (const a of (job.attachments ?? []).slice(0, 4)) {
      if (a.kind !== 'image' || !/^image\/(jpeg|png)$/.test(a.mime)) throw new ChannelError('TikTok hanya menerima gambar JPG/PNG', false);
      const data = await rt.storage.get(a.key);
      if (data.length > 3 * 1024 * 1024) throw new ChannelError('Gambar TikTok maksimal 3 MB', false);
      const form = new FormData();
      form.append('business_id', c.businessId);
      form.append('media_type', 'IMAGE');
      form.append('file', new Blob([new Uint8Array(data)], { type: a.mime }), a.name ?? 'image');
      const up = await call<{ media_id?: string }>(c, 'business/message/media/upload/', { method: 'POST', body: form, timeoutMs: 60_000 });
      if (!up?.media_id) throw new ChannelError('Unggah media TikTok gagal', false);
      last = (await post({ message_type: 'IMAGE', image: { media_id: up.media_id } }))?.message?.message_id;
    }
    if (job.text) {
      const ref = job.quoted?.externalId ? { referenced_message_info: { referenced_message_id: job.quoted.externalId } } : {};
      last = (await post({ message_type: 'TEXT', text: { body: job.text.slice(0, 6000) }, ...ref }))?.message?.message_id;
    }
    if (!last) throw new ChannelError('Pesan kosong atau TikTok tidak mengembalikan ID', false);
    return { externalId: last };
  },

  async testConnection(rt: ChannelRuntime<Cfg>) {
    const c = rt.config;
    const d = await call<{ username?: string; display_name?: string }>(c, `business/get/?business_id=${encodeURIComponent(c.businessId)}&fields=${encodeURIComponent('["username","display_name"]')}`);
    return { ok: true, identity: d?.username ? `@${d.username}` : (d?.display_name ?? c.businessId) };
  },
};
