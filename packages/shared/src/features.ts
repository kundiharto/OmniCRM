/**
 * Registri fitur — SATU sumber kebenaran "modul ↔ izin ↔ rute ↔ menu ↔ data ↔ integrasi" (ADR-0041).
 *
 * Setiap modul/fitur WAJIB terdaftar di sini. Tes `apps/api/test/features-unit.test.ts` memindai kode
 * (rute Fastify, halaman & menu web, tabel Drizzle, katalog izin) dan GAGAL bila ada yang belum terdaftar,
 * tak punya penjaga izin, atau klaim integrasinya tidak terbukti. Panel Pengaturan → "Kesehatan izin &
 * integrasi" menampilkan hasil yang sama secara langsung. Checklist: docs/feature-checklist.md.
 *
 * Murni data (tanpa dependensi) agar bisa dipakai API, web, dan tes.
 */

export type Capability = 'automation' | 'notifications' | 'segments' | 'export' | 'audit' | 'retention' | 'dataScope' | 'config' | 'publicApi';

export const CAPABILITIES: Record<Capability, { label: string; adr: string; hint: string }> = {
  automation: { label: 'Aksi Otomatis', adr: '0026', hint: 'Tabel terdeteksi otomatis dari skema DB; dikecualikan hanya lewat DENY_TABLES (rahasia/volume/infrastruktur).' },
  notifications: { label: 'Notifikasi', adr: '0030', hint: 'Jenis notifikasi di NOTIFICATION_TYPES untuk peristiwa penting fitur ini.' },
  segments: { label: 'Segmen & kampanye', adr: '0022', hint: 'Dapat dipakai sebagai kriteria segmen/sasaran kampanye.' },
  export: { label: 'Ekspor data', adr: '0023', hint: 'Ekspor CSV dipagari izin *.export dan penyamaran.' },
  audit: { label: 'Audit log', adr: '0023', hint: 'Perubahan penting tercatat lewat audit().' },
  retention: { label: 'Retensi & Sampah', adr: '0023', hint: 'Hapus ke Sampah / masa simpan dapat diatur.' },
  dataScope: { label: 'Cakupan data & penyamaran', adr: '0027', hint: 'Data difilter sesuai cakupan peran dan disamarkan sesuai peran.' },
  config: { label: 'Konfigurasi terpusat', adr: '0036', hint: 'Parameter tuning ada di registry Konfigurasi, bukan hard-code.' },
  publicApi: { label: 'API publik & webhook', adr: '0017', hint: 'Tersedia lewat API key / webhook keluar bila relevan.' },
};

/** Panduan awam per kemampuan (dipakai panel Kesehatan): artinya, menu untuk melihat kondisinya, dan cara meminta perbaikan. */
export const CAPABILITY_GUIDE: Record<Capability, { meaning: string; to: string; toLabel: string }> = {
  automation: { meaning: 'Data fitur ini bisa dipakai sebagai pemicu/kondisi/aksi di Aksi Otomatis.', to: '/automation', toLabel: 'Buka Aksi Otomatis' },
  notifications: { meaning: 'Peristiwa penting fitur ini mengirim notifikasi ke orang yang berhak.', to: '/settings/notifications', toLabel: 'Buka pengaturan Notifikasi' },
  segments: { meaning: 'Data fitur ini bisa dijadikan kriteria segmen / sasaran kampanye.', to: '/campaigns', toLabel: 'Buka Kampanye & segmen' },
  export: { meaning: 'Data bisa diekspor (CSV) oleh peran yang diberi izin, dengan penyamaran.', to: '/settings/roles', toLabel: 'Atur izin ekspor di Peran & izin' },
  audit: { meaning: 'Perubahan penting dicatat siapa-melakukan-apa di audit log.', to: '/settings/audit', toLabel: 'Buka Audit log' },
  retention: { meaning: 'Data lama bisa dihapus ke Sampah / dibersihkan otomatis sesuai masa simpan.', to: '/settings/trash', toLabel: 'Buka Sampah & retensi' },
  dataScope: { meaning: 'Data hanya terlihat sesuai cakupan peran (milik sendiri/divisi/semua) dan bisa disamarkan.', to: '/settings/roles', toLabel: 'Buka Peran & izin' },
  config: { meaning: 'Angka/aturan fitur bisa diubah dari menu Konfigurasi tanpa menyentuh kode.', to: '/settings/config', toLabel: 'Buka Konfigurasi' },
  publicApi: { meaning: 'Fitur bisa diakses sistem eksternal lewat API key / webhook.', to: '/settings/integrations', toLabel: 'Buka Developer' },
};

