/**
 * Katalog notifikasi (ADR-0030) — satu sumber kebenaran untuk API, UI preferensi, dan aksi `notify`.
 * Menambah jenis cukup di sini: matriks preferensi, filter, dan pilihan di Aksi Otomatis ikut otomatis.
 */
import { isWithinWorkHours, type Permission, type WorkHours } from './permissions.ts';

export const NOTIFICATION_PRIORITIES = ['urgent', 'normal', 'low'] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];
export const PRIORITY_LABEL: Record<NotificationPriority, string> = { urgent: 'Mendesak', normal: 'Normal', low: 'Rendah' };

export const NOTIFICATION_CHANNELS = ['inapp', 'push', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export const NOTIFICATION_CHANNEL_LABEL: Record<NotificationChannel, string> = { inapp: 'Di aplikasi', push: 'Push browser/HP', email: 'Email' };

export const NOTIFICATION_GROUPS = {
  chat: 'Percakapan',
  sla: 'SLA & eskalasi',
  task: 'Tugas',
  calendar: 'Kalender & booking',
  sales: 'Penjualan',
  campaign: 'Kampanye',
  decision: 'Keputusan & persetujuan',
  exception: 'Exception & operasional',
  system: 'Sistem & otomasi',
} as const;
export type NotificationGroup = keyof typeof NOTIFICATION_GROUPS;

interface TypeDef {
  label: string;
  group: NotificationGroup;
  priority: NotificationPriority;
  /** Bawaan kanal: [di aplikasi, push, email] */
  channels: [boolean, boolean, boolean];
  /** Hanya relevan (dan hanya dikirim) bila penerima punya izin ini */
  perm?: Permission;
  /** Tetap dikirim walau percakapan/kontak/channel-nya dibisukan (ditujukan langsung ke orang itu) */
  unmutable?: boolean;
  /** Tidak dikirim bila penerima sedang melihat percakapannya */
  quietWhenViewing?: boolean;
}

export const NOTIFICATION_TYPES = {
  'message.mine': { label: 'Pesan masuk di percakapan saya', group: 'chat', priority: 'normal', channels: [true, true, false], perm: 'inbox.view', quietWhenViewing: true },
  'message.unassigned': { label: 'Pesan masuk belum ditugaskan', group: 'chat', priority: 'normal', channels: [true, false, false], perm: 'inbox.reply', quietWhenViewing: true },
  'mention': { label: 'Disebut (@) di catatan internal', group: 'chat', priority: 'urgent', channels: [true, true, false], perm: 'inbox.view', unmutable: true, quietWhenViewing: true },
  'note.added': { label: 'Catatan internal di percakapan saya', group: 'chat', priority: 'low', channels: [true, false, false], perm: 'inbox.view', quietWhenViewing: true },
  'whisper': { label: 'Bisikan supervisor', group: 'chat', priority: 'urgent', channels: [true, true, false], perm: 'inbox.view', unmutable: true, quietWhenViewing: true },
  'conversation.assigned': { label: 'Percakapan ditugaskan/dialihkan ke saya', group: 'chat', priority: 'normal', channels: [true, true, false], perm: 'inbox.view', unmutable: true, quietWhenViewing: true },
  'conversation.handover': { label: 'AI menyerahkan percakapan kepada saya', group: 'chat', priority: 'urgent', channels: [true, true, false], perm: 'inbox.view', unmutable: true, quietWhenViewing: true },
  'conversation.reassigned': { label: 'Percakapan saya dialihkan ke orang lain', group: 'chat', priority: 'normal', channels: [true, false, false] },
  'conversation.snooze_ended': { label: 'Percakapan yang ditunda muncul kembali', group: 'chat', priority: 'normal', channels: [true, true, false], perm: 'inbox.view', quietWhenViewing: true },
  'approval.requested': { label: 'Balasan menunggu persetujuan', group: 'chat', priority: 'urgent', channels: [true, true, false], perm: 'inbox.approve', unmutable: true },
  'approval.decided': { label: 'Hasil persetujuan balasan saya', group: 'chat', priority: 'normal', channels: [true, true, false], unmutable: true },
  'sla.warning': { label: 'SLA hampir lewat batas', group: 'sla', priority: 'urgent', channels: [true, true, false], perm: 'inbox.view' },
  'sla.breached': { label: 'SLA lewat batas', group: 'sla', priority: 'urgent', channels: [true, true, false], perm: 'inbox.view' },
  'escalation': { label: 'Eskalasi: belum ditindaklanjuti', group: 'sla', priority: 'urgent', channels: [true, true, true], unmutable: true },
  'ticket.assigned': { label: 'Tiket ditugaskan kepada saya', group: 'task', priority: 'normal', channels: [true, true, false], perm: 'tickets.view', unmutable: true },
  'ticket.new': { label: 'Tiket baru dari percakapan', group: 'task', priority: 'urgent', channels: [true, true, false], perm: 'tickets.view' },
  'task.assigned': { label: 'Tugas diberikan kepada saya', group: 'task', priority: 'normal', channels: [true, false, false], perm: 'tasks.view' },
  'task.due': { label: 'Tugas jatuh tempo', group: 'task', priority: 'normal', channels: [true, true, false], perm: 'tasks.view' },
  'task.waiting_expired': { label: 'Tugas menunggu balasan melewati batas', group: 'task', priority: 'normal', channels: [true, true, false], perm: 'tasks.view' },
  'task.overdue': { label: 'Tugas terlambat', group: 'task', priority: 'urgent', channels: [true, true, false], perm: 'tasks.view' },
  'booking.new': { label: 'Booking baru untuk saya', group: 'calendar', priority: 'normal', channels: [true, true, false], perm: 'calendar.view' },
  'booking.changed': { label: 'Booking diubah atau dibatalkan', group: 'calendar', priority: 'normal', channels: [true, true, false], perm: 'calendar.view' },
  'booking.confirm_change': { label: 'Perubahan dari kalender saya menunggu konfirmasi', group: 'calendar', priority: 'urgent', channels: [true, true, false], perm: 'calendar.view', unmutable: true },
  'booking.attention': { label: 'Booking perlu ditindaklanjuti (tidak hadir, pesan gagal)', group: 'calendar', priority: 'urgent', channels: [true, true, false], perm: 'calendar.view' },
  'contact.decision': { label: 'Kontak baru dari chat butuh keputusan', group: 'decision', priority: 'normal', channels: [true, true, false], perm: 'contacts.edit', quietWhenViewing: true },
  'lead.hot': { label: 'Prospek menjadi panas', group: 'sales', priority: 'normal', channels: [true, true, false], perm: 'contacts.view' },
  'deal.stage': { label: 'Deal pindah tahap pipeline', group: 'sales', priority: 'low', channels: [true, false, false], perm: 'pipeline.view' },
  'order.new': { label: 'Pesanan baru', group: 'sales', priority: 'normal', channels: [true, true, false], perm: 'orders.view' },
  'order.paid': { label: 'Pesanan dibayar', group: 'sales', priority: 'normal', channels: [true, true, false], perm: 'orders.view' },
  'service_record': { label: 'Formulir layanan terkonfirmasi', group: 'sales', priority: 'normal', channels: [true, false, false], perm: 'automation.view' },
  'campaign.completed': { label: 'Kampanye selesai', group: 'campaign', priority: 'low', channels: [true, false, false], perm: 'campaigns.view' },
  'campaign.failed': { label: 'Kampanye gagal/dijeda otomatis', group: 'campaign', priority: 'urgent', channels: [true, true, false], perm: 'campaigns.view' },
  'channel.disconnected': { label: 'Channel terputus', group: 'system', priority: 'urgent', channels: [true, true, true], perm: 'channels.operate' },
  'channel.limited': { label: 'WhatsApp membatasi nomor / kuota chat baru menipis', group: 'system', priority: 'urgent', channels: [true, true, true], perm: 'channels.operate' },
  'ai.spike': { label: 'Biaya/kuota AI melonjak', group: 'system', priority: 'urgent', channels: [true, true, true], perm: 'ai.admin' },
  'ai.source_error': { label: 'Sumber AI saya bermasalah', group: 'system', priority: 'normal', channels: [true, false, false] },
  'automation.paused': { label: 'Aksi otomatis dijeda sistem', group: 'system', priority: 'urgent', channels: [true, true, false], perm: 'automation.auto_view' },
  'automation': { label: 'Dari aturan Aksi Otomatis', group: 'system', priority: 'normal', channels: [true, true, false] },
  'profanity.detected': { label: 'Kata kasar terdeteksi (pelanggan/balasan)', group: 'exception', priority: 'normal', channels: [true, false, false], perm: 'profanity.view' },
  'call.missed': { label: 'Panggilan WhatsApp tak terjawab / ditolak otomatis', group: 'exception', priority: 'normal', channels: [true, false, false], perm: 'calls.view' },
  'spam.group': { label: 'Anti-spam grup bertindak', group: 'system', priority: 'low', channels: [true, false, false], perm: 'spam.manage' },
  'permission.new': { label: 'Izin baru perlu ditinjau di Peran & izin', group: 'system', priority: 'normal', channels: [true, false, true], perm: 'users.roles', unmutable: true },
  'health.new': { label: 'Temuan baru di Kesehatan izin & integrasi', group: 'system', priority: 'normal', channels: [true, false, true], perm: 'system.health' },
  'digest': { label: 'Ringkasan harian/mingguan', group: 'system', priority: 'low', channels: [true, false, true] },
} satisfies Record<string, TypeDef>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;
export const NOTIFICATION_TYPE_KEYS = Object.keys(NOTIFICATION_TYPES) as NotificationType[];
export const notificationType = (k: string): TypeDef & { key: NotificationType } => {
  const key = (k in NOTIFICATION_TYPES ? k : 'automation') as NotificationType;
  return { key, ...(NOTIFICATION_TYPES[key] as TypeDef) };
};

export type ChannelChoice = Partial<Record<NotificationChannel, boolean>>;
export type NotificationMatrix = Partial<Record<NotificationType, ChannelChoice>>;

export interface QuietHours {
  enabled: boolean;
  /** "HH:MM" waktu lokal user */
  from: string;
  to: string;
}

export interface NotificationPrefs {
  matrix: NotificationMatrix;
  quiet: QuietHours;
  /** Push & email hanya di dalam jadwal kerja user (ADR-0027) */
  workHoursOnly: boolean;
  /** Notifikasi mendesak tetap berbunyi saat jam tenang / dijeda */
  urgentBypass: boolean;
  /** Zona waktu IANA; kosong = jadwal kerja, lalu zona workspace */
  timezone: string | null;
  sound: boolean;
  /** Sembunyikan isi pesan pada push (layar kunci) */
  hidePreview: boolean;
  digest: 'off' | 'daily' | 'weekly';
  digestHour: number;
  pausedUntil: string | null;
}

export const DEFAULT_QUIET: QuietHours = { enabled: false, from: '21:00', to: '07:00' };

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  matrix: {},
  quiet: DEFAULT_QUIET,
  workHoursOnly: false,
  urgentBypass: true,
  timezone: null,
  sound: true,
  hidePreview: false,
  digest: 'off',
  digestHour: 8,
  pausedUntil: null,
};

