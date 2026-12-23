import { z } from 'zod';
import type { Attachment, AttachmentKind, DeliveryStatus, OutboundJob } from '@omni/shared';
import { graphBase, header, httpBuffer, httpJson, safeEqual, verifyMetaSignature } from '../http.ts';
import {
  ChannelError,
  type ChannelRuntime,
  type HttpChannelAdapter,
  type InboundDraft,
  type ParsedWebhook,
  type StatusUpdate,
  type TemplateInfo,
} from '../types.ts';

/** WhatsApp Business Platform — Cloud API (engine resmi Meta). */
export const waCloudConfig = z.object({
  phoneNumberId: z.string().regex(/^\d+$/, 'Phone Number ID berupa angka'),
  wabaId: z.string().regex(/^\d+$/, 'WABA ID berupa angka'),
  accessToken: z.string().min(20, 'Access token tidak valid'),
  appSecret: z.string().min(8, 'App secret wajib untuk verifikasi webhook'),
  verifyToken: z.string().min(16),
  graphVersion: z.string().regex(/^v\d+\.\d+$/).default('v25.0'),
});
export type WaCloudConfig = z.infer<typeof waCloudConfig>;

type Rt = ChannelRuntime<WaCloudConfig>;

const url = (c: WaCloudConfig, path: string) => `${graphBase()}/${c.graphVersion}/${path}`;
const auth = (c: WaCloudConfig) => ({ Authorization: `Bearer ${c.accessToken}` });

const STATUS: Record<string, DeliveryStatus> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' };
const MEDIA_TYPES: AttachmentKind[] = ['image', 'video', 'audio', 'document', 'sticker'];

async function uploadMedia(a: Attachment, rt: Rt): Promise<string> {
  const data = await rt.storage.get(a.key);
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', a.mime);
  form.append('file', new Blob([new Uint8Array(data)], { type: a.mime }), a.name ?? 'file');
  const res = await httpJson<{ id: string }>(url(rt.config, `${rt.config.phoneNumberId}/media`), {
    method: 'POST',
    headers: auth(rt.config),
    body: form,
    timeoutMs: 60_000,
  });
  return res.id;
}

async function post(rt: Rt, payload: Record<string, unknown>) {
  const res = await httpJson<{ messages?: { id: string }[] }>(url(rt.config, `${rt.config.phoneNumberId}/messages`), {
    method: 'POST',
    headers: { ...auth(rt.config), 'content-type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
  });
  const id = res.messages?.[0]?.id;
  if (!id) throw new ChannelError('Cloud API tidak mengembalikan ID pesan', false);
  return id;
}

function interactivePayload(job: OutboundJob) {
  const p = job.interactive!;
  if (p.type === 'buttons' && p.options.length <= 3) {
    return {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: p.body.slice(0, 1024) },
        action: { buttons: p.options.map((o) => ({ type: 'reply', reply: { id: o.id.slice(0, 256), title: o.title.slice(0, 20) } })) },
      },
    };
  }
  return {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: p.body.slice(0, 4096) },
      action: {
        button: (p.buttonLabel ?? 'Pilih').slice(0, 20),
        sections: [
          {
            title: 'Pilihan',
            rows: p.options.slice(0, 10).map((o) => ({
              id: o.id.slice(0, 200),
              title: o.title.slice(0, 24),
              ...(o.description ? { description: o.description.slice(0, 72) } : {}),
            })),
          },
        ],
      },
    },
  };
}

