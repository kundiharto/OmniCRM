/**
 * Indeks Pencarian Menu (ADR-0044) — satu sumber untuk palette pencarian global (Cmd/Ctrl+K).
 *
 * - Halaman  : `MENU_PAGES` (nama, deskripsi, sinonim, izin). Dijaga tes `apps/web/test/menu-search.test.tsx`:
 *              setiap tautan menu/rute di kode web WAJIB punya entri di sini dan sebaliknya (anti-basi),
 *              izinnya harus sama dengan registry fitur (features.ts → menu).
 * - Opsi     : DITURUNKAN otomatis dari `SETTINGS_REGISTRY` (+ `SETTING_GROUPS`) — menambah parameter Konfigurasi
 *              otomatis dapat dicari, tanpa daftar kedua.
 * - Aksi     : `MENU_ACTIONS` = tautan dalam (`?do=…`, ADR-0034) ke form "buat baru".
 *
 * Murni data + fungsi (tanpa DOM/React) agar dapat diuji tanpa browser.
 */
import type { Permission } from './permissions.ts';
import { SETTINGS_REGISTRY, SETTING_GROUPS } from './settings.ts';

export type SearchKind = 'page' | 'setting' | 'action';

export interface SearchEntry {
  id: string;
  kind: SearchKind;
  title: string;
  /** Jalur menu (breadcrumb) TANPA judul entri itu sendiri, mis. ['Pengaturan', 'Konfigurasi', 'Alat AI'] */
  path: string[];
  description: string;
  /** Kata tambahan/sinonim yang boleh dicari tetapi tidak ditampilkan */
  keywords: string[];
  /** Tujuan navigasi (boleh memuat ?query) */
  to: string;
  /** Salah satu izin ini cukup; kosong = semua yang login */
  perm: Permission[];
}

interface PageDef {
  to: string;
  title: string;
  path?: string[];
  description: string;
  keywords?: string;
  /** Salah satu cukup */
  perm?: Permission | Permission[];
}

const P = (d: PageDef): SearchEntry => ({
  id: `page:${d.to}`,
  kind: 'page',
  title: d.title,
  path: d.path ?? [],
  description: d.description,
  keywords: d.keywords ? d.keywords.split(',').map((s) => s.trim()).filter(Boolean) : [],
  to: d.to,
  perm: d.perm === undefined ? [] : Array.isArray(d.perm) ? d.perm : [d.perm],
});

const SET = ['Pengaturan'];
const AI = ['AI'];
const AUTO = ['Otomasi'];
const CAMP = ['Kampanye'];
const CAL = ['Kalender'];

