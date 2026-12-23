// Tipe & konstanta yang dipakai bersama oleh backend dan frontend (isomorphic, tanpa dependensi Node).

export const ROLES = ['admin', 'supervisor', 'agent'] as const;
export type Role = (typeof ROLES)[number];

export const CHANNEL_TYPES = [
  'wa_baileys',
  'wa_cloud',
  'telegram',
  'messenger',
  'instagram',
  'email',
  'simulator',
  'web',
  'tiktok',
  'custom',
] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

export const CHANNEL_LABEL: Record<ChannelType, string> = {
  wa_baileys: 'WhatsApp',
  wa_cloud: 'WhatsApp Cloud',
  telegram: 'Telegram',
  messenger: 'Messenger',
  instagram: 'Instagram',
  email: 'Email',
  simulator: 'Simulator',
  web: 'Live Chat Website',
  tiktok: 'TikTok',
  custom: 'Channel Custom (API)',
};

export type ConversationStatus = 'open' | 'pending' | 'resolved';
export type AiMode = 'auto' | 'copilot' | 'off';
export type HandledBy = 'ai' | 'human' | 'none';
export type Availability = 'online' | 'away' | 'offline';
export type InboxFilter = 'unassigned' | 'mine' | 'ai' | 'resolved' | 'all' | 'spam' | 'snoozed';

export type MessageDirection = 'in' | 'out';
export type SenderType = 'contact' | 'user' | 'ai' | 'system' | 'external';
export type MessageKind = 'text' | 'media' | 'note' | 'event' | 'template';
export type DeliveryStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

export interface Attachment {
  kind: AttachmentKind;
  /** Kunci storage, mis. "2026/12/uuid-nama.jpg". Diakses lewat /api/files/<key> */
  key: string;
  mime: string;
  name?: string;
  size?: number;
}

/**
 * Format pesan masuk yang sudah dinormalisasi oleh channel adapter mana pun.
 * Semua channel (Baileys, Cloud API, Telegram, IG, Email) wajib menghasilkan bentuk ini.
 */
export interface NormalizedInbound {
  channelId: string;
  externalId: string;
  /** Identitas pengirim di channel ini (WA: nomor tanpa "+", atau LID bila nomor tak diketahui) */
  identifier: string;
  /** Alamat balasan teknis milik channel (WA: JID) */
  replyAddress: string;
  phone?: string;
  displayName?: string;
  fromMe: boolean;
  text?: string;
  attachments?: Attachment[];
  timestamp: number; // epoch ms
  email?: string;
  /** Data per-percakapan dari channel, mis. header thread email */
  conversationMeta?: Record<string, unknown>;
  /** Jawaban tombol/list interaktif (id payload) */
  interactiveReplyId?: string;
  /** ID eksternal pesan yang dibalas/dikutip pelanggan */
  quotedExternalId?: string;
  meta?: Record<string, unknown>;
  /** Pesan dari grup WhatsApp (ADR-0018) */
  group?: InboundGroupInfo;
}

export interface InboundGroupInfo {
  jid: string;
  subject: string;
  /** JID pengirim di grup (bisa LID) — dipakai untuk tindakan moderasi */
  participant: string;
  participantPhone?: string;
  participantName?: string;
  senderIsAdmin: boolean;
  /** Nomor kita admin di grup ini */
  botIsAdmin: boolean;
  forwardingScore?: number;
  /** Grup ditampilkan di Inbox (pengaturan channel) */
  inbox: boolean;
  /** Waktu anggota bergabung (ms) bila tercatat */
  joinedAt?: number;
}

export interface TemplatePayload {
  name: string;
  language: string;
  /** Komponen sesuai format WhatsApp Cloud API */
  components?: unknown[];
}

export interface InteractivePayload {
  type: 'buttons' | 'list';
  body: string;
  buttonLabel?: string;
  options: { id: string; title: string; description?: string }[];
}

