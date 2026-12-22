import { z } from 'zod';
import type { AttachmentKind, ChannelType } from '@omni/shared';
import { graphBase, header, httpBuffer, httpJson, safeEqual, verifyMetaSignature } from '../http.ts';
import { ChannelError, type ChannelRuntime, type HttpChannelAdapter, type InboundDraft, type ParsedWebhook } from '../types.ts';

/**
 * Facebook Messenger (Halaman) & Instagram DM (akun profesional) lewat Meta Graph API.
 * Keduanya memakai format webhook "messaging" yang sama, sehingga berbagi satu implementasi.
 */
const base = {
  pageAccessToken: z.string().min(20, 'Page access token tidak valid'),
  appSecret: z.string().min(8, 'App secret wajib untuk verifikasi webhook'),
  verifyToken: z.string().min(16),
  graphVersion: z.string().regex(/^v\d+\.\d+$/).default('v25.0'),
};
export const messengerConfig = z.object({ pageId: z.string().regex(/^\d+$/, 'Page ID berupa angka'), ...base });
export const instagramConfig = z.object({ igAccountId: z.string().regex(/^\d+$/, 'Instagram account ID berupa angka'), ...base });
type MessengerConfig = z.infer<typeof messengerConfig>;
type InstagramConfig = z.infer<typeof instagramConfig>;
type AnyCfg = MessengerConfig | InstagramConfig;

const ATTACH_KIND: Record<string, AttachmentKind> = { image: 'image', video: 'video', audio: 'audio', file: 'document' };
const profileCache = new Map<string, { name?: string; at: number }>();