/** Halaman & tab. Urutan = urutan menu. */
export const MENU_PAGES: SearchEntry[] = [
  P({ to: '/inbox', title: 'Inbox', description: 'Kotak masuk percakapan semua channel (WhatsApp, Instagram, email, live chat): balas pelanggan, alihkan ke agen, tandai selesai.', keywords: 'chat, pesan, percakapan, balas, obrolan, wa, whatsapp, conversation, livechat', perm: 'inbox.view' }),
  P({ to: '/notifications', title: 'Notifikasi', description: 'Daftar semua pemberitahuan untuk Anda: pesan baru, mention, tugas jatuh tempo, persetujuan, dan peringatan sistem.', keywords: 'pemberitahuan, lonceng, bell, alert, pengingat, notif' }),
  P({ to: '/contacts', title: 'Kontak', description: 'Daftar pelanggan dan calon pelanggan: cari, filter, impor/ekspor, tag, status prospek, relasi antar-kontak, dan gabung duplikat.', keywords: 'pelanggan, customer, lead, prospek, crm, nomor, telepon, ekspor, impor, csv, duplikat', perm: 'contacts.view' }),
  P({ to: '/pipeline', title: 'Pipeline', description: 'Papan kanban deal penjualan per tahap: pindahkan deal, atur nilai dan penanggung jawab.', keywords: 'deal, penjualan, sales, kanban, funnel, tahap, peluang, prospek', perm: 'pipeline.view' }),
  P({ to: '/tasks', title: 'Tugas', description: 'Daftar tugas tim dan tindak lanjut pelanggan lengkap dengan tenggat dan penanggung jawab.', keywords: 'todo, to-do, pekerjaan, tenggat, deadline, follow up, tindak lanjut, pengingat', perm: 'tasks.view' }),
  P({ to: '/tickets', title: 'Tiket', description: 'Tiket komplain dan permintaan bantuan pelanggan beserta prioritas, SLA, dan status penyelesaian.', keywords: 'komplain, keluhan, helpdesk, support, bantuan, masalah, sla, ticket', perm: 'tickets.view' }),
  P({ to: '/calendar', title: 'Kalender', description: 'Jadwal booking dan janji temu pelanggan, lengkap dengan jenis acara, tim, dan sinkronisasi kalender eksternal.', keywords: 'jadwal, booking, janji, appointment, agenda, reservasi', perm: 'calendar.view' }),
  P({ to: '/catalog', title: 'Katalog', description: 'Katalog produk dan varian: harga, stok, foto, dan pesanan pelanggan.', keywords: 'produk, barang, harga, stok, varian, pesanan, order, toko, product, jualan', perm: 'catalog.view' }),
  P({ to: '/campaigns', title: 'Kampanye', description: 'Pesan massal dan pemasaran: blast, follow-up berurutan, status WhatsApp, segmen, dan otomasi siklus hidup pelanggan.', keywords: 'blast, broadcast, promosi, marketing, pemasaran, kirim massal', perm: 'campaigns.view' }),
  P({ to: '/analytics', title: 'Analitik', description: 'Laporan kinerja: corong penjualan, pertumbuhan, ROAS iklan, dan metrik percakapan.', keywords: 'laporan, report, statistik, grafik, funnel, roas, iklan, ads, performa', perm: 'analytics.view' }),
  P({ to: '/automation', title: 'Otomasi', description: 'Balasan otomatis, alur percakapan, formulir layanan, aksi otomatis, dan anti-spam.', keywords: 'automation, bot, robot, workflow, otomatis', perm: 'automation.view' }),
  P({ to: '/ai', title: 'AI', description: 'Asisten AI: profil asisten, pengetahuan, agen spesialis, alat, kebijakan, dan pemakaian token.', keywords: 'kecerdasan buatan, chatbot, gpt, llm, auto-pilot, autopilot, copilot, asisten', perm: 'ai.use' }),
  P({ to: '/settings', title: 'Pengaturan', description: 'Pengaturan akun, channel, pengguna, keamanan, konfigurasi terpusat, dan integrasi.', keywords: 'setting, settings, konfigurasi, preferensi, opsi' }),

  // Kalender
  P({ to: '/calendar/team', title: 'Tim', path: CAL, description: 'Jadwal seluruh anggota tim dalam satu tampilan untuk melihat ketersediaan.', keywords: 'ketersediaan, availability, jadwal tim', perm: 'calendar.team' }),
  P({ to: '/calendar/types', title: 'Jenis acara', path: CAL, description: 'Atur jenis acara booking: durasi, buffer, jam kerja, zona waktu, pengingat, dan tautan booking publik.', keywords: 'event type, durasi, buffer, jam kerja, tautan booking, link booking, pengingat', perm: 'calendar.view' }),
  P({ to: '/calendar/sync', title: 'Sinkronisasi', path: CAL, description: 'Hubungkan Google Calendar, Microsoft Outlook, atau CalDAV agar jadwal dua arah.', keywords: 'google calendar, outlook, caldav, ical, hubungkan kalender', perm: 'calendar.sync' }),

  // Kampanye
  P({ to: '/campaigns/blasts', title: 'Blast', path: CAMP, description: 'Kirim pesan massal ke segmen kontak: jadwalkan, pantau terkirim/dibaca, dan lihat alasan dilewati.', keywords: 'broadcast, pesan massal, promosi, kirim ke banyak, wa blast', perm: 'campaigns.view' }),
  P({ to: '/campaigns/calendar', title: 'Kalender kampanye', path: CAMP, description: 'Tampilan kalender seluruh kampanye terjadwal.', keywords: 'jadwal kampanye, rencana konten', perm: 'campaigns.view' }),
  P({ to: '/campaigns/sequences', title: 'Follow-up sequence', path: CAMP, description: 'Rangkaian pesan tindak lanjut otomatis berjeda waktu untuk pelanggan yang didaftarkan.', keywords: 'drip, urutan pesan, tindak lanjut otomatis, follow up', perm: 'campaigns.view' }),
  P({ to: '/campaigns/status', title: 'Status WhatsApp', path: CAMP, description: 'Jadwalkan dan kelola unggahan status WhatsApp bisnis.', keywords: 'story, wa status, unggah status', perm: 'campaigns.view' }),
  P({ to: '/campaigns/lifecycle', title: 'Otomasi siklus hidup', path: CAMP, description: 'Pesan otomatis berdasarkan tahap pelanggan: ulang tahun, pelanggan lama tak aktif, pasca-pembelian.', keywords: 'lifecycle, retensi pelanggan, win back, ulang tahun, reaktivasi', perm: 'campaigns.view' }),
  P({ to: '/campaigns/approvals', title: 'Antrean persetujuan', path: CAMP, description: 'Kampanye yang menunggu persetujuan sebelum dikirim.', keywords: 'approval kampanye, tinjau blast', perm: 'campaigns.view' }),
  P({ to: '/campaigns/segments', title: 'Segmen', path: CAMP, description: 'Kelompok kontak berdasarkan kriteria (tag, status, aktivitas) untuk sasaran kampanye.', keywords: 'audiens, kelompok kontak, filter kontak, target', perm: 'campaigns.view' }),

  // Otomasi
  P({ to: '/automation/rules', title: 'Auto-reply', path: AUTO, description: 'Balasan otomatis berbasis kata kunci atau pesan pertama, di jam tertentu atau di luar jam kerja.', keywords: 'balasan otomatis, kata kunci, keyword, autoresponder, salam, jawab otomatis', perm: 'automation.manage' }),
  P({ to: '/automation/actions', title: 'Aksi otomatis', path: AUTO, description: 'Aturan "jika terjadi X maka lakukan Y" untuk data dan peristiwa di seluruh aplikasi.', keywords: 'trigger, pemicu, rule, aturan, if then, workflow', perm: 'automation.auto_view' }),
  P({ to: '/automation/flows', title: 'Alur percakapan', path: AUTO, description: 'Rancang alur percakapan bercabang (menu pilihan, pertanyaan, serah ke AI/agen).', keywords: 'flow, chatbot flow, bagan alur, menu bot, canvas', perm: 'automation.manage' }),
  P({ to: '/automation/forms', title: 'Formulir', path: AUTO, description: 'Formulir layanan yang diisi pelanggan di chat (pesanan, reservasi, data) dan disimpan sebagai catatan.', keywords: 'form, formulir pesanan, survei, isian', perm: 'automation.manage' }),
  P({ to: '/automation/records', title: 'Pesanan & data', path: AUTO, description: 'Catatan hasil formulir layanan: pesanan, reservasi, dan data pelanggan yang terkumpul.', keywords: 'hasil formulir, data masuk, order form, rekap' }),
  P({ to: '/automation/runs', title: 'Log keputusan', path: AUTO, description: 'Riwayat apa yang diputuskan dan dilakukan otomasi, untuk menelusuri mengapa suatu pesan terkirim.', keywords: 'log, riwayat otomasi, debug, jejak, history', perm: 'automation.manage' }),
  P({ to: '/automation/shield', title: 'Anti-Spam Shield', path: AUTO, description: 'Perisai anti-spam pesan masuk: deteksi dan blokir pengirim mencurigakan.', keywords: 'spam, blokir, filter pesan, keamanan chat', perm: 'spam.manage' }),
  P({ to: '/automation/antispam', title: 'Anti-Spam Grup', path: AUTO, description: 'Moderasi grup WhatsApp: hapus pesan, peringatkan, atau keluarkan anggota yang melanggar aturan.', keywords: 'grup wa, moderator, moderasi grup, link terlarang, keluarkan anggota', perm: 'marketing.manage' }),

  // AI
  P({ to: '/ai/quickstart', title: 'Mulai Cepat', path: AI, description: 'Pandu pengaturan awal AI langkah demi langkah: profil bisnis, pengetahuan, dan uji coba.', keywords: 'onboarding, wizard, panduan, setup awal, mulai', perm: 'ai.knowledge' }),
  P({ to: '/ai/simulate', title: 'Simulasi', path: AI, description: 'Uji jawaban AI seperti percakapan sungguhan tanpa mengirim apa pun ke pelanggan.', keywords: 'coba, tes ai, sandbox, uji coba, playground, chat uji', perm: 'ai.use' }),
  P({ to: '/ai/assistant', title: 'Profil asisten', path: AI, description: 'Nama, gaya bicara, bahasa, mode Auto-Pilot/Co-Pilot, dan batasan perilaku asisten AI.', keywords: 'persona, gaya bahasa, auto-pilot, autopilot, copilot, prompt, tone, karakter', perm: 'ai.knowledge' }),
  P({ to: '/ai/agents', title: 'Agen spesialis', path: AI, description: 'Agen AI untuk topik khusus (penjualan, komplain, dll.) dengan aturan dan pengetahuan tersendiri.', keywords: 'multi agent, spesialis, router, agent', perm: 'ai.use' }),
  P({ to: '/ai/knowledge', title: 'Pengetahuan', path: AI, description: 'Dokumen, FAQ, dan sumber pengetahuan yang dibaca AI saat menjawab pelanggan.', keywords: 'knowledge base, faq, dokumen, sumber, pdf, rag, basis pengetahuan', perm: 'ai.knowledge' }),
  P({ to: '/ai/my-sources', title: 'AI Saya', path: AI, description: 'Sumber pengetahuan pribadi Anda untuk saran balasan AI.', keywords: 'catatan pribadi, sumber pribadi, my ai', perm: 'ai.use' }),
  P({ to: '/ai/my-style', title: 'Gaya AI Saya', path: AI, description: 'Latih AI meniru gaya bahasa balasan Anda sendiri dari contoh balasan.', keywords: 'gaya bahasa, tone, meniru, personalisasi', perm: 'ai.use' }),
  P({ to: '/ai/evaluations', title: 'Evaluasi', path: AI, description: 'Kumpulan uji kualitas jawaban AI dan skor hasil per perubahan konfigurasi.', keywords: 'evaluasi, benchmark, skor, kualitas, regresi, test case', perm: 'ai.knowledge' }),
  P({ to: '/ai/facts', title: 'Koreksi fakta', path: AI, description: 'Tinjau dan perbaiki fakta yang dipelajari AI dari percakapan sebelum dipakai lagi.', keywords: 'fakta salah, halusinasi, koreksi, review, tinjau jawaban', perm: 'ai.review_style' }),
  P({ to: '/ai/tools', title: 'Alat', path: AI, description: 'Alat yang boleh dipanggil AI (cek ongkir, buat pesanan, kirim QRIS, HTTP kustom) beserta izinnya.', keywords: 'function calling, tool, ongkir, pengiriman, qris, pesanan, aksi ai', perm: 'ai.admin' }),
  P({ to: '/ai/workspace', title: 'AI Workspace', path: AI, description: 'Pengaturan AI tingkat workspace: penyedia model, kunci API, jam kerja AI, dan serah-terima.', keywords: 'model, provider, api key, llm, jam kerja ai, serah terima, handover', perm: 'ai.admin' }),
  P({ to: '/ai/policy', title: 'Kebijakan', path: AI, description: 'Aturan keselamatan AI: topik terlarang, kapan harus menyerahkan ke manusia, dan batas tindakan.', keywords: 'guardrail, larangan, batasan, eskalasi, kebijakan ai, aturan', perm: 'ai.admin' }),
  P({ to: '/ai/usage', title: 'Pemakaian & audit', path: AI, description: 'Pemakaian token dan biaya AI, efisiensi (cache, debounce, batas konteks), serta jejak audit jawaban.', keywords: 'token, biaya, cost, hemat, efisiensi, audit ai, kuota, tagihan', perm: 'ai.use' }),

  // Pengaturan
  P({ to: '/settings/profile', title: 'Profil Saya', path: SET, description: 'Ubah nama, kata sandi, dan keamanan akun Anda (2FA, perangkat).', keywords: 'akun, password, kata sandi, sandi, nama, 2fa, otentikasi, avatar' }),
  P({ to: '/settings/notifications', title: 'Notifikasi', path: SET, description: 'Atur jenis notifikasi, jam kerja, jam tenang, eskalasi, push, dan email untuk Anda dan bawaan workspace.', keywords: 'pemberitahuan, push, email, suara, jam tenang, eskalasi, ringkasan' }),
  P({ to: '/settings/config', title: 'Konfigurasi', path: SET, description: 'Pusat parameter yang dapat diatur tanpa kode: batas pesan, jam tenang, teks otomatis, retensi, AI, dan lainnya, lengkap dengan riwayat perubahan.', keywords: 'parameter, konfigurasi terpusat, tuning, batas, limit, opsi', perm: 'config.view' }),
  P({ to: '/settings/channels', title: 'Channel', path: SET, description: 'Hubungkan dan kelola channel pesan: WhatsApp, Instagram, email, Telegram, live chat web.', keywords: 'saluran, hubungkan, wa, whatsapp, instagram, telegram, email, livechat, widget, nomor' }),
  P({ to: '/settings/contact-sync', title: 'Sinkron kontak', path: SET, description: 'Sinkronkan kontak dua arah dengan buku alamat ponsel/Google dan sistem lain.', keywords: 'google contacts, buku alamat, import kontak, sync', perm: 'contacts.sync' }),
  P({ to: '/settings/team', title: 'Pengguna', path: SET, description: 'Daftar pengguna: undang anggota baru, ubah peran, nonaktifkan, dan atur divisi.', keywords: 'user, staf, karyawan, agen, anggota, undang, invite, akun tim', perm: 'users.view' }),
  P({ to: '/settings/divisions', title: 'Divisi', path: SET, description: 'Struktur divisi organisasi dan anggotanya.', keywords: 'departemen, bagian, organisasi, unit, struktur', perm: 'users.view' }),
  P({ to: '/settings/roles', title: 'Peran & izin', path: SET, description: 'Atur peran dan izin akses tiap modul, cakupan data, dan penyamaran data sensitif.', keywords: 'role, rbac, hak akses, permission, wewenang, otorisasi, cakupan data, masking', perm: ['users.roles', 'users.manage'] }),
  P({ to: '/settings/security', title: 'Keamanan', path: SET, description: 'Kebijakan sandi, wajib 2FA, masa sesi, dan batasan akses akun seluruh pengguna.', keywords: 'password, kata sandi, 2fa, sesi, login, kebijakan sandi, otentikasi dua langkah', perm: 'users.policy' }),
  P({ to: '/settings/address', title: 'Alamat usaha', path: SET, description: 'Alamat resmi bisnis (provinsi hingga kode pos) yang dipakai sebagai asal pengiriman dan dokumen.', keywords: 'alamat toko, lokasi, asal kirim, gudang, kota, kecamatan, kodepos', perm: 'users.policy' }),
  P({ to: '/settings/canned', title: 'Template Balasan', path: SET, description: 'Balasan cepat siap pakai yang bisa disisipkan agen saat chat dengan perintah garis miring.', keywords: 'canned response, balasan cepat, template pesan, shortcut, snippet' }),
  P({ to: '/settings/macros', title: 'Macro', path: SET, description: 'Satu klik menjalankan beberapa tindakan sekaligus (balas, beri tag, ubah status).', keywords: 'makro, aksi sekaligus, otomatisasi agen, shortcut' }),
  P({ to: '/settings/routing', title: 'Tim & routing', path: SET, description: 'Tim, pembagian percakapan (round-robin), SLA per prioritas, dan persetujuan balasan.', keywords: 'routing, distribusi chat, assign, penugasan, sla, antrian, round robin, tim', perm: 'team.view' }),
  P({ to: '/settings/fields', title: 'Field kontak', path: SET, description: 'Kolom kustom kontak dan status prospek per workspace.', keywords: 'custom field, kolom tambahan, atribut, status lead, status prospek', perm: 'contacts.fields' }),
  P({ to: '/settings/profanity', title: 'Kata kasar', path: SET, description: 'Daftar kata kustom, pengecualian, dan pemantauan filter kata kasar bahasa Indonesia.', keywords: 'umpatan, toxic, makian, moderasi kata, filter kata, sensor, blacklist', perm: 'profanity.view' }),
  P({ to: '/settings/calls', title: 'Panggilan WhatsApp', path: SET, description: 'Riwayat panggilan masuk, tolak otomatis di luar jam kerja, balasan "silakan chat", dan daftar pengecualian.', keywords: 'telepon, call, panggilan tak terjawab, missed call, tolak panggilan, video call, voice call, reject call', perm: 'calls.view' }),
  P({ to: '/settings/whatsapp', title: 'WhatsApp', path: SET, description: 'Kelola koneksi WhatsApp: tautkan perangkat, template resmi, kesehatan nomor, dan ekspor chat.', keywords: 'wa, qr, tautkan, nomor wa, kesehatan nomor, template wa, blokir', perm: 'channels.wa_manage' }),
  P({ to: '/settings/links', title: 'Link & Widget WA', path: SET, description: 'Buat tautan klik-ke-WhatsApp dan widget chat untuk situs web atau kampanye.', keywords: 'click to chat, wa.me, widget, tombol wa, qr code, link wa', perm: 'marketing.manage' }),
  P({ to: '/settings/trash', title: 'Sampah', path: SET, description: 'Data yang dihapus sementara; pulihkan atau hapus permanen.', keywords: 'recycle bin, dihapus, pulihkan, restore, hapus permanen', perm: 'governance.trash_view' }),
  P({ to: '/settings/audit', title: 'Audit Log', path: SET, description: 'Jejak siapa mengubah apa dan kapan di seluruh aplikasi.', keywords: 'riwayat perubahan, log aktivitas, jejak, history, siapa mengubah', perm: 'governance.audit' }),
  P({ to: '/settings/health', title: 'Kesehatan izin', path: SET, description: 'Pemeriksaan otomatis kelengkapan izin, rute, dan integrasi setiap fitur.', keywords: 'health, diagnosa, pemeriksaan sistem, cek izin, status sistem', perm: 'system.health' }),
  P({ to: '/settings/commerce', title: 'Ongkir & QRIS', path: SET, description: 'Kredensial dan pengaturan ongkos kirim (RajaOngkir) serta pembayaran QRIS untuk pesanan.', keywords: 'ongkir, pengiriman, kurir, shipping, rajaongkir, qris, pembayaran, bayar, ekspedisi, jne, tarif kirim', perm: 'developers.manage' }),
  P({ to: '/settings/ads', title: 'Integrasi iklan', path: SET, description: 'Hubungkan akun iklan (Meta, Google) untuk menghitung ROAS dan biaya per prospek.', keywords: 'ads, facebook ads, meta, google ads, roas, pixel, capi, konversi', perm: 'developers.manage' }),
  P({ to: '/settings/erp', title: 'ClickERP', path: SET, description: 'Sambungkan ClickERP agar tagihan, penawaran, dan inquiry pelanggan tampil di samping chat sesuai hak tiap staf.', keywords: 'erp, clickerp, panel erp, tagihan, faktur, invoice, penawaran, quotation, inquiry, piutang', perm: 'developers.manage' }),
  P({ to: '/settings/integrations', title: 'Developer', path: SET, description: 'Kunci API, webhook keluar, riwayat pengiriman, dan dokumentasi API publik untuk sistem eksternal.', keywords: 'integrasi & api, api key, token, webhook, rest, kunci api, otp api, erp, openapi, postman', perm: 'developers.manage' }),
];