export interface OutboundJob {
  messageId: string;
  channelId: string;
  to: string; // alamat balasan (JID / wa_id / chat_id / PSID / email)
  text?: string;
  attachments?: Attachment[];
  template?: TemplatePayload;
  interactive?: InteractivePayload;
  email?: { subject: string; inReplyTo?: string; references?: string[] };
  /** Lewati simulasi mengetik (mis. OTP/transactional) */
  noTyping?: boolean;
  /** Status WhatsApp: daftar JID yang boleh melihat + warna latar teks */
  status?: { jidList: string[]; backgroundColor?: string };
  /** Balas/kutip pesan tertentu */
  quoted?: { externalId: string; fromMe: boolean; text?: string };
  /** Instagram: balas komentar lewat DM pribadi (private reply) memakai ID komentar */
  igCommentId?: string;
  /** Jenis pesan khusus WhatsApp (Baileys) */
  wa?: WaSendExtras;
  /** Aksi atas pesan yang sudah ada (bukan pesan baru) */
  action?:
    | { type: 'react'; targetExternalId: string; targetFromMe: boolean; emoji: string }
    | { type: 'edit'; targetExternalId: string; text: string }
    | { type: 'delete'; targetExternalId: string; targetFromMe: boolean };
}

export interface WaSendExtras {
  location?: { lat: number; lng: number; name?: string; address?: string };
  contacts?: { displayName: string; vcards: string[] };
  poll?: { name: string; options: string[]; selectableCount: number };
  /** JID yang di-mention (teks harus memuat @nomor) */
  mentions?: string[];
  /** Media sekali lihat */
  viewOnce?: boolean;
  /** Tandai sebagai pesan terusan */
  forwarded?: boolean;
  /** Audio dikirim sebagai voice note */
  ptt?: boolean;
}

/** Operasi WhatsApp (Baileys) lewat RPC gateway — nama yang diizinkan (ADR-0016). */
export const WA_OPS = [
  // pesan & chat
  'pinMessage', 'starMessage', 'deleteForMe', 'chatArchive', 'chatMute', 'chatPin', 'chatMarkUnread', 'chatMarkRead', 'chatDisappearing', 'presenceSubscribe',
  // info kontak
  'contactProfile', 'profilePicture', 'blockStatus',
  // profil sendiri
  'myProfile', 'updateProfileName', 'updateProfileStatus', 'updateProfilePicture', 'removeProfilePicture',
  // privasi
  'privacySettings', 'blocklist', 'updatePrivacy', 'updateDefaultDisappearing',
  // grup
  'groupCreate', 'groupMetadata', 'groupParticipants', 'groupSubject', 'groupDescription', 'groupSetting', 'groupLeave', 'groupInviteCode', 'groupRevokeInvite',
  'groupAcceptInvite', 'groupInviteInfo', 'groupRequests', 'groupRequestsUpdate', 'groupEphemeral', 'groupAddMode', 'groupPicture',
  // panggilan (hanya dipanggil internal oleh mesin panggilan, bukan rute pengguna)
  'rejectCall',
  // WhatsApp Business (ADR-0048; dipanggil lewat rute khusus, bukan /channels/:id/wa)
  'chatLabel', 'labelsReread', 'catalog', 'catalogImage', 'orderDetails',
] as const;
export type WaOp = (typeof WA_OPS)[number];

/** Kemampuan channel (ADR-0016) — satu sumber kebenaran untuk UI & mesin fitur. */
export interface ChannelCapabilities {
  interactiveButtons: boolean;
  templates: boolean;
  /** Jendela balasan dalam jam (null = tanpa batas) */
  replyWindowHours: number | null;
  status: boolean;
  groups: boolean;
  typing: boolean;
  media: boolean;
  subjectLine: boolean;
  replies: boolean;
  reactions: boolean;
  edit: boolean;
  deleteForEveryone: boolean;
  readReceipts: boolean;
}

