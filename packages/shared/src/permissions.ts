/**
 * Katalog izin (ADR-0027) — satu sumber kebenaran untuk API dan UI.
 * `def` = peran sistem yang memilikinya secara bawaan, meniru perilaku sebelum ADR-0027:
 *   'g' semua (admin, supervisor, agent) · 's' admin & supervisor · 'a' admin saja.
 */
export type PermissionDefault = 'g' | 's' | 'a';

type ModuleDef = { label: string; actions: Record<string, [label: string, def: PermissionDefault]> };

export const PERMISSION_MODULES = {
  inbox: {
    label: 'Inbox & percakapan',
    actions: {
      view: ['Lihat percakapan', 'g'],
      reply: ['Kirim pesan & catatan', 'g'],
      start: ['Mulai percakapan baru', 'g'],
      update: ['Ubah status, mode AI, tunda, ambil/oper chat sendiri', 'g'],
      forward: ['Teruskan pesan', 'g'],
      wa_actions: ['Aksi WhatsApp pada chat (sematkan, arsip, blokir)', 'g'],
      spam: ['Tandai spam', 'g'],
      assign: ['Alihkan chat siapa pun ke siapa pun', 's'],
      whisper: ['Bisikan supervisor & membaca semua bisikan', 's'],
      approve: ['Menyetujui balasan tertahan (balasannya sendiri tidak ditahan)', 's'],
      revoke_any: ['Tarik pesan milik orang lain tanpa batas waktu agent', 's'],
      trash: ['Pindahkan pesan/percakapan ke Sampah', 's'],
      moderate_notes: ['Ubah/hapus catatan internal milik orang lain', 'a'],
    },
  },
  contacts: {
    label: 'Kontak',
    actions: {
      view: ['Lihat kontak', 'g'],
      create: ['Buat kontak', 'g'],
      edit: ['Ubah kontak, tag, relasi', 'g'],
      merge: ['Gabung kontak', 'g'],
      import: ['Impor massal', 's'],
      export: ['Ekspor ke CSV', 's'],
      delete: ['Hapus (ke Sampah)', 'a'],
      anonymize: ['Anonimkan (UU PDP)', 'a'],
      sensitive: ['Lihat & ubah NIK', 'a'],
      lead_statuses: ['Atur status prospek', 'a'],
      fields: ['Atur field kontak kustom', 's'],
      sync: ['Sinkron kontak eksternal (Google, Apple, vCard)', 's'],
    },
  },
  pipeline: {
    label: 'Pipeline & deal',
    actions: {
      view: ['Lihat pipeline', 'g'],
      create: ['Buat deal', 'g'],
      edit: ['Ubah & pindahkan deal', 'g'],
      delete: ['Hapus deal', 's'],
      configure: ['Atur pipeline & tahap', 's'],
      delete_pipeline: ['Hapus pipeline', 'a'],
    },
  },
  orders: {
    label: 'Pesanan',
    actions: {
      view: ['Lihat pesanan', 'g'],
      create: ['Buat pesanan', 'g'],
      edit: ['Ubah status pesanan', 'g'],
      cancel_paid: ['Batalkan pesanan yang sudah dibayar', 's'],
      export: ['Ekspor pesanan ke CSV', 's'],
    },
  },
  tasks: {
    label: 'Tugas',
    actions: {
      view: ['Lihat tugas sendiri', 'g'],
      create: ['Buat tugas', 'g'],
      edit: ['Ubah tugas', 'g'],
      delete: ['Hapus tugas', 'g'],
      view_all: ['Lihat & kelola tugas orang lain (sesuai cakupan data)', 's'],
      view_team: ['Lihat tugas tim', 's'],
      view_department: ['Lihat tugas departemen', 's'],
    },
  },
  calendar: {
    label: 'Kalender & booking',
    actions: {
      view: ['Lihat kalender & booking', 'g'],
      book: ['Buat, ubah, batalkan booking & kirim tautan booking', 'g'],
      team: ['Lihat ketersediaan seluruh tim', 'g'],
      sync: ['Hubungkan kalender eksternal milik sendiri', 'g'],
      manage: ['Kelola jenis acara, host & unit demo', 's'],
      export: ['Ekspor booking ke CSV', 's'],
    },
  },
  catalog: {
    label: 'Katalog produk',
    actions: { view: ['Lihat produk', 'g'], manage: ['Tambah/ubah/hapus produk & varian', 's'] },
  },
  templates: {
    label: 'Template balasan & macro',
    actions: { personal: ['Pakai & kelola milik sendiri', 'g'], shared: ['Kelola yang dibagikan ke tim', 's'] },
  },
  campaigns: {
    label: 'Kampanye & status WA',
    actions: {
      view: ['Lihat kampanye, sequence, kalender', 's'],
      manage: ['Buat, kirim, jeda, hapus kampanye', 's'],
      enroll: ['Daftarkan kontak ke sequence', 'g'],
    },
  },
  lifecycle: {
    label: 'Segmen & siklus hidup',
    actions: { manage: ['Kelola segmen & aturan', 's'], settings: ['Ubah jam kirim', 'a'] },
  },
  automation: {
    label: 'Otomasi',
    actions: {
      view: ['Lihat aturan, alur, formulir & rekaman', 'g'],
      records: ['Jalankan formulir & ubah rekaman', 'g'],
      manage: ['Kelola aturan, alur, formulir', 's'],
      auto_view: ['Lihat & uji Aksi Otomatis', 's'],
      auto_manage: ['Buat/ubah/hapus Aksi Otomatis', 'a'],
    },
  },
  ai: {
    label: 'AI',
    actions: {
      use: ['Pakai copilot, saran, simulasi', 'g'],
      sources: ['Kelola sumber AI & gaya milik sendiri', 'g'],
      knowledge: ['Kelola basis pengetahuan & profil asisten', 's'],
      knowledge_delete: ['Hapus dokumen pengetahuan', 'a'],
      review_style: ['Tinjau koreksi fakta gaya', 's'],
      admin: ['Kebijakan AI, sumber workspace, harga, log permintaan', 'a'],
    },
  },
  tickets: { label: 'Tiket & komplain', actions: { view: ['Lihat tiket', 'g'], manage: ['Buat, ubah, tutup tiket', 'g'], export: ['Ekspor tiket ke CSV', 's'] } },
  analytics: { label: 'Laporan', actions: { view: ['Lihat analitik & atribusi omzet', 's'] } },
  spam: {
    label: 'Anti-spam',
    actions: { manage: ['Aturan, daftar blokir, karantina', 's'], feeds: ['Kelola sumber ancaman', 'a'] },
  },
  profanity: {
    label: 'Filter kata kasar',
    actions: {
      view: ['Lihat log deteksi & uji teks (tanpa isi pesan)', 's'],
      manage: ['Kelola kata kustom, pengecualian & pengaturan filter', 's'],
      override: ['Kirim balasan walau terdeteksi kata kasar (setelah konfirmasi)', 'g'],
    },
  },
  calls: {
    label: 'Panggilan WhatsApp',
    actions: {
      view: ['Lihat riwayat panggilan masuk (tak terjawab/ditolak)', 'g'],
      manage: ['Atur tolak otomatis, balasan & pengecualian panggilan', 's'],
    },
  },
  channels: {
    label: 'Channel',
    actions: {
      view: ['Lihat channel yang boleh diakses', 'g'],
      operate: ['Hubungkan, uji, QR, kesehatan koneksi', 's'],
      wa_manage: ['Kelola profil, privasi & grup WhatsApp', 's'],
      configure: ['Tambah/ubah/hapus channel & kredensial', 'a'],
      session_transfer: ['Ekspor/impor sesi WhatsApp', 'a'],
    },
  },
  marketing: {
    label: 'Link WA & anti-spam grup',
    actions: { manage: ['Link, widget & aturan grup', 's'] },
  },
  developers: { label: 'Developer (API & webhook)', actions: { manage: ['API key & webhook', 'a'] } },
  governance: {
    label: 'Tata kelola data',
    actions: {
      trash_view: ['Lihat folder Sampah', 's'],
      trash_manage: ['Pulihkan / hapus permanen', 'a'],
      settings: ['Kebijakan retensi', 'a'],
      audit: ['Lihat audit log', 'a'],
    },
  },
  team: {
    label: 'Tim & routing',
    actions: {
      view: ['Lihat pengaturan routing', 's'],
      manage: ['Kelola tim', 's'],
      routing: ['Ubah SLA, routing, senioritas & kapasitas', 'a'],
    },
  },
  users: {
    label: 'Pengguna & organisasi',
    actions: {
      view: ['Lihat daftar rekan & struktur divisi', 'g'],
      manage: ['Undang, ubah, nonaktifkan pengguna', 'a'],
      security: ['Reset sandi/2FA & paksa keluar', 'a'],
      divisions: ['Kelola divisi', 'a'],
      roles: ['Kelola peran & izin', 'a'],
      policy: ['Kebijakan sandi, 2FA & sesi', 'a'],
    },
  },
  notifications: { label: 'Notifikasi', actions: { manage: ['Atur bawaan notifikasi, eskalasi & email workspace', 'a'] } },
  config: {
    label: 'Konfigurasi aplikasi',
    actions: {
      view: ['Lihat menu Konfigurasi (nilai, bawaan & riwayat)', 's'],
      manage: ['Ubah semua parameter di menu Konfigurasi', 'a'],
    },
  },
  system: { label: 'Sistem', actions: { metrics: ['Lihat metrik server', 'a'], health: ['Lihat Kesehatan izin & integrasi (drift fitur ↔ izin)', 'a'] } },
} satisfies Record<string, ModuleDef>;