interface ActionDef { to: string; title: string; path: string[]; description: string; keywords?: string; perm: Permission | Permission[] }
const A = (d: ActionDef): SearchEntry => ({
  id: `action:${d.to}`,
  kind: 'action',
  title: d.title,
  path: d.path,
  description: d.description,
  keywords: d.keywords ? d.keywords.split(',').map((s) => s.trim()) : [],
  to: d.to,
  perm: Array.isArray(d.perm) ? d.perm : [d.perm],
});

/** Aksi cepat: tautan dalam `?do=` yang sudah dikenali halaman tujuan (useDeepLink, ADR-0034). */
export const MENU_ACTIONS: SearchEntry[] = [
  A({ to: '/tasks?do=new-task', title: 'Buat tugas baru', path: ['Tugas'], description: 'Buka formulir tugas baru.', keywords: 'tambah tugas, todo baru', perm: 'tasks.create' }),
  A({ to: '/catalog?do=new-product', title: 'Tambah produk', path: ['Katalog'], description: 'Buka formulir produk baru di katalog.', keywords: 'produk baru, barang baru', perm: 'catalog.manage' }),
  A({ to: '/campaigns/blasts?do=new-blast', title: 'Buat blast baru', path: ['Kampanye', 'Blast'], description: 'Mulai wizard kampanye pesan massal.', keywords: 'broadcast baru, kirim promo', perm: 'campaigns.manage' }),
  A({ to: '/automation/rules?do=new-autoreply', title: 'Buat auto-reply', path: ['Otomasi', 'Auto-reply'], description: 'Tambah balasan otomatis baru.', keywords: 'balasan otomatis baru', perm: 'automation.manage' }),
  A({ to: '/automation/flows?do=new-flow', title: 'Buat alur percakapan', path: ['Otomasi', 'Alur percakapan'], description: 'Rancang alur percakapan baru.', keywords: 'flow baru, chatbot baru', perm: 'automation.manage' }),
  A({ to: '/automation/forms?do=new-form', title: 'Buat formulir layanan', path: ['Otomasi', 'Formulir'], description: 'Tambah formulir layanan baru untuk pelanggan.', keywords: 'form baru', perm: 'automation.manage' }),
  A({ to: '/ai/knowledge?do=new-doc', title: 'Tambah dokumen pengetahuan AI', path: ['AI', 'Pengetahuan'], description: 'Tambah dokumen/FAQ yang dibaca AI.', keywords: 'faq baru, unggah dokumen, knowledge baru', perm: 'ai.knowledge' }),
  A({ to: '/settings/fields?do=new-field', title: 'Tambah field kontak', path: ['Pengaturan', 'Field kontak'], description: 'Buat kolom kustom baru untuk kontak.', keywords: 'kolom kontak baru, custom field baru', perm: 'contacts.fields' }),
  A({ to: '/settings/integrations?do=new-api-key', title: 'Buat kunci API', path: ['Pengaturan', 'Developer'], description: 'Terbitkan kunci API baru untuk sistem eksternal.', keywords: 'api key baru, token baru', perm: 'developers.manage' }),
  A({ to: '/settings/integrations?do=new-webhook', title: 'Tambah webhook', path: ['Pengaturan', 'Developer'], description: 'Kirim event ke aplikasi Anda saat ada pesan, pesanan, atau serah terima.', keywords: 'webhook baru, event keluar, notifikasi sistem', perm: 'developers.manage' }),
  A({ to: '/settings/channels?do=add-channel', title: 'Tambah channel', path: ['Pengaturan', 'Channel'], description: 'Hubungkan channel pesan baru.', keywords: 'hubungkan whatsapp, channel baru, nomor baru', perm: 'channels.configure' }),
];

