/**
 * Petunjuk yang bisa diklik (ADR-0034) — satu katalog untuk API dan web.
 * Server hanya mengirim data (tautan internal atau nama aksi + id); request-nya dibuat oleh web,
 * dan izin tetap ditegakkan API.
 */
import { PERMISSION_DEFAULT, type Permission } from './permissions.ts';

/** Aksi satu-klik yang dikenal web (lihat apps/web/src/lib/hintRuns.ts). */
export type HintRun =
  | 'calendar.join_type'
  | 'calendar.activate_type'
  | 'channel.connect'
  | 'channel.sync_templates'
  | 'push.enable';

export interface HintAction {
  label: string;
  /** Tautan di dalam aplikasi (diawali "/") — isi salah satu dari `to` atau `run`. */
  to?: string;
  run?: HintRun;
  params?: Record<string, string>;
  /** Tanpa izin ini aksi disembunyikan dan disebutkan siapa yang bisa. */
  perm?: Permission;
}

export interface Hint {
  code: HintCode;
  message: string;
  actions: HintAction[];
}

type Params = Record<string, string | undefined>;

/** `?do=<intent>&k=v` — halaman tujuan membuka form/dialog dengan nilai awal. Tidak pernah menyimpan apa pun. */
export function deepLink(path: string, intent?: string, params: Params = {}): string {
  const q = new URLSearchParams();
  if (intent) q.set('do', intent);
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export function readDeepLink(search: URLSearchParams, intent: string): Record<string, string> | null {
  if (search.get('do') !== intent) return null;
  return Object.fromEntries([...search].filter(([k]) => k !== 'do'));
}

type Def = (p: Params) => { message: string; actions: HintAction[] };

const channelsPage = (id?: string): HintAction => ({ label: 'Buka Pengaturan → Channel', to: deepLink('/settings/channels', undefined, { focus: id }), perm: 'channels.view' });
const editType = (id?: string): HintAction => ({ label: 'Ubah jenis acara', to: deepLink('/calendar/types', 'edit-type', { id }), perm: 'calendar.manage' });

const DEFS = {
  'calendar.no_event_type': () => ({
    message: 'Belum ada jenis acara aktif ber-anggota.',
    actions: [{ label: 'Buat jenis acara', to: deepLink('/calendar/types', 'new-type', { name: 'Demo online 30 menit' }), perm: 'calendar.manage' }],
  }),
  'calendar.type_no_host': (p) => ({
    message: 'Jenis acara ini belum punya anggota tim yang aktif.',
    actions: [...(p.id ? [{ label: 'Tambahkan saya sebagai anggota', run: 'calendar.join_type' as const, params: { typeId: p.id }, perm: 'calendar.manage' as const }] : []), editType(p.id)],
  }),
  'calendar.type_inactive': (p) => ({
    message: 'Jenis acara sedang tidak aktif.',
    actions: [...(p.id ? [{ label: 'Aktifkan sekarang', run: 'calendar.activate_type' as const, params: { typeId: p.id }, perm: 'calendar.manage' as const }] : []), editType(p.id)],
  }),
  'ai.no_source': () => ({
    message: 'Tidak ada sumber AI yang tersedia.',
    actions: [
      { label: 'Tambah sumber AI saya', to: deepLink('/ai/my-sources', 'new-source'), perm: 'ai.sources' },
      { label: 'Tambah sumber AI workspace', to: deepLink('/ai/workspace', 'new-source'), perm: 'ai.admin' },
    ],
  }),
  'channel.none': () => ({
    message: 'Belum ada channel yang bisa dipakai.',
    actions: [{ label: 'Tambah channel', to: deepLink('/settings/channels', 'add-channel'), perm: 'channels.configure' }],
  }),
  'channel.no_whatsapp': () => ({
    message: 'Belum ada channel WhatsApp (scan QR).',
    actions: [{ label: 'Tambah WhatsApp', to: deepLink('/settings/channels', 'add-channel', { type: 'wa_baileys' }), perm: 'channels.configure' }],
  }),
  'channel.wa_disconnected': (p) => ({
    message: p.name ? `WhatsApp "${p.name}" belum terhubung.` : 'WhatsApp belum terhubung.',
    actions: [...(p.id ? [{ label: 'Hubungkan sekarang', run: 'channel.connect' as const, params: { channelId: p.id }, perm: 'channels.operate' as const }] : []), channelsPage(p.id)],
  }),
  'channel.wa_not_linked': (p) => ({
    message: 'Nomor ini belum tertaut.',
    actions: [{ label: 'Tautkan nomor', to: deepLink('/settings/channels', 'link-wa', { id: p.id }), perm: 'channels.configure' }],
  }),
  'channel.no_templates': (p) => ({
    message: 'Belum ada template WhatsApp yang disetujui.',
    actions: [...(p.id ? [{ label: 'Sinkronkan template', run: 'channel.sync_templates' as const, params: { channelId: p.id }, perm: 'channels.operate' as const }] : []), channelsPage(p.id)],
  }),
  'auto.no_actions': (p) => ({
    message: 'Tambahkan minimal satu aksi sebelum mengaktifkan.',
    actions: [{ label: 'Tambah aksi', to: deepLink('/automation/actions', 'edit-rule', { id: p.id }), perm: 'automation.auto_manage' }],
  }),
  'org.role_in_use': () => ({
    message: 'Peran masih dipakai pengguna.',
    actions: [{ label: 'Buka daftar pengguna', to: '/settings/team', perm: 'users.manage' }],
  }),
  'pipeline.stage_in_use': () => ({
    message: 'Tahap masih berisi deal.',
    actions: [{ label: 'Pindahkan deal di Pipeline', to: '/pipeline', perm: 'pipeline.edit' }],
  }),
  'contacts.no_fields': () => ({
    message: 'Belum ada field profil.',
    actions: [{ label: 'Pasang paket field', to: '/settings/fields', perm: 'contacts.fields' }],
  }),
  'push.disabled': () => ({
    message: 'Tidak ada perangkat yang menerima. Push belum aktif.',
    actions: [{ label: 'Aktifkan push', run: 'push.enable' }],
  }),
} satisfies Record<string, Def>;

export type HintCode = keyof typeof DEFS;
export const HINT_CODES = Object.keys(DEFS) as HintCode[];

export function hint(code: HintCode, params: Params = {}): Hint {
  return { code, ...(DEFS[code] as Def)(params) };
}

/** Siapa yang secara bawaan punya izin ini (peran kustom bisa berbeda). */
export const whoCan = (perm: Permission): string => (PERMISSION_DEFAULT[perm] === 'a' ? 'admin' : PERMISSION_DEFAULT[perm] === 's' ? 'admin atau supervisor' : 'admin workspace');

export function splitActions<A extends HintAction>(actions: A[], permissions: readonly string[]): { allowed: A[]; who: string | null } {
  const allowed = actions.filter((a) => !a.perm || permissions.includes(a.perm));
  const blocked = actions.find((a) => a.perm && !permissions.includes(a.perm));
  return { allowed, who: !allowed.length && blocked?.perm ? whoCan(blocked.perm) : null };
}

/** Jalur menu yang ditulis dalam teks (dari server, data tersimpan, dsb.) dan tujuannya. */
const MENU_PATHS: { text: string; to: string; perm?: Permission }[] = [
  { text: 'Kalender → Jenis acara', to: '/calendar/types', perm: 'calendar.view' },
  { text: 'Kalender → Sinkronisasi', to: '/calendar/sync', perm: 'calendar.sync' },
  { text: 'Pengaturan → Channel', to: '/settings/channels' },
  { text: 'Pengaturan → Notifikasi', to: '/settings/notifications' },
  { text: 'Pengaturan → Template Balasan', to: '/settings/canned' },
  { text: 'Pengaturan → Field kontak', to: '/settings/fields', perm: 'contacts.fields' },
  { text: 'Pengaturan → Tim & routing', to: '/settings/routing', perm: 'team.view' },
  { text: 'Kampanye → Segmen', to: '/campaigns/segments', perm: 'campaigns.view' },
  { text: 'menu AI', to: '/ai', perm: 'ai.use' },
];

export type TextPart = { text: string; to?: string; perm?: Permission };

export function textLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let rest = text;
  while (rest) {
    let first: { at: number; entry: (typeof MENU_PATHS)[number] } | null = null;
    for (const entry of MENU_PATHS) {
      const at = rest.indexOf(entry.text);
      if (at >= 0 && (!first || at < first.at)) first = { at, entry };
    }
    if (!first) break;
    if (first.at) parts.push({ text: rest.slice(0, first.at) });
    parts.push({ ...first.entry });
    rest = rest.slice(first.at + first.entry.text.length);
  }
  if (rest) parts.push({ text: rest });
  return parts;
}