export type CapState = { s: 'yes' | 'na' | 'gap'; note: string; evidence?: [file: string, pattern: string] };
const yes = (note: string, file?: string, pattern?: string): CapState => ({ s: 'yes', note, ...(file ? { evidence: [file, pattern ?? '.'] as [string, string] } : {}) });
const na = (note: string): CapState => ({ s: 'na', note });
/** Celah yang DIKETAHUI & diakui. Tampil di panel kesehatan sampai ditutup; bukan alasan untuk melewatkan fitur baru. */
const gap = (note: string): CapState => ({ s: 'gap', note });

/**
 * data     = menyimpan data pelanggan/bisnis → wajib menyatakan semua kemampuan (kecuali `automation`, diturunkan dari skema).
 * module   = pengaturan/alat tanpa data pelanggan → wajib menyatakan audit, notifikasi, konfigurasi.
 * infra    = infrastruktur/identitas → tanpa kewajiban kemampuan.
 * planned  = izin sudah dicadangkan tetapi rute/halaman belum ada → izin tak terpakai diizinkan.
 */
export type FeatureKind = 'data' | 'module' | 'infra' | 'planned';

export const REQUIRED_CAPS: Record<FeatureKind, Capability[]> = {
  data: ['notifications', 'segments', 'export', 'audit', 'retention', 'dataScope', 'config', 'publicApi'],
  module: ['audit', 'notifications', 'config'],
  infra: [],
  planned: [],
};

export interface MenuEntry {
  /** Tautan menu/tab persis seperti di kode web */
  to: string;
  /** Izin yang memunculkan menu; null = sengaja terbuka untuk semua yang login (alasan di `why`) */
  perm: string | null;
  why?: string;
}

export interface FeatureDef {
  id: string;
  label: string;
  kind: FeatureKind;
  adr?: string;
  /** Modul di PERMISSION_MODULES yang dimiliki fitur ini (tiap modul dimiliki tepat satu fitur) */
  perms: string[];
  /** Izin yang sengaja belum dipakai kode (rancangan). Tes gagal bila ternyata sudah dipakai → hapus dari daftar. */
  plannedPerms?: string[];
  /** Berkas di apps/api/src/routes (atau jalur relatif apps/api/src bila memuat '/') */
  routes: string[];
  /** Rute TANPA sesi staf, aman by design: "METODE /path" → mekanisme pengamannya */
  publicRoutes?: Record<string, string>;
  /** Rute yang cukup login (tanpa izin spesifik): "METODE /path" → alasan */
  sessionRoutes?: Record<string, string>;
  /** Berkas di apps/web/src/pages */
  pages: string[];
  menu?: MenuEntry[];
  /** Nama tabel DB; akhiran `*` = awalan */
  tables: string[];
  /** Pola regex 'METODE /path' (tanpa prefiks /api) yang dicatat OTOMATIS ke audit log saat sukses (services/audit.ts installAutoAudit). Pakai untuk menutup celah audit tanpa mengubah tiap rute. */
  autoAudit?: string[];
  caps?: Partial<Record<Capability, CapState>>;
}

const N = (note: string) => na(note);
const NOTIF = (key: string) => yes(`jenis notifikasi '${key}'`, 'packages/shared/src/notifications.ts', `'${key}'`);
const SCOPE = (file: string) => yes('data difilter cakupan peran', `apps/api/src/routes/${file}`, 'scope|visibleChannelIds|loadAccessibleConversation|assertContactAccess');
const AUDIT = (file: string, pattern = 'audit\\(') => yes('mutasi penting tercatat', `apps/api/src/routes/${file}`, pattern);