/** Deep link menyorot satu opsi di Konfigurasi Terpusat. */
export const settingLink = (key: string) => `/settings/config?key=${encodeURIComponent(key)}`;

/** Satu entri per parameter Konfigurasi — diturunkan dari registry, bukan daftar kedua. */
export function settingEntries(): SearchEntry[] {
  const groups = new Map(SETTING_GROUPS.map((g) => [g.id, g]));
  return SETTINGS_REGISTRY.map((d) => {
    const g = groups.get(d.group);
    return {
      id: `setting:${d.key}`,
      kind: 'setting' as const,
      title: d.label,
      path: ['Pengaturan', 'Konfigurasi', g?.label ?? d.group],
      description: d.description,
      keywords: [d.key, ...(d.unit ? [d.unit] : []), ...(d.options?.map((o) => o.label) ?? [])],
      to: settingLink(d.key),
      perm: ['config.view' as Permission],
    };
  });
}

let cached: SearchEntry[] | undefined;
/** Indeks lengkap (halaman + opsi + aksi). */
export function buildSearchIndex(): SearchEntry[] {
  return (cached ??= [...MENU_PAGES, ...settingEntries(), ...MENU_ACTIONS]);
}

// ── Pencarian ───────────────────────────────────────────────────────────────

/** Huruf kecil, tanpa diakritik, tanda baca → spasi. */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Akhiran ringan bahasa Indonesia (-nya, -lah, -kah, -kan, -an, -i) dilepas; kata pendek dibiarkan. */
export function stem(w: string): string {
  let r = w;
  for (const suf of ['nya', 'lah', 'kah', 'kan', 'an']) {
    if (r.length - suf.length >= 4 && r.endsWith(suf)) {
      r = r.slice(0, -suf.length);
      break;
    }
  }
  if (r.length >= 6 && r.endsWith('i') && r === w) r = r.slice(0, -1);
  return r;
}