function makeAdapter<Cfg extends AnyCfg>(opts: {
  type: ChannelType;
  label: string;
  schema: z.ZodType<Cfg>;
  webhookObject: string;
  senderId: (c: Cfg) => string;
  profileFields: string;
  profileName: (p: any) => string | undefined;
  identityFields: string;
  identityOf: (p: any) => string | undefined;
  supportsUpload: boolean;
}): HttpChannelAdapter<Cfg> {
  const url = (c: Cfg, path: string) => `${graphBase()}/${c.graphVersion}/${path}`;
  const tokenQ = (c: Cfg) => `access_token=${encodeURIComponent(c.pageAccessToken)}`;

  async function profileName(id: string, rt: ChannelRuntime<Cfg>) {
    const hit = profileCache.get(id);
    if (hit && Date.now() - hit.at < 3600_000) return hit.name;
    try {
      const p = await httpJson(url(rt.config, `${id}?fields=${opts.profileFields}&${tokenQ(rt.config)}`), { timeoutMs: 8000 });
      const name = opts.profileName(p);
      profileCache.set(id, { name, at: Date.now() });
      return name;
    } catch {
      profileCache.set(id, { at: Date.now() });
      return undefined;
    }
  }

  async function sendPayload(rt: ChannelRuntime<Cfg>, to: string, message: Record<string, unknown>) {
    const res = await httpJson<{ message_id?: string }>(url(rt.config, `${opts.senderId(rt.config)}/messages?${tokenQ(rt.config)}`), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: { id: to }, messaging_type: 'RESPONSE', message }),
    });
    if (!res.message_id) throw new ChannelError('Meta tidak mengembalikan ID pesan', false);
    return res.message_id;
  }

  return {
    type: opts.type,
    label: opts.label,
    configSchema: opts.schema,
    secretFields: ['pageAccessToken', 'appSecret'],
    generatedFields: ['verifyToken'],
    usesWebhook: () => true,

    verifyHandshake(req, cfg) {
      return req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'], cfg.verifyToken)
        ? (req.query['hub.challenge'] ?? '')
        : null;
    },
    verifySignature(req, cfg) {
      return verifyMetaSignature(req.rawBody, header(req.headers, 'x-hub-signature-256'), cfg.appSecret);
    },

    async parseWebhook(payload, rt): Promise<ParsedWebhook> {
      const out: ParsedWebhook = { inbound: [], statuses: [] };
      const body = payload as { object?: string; entry?: any[] };
      if (body.object !== opts.webhookObject) return out;
      for (const entry of body.entry ?? []) {
        // Instagram: komentar pada postingan/reel → percakapan baru (dibalas lewat DM pribadi, sekali per komentar, ≤7 hari)
        for (const ch of opts.type === 'instagram' ? (entry.changes ?? []) : []) {
          if (ch.field !== 'comments' || !ch.value?.id || !ch.value?.from?.id) continue;
          const v = ch.value;
          if (v.from.id === opts.senderId(rt.config) || v.parent_id) continue; // komentar sendiri & balasan berantai diabaikan
          out.inbound.push({
            externalId: `cmt:${v.id}`,
            identifier: String(v.from.id),
            replyAddress: String(v.from.id),
            displayName: v.from.username ? String(v.from.username) : undefined,
            fromMe: false,
            text: `💬 Komentar: ${String(v.text ?? '').slice(0, 900)}`,
            timestamp: (Number(entry.time) || Math.floor(Date.now() / 1000)) * 1000,
            conversationMeta: { igComment: { id: String(v.id), mediaId: v.media?.id ? String(v.media.id) : undefined, at: new Date().toISOString(), replied: false } },
          });
        }
        for (const ev of entry.messaging ?? []) {
          const sender = ev.sender?.id;
          if (!sender || sender === opts.senderId(rt.config)) continue;
          if (ev.delivery?.mids) {
            for (const mid of ev.delivery.mids) out.statuses.push({ externalId: mid, status: 'delivered' });
            continue;
          }
          const m = ev.message;
          if (m?.is_echo) continue; // gema pesan halaman sendiri — pesan dari CRM sudah tercatat
          let draft: InboundDraft | undefined;
          if (m && !m.is_deleted) {
            draft = {
              externalId: m.mid,
              identifier: sender,
              replyAddress: sender,
              fromMe: false,
              text: m.text,
              interactiveReplyId: m.quick_reply?.payload,
              quotedExternalId: m.reply_to?.mid,
              timestamp: ev.timestamp ?? Date.now(),
            };
            for (const a of m.attachments ?? []) {
              const kind = ATTACH_KIND[a.type];
              if (kind && a.payload?.url) (draft.media ??= []).push({ kind, ref: a.payload.url });
              else if (a.type === 'location' && a.payload?.coordinates) {
                draft.text = `📍 https://maps.google.com/?q=${a.payload.coordinates.lat},${a.payload.coordinates.long}`;
              } else if (a.payload?.url) draft.text = `${draft.text ? draft.text + '\n' : ''}🔗 ${a.payload.url}`;
            }
            if (!draft.text && !draft.media) draft.text = '[Jenis pesan belum didukung]';
          } else if (ev.postback) {
            draft = {
              externalId: ev.postback.mid ?? `pb:${sender}:${ev.timestamp}`,
              identifier: sender,
              replyAddress: sender,
              fromMe: false,
              text: ev.postback.title,
              interactiveReplyId: ev.postback.payload,
              timestamp: ev.timestamp ?? Date.now(),
            };
          }
          if (!draft) continue;
          draft.displayName = await profileName(sender, rt);
          out.inbound.push(draft);
        }
      }
      return out;
    },

    async downloadMedia(ref) {
      const file = await httpBuffer(ref.ref);
      return { data: file.data, mime: file.mime, name: ref.name };
    },

    async send(job, rt) {
      let last: string | undefined;
      if (job.igCommentId && opts.type === 'instagram') {
        // Private reply: satu pesan teks ke pengomentar; membuka jendela DM 24 jam untuk balasan berikutnya
        const res = await httpJson<{ message_id?: string }>(url(rt.config, `${opts.senderId(rt.config)}/messages?${tokenQ(rt.config)}`), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ recipient: { comment_id: job.igCommentId }, message: { text: (job.text ?? '').slice(0, 1000) || 'Halo! Terima kasih sudah berkomentar 🙏' } }),
        });
        if (!res.message_id) throw new ChannelError('Meta tidak mengembalikan ID pesan', false);
        return { externalId: res.message_id };
      }
      if (job.interactive) {
        const text = job.interactive.body.slice(0, 2000);
        if (opts.type === 'messenger') {
          return {
            externalId: await sendPayload(rt, job.to, {
              text,
              quick_replies: job.interactive.options.slice(0, 13).map((o) => ({ content_type: 'text', title: o.title.slice(0, 20), payload: o.id })),
            }),
          };
        }
        // Instagram: kirim sebagai teks bernomor (ADR-0016)
        const numbered = `${text}\n\n${job.interactive.options.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}`;
        return { externalId: await sendPayload(rt, job.to, { text: numbered.slice(0, 1000) }) };
      }
      for (const a of job.attachments ?? []) {
        const type = a.kind === 'document' ? 'file' : a.kind === 'sticker' ? 'image' : a.kind;
        if (!opts.supportsUpload) {
          if (type === 'file') throw new ChannelError('Instagram tidak mendukung lampiran dokumen', false);
          const publicUrl = rt.publicFileUrl?.(a.key);
          if (!publicUrl) throw new ChannelError('Lampiran ke Instagram butuh PUBLIC_BASE_URL agar Meta dapat mengambil file', false);
          last = await sendPayload(rt, job.to, { attachment: { type, payload: { url: publicUrl } } });
          continue;
        }
        const form = new FormData();
        form.append('recipient', JSON.stringify({ id: job.to }));
        form.append('messaging_type', 'RESPONSE');
        form.append('message', JSON.stringify({ attachment: { type, payload: { is_reusable: false } } }));
        form.append('filedata', new Blob([new Uint8Array(await rt.storage.get(a.key))], { type: a.mime }), a.name ?? 'file');
        const res = await httpJson<{ message_id?: string }>(url(rt.config, `${opts.senderId(rt.config)}/messages?${tokenQ(rt.config)}`), {
          method: 'POST',
          body: form,
          timeoutMs: 120_000,
        });
        last = res.message_id;
      }
      if (job.text) {
        const limit = opts.type === 'instagram' ? 1000 : 2000;
        for (let i = 0; i < job.text.length; i += limit) {
          last = await sendPayload(rt, job.to, { text: job.text.slice(i, i + limit), ...(i === 0 && job.quoted && opts.type === 'messenger' ? { reply_to: { mid: job.quoted.externalId } } : {}) });
        }
      }
      if (!last) throw new ChannelError('Pesan kosong', false);
      return { externalId: last };
    },

    async sendTyping(to, rt) {
      if (opts.type !== 'messenger') return;
      await httpJson(url(rt.config, `${opts.senderId(rt.config)}/messages?${tokenQ(rt.config)}`), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ recipient: { id: to }, sender_action: 'typing_on' }),
      });
    },

    async testConnection(rt) {
      const p = await httpJson(url(rt.config, `${opts.senderId(rt.config)}?fields=${opts.identityFields}&${tokenQ(rt.config)}`));
      return { ok: true, identity: opts.identityOf(p) };
    },
  };
}

export const messengerAdapter = makeAdapter<MessengerConfig>({
  type: 'messenger',
  label: 'Facebook Messenger',
  schema: messengerConfig,
  webhookObject: 'page',
  senderId: (c) => c.pageId,
  profileFields: 'first_name,last_name',
  profileName: (p) => [p.first_name, p.last_name].filter(Boolean).join(' ') || undefined,
  identityFields: 'name',
  identityOf: (p) => p.name,
  supportsUpload: true,
});

export const instagramAdapter = makeAdapter<InstagramConfig>({
  type: 'instagram',
  label: 'Instagram DM',
  schema: instagramConfig,
  webhookObject: 'instagram',
  senderId: (c) => c.igAccountId,
  profileFields: 'name,username',
  profileName: (p) => p.name || (p.username ? `@${p.username}` : undefined),
  identityFields: 'username,name',
  identityOf: (p) => (p.username ? `@${p.username}` : p.name),
  supportsUpload: false,
});