export const FEATURES: FeatureDef[] = [
  {
    id: 'inbox', label: 'Inbox & percakapan', kind: 'data', adr: '0003', perms: ['inbox'],
    routes: ['conversations.ts', 'start-conversation.ts', 'whatsapp.ts'],
    pages: ['Inbox.tsx'], menu: [{ to: '/inbox', perm: 'inbox.view' }],
    tables: ['conversations', 'messages', 'assignment_log'],
    autoAudit: ['^PATCH /conversations/:id$', '^DELETE /messages/:id$', '^PATCH /messages/:id$', '^POST /conversations/start$', '^POST /messages/:id/forward$', '^POST /conversations/:id/snooze$', '^POST /conversations/:id/spam$'],
    caps: {
      notifications: NOTIF('message.mine'), segments: N('segmen menyasar kontak, bukan percakapan'), export: N('percakapan tidak diekspor; ekspor ada di Kontak'),
      audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'),
      retention: yes('Sampah & retensi pesan', 'apps/api/src/routes/governance.ts', 'trash'), dataScope: SCOPE('conversations.ts'),
      config: yes('jam tenang, SLA & eskalasi', 'packages/shared/src/settings.ts', 'notif\\.'), publicApi: yes('kirim & baca pesan lewat API publik', 'apps/api/src/routes/public-api.ts', "'/messages'"),
    },
  },
  {
    id: 'collab', label: 'Template, macro & kolaborasi tim', kind: 'module', perms: ['templates'],
    routes: ['collab.ts'], pages: [], tables: ['canned_responses', 'macros', 'message_templates'],
    autoAudit: ['^(POST|PUT|DELETE) /macros'],
    caps: { audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'), notifications: NOTIF('mention'), config: N('tidak ada parameter tuning') },
  },
  {
    id: 'contacts', label: 'Kontak, relasi & sinkron kontak', kind: 'data', adr: '0040', perms: ['contacts'],
    routes: ['contacts.ts', 'contact-review.ts', 'contact-sync.ts', 'crm.ts', 'crm-plus.ts', 'smart.ts'],
    sessionRoutes: {
      'GET /lead-statuses': 'daftar rujukan untuk dropdown; tanpa data pelanggan', 'GET /contact-fields': 'definisi field untuk form (bukan nilai)',
      'GET /contact-fields/presets': 'daftar paket bawaan', 'GET /tags': 'daftar tag untuk filter', 'GET /pipeline-stages': 'daftar tahap untuk dropdown', 'GET /canned': 'balasan cepat milik/dibagikan ke pengguna sendiri',
    },
    pages: ['Contacts.tsx', 'ContactFields.tsx'], menu: [{ to: '/contacts', perm: 'contacts.view' }, { to: '/settings/contact-sync', perm: 'contacts.sync' }, { to: '/settings/fields', perm: 'contacts.fields' }],
    tables: ['contacts', 'contact_*', 'companies', 'tags', 'lead_statuses'],
    caps: {
      notifications: NOTIF('contact.decision'), segments: yes('kriteria segmen', 'apps/api/src/services/segments.ts', 'contact'), export: yes('CSV dipagari contacts.export', 'apps/api/src/routes/contacts.ts', "contacts\\.export"),
      audit: AUDIT('contacts.ts'), retention: yes('Sampah & anonimisasi', 'apps/api/src/routes/governance.ts', 'anonymi|trash'), dataScope: SCOPE('contacts.ts'),
      config: yes('kebijakan kontak baru dari chat', 'packages/shared/src/settings.ts', "group: 'kontak'"), publicApi: yes('CRUD kontak lewat API publik', 'apps/api/src/routes/public-api.ts', "'/contacts'"),
    },
  },
  {
    id: 'pipeline', label: 'Pipeline & deal', kind: 'data', perms: ['pipeline'], routes: [], pages: ['Pipeline.tsx'], menu: [{ to: '/pipeline', perm: 'pipeline.view' }],
    tables: ['pipelines', 'pipeline_stages', 'deals'],
    caps: {
      notifications: NOTIF('deal.stage'), segments: N('segmen menyasar kontak'), export: N('belum ada ekspor deal'), audit: AUDIT('crm-plus.ts'), retention: N('deal dihapus hanya oleh peran berizin pipeline.delete dan tercatat di audit; riwayat deal dipakai laporan, jadi tidak dibersihkan otomatis'),
      dataScope: SCOPE('crm-plus.ts'), config: N('tidak ada parameter tuning'), publicApi: yes('GET /deals (scope deals:read)', 'apps/api/src/routes/public-api.ts', "'/deals'"),
    },
  },
  {
    id: 'tasks', label: 'Tugas', kind: 'data', adr: '0031', perms: ['tasks'], routes: ['tasks-products.ts'], pages: ['Tasks.tsx'], menu: [{ to: '/tasks', perm: 'tasks.view' }],
    tables: ['tasks'],
    autoAudit: ['^(POST|PATCH|DELETE) /tasks'],
    caps: {
      notifications: NOTIF('task.due'), segments: N('segmen menyasar kontak'), export: N('belum ada ekspor tugas'), audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'), retention: yes('masa simpan diatur di Konfigurasi → Retensi (0 = simpan selamanya)', 'packages/shared/src/settings.ts', 'tasksDoneDays'),
      dataScope: SCOPE('tasks-products.ts'), config: yes('masa simpan diatur di Konfigurasi → Retensi (0 = simpan selamanya)', 'packages/shared/src/settings.ts', 'tasksDoneDays'), publicApi: yes('GET /tasks (scope tasks:read)', 'apps/api/src/routes/public-api.ts', "'/tasks'"),
    },
  },
  {
    id: 'commerce', label: 'Katalog & pesanan', kind: 'data', adr: '0039', perms: ['orders', 'catalog'], routes: ['commerce.ts'],
    publicRoutes: { 'POST /hooks/qrisly/:token': 'token rahasia per workspace pada URL webhook penyedia pembayaran' },
    pages: ['Catalog.tsx', 'CommerceSettings.tsx'], menu: [{ to: '/catalog', perm: 'catalog.view' }, { to: '/settings/commerce', perm: 'developers.manage' }],
    tables: ['orders', 'order_items', 'payments', 'products', 'product_variants'],
    caps: {
      notifications: NOTIF('order.paid'), segments: N('segmen menyasar kontak'), export: yes('CSV dipagari orders.export + cakupan workspace + penyamaran', 'apps/api/src/routes/commerce.ts', 'orders\\.export'), audit: AUDIT('commerce.ts'), retention: N('catatan transaksi/keuangan sengaja tidak dihapus otomatis; pembatalan memakai status pesanan'),
      dataScope: SCOPE('commerce.ts'), config: N('tidak ada parameter tuning selain kredensial'), publicApi: yes('GET /orders (scope orders:read)', 'apps/api/src/routes/public-api.ts', "'/orders'"),
    },
  },
  {
    id: 'calendar', label: 'Kalender & booking', kind: 'data', adr: '0032', perms: ['calendar'],
    routes: ['calendar.ts', 'calendar-sync.ts', 'calendar-ai.ts', 'booking-public.ts'],
    publicRoutes: {
      'GET /book/link/:token': 'token booking acak per tautan', 'GET /book/link/:token/slots': 'token booking acak', 'POST /book/link/:token': 'token booking acak + anti-spam',
      'GET /book/event/:id': 'halaman jenis acara yang sengaja dipublikasikan', 'GET /book/event/:id/slots': 'jenis acara publik', 'POST /book/event/:id': 'jenis acara publik + anti-spam',
      'GET /book/manage/:token': 'token kelola booking acak', 'GET /book/manage/:token/slots': 'token kelola', 'POST /book/manage/:token/reschedule': 'token kelola',
      'POST /book/manage/:token/cancel': 'token kelola', 'GET /book/manage/:token/event.ics': 'token kelola',
      'POST /calendar/push/google': 'ID & token kanal rahasia dari Google', 'POST /calendar/push/microsoft': 'subscriptionId + clientState rahasia dari Microsoft',
      'GET /calendar/feed/:file': 'token feed ICS privat per pengguna',
    },
    pages: ['Calendar.tsx', 'BookingPublic.tsx'], menu: [{ to: '/calendar', perm: 'calendar.view' }],
    tables: ['booking_*', 'bookings', 'calendar_*', 'event_types', 'event_type_*', 'external_*'],
    caps: {
      automation: N('semua tabel sengaja dikecualikan dari Aksi Otomatis (ADR-0032): berisi kredensial, token & jadwal pribadi; perubahan booking hanya lewat services/booking.ts'),
      notifications: NOTIF('booking.new'), segments: yes('filter bookedWithinDays / neverBooked', 'apps/api/src/services/segments.ts', 'neverBooked'), export: yes('CSV dipagari calendar.export + cakupan workspace + penyamaran', 'apps/api/src/routes/calendar.ts', 'calendar\\.export'), audit: AUDIT('calendar.ts'),
      retention: yes('masa simpan diatur di Konfigurasi → Retensi (0 = simpan selamanya)', 'packages/shared/src/settings.ts', 'bookingsPastDays'), dataScope: SCOPE('calendar.ts'), config: yes('aturan jadwal & teks pesan', 'packages/shared/src/settings.ts', "group: 'booking'"), publicApi: yes('GET /bookings (scope bookings:read)', 'apps/api/src/routes/public-api.ts', "'/bookings'"),
    },
  },
  {
    id: 'campaigns', label: 'Kampanye, sequence & siklus hidup', kind: 'data', adr: '0015', perms: ['campaigns', 'lifecycle'], routes: ['campaigns.ts', 'lifecycle.ts'],
    pages: ['Campaigns.tsx', 'Lifecycle.tsx'], menu: [{ to: '/campaigns', perm: 'campaigns.view' }],
    tables: ['campaigns', 'campaign_recipients', 'sequences', 'sequence_enrollments', 'status_posts', 'segments', 'lifecycle_rules', 'lifecycle_runs'],
    caps: {
      notifications: NOTIF('campaign.failed'), segments: yes('mesin segmen', 'apps/api/src/services/segments.ts', 'segment'), export: N('laporan kampanye dilihat di aplikasi'), audit: AUDIT('lifecycle.ts'),
      retention: N('riwayat kampanye dipakai laporan & bukti consent; tidak dihapus otomatis'), dataScope: SCOPE('campaigns.ts'), config: yes('batas frekuensi & jam tenang', 'packages/shared/src/settings.ts', "group: 'kampanye'"), publicApi: yes('siaran lewat API publik', 'apps/api/src/routes/public-api.ts', "'/broadcasts'"),
    },
  },
  {
    id: 'automation', label: 'Otomasi & Aksi Otomatis', kind: 'data', adr: '0026', perms: ['automation'], routes: ['automation.ts', 'auto.ts', 'quickstart.ts'],
    publicRoutes: { 'POST /auto/hook/:token': 'token rahasia per webhook masuk Aksi Otomatis' },
    sessionRoutes: {},
    pages: ['Automation.tsx', 'AutoActions.tsx', 'Quickstart.tsx'], menu: [{ to: '/automation', perm: 'automation.view' }],
    tables: ['automation_rules', 'automation_runs', 'auto_*', 'flows', 'flow_sessions', 'service_forms', 'service_records'],
    caps: {
      notifications: NOTIF('automation.paused'), segments: N('otomasi bereaksi pada data, bukan sasaran'), export: N('tidak diekspor'), audit: AUDIT('auto.ts'), retention: yes('log run 90 hari & event 3 hari dirotasi (angka masih hard-code, belum di Konfigurasi)', 'apps/api/src/services/auto-engine.ts', 'delete from auto_runs'),
      dataScope: SCOPE('automation.ts'), config: yes('pengaman rantai aturan', 'packages/shared/src/settings.ts', "group: 'otomasi'"), publicApi: yes('webhook masuk', 'apps/api/src/routes/auto.ts', 'hook'),
    },
  },
  {
    id: 'ai', label: 'AI (copilot, agen, pengetahuan, gaya, alat)', kind: 'data', adr: '0007', perms: ['ai'],
    routes: ['ai.ts', 'ai-agents.ts', 'ai-tools.ts', 'ai-feedback.ts', 'smart-ai.ts', 'style.ts'],
    pages: ['AI.tsx', 'AIAgents.tsx', 'AIEvaluations.tsx', 'AIStyle.tsx', 'AITools.tsx'], menu: [{ to: '/ai', perm: 'ai.use' }],
    tables: ['ai_*', 'kb_*', 'agent_style_*'],
    caps: {
      notifications: NOTIF('ai.spike'), segments: N('AI tidak menjadi sasaran segmen'), export: N('log AI tidak diekspor'), audit: AUDIT('ai-tools.ts'), retention: yes('log AI dirotasi', 'apps/api/src/services/ops.ts', 'ai_requests'),
      dataScope: SCOPE('ai.ts'), config: yes('kuota & efisiensi AI', 'packages/shared/src/settings.ts', "group: 'ai'"), publicApi: N('AI dipakai internal'),
    },
  },
  {
    id: 'tickets', label: 'Tiket & komplain', kind: 'data', adr: '0038', perms: ['tickets'], routes: ['tickets.ts'], pages: ['Tickets.tsx'], menu: [{ to: '/tickets', perm: 'tickets.view' }],
    tables: ['tickets', 'ticket_events', 'csat_responses'],
    autoAudit: ['^(POST|PATCH) /tickets'],
    caps: {
      notifications: NOTIF('ticket.new'), segments: N('segmen menyasar kontak'), export: yes('CSV dipagari tickets.export + cakupan workspace + penyamaran', 'apps/api/src/routes/tickets.ts', 'tickets\\.export'), audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'),
      retention: yes('masa simpan diatur di Konfigurasi → Retensi (0 = simpan selamanya)', 'packages/shared/src/settings.ts', 'ticketsClosedDays'), dataScope: SCOPE('tickets.ts'), config: yes('batas waktu & pembuatan otomatis', 'packages/shared/src/settings.ts', "group: 'tiket'"), publicApi: yes('GET /tickets (scope tickets:read)', 'apps/api/src/routes/public-api.ts', "'/tickets'"),
    },
  },
  {
    id: 'analytics', label: 'Laporan, atribusi & iklan', kind: 'module', adr: '0039', perms: ['analytics'], routes: ['analytics.ts', 'growth.ts', 'tracker.ts', 'ads.ts'],
    publicRoutes: { 'GET /tracker/:file': 'skrip pelacak publik statis', 'POST /tracker/:key/e': 'kunci pelacak publik per situs; hanya menulis peristiwa' },
    pages: ['Analytics.tsx', 'AdsSettings.tsx'], menu: [{ to: '/analytics', perm: 'analytics.view' }, { to: '/settings/ads', perm: 'developers.manage' }],
    tables: ['ad_conversions', 'ad_spend', 'tracker_events'],
    caps: { audit: AUDIT('ads.ts'), notifications: N('laporan tidak memicu notifikasi'), config: N('tidak ada parameter tuning') },
  },
  {
    id: 'spam', label: 'Anti-spam & moderasi grup', kind: 'module', adr: '0019', perms: ['spam'], routes: ['spam.ts'], pages: ['AntiSpam.tsx', 'SpamShield.tsx'],
    tables: ['spam_*', 'group_*'],
    autoAudit: ['^(POST|PATCH|DELETE) /spam/(?!test)'],
    caps: { audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'), notifications: NOTIF('spam.group'), config: yes('batas moderator grup', 'packages/shared/src/settings.ts', "group: 'grup'") },
  },
  {
    id: 'profanity', label: 'Filter kata kasar', kind: 'module', adr: '0042', perms: ['profanity'], routes: ['profanity.ts'], pages: ['ProfanitySettings.tsx'],
    menu: [{ to: '/settings/profanity', perm: 'profanity.view' }], tables: ['profanity_*'],
    caps: {
      audit: AUDIT('profanity.ts', "audit\\("), notifications: NOTIF('profanity.detected'),
      config: yes('aksi, ambang & kecermatan per workspace', 'packages/shared/src/settings.ts', "group: 'katakasar'"),
    },
  },
  {
    id: 'calls', label: 'Panggilan WhatsApp', kind: 'module', adr: '0047', perms: ['calls'], routes: ['calls.ts'], pages: ['CallsSettings.tsx'],
    menu: [{ to: '/settings/calls', perm: 'calls.view' }], tables: ['call_events'],
    caps: {
      audit: AUDIT('calls.ts', "audit\\("), notifications: NOTIF('call.missed'),
      config: yes('tolak otomatis, balasan, jeda & pengecualian', 'packages/shared/src/settings.ts', "group: 'panggilan'"),
    },
  },
  {
    id: 'channels', label: 'Channel & koneksi WhatsApp', kind: 'module', adr: '0014', perms: ['channels'], routes: ['channels.ts', 'wa-session.ts', 'livechat.ts', 'webhooks.ts', 'wa-business.ts'],
    publicRoutes: {
      'POST /livechat/:channelId/session': 'widget live chat publik; id channel + anti-spam', 'POST /livechat/:channelId/messages': 'sesi livechat pengunjung', 'GET /livechat/:channelId/messages': 'sesi livechat pengunjung',
      'GET /livechat/:channelId/widget.js': 'skrip widget publik statis', 'GET /webhooks/:type/:id': 'verifikasi webhook penyedia (token verifikasi)', 'POST /webhooks/:type/:id': 'tanda tangan webhook penyedia diverifikasi',
      'GET /public-files/:exp/:sig/*': 'URL bertanda tangan HMAC berkedaluwarsa',
    },
    pages: ['WhatsAppManage.tsx'], menu: [{ to: '/settings/channels', perm: null, why: 'daftar dibatasi per akses channel di server (channels.view)' }, { to: '/settings/whatsapp', perm: 'channels.wa_manage' }],
    tables: ['channels', 'channel_members', 'wa_auth_keys', 'wa_labels', 'wa_label_chats'],
    caps: { audit: AUDIT('wa-session.ts'), notifications: NOTIF('channel.disconnected'), config: yes('mode sinkron label', 'packages/shared/src/settings.ts', "group: 'walabel'") },
  },
  {
    id: 'developers', label: 'Integrasi, API & link WhatsApp', kind: 'module', adr: '0017', perms: ['developers', 'marketing'], routes: ['integrations.ts', 'public-api.ts', 'public-api-v1.ts'],
    publicRoutes: {
      'GET /widget/:id.js': 'skrip widget publik statis',
      ...Object.fromEntries(
        ['GET /me', 'GET /channels', 'POST /messages', 'GET /messages/:id', 'GET /contacts', 'GET /contacts/:id', 'POST /contacts', 'PATCH /contacts/:id', 'GET /conversations', 'GET /conversations/:id/messages', 'POST /broadcasts', 'GET /broadcasts/:id', 'POST /otp', 'POST /numbers/check', 'GET /groups', 'POST /groups/messages', 'GET /webhooks', 'POST /webhooks', 'DELETE /webhooks/:id', 'GET /openapi.json', 'GET /deals', 'GET /tasks', 'GET /orders', 'GET /bookings', 'GET /tickets'].map((r) => [r, 'API key (Bearer) per workspace + kuota; bukan sesi staf']),
      ),
    },
    pages: ['Developer.tsx', 'Integrations.tsx'], menu: [{ to: '/settings/links', perm: 'marketing.manage' }, { to: '/settings/integrations', perm: 'developers.manage' }],
    tables: ['api_keys', 'api_request_log', 'webhooks', 'webhook_deliveries', 'webhook_events', 'wa_links', 'workspace_integrations'],
    caps: { audit: AUDIT('integrations.ts'), notifications: N('belum ada peristiwa notifikasi'), config: yes('kuota API publik', 'packages/shared/src/settings.ts', "group: 'api'") },
  },
  {
    id: 'erp-panel', label: 'Panel ERP di chat (ClickERP)', kind: 'module', adr: '0051', perms: [], routes: ['erp-panel.ts'], pages: ['ErpSettings.tsx'],
    menu: [{ to: '/settings/erp', perm: 'developers.manage' }], tables: [],
    caps: { audit: AUDIT('erp-panel.ts'), notifications: N('data dibaca langsung saat panel dibuka; tidak ada peristiwa yang disimpan'), config: N('tidak ada parameter tuning selain sambungan') },
  },
  {
    id: 'governance', label: 'Tata kelola data (Sampah, retensi, audit)', kind: 'module', adr: '0023', perms: ['governance'], routes: ['governance.ts'], pages: ['Governance.tsx'],
    menu: [{ to: '/settings/trash', perm: 'governance.trash_view' }, { to: '/settings/audit', perm: 'governance.audit' }],
    tables: ['governance_settings', 'audit_logs'],
    caps: { audit: AUDIT('governance.ts'), notifications: N('belum ada peristiwa notifikasi'), config: yes('retensi data', 'packages/shared/src/settings.ts', "group: 'retensi'") },
  },
  {
    id: 'team', label: 'Tim, routing & SLA', kind: 'module', adr: '0024', perms: ['team'], routes: [], pages: ['TeamRouting.tsx'], menu: [{ to: '/settings/routing', perm: 'team.view' }],
    tables: ['teams', 'team_members', 'orchestration_settings'],
    autoAudit: ['^PUT /orchestration', '^(POST|PUT|DELETE) /teams', '^PATCH /users/:id/orchestration'],
    caps: { audit: yes('dicatat otomatis oleh pengait audit terpusat', 'apps/api/src/services/audit.ts', 'installAutoAudit'), notifications: NOTIF('sla.breached'), config: yes('SLA & eskalasi', 'packages/shared/src/settings.ts', 'notif') },
  },
  {
    id: 'org', label: 'Pengguna, divisi, peran & keamanan', kind: 'infra', adr: '0027', perms: ['users'],
    routes: ['users.ts', 'org.ts', 'auth.ts'],
    publicRoutes: { 'POST /auth/login': 'kredensial + pembatasan percobaan + 2FA; menerbitkan sesi', 'POST /auth/logout': 'hanya menghapus sesi milik cookie sendiri', 'POST /auth/invite/info': 'token undangan acak sekali pakai', 'POST /auth/invite/accept': 'token undangan acak sekali pakai' },
    sessionRoutes: {
      'GET /me': 'profil sendiri', 'PATCH /me': 'profil sendiri', 'POST /me/password': 'sandi sendiri', 'GET /me/sessions': 'sesi sendiri', 'POST /me/sessions/revoke': 'sesi sendiri',
      'POST /me/2fa/setup': '2FA sendiri', 'POST /me/2fa/enable': '2FA sendiri', 'POST /me/2fa/disable': '2FA sendiri', 'GET /org/address': 'alamat bisnis untuk form (baca saja)',
    },
    pages: ['Account.tsx', 'Login.tsx', 'Settings.tsx', 'org/Roles.tsx', 'org/Users.tsx', 'org/Divisions.tsx', 'org/Security.tsx', 'org/BusinessAddress.tsx'],
    menu: [
      { to: '/settings', perm: null, why: 'pintu ke tab Pengaturan; tiap tab dipagari izinnya sendiri' }, { to: '/settings/profile', perm: null, why: 'profil sendiri' }, { to: '/settings/team', perm: 'users.view' }, { to: '/settings/divisions', perm: 'users.view' },
      { to: '/settings/roles', perm: 'users.roles' }, { to: '/settings/security', perm: 'users.policy' }, { to: '/settings/address', perm: 'users.policy' },
      { to: '/settings/canned', perm: null, why: 'balasan cepat pribadi' }, { to: '/settings/macros', perm: null, why: 'macro pribadi' },
    ],
    tables: ['users', 'roles', 'divisions', 'sessions', 'workspaces'],
  },
  {
    id: 'notifications', label: 'Notifikasi', kind: 'module', adr: '0030', perms: ['notifications'], routes: ['notifications.ts'], pages: ['NotificationSettings.tsx'],
    menu: [{ to: '/settings/notifications', perm: null, why: 'preferensi pribadi' }],
    sessionRoutes: Object.fromEntries(
      ['GET /notifications', 'GET /notifications/unread-count', 'POST /notifications/read', 'POST /notifications/:id/unread', 'POST /notifications/:id/snooze', 'GET /notifications/preferences', 'PUT /notifications/preferences', 'GET /notifications/digest/preview', 'GET /notifications/mutes', 'POST /notifications/mutes', 'DELETE /notifications/mutes', 'GET /notifications/push', 'POST /notifications/push/subscribe', 'POST /notifications/push/unsubscribe', 'POST /notifications/push/test']
        .map((r) => [r, 'notifikasi milik pengguna sendiri']),
    ),
    tables: ['notification*', 'push_subscriptions'],
    caps: { audit: AUDIT('notifications.ts'), notifications: yes('pusat notifikasi itu sendiri', 'packages/shared/src/notifications.ts', 'NOTIFICATION_TYPES'), config: yes('anti-banjir & jeda email', 'packages/shared/src/settings.ts', "group: 'notifikasi'") },
  },
  {
    id: 'config', label: 'Konfigurasi terpusat', kind: 'module', adr: '0036', perms: ['config'], routes: ['settings.ts'], pages: ['ConfigSettings.tsx'], menu: [{ to: '/settings/config', perm: 'config.view' }],
    tables: ['app_settings', 'app_settings_history'],
    caps: { audit: AUDIT('settings.ts'), notifications: N('perubahan tercatat di riwayat Konfigurasi'), config: yes('registry itu sendiri', 'packages/shared/src/settings.ts', 'SETTINGS_REGISTRY') },
  },
  {
    id: 'system', label: 'Sistem: kesehatan, wilayah & berkas', kind: 'infra', adr: '0041', perms: ['system'], routes: ['feature-health.ts', 'files.ts', 'regions.ts', 'dev.ts', 'services/ops.ts'],
    publicRoutes: { 'GET /health/ready': 'probe liveness/readiness tanpa data pelanggan' },
    sessionRoutes: {
      'POST /uploads': 'unggahan milik workspace pengguna; akses berkas lewat URL bertanda tangan', 'GET /files/*': 'berkas dicek kepemilikan workspace',
      'POST /simulator/inbound': 'hanya aktif di pengembangan (ENABLE_SIMULATOR)',
      'POST /simulator/call': 'hanya aktif di pengembangan (ENABLE_SIMULATOR)',
      ...Object.fromEntries(['GET /regions', 'GET /regions/meta', 'GET /regions/search', 'GET /regions/labels', 'GET /regions/postal/:postal', 'GET /regions/:code'].map((r) => [r, 'data wilayah publik Indonesia (bukan data pelanggan)'])),
    },
    pages: ['org/Health.tsx'], tables: ['regions', 'region_meta'],
    menu: [{ to: '/settings/health', perm: 'system.health' }],
  },
];

/** Tabel/rute infrastruktur bukan-fitur yang tak perlu didaftarkan (tak ada saat ini; dibiarkan eksplisit). */
export const FEATURE_BY_ID = Object.fromEntries(FEATURES.map((f) => [f.id, f])) as Record<string, FeatureDef>;

export const tableMatches = (pattern: string, table: string) => (pattern.endsWith('*') ? table.startsWith(pattern.slice(0, -1)) : pattern === table);
export const featureOfTable = (table: string) => FEATURES.filter((f) => f.tables.some((p) => tableMatches(p, table)));
export const featureOfPermModule = (mod: string) => FEATURES.filter((f) => f.perms.includes(mod));
export const featureOfPermission = (perm: string) => featureOfPermModule(perm.split('.')[0]!)[0];