/** Kelompok sinonim (sudah ternormalisasi & ter-stem). Satu kata mewakili kelompoknya. */
const SYNONYM_GROUPS: string[][] = [
  ['ongkir', 'pengiriman', 'kurir', 'ekspedisi', 'shipping', 'ongkos'],
  ['pelanggan', 'customer', 'konsumen', 'klien', 'pembeli', 'kontak'],
  ['pesan', 'chat', 'obrolan', 'percakapan', 'message'],
  ['sandi', 'password', 'katasandi'],
  ['izin', 'permission', 'wewenang', 'akses'],
  ['hapus', 'delete', 'buang', 'sampah'],
  ['pengguna', 'user', 'staf', 'karyawan', 'agen', 'anggota'],
  ['otomatis', 'otomasi', 'automation', 'auto'],
  ['tagihan', 'biaya', 'cost', 'harga', 'tarif'],
  ['jadwal', 'booking', 'kalender', 'janji', 'agenda'],
  ['produk', 'barang', 'katalog', 'dagangan'],
  ['laporan', 'report', 'analitik', 'statistik'],
  ['notifikasi', 'pemberitahuan', 'notif', 'alert'],
  ['kasar', 'umpatan', 'makian', 'toxic', 'profanity'],
  ['panggilan', 'telepon', 'telpon', 'call', 'telp'],
  ['bayar', 'pembayaran', 'qris', 'payment'],
  ['keamanan', 'security', 'aman'],
  ['atur', 'pengaturan', 'setting', 'konfigurasi', 'opsi'],
  ['tenang', 'senyap', 'diam', 'quiet'],
];