export const CHANNEL_CAPABILITIES: Record<ChannelType, ChannelCapabilities> = {
  wa_baileys: { interactiveButtons: false, templates: false, replyWindowHours: null, status: true, groups: true, typing: true, media: true, subjectLine: false, replies: true, reactions: true, edit: true, deleteForEveryone: true, readReceipts: true },
  wa_cloud: { interactiveButtons: true, templates: true, replyWindowHours: 24, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: true, reactions: true, edit: false, deleteForEveryone: false, readReceipts: true },
  telegram: { interactiveButtons: true, templates: false, replyWindowHours: null, status: false, groups: false, typing: true, media: true, subjectLine: false, replies: true, reactions: true, edit: true, deleteForEveryone: true, readReceipts: false },
  messenger: { interactiveButtons: true, templates: false, replyWindowHours: 24, status: false, groups: false, typing: true, media: true, subjectLine: false, replies: true, reactions: false, edit: false, deleteForEveryone: false, readReceipts: false },
  instagram: { interactiveButtons: false, templates: false, replyWindowHours: 24, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: false, reactions: false, edit: false, deleteForEveryone: false, readReceipts: false },
  email: { interactiveButtons: false, templates: false, replyWindowHours: null, status: false, groups: false, typing: false, media: true, subjectLine: true, replies: true, reactions: false, edit: false, deleteForEveryone: false, readReceipts: false },
  simulator: { interactiveButtons: true, templates: false, replyWindowHours: null, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: true, reactions: true, edit: true, deleteForEveryone: true, readReceipts: false },
  web: { interactiveButtons: false, templates: false, replyWindowHours: null, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: true, reactions: true, edit: true, deleteForEveryone: true, readReceipts: false },
  tiktok: { interactiveButtons: false, templates: false, replyWindowHours: null, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: true, reactions: true, edit: true, deleteForEveryone: true, readReceipts: false },
  /** Channel dari sistem luar lewat /api/v1 (ADR-0049): masuk lewat API, keluar lewat webhook message.sent */
  custom: { interactiveButtons: true, templates: false, replyWindowHours: null, status: false, groups: false, typing: false, media: true, subjectLine: false, replies: true, reactions: false, edit: false, deleteForEveryone: false, readReceipts: true },
};

/** Render pilihan interaktif sebagai teks bernomor (fallback ADR-0016) */
export function renderNumberedOptions(p: InteractivePayload): string {
  return `${p.body}\n\n${p.options.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}\n\nBalas dengan angka pilihan Anda.`;
}

/** Event dari gateway channel ke core API (lewat antrian `channel-events`) */
export type ChannelEvent =
  | { type: 'message.inbound'; payload: NormalizedInbound }
  | {
      type: 'message.status';
      payload: {
        channelId: string;
        messageId?: string;
        externalId: string;
        status: DeliveryStatus;
        error?: string;
      };
    }
  | { type: 'message.reaction'; payload: { channelId: string; targetExternalId: string; emoji: string; fromMe: boolean } }
  | { type: 'message.edit'; payload: { channelId: string; targetExternalId: string; text: string } }
  | { type: 'message.delete'; payload: { channelId: string; targetExternalId: string } }
  | { type: 'message.poll'; payload: { channelId: string; targetExternalId: string; results: { name: string; votes: number }[] } }
  /** WhatsApp Business (ADR-0048) */
  | { type: 'channel.limits'; payload: { channelId: string } & import('./wa-business.ts').WaLimits }
  | { type: 'label.edit'; payload: { channelId: string; labelId: string; name: string | null; deleted: boolean } }
  | { type: 'label.chat'; payload: { channelId: string; labelId: string; identifier: string; labeled: boolean; at: number } }
  /** Panggilan WhatsApp (dideteksi & dapat ditolak, belum bisa dijawab — ADR-0047) */
  | { type: 'call.event'; payload: import('./calls.ts').CallEventPayload }
  | {
      type: 'channel.status';
      payload: { channelId: string; status: ChannelConnStatus; detail?: string; identity?: string };
    };

export type ChannelConnStatus = 'disconnected' | 'connecting' | 'qr' | 'connected' | 'logged_out';