type Modules = typeof PERMISSION_MODULES;
export type Permission = { [M in keyof Modules]: `${M & string}.${keyof Modules[M]['actions'] & string}` }[keyof Modules];

const entries = Object.entries(PERMISSION_MODULES as Record<string, ModuleDef>).flatMap(([m, mod]) =>
  Object.entries(mod.actions).map(([a, [label, def]]) => ({ key: `${m}.${a}` as Permission, label, def })),
);
export const ALL_PERMISSIONS: Permission[] = entries.map((e) => e.key);
export const PERMISSION_DEFAULT = Object.fromEntries(entries.map((e) => [e.key, e.def])) as Record<Permission, PermissionDefault>;

export type BaseRole = 'admin' | 'supervisor' | 'agent';

export function defaultPermissions(base: BaseRole): Permission[] {
  if (base === 'admin') return [...ALL_PERMISSIONS];
  return ALL_PERMISSIONS.filter((p) => PERMISSION_DEFAULT[p] === 'g' || (base === 'supervisor' && PERMISSION_DEFAULT[p] === 's'));
}

export const DATA_SCOPES = ['own', 'division', 'division_tree', 'workspace'] as const;
export type DataScope = (typeof DATA_SCOPES)[number];
export const DATA_SCOPE_LABEL: Record<DataScope, string> = {
  own: 'Milik sendiri',
  division: 'Divisi sendiri',
  division_tree: 'Divisi + sub-divisi & bawahan',
  workspace: 'Seluruh workspace',
};