const SYN: Map<string, number> = (() => {
  const m = new Map<string, number>();
  SYNONYM_GROUPS.forEach((grp, i) => {
    for (const phrase of grp) for (const w of normalize(phrase).split(' ')) m.set(stem(w), i);
  });
  return m;
})();

const STOP = new Set(['di', 'ke', 'dan', 'yang', 'untuk', 'dengan', 'dari', 'atau', 'itu', 'ini', 'cara', 'saya', 'mau', 'ingin', 'dimana', 'mana', 'the', 'a']);

export function tokenize(s: string): string[] {
  return normalize(s).split(' ').filter(Boolean);
}

/** Jarak Damerau-Levenshtein terbatas (kembali > max bila lebih jauh). */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] ?? Infinity) + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2.length = 0;
    prev2.push(...prev);
    prev = cur;
  }
  return prev[b.length]!;
}

/** Seberapa baik satu kata kueri cocok dengan satu kata dokumen (0 = tidak). */
function wordScore(q: string, qs: string, w: string, ws: string): number {
  if (w === q) return 1;
  if (ws === qs) return 0.95;
  if (w.startsWith(q)) return q.length >= 2 ? 0.85 : 0;
  if (q.length >= 3 && w.includes(q) && q.length >= w.length / 2) return 0.55;
  const gs = SYN.get(qs);
  if (gs !== undefined && SYN.get(ws) === gs) return 0.7;
  if (qs.length >= 4) {
    const max = qs.length >= 8 ? 2 : 1;
    const target = ws.length >= qs.length ? ws.slice(0, qs.length + (max > 1 ? 1 : 0)) : ws;
    const d = Math.min(editDistance(qs, ws, max), editDistance(qs, target, max));
    if (d <= max) return d === 1 ? 0.6 : 0.45;
  }
  return 0;
}