export const waCloudAdapter: HttpChannelAdapter<WaCloudConfig> = {
  type: 'wa_cloud',
  label: 'WhatsApp Cloud API',
  configSchema: waCloudConfig,
  secretFields: ['accessToken', 'appSecret'],
  generatedFields: ['verifyToken'],
  usesWebhook: () => true,

  verifyHandshake(req, cfg) {
    if (req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'], cfg.verifyToken)) {
      return req.query['hub.challenge'] ?? '';
    }
    return null;
  },

  verifySignature(req, cfg) {
    return verifyMetaSignature(req.rawBody, header(req.headers, 'x-hub-signature-256'), cfg.appSecret);
  },

  parseWebhook(payload, rt): ParsedWebhook {
    const out: ParsedWebhook = { inbound: [], statuses: [] };
    const body = payload as { object?: string; entry?: any[] };
    if (body.object !== 'whatsapp_business_account') return out;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== 'messages') continue;
        const v = change.value ?? {};
        if (v.metadata?.phone_number_id && v.metadata.phone_number_id !== rt.config.phoneNumberId) continue;

        const names = new Map<string, string>();
        for (const c of v.contacts ?? []) if (c.wa_id) names.set(c.wa_id, c.profile?.name);

        for (const m of v.messages ?? []) {
          const draft: InboundDraft = {
            externalId: m.id,
            identifier: m.from,
            replyAddress: m.from,
            phone: m.from,
            displayName: names.get(m.from),
            fromMe: false,
            timestamp: Number(m.timestamp) * 1000 || Date.now(),
            quotedExternalId: m.context?.id,
          };
          // Click-to-WhatsApp: iklan/postingan Meta yang membawa pelanggan (Fase 29)
          if (m.referral) {
            const r = m.referral;
            draft.meta = { referral: { sourceType: r.source_type, sourceId: r.source_id, sourceUrl: r.source_url, headline: r.headline, ctwaClid: r.ctwa_clid } };
          }
          if (m.type === 'text') draft.text = m.text?.body;
          else if (MEDIA_TYPES.includes(m.type)) {
            const media = m[m.type] ?? {};
            draft.text = media.caption;
            draft.media = [{ kind: m.type, ref: media.id, mime: media.mime_type, name: media.filename }];
          } else if (m.type === 'location') {
            const l = m.location ?? {};
            draft.text = `📍 ${l.name ? l.name + ' — ' : ''}https://maps.google.com/?q=${l.latitude},${l.longitude}`;
          } else if (m.type === 'interactive') {
            const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
            draft.text = r?.title;
            draft.interactiveReplyId = r?.id;
          } else if (m.type === 'button') {
            draft.text = m.button?.text;
            draft.interactiveReplyId = m.button?.payload;
          } else if (m.type === 'contacts') {
            draft.text = `👤 Kontak: ${m.contacts?.[0]?.name?.formatted_name ?? ''}`;
          } else if (m.type === 'reaction') {
            out.reactions ??= [];
            out.reactions.push({ targetExternalId: m.reaction?.message_id, emoji: m.reaction?.emoji ?? '' });
            continue;
          } else {
            draft.text = `[Jenis pesan "${m.type}" belum didukung]`;
          }
          out.inbound.push(draft);
        }

        for (const s of v.statuses ?? []) {
          const status = STATUS[s.status];
          if (!status) continue;
          const err = s.errors?.[0];
          const update: StatusUpdate = { externalId: s.id, status };
          if (err) update.error = `${err.code ? `(#${err.code}) ` : ''}${err.title ?? 'Error'}${err.error_data?.details ? `: ${err.error_data.details}` : ''}`.slice(0, 300);
          out.statuses.push(update);
        }
      }
    }
    return out;
  },

  async downloadMedia(ref, rt) {
    const meta = await httpJson<{ url: string; mime_type?: string }>(url(rt.config, ref.ref), { headers: auth(rt.config) });
    const file = await httpBuffer(meta.url, { headers: auth(rt.config) });
    return { data: file.data, mime: meta.mime_type ?? ref.mime ?? file.mime, name: ref.name };
  },

  async send(job, rt) {
    if (job.action) {
      if (job.action.type !== 'react') throw new ChannelError('Cloud API tidak mendukung edit/hapus pesan', false);
      return { externalId: await post(rt, { to: job.to, type: 'reaction', reaction: { message_id: job.action.targetExternalId, emoji: job.action.emoji } }) };
    }
    const ctx = job.quoted ? { context: { message_id: job.quoted.externalId } } : {};
    if (job.template) {
      return {
        externalId: await post(rt, {
          to: job.to,
          type: 'template',
          template: { name: job.template.name, language: { code: job.template.language }, components: job.template.components ?? [] },
        }),
      };
    }
    if (job.interactive) return { externalId: await post(rt, { to: job.to, ...interactivePayload(job) }) };

    let lastId: string | undefined;
    let captionUsed = false;
    for (const a of job.attachments ?? []) {
      const id = await uploadMedia(a, rt);
      const canCaption = a.kind === 'image' || a.kind === 'video' || a.kind === 'document';
      const caption = !captionUsed && canCaption && job.text ? job.text.slice(0, 1024) : undefined;
      if (caption) captionUsed = true;
      lastId = await post(rt, {
        to: job.to,
        type: a.kind,
        [a.kind]: { id, ...(caption ? { caption } : {}), ...(a.kind === 'document' && a.name ? { filename: a.name } : {}) },
      });
    }
    if (job.text && !captionUsed) {
      lastId = await post(rt, { to: job.to, type: 'text', text: { body: job.text.slice(0, 4096), preview_url: true }, ...ctx });
    }
    if (!lastId) throw new ChannelError('Pesan kosong', false);
    return { externalId: lastId };
  },

  async markRead(externalId, rt) {
    await httpJson(url(rt.config, `${rt.config.phoneNumberId}/messages`), {
      method: 'POST',
      headers: { ...auth(rt.config), 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: externalId }),
    });
  },

  async testConnection(rt) {
    const info = await httpJson<{ display_phone_number?: string; verified_name?: string }>(
      url(rt.config, `${rt.config.phoneNumberId}?fields=display_phone_number,verified_name`),
      { headers: auth(rt.config) },
    );
    return {
      ok: true,
      identity: info.display_phone_number,
      detail: info.verified_name ? `Nama terverifikasi: ${info.verified_name}` : undefined,
    };
  },

  async listTemplates(rt) {
    const out: TemplateInfo[] = [];
    let next: string | undefined = url(
      rt.config,
      `${rt.config.wabaId}/message_templates?limit=100&fields=id,name,language,status,category,components`,
    );
    for (let page = 0; next && page < 20; page++) {
      const res: { data?: any[]; paging?: { next?: string } } = await httpJson(next, { headers: auth(rt.config) });
      for (const t of res.data ?? []) {
        out.push({ externalId: t.id, name: t.name, language: t.language, category: t.category, status: t.status, components: t.components ?? [] });
      }
      next = res.paging?.next;
    }
    return out;
  },
};