export interface NotificationWorkspaceSettings {
  /** Bawaan kanal per jenis untuk semua user (user tetap boleh menimpa) */
  defaults: NotificationMatrix;
  quiet: QuietHours;
  escalation: { enabled: boolean; afterMinutes: number; types: NotificationType[] };
  slaWarnMinutes: number;
  channelDownMinutes: number;
  taskOverdueMinutes: number;
  aiSpike: { factor: number; minUsd: number };
  /** Channel Email yang dipakai mengirim email ke STAF; null = email notifikasi mati */
  emailChannelId: string | null;
  retentionDays: number;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationWorkspaceSettings = {
  defaults: {},
  quiet: DEFAULT_QUIET,
  escalation: { enabled: true, afterMinutes: 15, types: ['sla.breached', 'channel.disconnected', 'mention'] },
  slaWarnMinutes: 5,
  channelDownMinutes: 3,
  taskOverdueMinutes: 60,
  aiSpike: { factor: 3, minUsd: 1 },
  emailChannelId: null,
  retentionDays: 90,
};

/** Bawaan katalog ← bawaan workspace ← pilihan user. */
export function resolveChannels(type: string, workspace: NotificationMatrix, user: NotificationMatrix): Record<NotificationChannel, boolean> {
  const def = notificationType(type);
  const base = { inapp: def.channels[0], push: def.channels[1], email: def.channels[2] };
  return { ...base, ...workspace[def.key], ...user[def.key] };
}

/** Bentuk yang dikirim ke browser (REST & Socket.IO). */
export interface NotificationView {
  id: string;
  type: NotificationType;
  priority: NotificationPriority;
  title: string;
  body: string | null;
  link: string | null;
  count: number;
  conversationId: string | null;
  contactId: string | null;
  channelId: string | null;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationEvent {
  notification: NotificationView;
  /** false = jangan bunyikan/popup (jam tenang, dijeda, anti-banjir) */
  alert: boolean;
  sound: boolean;
}

/** true bila `at` jatuh di jam tenang pada zona `timezone` (mendukung rentang melewati tengah malam). */
export function isQuietTime(q: QuietHours, timezone: string, at = new Date()): boolean {
  if (!q.enabled || q.from === q.to) return false;
  let now: string;
  try {
    now = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  } catch {
    return false;
  }
  return q.from < q.to ? now >= q.from && now < q.to : now >= q.from || now < q.to;
}

/** Waktu paling awal push/email boleh dikirim: di luar jam tenang dan (bila diminta) di dalam jam kerja. */
export function nextDeliverableAt(p: Pick<NotificationPrefs, 'quiet' | 'workHoursOnly'>, timezone: string, hours: WorkHours | null | undefined, from = new Date()): Date {
  const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const step = 5 * 60_000;
  let t = from.getTime();
  while (t < from.getTime() + 8 * 86400_000) {
    const d = new Date(t);
    if (isQuietTime(p.quiet, timezone, d)) {
      // Lompat tepat ke akhir jam tenang
      const local = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
      const delta = (minutesOf(p.quiet.to) - minutesOf(local) + 1440) % 1440 || 1;
      t = Math.floor(t / 60_000) * 60_000 + delta * 60_000;
    } else if (p.workHoursOnly && !isWithinWorkHours(hours, d)) t = (Math.floor(t / step) + 1) * step;
    else return d;
  }
  return from; // jadwal tidak pernah terbuka: jangan tahan selamanya
}
