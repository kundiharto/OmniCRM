import { z } from 'zod';
import type { Attachment, AttachmentKind } from '@omni/shared';
import { header, httpBuffer, safeEqual } from '../http.ts';
import { ChannelError, type ChannelRuntime, type HttpChannelAdapter, type InboundDraft, type ParsedWebhook } from '../types.ts';

/** Telegram Bot API — mode polling (tanpa URL publik) atau webhook. */
export const telegramConfig = z.object({
  botToken: z.string().regex(/^\d+:[\w-]{20,}$/, 'Format bot token tidak valid'),
  mode: z.enum(['polling', 'webhook']).default('polling'),
  webhookSecret: z.string().min(16),
});
export type TelegramConfig = z.infer<typeof telegramConfig>;
type Rt = ChannelRuntime<TelegramConfig>;

const apiBase = () => process.env.TELEGRAM_API_BASE_URL ?? 'https://api.telegram.org';

async function call<T = any>(cfg: TelegramConfig, method: string, body?: Record<string, unknown> | FormData, timeoutMs = 20_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/bot${cfg.botToken}/${method}`, {
      method: 'POST',
      headers: body instanceof FormData ? undefined : { 'content-type': 'application/json' },
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch (err) {
    throw new ChannelError(`Gagal terhubung ke Telegram: ${(err as Error).message}`, true);
  }
  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!data.ok) {
    throw new ChannelError(data.description ?? `Telegram HTTP ${res.status}`, res.status === 429 || res.status >= 500, res.status);
  }
  return data.result as T;
}

function parseUpdate(u: any): InboundDraft | null {
  if (u.callback_query) {
    const cq = u.callback_query;
    const chat = cq.message?.chat;
    if (!chat || chat.type !== 'private') return null;
    const btn = (cq.message?.reply_markup?.inline_keyboard ?? []).flat().find((b: any) => b.callback_data === cq.data);
    return {
      externalId: `cb:${cq.id}`,
      identifier: String(cq.from.id),
      replyAddress: String(chat.id),
      displayName: [cq.from.first_name, cq.from.last_name].filter(Boolean).join(' ') || cq.from.username,
      fromMe: false,
      text: btn?.text ?? cq.data,
      interactiveReplyId: cq.data,
      timestamp: Date.now(),
      meta: { callbackQueryId: cq.id },
    };
  }
  const m = u.message;
  if (!m || m.chat?.type !== 'private' || !m.from) return null;
  const draft: InboundDraft = {
    externalId: `${m.chat.id}:${m.message_id}`,
    identifier: String(m.from.id),
    replyAddress: String(m.chat.id),
    displayName: [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username,
    fromMe: false,
    text: m.text ?? m.caption,
    timestamp: (m.date ?? Date.now() / 1000) * 1000,
    quotedExternalId: m.reply_to_message ? `${m.chat.id}:${m.reply_to_message.message_id}` : undefined,
    meta: m.from.username ? { username: m.from.username } : undefined,
  };
  const media = (kind: AttachmentKind, f: any, mime?: string, name?: string) => {
    draft.media = [{ kind, ref: f.file_id, mime: f.mime_type ?? mime, name: f.file_name ?? name }];
  };
  if (m.photo?.length) media('image', m.photo[m.photo.length - 1], 'image/jpeg');
  else if (m.document) media('document', m.document);
  else if (m.voice) media('audio', m.voice, 'audio/ogg');
  else if (m.audio) media('audio', m.audio);
  else if (m.video) media('video', m.video, 'video/mp4');
  else if (m.sticker && !m.sticker.is_animated && !m.sticker.is_video) media('sticker', m.sticker, 'image/webp');
  else if (m.location) draft.text = `📍 https://maps.google.com/?q=${m.location.latitude},${m.location.longitude}`;
  else if (m.contact) draft.text = `👤 Kontak: ${m.contact.first_name ?? ''} ${m.contact.phone_number ?? ''}`.trim();
  if (m.contact?.user_id === m.from.id && m.contact.phone_number) draft.phone = m.contact.phone_number.replace(/\D/g, '');
  if (!draft.text && !draft.media) draft.text = '[Jenis pesan Telegram belum didukung]';
  return draft;
}

async function parseUpdates(updates: any[], rt: Rt): Promise<ParsedWebhook> {
  const inbound: InboundDraft[] = [];
  for (const u of updates) {
    const d = parseUpdate(u);
    if (!d) continue;
    if (d.meta?.callbackQueryId) {
      await call(rt.config, 'answerCallbackQuery', { callback_query_id: d.meta.callbackQueryId }).catch(() => undefined);
    }
    inbound.push(d);
  }
  return { inbound, statuses: [] };
}

const SEND_METHOD: Record<AttachmentKind, [string, string]> = {
  image: ['sendPhoto', 'photo'],
  video: ['sendVideo', 'video'],
  audio: ['sendAudio', 'audio'],
  document: ['sendDocument', 'document'],
  sticker: ['sendSticker', 'sticker'],
};