interface Prepared { title: string[]; path: string[]; kw: string[]; desc: string[]; titleNorm: string }
const prepCache = new WeakMap<SearchEntry, Prepared>();
function prep(e: SearchEntry): Prepared {
  let p = prepCache.get(e);
  if (!p) {
    p = { title: tokenize(e.title), path: tokenize(e.path.join(' ')), kw: tokenize(e.keywords.join(' ')), desc: tokenize(e.description), titleNorm: normalize(e.title) };
    prepCache.set(e, p);
  }
  return p;
}

export interface SearchHit {
  entry: SearchEntry;
  score: number;
  /** Kata kueri (ternormalisasi) yang sebenarnya cocok — untuk menebalkan teks */
  terms: string[];
}

const FIELD_W = { title: 10, kw: 6, path: 3, desc: 2 };

/**
 * Cari entri. Semua kata kueri bermakna harus cocok di suatu tempat (AND), kecuali hanya satu kata yang tak cocok
 * pada kueri ≥ 4 kata. Urutan: skor menurun, lalu halaman > opsi > aksi.
 */
export function searchIndex(index: SearchEntry[], query: string, canSee: (e: SearchEntry) => boolean, limit = 40): SearchHit[] {
  const qw = tokenize(query).filter((w) => !STOP.has(w) || tokenize(query).length === 1);
  if (!qw.length) return [];
  const qs = qw.map(stem);
  const out: SearchHit[] = [];
  for (const e of index) {
    if (!canSee(e)) continue;
    const p = prep(e);
    let total = 0;
    let missing = 0;
    let inTitle = 0;
    const terms = new Set<string>();
    qw.forEach((q, i) => {
      let best = 0;
      let titleBest = 0;
      const fields: [string[], number][] = [[p.title, FIELD_W.title], [p.kw, FIELD_W.kw], [p.path, FIELD_W.path], [p.desc, FIELD_W.desc]];
      for (const [words, weight] of fields) {
        for (const w of words) {
          const s = wordScore(q, qs[i]!, w, stem(w)) * weight;
          if (s > best) best = s;
          if (weight === FIELD_W.title && s > titleBest) titleBest = s;
        }
      }
      if (titleBest > 0 && titleBest >= best) inTitle++;
      if (best > 0) { total += best; terms.add(q); } else missing++;
    });
    if (missing > 0 && !(qw.length >= 4 && missing === 1)) continue;
    // Bonus: judul diawali/seluruhnya = kueri; frasa utuh di judul
    const qn = qw.join(' ');
    if (p.titleNorm === qn) total += 12;
    else if (p.titleNorm.startsWith(qn)) total += 6;
    else if (p.titleNorm.includes(qn)) total += 3;
    // Judul yang pendek & seluruhnya terjelaskan kueri lebih relevan daripada judul panjang yang kebetulan memuatnya
    if (inTitle === qw.length) total += 3 * Math.min(1, qw.length / Math.max(1, p.title.length));
    if (e.kind === 'page') total += 0.5;
    out.push({ entry: e, score: total, terms: [...terms] });
  }
  const rank = { page: 0, setting: 1, action: 2 } as const;
  out.sort((a, b) => b.score - a.score || rank[a.entry.kind] - rank[b.entry.kind] || a.entry.title.localeCompare(b.entry.title, 'id'));
  return out.slice(0, limit);
}