export const CHANNEL_ACCESS = ['assigned', 'selected', 'all'] as const;
export type ChannelAccess = (typeof CHANNEL_ACCESS)[number];
export const CHANNEL_ACCESS_LABEL: Record<ChannelAccess, string> = {
  assigned: 'Channel tempat ia jadi anggota',
  selected: 'Hanya channel yang dipilih di peran',
  all: 'Semua channel',
};

export const MASKABLE_FIELDS = ['phone', 'email', 'deal_value', 'cost', 'margin', 'supplier_price'] as const;
export type MaskableField = (typeof MASKABLE_FIELDS)[number];
export const MASKABLE_LABEL: Record<MaskableField, string> = {
  phone: 'Nomor telepon pelanggan',
  email: 'Email pelanggan',
  deal_value: 'Nilai deal, pesanan & omzet',
  cost: 'HPP & landed cost',
  margin: 'Margin, markup & laba kotor',
  supplier_price: 'Harga beli & penawaran pemasok',
};

export interface RoleShape {
  baseRole: BaseRole;
  level: number;
  permissions: Permission[];
  dataScope: DataScope;
  includeUnassigned: boolean;
  channelAccess: ChannelAccess;
  channelIds: string[];
  maskedFields: MaskableField[];
}

export const SYSTEM_ROLES: Record<BaseRole, RoleShape & { name: string; description: string }> = {
  admin: { name: 'Admin', description: 'Akses penuh. Tidak dapat diubah agar workspace tidak terkunci.', baseRole: 'admin', level: 100, permissions: defaultPermissions('admin'), dataScope: 'workspace', includeUnassigned: true, channelAccess: 'all', channelIds: [], maskedFields: [] },
  supervisor: { name: 'Supervisor', description: 'Semua channel, kampanye, laporan, dan pengawasan tim.', baseRole: 'supervisor', level: 50, permissions: defaultPermissions('supervisor'), dataScope: 'workspace', includeUnassigned: true, channelAccess: 'all', channelIds: [], maskedFields: [] },
  agent: { name: 'Agent', description: 'Membalas chat di channel yang ditugaskan.', baseRole: 'agent', level: 10, permissions: defaultPermissions('agent'), dataScope: 'workspace', includeUnassigned: true, channelAccess: 'assigned', channelIds: [], maskedFields: [] },
};

const pick = (keys: Permission[]) => keys;