export type ChannelControl =
  | { type: 'start'; channelId: string }
  | { type: 'stop'; channelId: string }
  | { type: 'logout'; channelId: string }
  | { type: 'reload'; channelId: string }
  /** Rakit ulang socket dari auth state tersimpan (tanpa logout/scan ulang) */
  | { type: 'rebuild'; channelId: string }
  /** Tautkan tanpa QR: kode 8 karakter untuk nomor ini */
  | { type: 'pair'; channelId: string; phone: string }
  | { type: 'read'; channelId: string; jid: string; ids: string[] }
  | { type: 'presence'; channelId: string; jid: string; state: 'composing' | 'paused' };

export const QUEUES = {
  channelEvents: 'channel-events',
  /** Pengiriman untuk channel berbasis HTTP (Cloud API, Telegram, Meta, Email) — diproses apps/worker */
  channelOut: 'channel-out',
  /** Payload webhook mentah yang sudah terverifikasi — diproses apps/worker */
  webhookRaw: 'webhook-raw',
  waControl: 'wa-control',
  /** Permintaan-jawaban API → gateway (cek nomor) */
  waRpc: 'wa-rpc',
  /** Antrian kampanye — prioritas lebih rendah dari balasan Inbox (ADR-0015 §4) */
  campaigns: 'campaigns',
  waOutbound: (channelId: string) => `wa-out-${channelId}`,
} as const;

export const PUBSUB = {
  /** Gateway → API: kode QR & status koneksi (ephemeral) */
  waLive: 'wa:live',
  /** Worker → API: notifikasi untuk user tertentu (pengingat tugas, dll.) */
  notify: 'notify',
  /** Gateway → API: kehadiran pelanggan (online, mengetik, merekam) */
  waPresence: 'wa:presence',
} as const;

/** Nama event Socket.IO */
export const WS = {
  conversationUpsert: 'conversation:upsert',
  messageNew: 'message:new',
  messageUpdate: 'message:update',
  /** Pesan berubah (reaksi, edit, hapus) — payload: message view lengkap */
  messageChanged: 'message:changed',
  viewers: 'conversation:viewers',
  typing: 'conversation:typing',
  channelLive: 'channel:live',
  presence: 'user:presence',
  /** Kehadiran pelanggan di WhatsApp: { conversationId, state: available|unavailable|composing|recording|paused, lastSeen? } */
  contactPresence: 'contact:presence',
  notification: 'notification',
  /** Status baca berubah di perangkat lain → muat ulang hitungan */
  notificationSync: 'notification:sync',
  aiSuggestions: 'ai:suggestions',
  // client → server
  view: 'conversation:view',
  leave: 'conversation:leave',
  typingSet: 'conversation:typing:set',
  /** Tab terlihat/tersembunyi — menentukan apakah percakapan dianggap sedang dilihat */
  visibility: 'client:visibility',
} as const;

export interface ViewerInfo {
  userId: string;
  name: string;
  typing: boolean;
}

export function attachmentKindFromMime(mime: string): AttachmentKind {
  if (mime === 'image/webp') return 'image';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Ganti {{nama}} / {{kolom}} dengan nilai (case-insensitive); variabel tak dikenal dibiarkan apa adanya. */
export function renderVariables(template: string, vars: Record<string, string | undefined>) {
  const lower = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k.toLowerCase(), v]));
  return template.replace(/\{\{\s*([\w .-]+?)\s*\}\}/g, (m, k: string) => lower[k.toLowerCase()] ?? m);
}

export * from './handover.ts';
export * from './api-v1.ts';
export * from './permissions.ts';
export * from './region.ts';
export * from './notifications.ts';
export * from './smart.ts';
export * from './calendar.ts';
export * from './hints.ts';
export * from './settings.ts';
export * from './ai-hours.ts';
export * from './industry-packs.ts';
export * from './customer-stage.ts';
export * from './csat.ts';
export * from './tracker.ts';
export * from './ticket.ts';
export * from './contact-relations.ts';
export * from './contact-sync.ts';
export * from './features.ts';
export * from './profanity.ts';
export * from './calls.ts';
export * from './wa-business.ts';
export * from './menu-index.ts';
export * from './erp-panel.ts';