async function sendFile(rt: Rt, chatId: string, a: Attachment, caption?: string) {
  const [method, field] = a.mime.includes('ogg') && a.kind === 'audio' ? ['sendVoice', 'voice'] : SEND_METHOD[a.kind];
  const form = new FormData();
  form.append('chat_id', chatId);
  if (caption && a.kind !== 'sticker') form.append('caption', caption.slice(0, 1024));
  form.append(field, new Blob([new Uint8Array(await rt.storage.get(a.key))], { type: a.mime }), a.name ?? 'file');
  return call<{ message_id: number }>(rt.config, method, form, 120_000);
}

export const telegramAdapter: HttpChannelAdapter<TelegramConfig> = {
  type: 'telegram',
  label: 'Telegram',
  configSchema: telegramConfig,
  secretFields: ['botToken'],
  generatedFields: ['webhookSecret'],
  usesWebhook: (cfg) => cfg.mode === 'webhook',
  needsPolling: (cfg) => cfg.mode === 'polling',

  verifySignature(req, cfg) {
    return safeEqual(header(req.headers, 'x-telegram-bot-api-secret-token'), cfg.webhookSecret);
  },

  parseWebhook(payload, rt) {
    return parseUpdates([payload], rt);
  },

  async poll(ctx) {
    await call(ctx.config, 'deleteWebhook', { drop_pending_updates: false });
    let offset = Number((await ctx.cursor.get()) ?? 0);
    while (!ctx.signal.aborted) {
      const updates = await call<any[]>(
        ctx.config,
        'getUpdates',
        { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
        35_000,
      );
      if (!updates.length) continue;
      await ctx.emit(await parseUpdates(updates, ctx));
      offset = updates[updates.length - 1].update_id + 1;
      await ctx.cursor.set(String(offset));
    }
  },

  async downloadMedia(ref, rt) {
    const file = await call<{ file_path?: string }>(rt.config, 'getFile', { file_id: ref.ref });
    if (!file.file_path) throw new ChannelError('File Telegram tidak tersedia (maks 20 MB)', false);
    const res = await httpBuffer(`${apiBase()}/file/bot${rt.config.botToken}/${file.file_path}`);
    return { data: res.data, mime: ref.mime ?? res.mime, name: ref.name };
  },

  async send(job, rt) {
    const chatId = job.to;
    const msgId = (ext: string) => Number(ext.split(':').pop());
    if (job.action) {
      const mid = msgId(job.action.targetExternalId);
      if (job.action.type === 'react') await call(rt.config, 'setMessageReaction', { chat_id: chatId, message_id: mid, reaction: job.action.emoji ? [{ type: 'emoji', emoji: job.action.emoji }] : [] });
      else if (job.action.type === 'edit') await call(rt.config, 'editMessageText', { chat_id: chatId, message_id: mid, text: job.action.text });
      else await call(rt.config, 'deleteMessage', { chat_id: chatId, message_id: mid });
      return { externalId: job.action.targetExternalId };
    }
    const replyParams = job.quoted && job.quoted.externalId.includes(':') ? { reply_parameters: { message_id: msgId(job.quoted.externalId), allow_sending_without_reply: true } } : {};
    let last: { message_id: number } | undefined;
    if (job.interactive) {
      last = await call(rt.config, 'sendMessage', {
        chat_id: chatId,
        text: job.interactive.body.slice(0, 4096),
        reply_markup: { inline_keyboard: job.interactive.options.map((o) => [{ text: o.title.slice(0, 64), callback_data: o.id.slice(0, 64) }]) },
      });
      return { externalId: `${chatId}:${last!.message_id}` };
    }
    let captionUsed = false;
    for (const a of job.attachments ?? []) {
      const caption = !captionUsed && job.text && a.kind !== 'sticker' ? job.text : undefined;
      if (caption) captionUsed = true;
      last = await sendFile(rt, chatId, a, caption);
    }
    if (job.text && !captionUsed) {
      for (let i = 0; i < job.text.length; i += 4096) {
        last = await call(rt.config, 'sendMessage', { chat_id: chatId, text: job.text.slice(i, i + 4096), ...(i === 0 ? replyParams : {}) });
      }
    }
    if (!last) throw new ChannelError('Pesan kosong', false);
    return { externalId: `${chatId}:${last.message_id}` };
  },

  async sendTyping(to, rt) {
    await call(rt.config, 'sendChatAction', { chat_id: to, action: 'typing' });
  },

  async testConnection(rt) {
    const me = await call<{ username?: string; first_name?: string }>(rt.config, 'getMe');
    return { ok: true, identity: me.username ? `@${me.username}` : me.first_name };
  },

  async setup(rt, ctx) {
    if (rt.config.mode === 'webhook') {
      if (!ctx.webhookUrl) throw new ChannelError('Mode webhook butuh PUBLIC_BASE_URL', false);
      await call(rt.config, 'setWebhook', {
        url: ctx.webhookUrl,
        secret_token: rt.config.webhookSecret,
        allowed_updates: ['message', 'callback_query'],
      });
    } else {
      await call(rt.config, 'deleteWebhook', { drop_pending_updates: false });
    }
  },
};