/** Template untuk membuat peran kustom dengan cepat. */
export const ROLE_TEMPLATES: (RoleShape & { key: string; name: string; description: string })[] = [
  { ...SYSTEM_ROLES.agent, key: 'sales', name: 'Sales', description: 'Hanya prospek & chat miliknya (plus antrean belum diambil).', level: 15, dataScope: 'own', permissions: [...defaultPermissions('agent'), 'campaigns.enroll'].filter((v, i, a) => a.indexOf(v) === i) as Permission[] },
  { ...SYSTEM_ROLES.agent, key: 'cs_junior', name: 'CS Junior', description: 'Balas chat saja; nomor & email pelanggan disamarkan.', level: 5, dataScope: 'own', maskedFields: ['phone', 'email', 'deal_value'], permissions: pick(['inbox.view', 'inbox.reply', 'inbox.update', 'contacts.view', 'contacts.edit', 'tasks.view', 'tasks.create', 'tasks.edit', 'calendar.view', 'calendar.book', 'calendar.sync', 'catalog.view', 'templates.personal', 'ai.use', 'users.view', 'channels.view', 'automation.view']) },
  { ...SYSTEM_ROLES.supervisor, key: 'manager', name: 'Manajer Divisi', description: 'Melihat divisinya beserta sub-divisi & bawahan, termasuk laporan.', level: 40, dataScope: 'division_tree', channelAccess: 'assigned' },
  { ...SYSTEM_ROLES.agent, key: 'marketing', name: 'Marketing', description: 'Kampanye, segmen, link WA, dan laporan.', level: 20, channelAccess: 'all', permissions: pick(['inbox.view', 'contacts.view', 'contacts.create', 'contacts.edit', 'contacts.import', 'contacts.export', 'campaigns.view', 'campaigns.manage', 'campaigns.enroll', 'lifecycle.manage', 'marketing.manage', 'analytics.view', 'catalog.view', 'templates.personal', 'templates.shared', 'ai.use', 'users.view', 'channels.view']) },
  { ...SYSTEM_ROLES.agent, key: 'viewer', name: 'Peninjau (hanya baca)', description: 'Melihat data tanpa mengubah apa pun.', level: 2, channelAccess: 'all', permissions: pick(['inbox.view', 'contacts.view', 'pipeline.view', 'orders.view', 'tasks.view', 'calendar.view', 'catalog.view', 'analytics.view', 'users.view', 'channels.view', 'automation.view']) },
];

export interface WorkHours {
  /** IANA, mis. "Asia/Jakarta" */
  timezone: string;
  /** Kunci 0 (Minggu) … 6 (Sabtu); hari tanpa entri = libur */
  days: Record<string, [start: string, end: string] | null>;
}

export interface SecurityPolicy {
  minPasswordLength: number;
  requireUppercase: boolean;
  requireNumber: boolean;
  requireSymbol: boolean;
  /** 0 = tidak kedaluwarsa */
  passwordExpiryDays: number;
  require2fa: 'none' | 'admins' | 'all';
  sessionDays: number;
  /** 0 = tanpa batas diam */
  idleTimeoutMinutes: number;
  /** 0 = tanpa batas */
  maxSessionsPerUser: number;
}

export const DEFAULT_SECURITY_POLICY: SecurityPolicy = {
  minPasswordLength: 8,
  requireUppercase: false,
  requireNumber: false,
  requireSymbol: false,
  passwordExpiryDays: 0,
  require2fa: 'none',
  sessionDays: 30,
  idleTimeoutMinutes: 0,
  maxSessionsPerUser: 0,
};

export function passwordProblems(password: string, p: SecurityPolicy): string[] {
  const out: string[] = [];
  if (password.length < p.minPasswordLength) out.push(`minimal ${p.minPasswordLength} karakter`);
  if (p.requireUppercase && !/[A-Z]/.test(password)) out.push('wajib huruf besar');
  if (p.requireNumber && !/\d/.test(password)) out.push('wajib angka');
  if (p.requireSymbol && !/[^A-Za-z0-9]/.test(password)) out.push('wajib simbol');
  return out;
}

/** true bila `at` berada di dalam jam kerja; tanpa jadwal = selalu tersedia. */
export function isWithinWorkHours(h: WorkHours | null | undefined, at = new Date()): boolean {
  if (!h || !Object.keys(h.days ?? {}).length) return true;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: h.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  } catch {
    return true;
  }
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const day = names.indexOf(get('weekday'));
  const now = `${get('hour')}:${get('minute')}`;
  const within = (d: number, t: string) => {
    const span = h.days[String(d)];
    if (!span) return false;
    const [a, b] = span;
    return a <= b ? t >= a && t < b : t >= a; // shift malam: bagian sebelum tengah malam
  };
  if (within(day, now)) return true;
  const prev = h.days[String((day + 6) % 7)];
  return !!prev && prev[0] > prev[1] && now < prev[1]; // sisa shift malam hari sebelumnya
}