export interface Segment { text: string; hit: boolean }

/** Pecah teks menjadi segmen dengan kata yang cocok (termasuk salah ketik/sinonim lintas akhiran) ditandai. */
export function highlight(text: string, terms: string[]): Segment[] {
  if (!terms.length) return [{ text, hit: false }];
  const ts = terms.map((t) => [t, stem(t)] as const);
  const parts = text.split(/([\p{L}\p{N}]+)/u);
  const segs: Segment[] = [];
  for (const part of parts) {
    if (!part) continue;
    const isWord = /^[\p{L}\p{N}]+$/u.test(part);
    const w = isWord ? normalize(part) : '';
    const hit = isWord && w.length > 0 && ts.some(([q, qs]) => wordScore(q, qs, w, stem(w)) >= 0.55);
    const last = segs[segs.length - 1];
    if (last && last.hit === hit) last.text += part;
    else segs.push({ text: part, hit });
  }
  return segs;
}

/** Cuplikan deskripsi sepanjang ≈ `max` karakter, berpusat di kata cocok pertama. */
export function snippet(description: string, terms: string[], max = 110): string {
  if (description.length <= max) return description;
  const words = description.split(/(\s+)/);
  let at = 0;
  let pos = 0;
  const ts = terms.map((t) => [t, stem(t)] as const);
  for (const w of words) {
    const n = normalize(w);
    if (n && ts.some(([q, qs]) => wordScore(q, qs, n, stem(n)) >= 0.55)) { at = pos; break; }
    pos += w.length;
  }
  if (at < max * 0.6) return description.slice(0, max).replace(/\s+\S*$/, '') + '…';
  const start = description.indexOf(' ', Math.max(0, at - 30)) + 1;
  const end = Math.min(description.length, start + max);
  return '…' + description.slice(start, end).trim() + (end < description.length ? '…' : '');
}
