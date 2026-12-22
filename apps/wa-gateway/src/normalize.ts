import {
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isLidUser,
  jidDecode,
  normalizeMessageContent,
  type WAMessage,
  type proto,
} from 'baileys';
import type { AttachmentKind } from '@omni/shared';

export interface ExtractedContent {
  text?: string;
  media?: { kind: AttachmentKind; mime: string; name?: string };
}

/** ID pesan yang dikutip (balasan) dari contextInfo jenis pesan apa pun. */
export function quotedIdOf(content: proto.IMessage | undefined | null): string | undefined {
  if (!content) return undefined;
  for (const v of Object.values(content)) {
    const ctx = (v as { contextInfo?: { stanzaId?: string | null } } | null)?.contextInfo;
    if (ctx?.stanzaId) return ctx.stanzaId;
  }
  return undefined;
}

export function forwardingScoreOf(content: proto.IMessage | undefined | null): number | undefined {
  if (!content) return undefined;
  for (const v of Object.values(content)) {
    const ctx = (v as { contextInfo?: { isForwarded?: boolean | null; forwardingScore?: number | null } } | null)?.contextInfo;
    if (ctx?.isForwarded) return ctx.forwardingScore ?? 1;
  }
  return undefined;
}

/** Ambil teks & info media dari pesan WA. undefined = jenis pesan yang diabaikan (reaksi, protokol, dll.) */
export function extractContent(msg: WAMessage): ExtractedContent | undefined {
  const m = normalizeMessageContent(msg.message);
  if (!m) return undefined;
  if (m.conversation) return { text: m.conversation };
  if (m.extendedTextMessage?.text) return { text: m.extendedTextMessage.text };
  if (m.imageMessage) {
    return { text: m.imageMessage.caption ?? undefined, media: { kind: 'image', mime: m.imageMessage.mimetype ?? 'image/jpeg' } };
  }
  if (m.videoMessage) {
    return { text: m.videoMessage.caption ?? undefined, media: { kind: 'video', mime: m.videoMessage.mimetype ?? 'video/mp4' } };
  }
  if (m.audioMessage) {
    return { media: { kind: 'audio', mime: (m.audioMessage.mimetype ?? 'audio/ogg').split(';')[0]! } };
  }
  if (m.documentMessage) {
    return {
      text: m.documentMessage.caption ?? undefined,
      media: {
        kind: 'document',
        mime: m.documentMessage.mimetype ?? 'application/octet-stream',
        name: m.documentMessage.fileName ?? m.documentMessage.title ?? undefined,
      },
    };
  }
  if (m.stickerMessage) return { media: { kind: 'sticker', mime: m.stickerMessage.mimetype ?? 'image/webp' } };
  if (m.locationMessage) {
    const { degreesLatitude: lat, degreesLongitude: lng, name } = m.locationMessage;
    return { text: `📍 ${name ? name + ' — ' : ''}https://maps.google.com/?q=${lat},${lng}` };
  }
  if (m.pollCreationMessage || m.pollCreationMessageV3) {
    const p = m.pollCreationMessage ?? m.pollCreationMessageV3!;
    return { text: `📊 Polling: ${p.name ?? ''}\n${(p.options ?? []).map((o, i) => `${i + 1}. ${o.optionName}`).join('\n')}` };
  }
  if (m.contactMessage) return { text: `👤 Kontak: ${m.contactMessage.displayName ?? ''}` };
  if (m.buttonsResponseMessage?.selectedDisplayText) return { text: m.buttonsResponseMessage.selectedDisplayText };
  if (m.listResponseMessage?.title) return { text: m.listResponseMessage.title };
  return undefined;
}

export interface ChatAddress {
  /** Identitas stabil: nomor telepon bila diketahui, kalau tidak LID */
  identifier: string;
  phone?: string;
  /** JID yang dipakai untuk membalas */
  replyJid: string;
  lid?: string;
}

/** Hanya chat pribadi yang ditangani (grup, status, newsletter, broadcast diabaikan). */
export function chatAddress(msg: WAMessage): ChatAddress | undefined {
  const jid = msg.key.remoteJid;
  if (!jid) return undefined;
  if (isJidGroup(jid) || isJidStatusBroadcast(jid) || isJidNewsletter(jid) || isJidBroadcast(jid)) return undefined;

  const alt = msg.key.remoteJidAlt;
  const lid = isLidUser(jid) ? jid : alt && isLidUser(alt) ? alt : undefined;
  const pnJid = isLidUser(jid) ? (alt && !isLidUser(alt) ? alt : undefined) : jid;
  const phone = pnJid ? jidDecode(pnJid)?.user : undefined;
  return { identifier: phone ?? jid, phone, replyJid: jid, lid };
}
