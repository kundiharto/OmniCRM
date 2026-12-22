/**
 * Registry Konfigurasi Terpusat (ADR-0036) — SATU sumber kebenaran untuk parameter yang boleh diatur pemilik bisnis.
 *
 * Menambah parameter = menambah SATU entri di `SETTINGS_REGISTRY` (+ memakai `settings.get(ws, key)` di tempat nilainya dipakai).
 * UI menu Pengaturan → Konfigurasi, API, validasi, penjepitan, riwayat & "Kembalikan bawaan" otomatis ikut.
 *
 * ATURAN: jangan daftarkan rahasia/kunci enkripsi/token, ambang keamanan inti (hash, TTL token, rate-limit login/OTP login, SSRF/egress),
 * atau hal yang bila dilemahkan membuka celah. Hal seperti itu tetap di kode/env (lihat docs/adr/0036).
 */
import type { Permission } from './permissions.ts';

export type SettingType = 'number' | 'boolean' | 'select' | 'text';

export interface SettingGroup {
  id: string;
  label: string;
  description: string;
}

export interface SettingDef<T = number | boolean | string> {
  /** Kunci unik `modul.nama` — dipakai di kode & API. Jangan diubah setelah dipakai (riwayat/nilai tersimpan merujuknya). */
  key: string;
  group: string;
  label: string;
  description: string;
  type: SettingType;
  default: T;
  /** number: rentang aman (nilai di luar rentang DIJEPIT di server) */
  min?: number;
  max?: number;
  step?: number;
  /** Satuan tampilan, mis. "hari", "menit", "pesan/minggu" */
  unit?: string;
  /** select */
  options?: { value: string; label: string }[];
  /** text */
  maxLength?: number;
  multiline?: boolean;
  /** text boleh dikosongkan (mis. daftar opsional) */
  allowEmpty?: boolean;
  /** text wajib memuat potongan ini (tanpa beda huruf besar/kecil), mis. petunjuk berhenti "STOP" */
  requireText?: string;
  /** Env lama yang menjadi bawaan efektif bila ada (kompatibel dengan deployment sebelumnya) */
  env?: string;
  /** Izin tambahan selain `config.manage` yang boleh mengubah parameter ini (mis. `governance.settings` untuk retensi) */
  perm?: Permission;
  /** Perubahan berlaku dalam ≤ 15 detik tanpa restart (true) atau perlu restart layanan (false) */
  live: boolean;
  /** 'careful' → UI meminta konfirmasi & menampilkan peringatan (mempengaruhi kepatuhan/biaya/risiko blokir) */
  risk?: 'normal' | 'careful';
  /** Pratinjau dampak: `{v}` = nilai yang sedang diisi, `{d}` = bawaan. Ditampilkan di bawah kolom isian. */
  impact?: string;
}

const g = (id: string, label: string, description: string): SettingGroup => ({ id, label, description });

export const SETTING_GROUPS: SettingGroup[] = [
  g('kampanye', 'Kampanye & pesan massal', 'Batas frekuensi dan jam tenang pengiriman promosi.'),
  g('notifikasi', 'Notifikasi', 'Anti-banjir dan jeda email. Bawaan per pengguna, jam kerja & eskalasi ada di tab Notifikasi.'),
  g('booking', 'Booking & kalender', 'Aturan jadwal pelanggan dan teks pesan konfirmasi/pengingat.'),
  g('pesan', 'Teks pesan sistem', 'Kalimat otomatis yang dikirim sistem atas nama bisnis Anda.'),
  g('tim', 'Tim & akun', 'Masa berlaku undangan pengguna baru.'),
  g('api', 'API publik & integrasi', 'Kuota pemakaian API untuk sistem eksternal Anda.'),
  g('grup', 'Moderasi grup WhatsApp', 'Batas tindakan otomatis moderator grup.'),
  g('katakasar', 'Filter kata kasar', 'Deteksi kata kasar bahasa Indonesia tanpa AI (tanpa biaya token). Kata kustom & pengecualian ada di Pengaturan → Kata kasar.'),
  g('otomasi', 'Aksi otomatis', 'Pengaman rantai aturan otomatis.'),
  g('ai', 'AI: ekstraksi & gaya', 'Frekuensi dan kuota kerja AI di latar belakang. Efisiensi token ada di AI → Pemakaian & audit.'),
  g('jamai', 'Jam Kerja AI', 'Tim melayani saat jam kerja, AI mengambil alih di luar jam itu dengan serah-terima membawa konteks.'),
  g('aitools', 'Alat AI (Function Calling)', 'Izin AI untuk bertindak di percakapan: cek ongkir, membuat pesanan, mengirim QRIS, memanggil alat HTTP terdaftar.'),
  g('tiket', 'Tiket & komplain', 'Pembuatan tiket otomatis dari percakapan dan batas waktu penyelesaian.'),
  g('csat', 'Survei kepuasan (CSAT)', 'Pertanyaan skor 1–5 setelah percakapan diselesaikan.'),
  g('kontak', 'Kontak baru dari chat', 'Apa yang terjadi saat pesan masuk dari nomor/akun yang belum dikenal (ADR-0040).'),
  g('panggilan', 'Panggilan WhatsApp', 'Panggilan masuk ke nomor WhatsApp (QR) dicatat di percakapan. Panggilan dijawab dari HP; CRM mencatat, menolak, dan membalas lewat chat. Jam kerja mengikuti pengaturan Jam Kerja AI.'),
  g('walabel', 'Label WhatsApp Business', 'Sinkron label di HP dengan tag kontak. Pasangan label dan tag diatur di Pengaturan → WhatsApp → Label.'),
  g('kesehatan', 'Kesehatan sistem (izin & integrasi)', 'Pemeriksaan harian terhadap drift izin/fitur dan perbaikan otomatis berisiko rendah (ADR-0041).'),
  g('retensi', 'Retensi data', 'Berapa lama log & riwayat teknis disimpan sebelum dihapus otomatis.'),
];

const num = (d: Omit<SettingDef<number>, 'type'>): SettingDef => ({ ...d, type: 'number' });
const sel = (d: Omit<SettingDef<string>, 'type'>): SettingDef => ({ ...d, type: 'select' });
const bool = (d: Omit<SettingDef<boolean>, 'type'>): SettingDef => ({ ...d, type: 'boolean' });
const txt = (d: Omit<SettingDef<string>, 'type'>): SettingDef => ({ ...d, type: 'text' });

const RET = { group: 'retensi', perm: 'governance.settings' as Permission, live: true, unit: 'hari', min: 7, max: 3650, step: 1, risk: 'careful' as const };

export const SETTINGS_REGISTRY: SettingDef[] = [
  // ── Kontak baru dari chat (ADR-0040) ─────────────────────────────────────
  sel({ key: 'contacts.newFromChat', group: 'kontak', label: 'Kontak baru dari chat masuk', description: 'Pesan dari nomor/akun yang belum dikenal: "Tanya dulu" menyimpan percakapan sebagai calon kontak dan menampilkan kartu keputusan (tambah / gabung / abaikan). "Otomatis tapi perlu ditinjau" membuat kontak langsung dengan tanda perlu ditinjau. "Otomatis" = perilaku lama (kontak langsung dibuat memakai nama profil).', default: 'ask', options: [{ value: 'ask', label: 'Tanya dulu (calon kontak)' }, { value: 'auto_review', label: 'Otomatis, tandai perlu ditinjau' }, { value: 'auto', label: 'Otomatis (perilaku lama)' }], live: true, risk: 'careful', impact: 'Mode saat ini: {v}. Kontak yang sudah ada tidak berubah.' }),
  bool({ key: 'contacts.pendingAllowAi', group: 'kontak', label: 'AI & balasan otomatis melayani calon kontak', description: 'Bila aktif, chatbot/AI tetap menjawab percakapan calon kontak agar pelanggan baru tidak menunggu. Kampanye, siklus hidup, dan pesan massal TIDAK pernah menyasar calon kontak, apa pun pengaturan ini.', default: true, live: true }),
  bool({ key: 'contacts.notifyDecision', group: 'kontak', label: 'Beri tahu tim saat ada calon kontak', description: 'Kirim notifikasi "kontak baru butuh keputusan" ke pengguna yang berhak mengelola kontak.', default: true, live: true }),

  // ── Kampanye ──────────────────────────────────────────────────────────────
  num({ key: 'campaign.freqCapPerWeek', group: 'kampanye', label: 'Maks. pesan promosi per pelanggan / minggu', description: 'Pelanggan yang sudah menerima sebanyak ini dalam 7 hari terakhir dilewati (alasan: batas frekuensi).', default: 3, min: 1, max: 50, unit: 'pesan/minggu', live: true, risk: 'careful', impact: 'Satu pelanggan menerima paling banyak {v} pesan promosi dalam 7 hari (bawaan {d}).' }),
  num({ key: 'campaign.quietStartHour', group: 'kampanye', label: 'Jam tenang mulai', description: 'Kampanye & pesan lifecycle tidak dikirim dari jam ini (waktu workspace). Sama dengan jam selesai = tanpa jam tenang.', default: 21, min: 0, max: 23, unit: 'jam', live: true, impact: 'Tidak ada pengiriman promosi pukul {v}:00 s.d. jam tenang berakhir.' }),
  num({ key: 'campaign.quietEndHour', group: 'kampanye', label: 'Jam tenang selesai', description: 'Pengiriman dilanjutkan pada jam ini.', default: 8, min: 0, max: 23, unit: 'jam', live: true, impact: 'Pengiriman dilanjutkan pukul {v}:00.' }),
  bool({ key: 'campaign.pauseOnLimit', group: 'kampanye', label: 'Jeda otomatis saat WhatsApp membatasi nomor', description: 'Bila WhatsApp membatasi nomor atau kuota chat baru habis, kampanye dijeda dan sequence ditunda agar nomor tidak diblokir. Kampanye dilanjutkan manual.', default: true, live: true, risk: 'careful' }),

  // ── Label WhatsApp Business (ADR-0048) ──────────────────────────────────
  sel({ key: 'walabel.mode', group: 'walabel', perm: 'channels.wa_manage' as Permission, label: 'Sinkron label dengan tag', description: '"Dari HP" menerapkan label chat sebagai tag kontak. "Dua arah" juga mengubah label di HP saat tag diubah di CRM. Label yang namanya sama dengan tag dipasangkan otomatis; selain itu tag baru dibuat. Hanya untuk akun WhatsApp Business.', default: 'off', options: [{ value: 'off', label: 'Mati' }, { value: 'in', label: 'Dari HP ke CRM' }, { value: 'both', label: 'Dua arah' }], live: true, risk: 'careful', impact: 'Mode: {v}.' }),

  // ── Panggilan WhatsApp (ADR-0047) ───────────────────────────────────────
  bool({ key: 'calls.record', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Catat panggilan di percakapan', description: 'Setiap panggilan suara/video masuk dicatat sebagai baris "📞 Panggilan tak terjawab/ditolak" di thread kontak dan di riwayat panggilan. Bila dimatikan, panggilan tetap masuk riwayat tetapi tidak tampil di thread dan penelepon baru tidak dibuatkan kontak. Panggilan grup hanya masuk riwayat.', default: true, live: true }),
  bool({ key: 'calls.notify', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Beri tahu tim saat panggilan terlewat', description: 'Kirim notifikasi ke penanggung jawab percakapan (atau staf yang boleh membalas) bila panggilan tak terjawab atau ditolak otomatis.', default: true, live: true }),
  sel({ key: 'calls.action', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Tolak panggilan otomatis', description: 'Mencoba menolak panggilan lewat WhatsApp (rejectCall) agar nomor tidak berdering. "Di luar jam kerja" memakai jam kerja tim dari Jam Kerja AI. Nomor di daftar pengecualian tidak pernah ditolak. HP yang terhubung mungkin tetap berdering sampai penelepon berhenti — perilaku ini ditentukan WhatsApp.', default: 'none', options: [{ value: 'none', label: 'Jangan tolak (hanya catat)' }, { value: 'outside_hours', label: 'Tolak di luar jam kerja' }, { value: 'always', label: 'Tolak semua panggilan' }], live: true, risk: 'careful', impact: 'Mode: {v}.' }),
  sel({ key: 'calls.reply', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Balas otomatis lewat chat', description: 'Pesan teks singkat ke penelepon: "kami tidak menerima panggilan, silakan chat". Tidak dikirim ke pelanggan yang berhenti menerima pesan (STOP), panggilan grup, atau panggilan yang sudah lama lewat. Dibatasi jeda per nomor agar aman dari blokir.', default: 'off', options: [{ value: 'off', label: 'Mati' }, { value: 'rejected', label: 'Hanya bila panggilan ditolak otomatis' }, { value: 'all', label: 'Setiap panggilan masuk' }], live: true, risk: 'careful', impact: 'Mode: {v}.' }),
  txt({ key: 'calls.replyText', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Teks balasan (jam kerja)', description: 'Dikirim saat tim sedang bertugas.', default: 'Halo, mohon maaf nomor ini belum menerima panggilan telepon. Silakan kirim pesan di sini, tim kami akan membalas secepatnya 🙏', maxLength: 400, multiline: true, live: true }),
  txt({ key: 'calls.replyTextOutside', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Teks balasan (di luar jam kerja)', description: 'Dikirim saat tim tidak bertugas.', default: 'Halo, saat ini di luar jam layanan kami dan nomor ini tidak menerima panggilan telepon. Silakan tinggalkan pesan di sini, kami balas saat jam kerja 🙏', maxLength: 400, multiline: true, live: true }),
  num({ key: 'calls.replyCooldownMin', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Jeda balasan per nomor', description: 'Penelepon yang sama tidak dibalas lagi sebelum jeda ini lewat (anti-spam & anti-blokir).', default: 60, min: 5, max: 1440, unit: 'menit', live: true, impact: 'Maks. 1 balasan per {v} menit per nomor.' }),
  txt({ key: 'calls.allowList', group: 'panggilan', perm: 'calls.manage' as Permission, label: 'Daftar pengecualian (tidak ditolak, tidak dibalas)', description: 'Satu nomor per baris, mis. 0812xxxx atau 62812xxxx — untuk keluarga, mitra, atau pelanggan prioritas yang boleh menelepon.', default: '', maxLength: 2000, multiline: true, allowEmpty: true, live: true }),

  // ── Notifikasi ────────────────────────────────────────────────────────────
  num({ key: 'notif.floodLimit', group: 'notifikasi', label: 'Batas notifikasi per pengguna (biasa)', description: 'Lewat batas ini dalam satu jendela waktu, notifikasi tetap tercatat tetapi tidak berbunyi/push (diganti ringkasan).', default: 20, min: 5, max: 200, unit: 'notif/jendela', live: true }),
  num({ key: 'notif.floodLimitUrgent', group: 'notifikasi', label: 'Batas notifikasi per pengguna (mendesak)', description: 'Batas yang lebih longgar untuk notifikasi berprioritas mendesak.', default: 60, min: 10, max: 500, unit: 'notif/jendela', live: true }),
  num({ key: 'notif.floodWindowSec', group: 'notifikasi', label: 'Lebar jendela anti-banjir', description: 'Periode penghitungan batas notifikasi di atas.', default: 600, min: 60, max: 3600, unit: 'detik', live: true, impact: 'Jendela penghitungan {v} detik (bawaan {d}).' }),
  num({ key: 'notif.emailDelaySec', group: 'notifikasi', label: 'Jeda sebelum email notifikasi', description: 'Email baru dikirim bila notifikasi belum dibaca setelah jeda ini.', default: 300, min: 0, max: 3600, unit: 'detik', env: 'NOTIF_EMAIL_DELAY_SEC', live: true }),

  // ── Booking ───────────────────────────────────────────────────────────────
  num({ key: 'booking.noShowAfterMin', group: 'booking', label: 'Dianggap tidak hadir setelah', description: 'Booking terkonfirmasi yang lewat selesai sekian menit tanpa ditandai otomatis menjadi "tidak hadir".', default: 30, min: 5, max: 720, unit: 'menit', live: true, impact: 'Tidak hadir ditandai {v} menit setelah jadwal berakhir.' }),
  num({ key: 'booking.maxUpcomingPerContact', group: 'booking', label: 'Maks. jadwal mendatang per pelanggan (halaman publik)', description: 'Mencegah satu pelanggan memesan semua slot lewat halaman booking publik.', default: 3, min: 1, max: 20, unit: 'jadwal', live: true }),

  // ── Teks pesan sistem ─────────────────────────────────────────────────────
  txt({ key: 'booking.msgConfirm', group: 'pesan', label: 'Kalimat konfirmasi booking', description: 'Dipakai setelah "Halo <nama>,".', default: 'jadwal Anda sudah terkonfirmasi ✅', maxLength: 120, live: true }),
  txt({ key: 'booking.msgChanged', group: 'pesan', label: 'Kalimat jadwal berubah', description: 'Dikirim saat jadwal digeser.', default: 'jadwal Anda berubah. Berikut yang terbaru:', maxLength: 120, live: true }),
  txt({ key: 'booking.msgCancelled', group: 'pesan', label: 'Kalimat jadwal dibatalkan', description: 'Dikirim saat jadwal dibatalkan.', default: 'jadwal berikut sudah dibatalkan:', maxLength: 120, live: true }),
  txt({ key: 'booking.msgH24', group: 'pesan', label: 'Kalimat pengingat H-24 jam', description: 'Pengingat sehari sebelum jadwal.', default: 'mengingatkan jadwal Anda besok:', maxLength: 120, live: true }),
  txt({ key: 'booking.msgH1', group: 'pesan', label: 'Kalimat pengingat H-1 jam', description: 'Pengingat sekitar satu jam sebelum jadwal.', default: 'jadwal Anda sekitar 1 jam lagi:', maxLength: 120, live: true }),
  txt({ key: 'msg.optInThanks', group: 'pesan', label: 'Balasan setelah pelanggan setuju menerima promo', description: 'Wajib memuat kata STOP agar pelanggan tahu cara berhenti (kepatuhan).', default: 'Terima kasih! Anda akan kembali menerima info & promo dari kami. Balas STOP untuk berhenti.', maxLength: 300, multiline: true, requireText: 'STOP', live: true, risk: 'careful' }),

  // ── Tim & akun ────────────────────────────────────────────────────────────
  num({ key: 'team.inviteHours', group: 'tim', label: 'Masa berlaku undangan pengguna', description: 'Tautan undangan kedaluwarsa setelah jam ini; admin dapat mengundang ulang.', default: 72, min: 1, max: 720, unit: 'jam', live: true, impact: 'Undangan berlaku {v} jam sejak dikirim.' }),

  // ── API publik ────────────────────────────────────────────────────────────
  num({ key: 'api.numberCheckPerHour', group: 'api', label: 'Kuota cek nomor WhatsApp per saluran / jam', description: 'Batas endpoint pengecekan nomor untuk menjaga reputasi nomor.', default: 60, min: 5, max: 1000, unit: 'cek/jam', live: true, risk: 'careful' }),
  num({ key: 'api.otpPerRecipientPerHour', group: 'api', label: 'Maks. OTP per nomor penerima / jam', description: 'Pengaman penyalahgunaan OTP lewat API. Dibatasi maks. 20.', default: 5, min: 1, max: 20, unit: 'OTP/jam', live: true, risk: 'careful' }),

  // ── Grup ──────────────────────────────────────────────────────────────────
  num({ key: 'group.actionsPerMinute', group: 'grup', label: 'Maks. tindakan moderator per menit / nomor', description: 'Melindungi nomor WhatsApp dari blokir akibat aksi massal.', default: 10, min: 1, max: 30, unit: 'aksi/menit', live: true, risk: 'careful' }),
  num({ key: 'group.removeAfterViolations', group: 'grup', label: 'Keluarkan anggota setelah pelanggaran ke-', description: 'Jumlah pelanggaran dalam 24 jam sebelum anggota dikeluarkan (bila aturan mengizinkan "keluarkan").', default: 3, min: 2, max: 10, unit: 'pelanggaran', live: true }),

  // ── Filter kata kasar (ADR-0042) ──────────────────────────────────────────
  sel({ key: 'profanity.inboundAction', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Pesan masuk dari pelanggan', description: '"Tandai saja" mencatat jenis/tingkat/jumlah (bukan isi pesan) dan menandai percakapan. "Tandai & beri tahu supervisor" juga mengirim notifikasi. Pesan tetap tampil & diproses seperti biasa.', default: 'flag', options: [{ value: 'off', label: 'Mati' }, { value: 'flag', label: 'Tandai saja' }, { value: 'notify', label: 'Tandai & beri tahu supervisor' }], live: true, impact: 'Mode: {v}.' }),
  sel({ key: 'profanity.outboundAction', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Pesan keluar (agen, AI, otomasi)', description: '"Peringatkan agen" tetap mengirim tetapi menampilkan peringatan. "Blokir kirim (konfirmasi agen)" menahan pengiriman agen sampai agen menegaskan; pesan AI/otomasi yang terdeteksi TIDAK dikirim. Berlaku juga untuk kata kustom bertanda "pesan keluar" (mis. nama pesaing).', default: 'warn', options: [{ value: 'off', label: 'Mati' }, { value: 'warn', label: 'Peringatkan agen' }, { value: 'block', label: 'Blokir kirim (konfirmasi agen)' }], live: true, risk: 'careful', impact: 'Mode: {v}.' }),
  sel({ key: 'profanity.minLevel', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Tingkat minimum yang ditindak', description: 'Pesan dengan tingkat di bawah ini diabaikan. "Ringan" paling sensitif (lebih banyak positif palsu); "berat" hanya yang paling kasar.', default: 'sedang', options: [{ value: 'ringan', label: 'Ringan ke atas' }, { value: 'sedang', label: 'Sedang ke atas' }, { value: 'berat', label: 'Hanya berat' }], live: true, impact: 'Ambang: {v}.' }),
  sel({ key: 'profanity.matching', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Kecermatan pencocokan', description: '"Standar" menangani huruf besar/kecil, angka pengganti huruf (g0bl0k) & karakter mirip. "Teliti" juga menangkap sisipan pemisah/huruf berulang (g-o-b-l-o-k) — lebih banyak positif palsu pada teks pendek.', default: 'standard', options: [{ value: 'standard', label: 'Standar' }, { value: 'thorough', label: 'Teliti (pemisah & huruf berulang)' }], live: true, risk: 'careful' }),
  bool({ key: 'profanity.expandedList', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Sertakan kata berkonteks ganda', description: 'Daftar diperluas memuat kata yang juga punya arti sehari-hari (mis. nama hewan). Bawaan mati agar tidak salah menandai kalimat biasa.', default: false, live: true, risk: 'careful' }),
  sel({ key: 'profanity.groupAction', group: 'katakasar', perm: 'profanity.manage' as Permission, label: 'Grup WhatsApp: tindakan bila aturan "kata kasar" aktif', description: 'Berlaku hanya pada grup yang mengaktifkan aturan kata kasar (Otomasi → Anti-spam → Grup). Tindakan hapus/peringatan/keluarkan mengikuti pengaturan grup & mode pantau/tindak.', default: 'follow', options: [{ value: 'off', label: 'Abaikan (hanya catat)' }, { value: 'follow', label: 'Ikuti aksi aturan grup' }], live: true, risk: 'careful' }),

  // ── Aksi otomatis ─────────────────────────────────────────────────────────
  num({ key: 'auto.maxChainDepth', group: 'otomasi', label: 'Kedalaman maksimum rantai aturan otomatis', description: 'Aturan yang dipicu aturan lain dihentikan setelah kedalaman ini (anti-loop).', default: 3, min: 1, max: 5, unit: 'tingkat', live: true, risk: 'careful' }),

  // ── AI ────────────────────────────────────────────────────────────────────
  num({ key: 'ai.extractQuietMin', group: 'ai', label: 'Tunggu hening sebelum ekstraksi AI', description: 'Ekstraksi fakta pelanggan dijalankan setelah percakapan hening selama ini.', default: 2, min: 1, max: 30, unit: 'menit', live: true }),
  num({ key: 'ai.extractThrottleMin', group: 'ai', label: 'Jeda minimum antar-ekstraksi per percakapan', description: 'Mencegah ekstraksi berulang pada percakapan yang sama.', default: 10, min: 1, max: 240, unit: 'menit', live: true }),
  num({ key: 'ai.extractDailyQuota', group: 'ai', label: 'Kuota ekstraksi AI per hari', description: 'Batas pemanggilan ekstraksi per workspace per hari (kontrol biaya).', default: 300, min: 10, max: 5000, unit: 'ekstraksi/hari', env: 'EXTRACTION_DAILY_QUOTA', live: true, risk: 'careful' }),
  num({ key: 'ai.styleMinSamples', group: 'ai', label: 'Contoh balasan minimum sebelum gaya staf dipakai', description: 'Profil gaya bahasa baru dipakai AI setelah sekian balasan staf terkumpul.', default: 5, min: 3, max: 50, unit: 'balasan', live: true }),

  sel({ key: 'ai.temperaturePreset', group: 'ai', label: 'Gaya jawaban AI', description: 'Konsisten: jawaban sama setiap kali (cocok untuk klinik/keuangan). Seimbang: sehari-hari. Luwes: lebih bervariasi dan santai.', default: 'balanced', options: [{ value: 'consistent', label: 'Konsisten' }, { value: 'balanced', label: 'Seimbang' }, { value: 'creative', label: 'Luwes' }], live: true, impact: 'Berlaku untuk balasan Auto-Pilot dan saran Co-Pilot berikutnya.' }),
  num({ key: 'ai.maxAutoReplies', group: 'ai', label: 'Maks. balasan AI berturut-turut per percakapan', description: 'Setelah sebanyak ini balasan AI tanpa balasan manusia, percakapan diserahkan ke staf agar AI tidak memonopoli obrolan.', default: 8, min: 2, max: 30, unit: 'balasan', live: true, impact: 'Percakapan diserahkan ke staf setelah {v} balasan AI berturut-turut (bawaan {d}).' }),
  sel({ key: 'ai.replyLanguage', group: 'ai', label: 'Bahasa balasan AI', description: 'Otomatis: AI membalas dalam bahasa yang dipakai pelanggan. Atau paksa satu bahasa.', default: 'auto', options: [{ value: 'auto', label: 'Ikuti bahasa pelanggan' }, { value: 'id', label: 'Selalu Indonesia' }, { value: 'en', label: 'Selalu Inggris' }], live: true }),
  bool({ key: 'ai.handoverNoData', group: 'ai', label: 'Serahkan ke staf bila harga/stok tanpa data', description: 'Pertanyaan harga atau stok produk yang tidak punya dasar di katalog/pengetahuan diserahkan ke staf (AI tidak mengarang). Pertanyaan ongkir tidak termasuk: itu dihitung alat cek ongkir (Alat AI) atau ditanyakan datanya dulu.', default: true, live: true, risk: 'careful', impact: 'Dimatikan: AI boleh menjawab tanpa data katalog dan berisiko mengarang harga/stok.' }),
  bool({ key: 'ai.memoryCurrentTopic', group: 'ai', label: 'Ingatan sesi saja', description: 'AI hanya mengingat pesan sejak percakapan dibuka kembali terakhir kali; topik lama tidak terbawa.', default: false, live: true }),

  // ── Jam Kerja AI ──────────────────────────────────
  sel({ key: 'jamai.mode', group: 'jamai', label: 'Mode Jam Kerja AI', description: 'Mati: perilaku mengikuti mode AI per percakapan/channel. Di luar jam kerja: AI otomatis menjawab saat tim tidak bertugas, dan mengembalikan percakapan ke tim begitu jam kerja mulai.', default: 'off', options: [{ value: 'off', label: 'Mati' }, { value: 'outside', label: 'AI di luar jam kerja tim' }], live: true, risk: 'careful', impact: 'Pelanggan akan dijawab AI di luar jam {v}.' }),
  num({ key: 'jamai.startHour', group: 'jamai', label: 'Jam kerja tim mulai', description: 'Jam mulai tim melayani (waktu workspace).', default: 8, min: 0, max: 23, unit: 'jam', live: true }),
  num({ key: 'jamai.endHour', group: 'jamai', label: 'Jam kerja tim selesai', description: 'Jam selesai tim melayani. Sama dengan jam mulai = tim bertugas 24 jam.', default: 17, min: 0, max: 23, unit: 'jam', live: true }),
  sel({ key: 'jamai.days', group: 'jamai', label: 'Hari kerja tim', description: 'Di hari non-kerja, AI menjawab sepanjang hari.', default: 'weekdays', options: [{ value: 'weekdays', label: 'Senin–Jumat' }, { value: 'mon_sat', label: 'Senin–Sabtu' }, { value: 'every_day', label: 'Setiap hari' }], live: true }),

  // ── Tiket ──────────────────────────────────
  bool({ key: 'ticket.autoCreate', group: 'tiket', label: 'Buat tiket otomatis dari komplain', description: 'Percakapan yang berisi keluhan/refund/barang bermasalah otomatis dibuatkan tiket (hanya internal, tidak mengirim pesan ke pelanggan).', default: true, live: true }),
  num({ key: 'ticket.slaHoursNormal', group: 'tiket', label: 'Batas penyelesaian tiket prioritas normal', description: 'Tiket melewati batas ini ditandai terlambat.', default: 48, min: 1, max: 720, unit: 'jam', live: true }),
  num({ key: 'ticket.slaHoursHigh', group: 'tiket', label: 'Batas penyelesaian tiket prioritas tinggi', description: 'Tiket melewati batas ini ditandai terlambat.', default: 24, min: 1, max: 720, unit: 'jam', live: true }),
  num({ key: 'ticket.slaHoursUrgent', group: 'tiket', label: 'Batas penyelesaian tiket mendesak', description: 'Tiket melewati batas ini ditandai terlambat.', default: 4, min: 1, max: 720, unit: 'jam', live: true }),

  // ── Alat AI ──────────────────────────────────
  bool({ key: 'aitools.enabled', group: 'aitools', label: 'Izinkan AI memakai alat', description: 'Saklar utama. Mati = Auto-Pilot hanya membalas teks seperti biasa. Alat bertindak hanya pada percakapan Auto-Pilot.', default: false, live: true, risk: 'careful', impact: 'AI dapat memanggil alat yang diaktifkan di bawah, pada percakapan pelanggan sungguhan.' }),
  bool({ key: 'aitools.shipping', group: 'aitools', label: 'Alat: cek ongkir', description: 'AI dapat menghitung ongkir lewat RajaOngkir (hanya baca, tidak mengubah data).', default: true, live: true }),
  bool({ key: 'aitools.createOrder', group: 'aitools', label: 'Alat: buat pesanan', description: 'AI dapat membuat pesanan dari katalog (harga & stok SELALU dari katalog, bukan dari AI) berstatus "confirmed".', default: false, live: true, risk: 'careful', impact: 'Pesanan tercatat di CRM atas nama pelanggan dalam percakapan.' }),
  bool({ key: 'aitools.sendPayment', group: 'aitools', label: 'Alat: kirim QRIS pembayaran', description: 'AI dapat membuat dan mengirim QRIS untuk pesanan di percakapan ini (biaya Qrisly Rp100 per QR).', default: false, live: true, risk: 'careful', impact: 'QRIS dikirim ke pelanggan sungguhan dan menimbulkan biaya per QR.' }),
  bool({ key: 'aitools.http', group: 'aitools', label: 'Alat: HTTP kustom terdaftar', description: 'AI dapat memanggil alat HTTP yang didaftarkan admin (AI → Alat). AI tidak pernah menentukan URL sendiri.', default: false, live: true, risk: 'careful' }),
  num({ key: 'aitools.maxRounds', group: 'aitools', label: 'Maks. putaran pemanggilan alat per pesan', description: 'Berapa kali AI boleh memanggil alat lalu menimbang hasilnya sebelum menjawab (kontrol biaya & ulangan).', default: 2, min: 1, max: 3, unit: 'putaran', live: true }),
  num({ key: 'aitools.maxOrderValue', group: 'aitools', label: 'Batas nilai pesanan buatan AI', description: 'Pesanan di atas nominal ini tidak dibuat AI; percakapan diserahkan ke staf.', default: 5000000, min: 10000, max: 1000000000, step: 10000, unit: 'Rp', live: true, risk: 'careful' }),

  // ── CSAT ──────────────────────────────────
  bool({ key: 'csat.enabled', group: 'csat', label: 'Kirim survei kepuasan setelah percakapan selesai', description: 'Saat staf menekan Selesai, pelanggan diminta memberi skor 1–5. Hanya dikirim sekali per percakapan dan tidak ke grup.', default: false, live: true, risk: 'careful', impact: 'Pesan survei dikirim ke pelanggan sungguhan saat percakapan diselesaikan.' }),
  num({ key: 'csat.expireHours', group: 'csat', label: 'Batas waktu menjawab survei', description: 'Balasan angka 1–5 hanya dihitung sebagai jawaban survei dalam rentang ini.', default: 24, min: 1, max: 168, unit: 'jam', live: true }),
  txt({ key: 'csat.promptText', group: 'csat', label: 'Teks survei', description: 'Kalimat yang dikirim ke pelanggan. Pelanggan membalas dengan angka 1–5.', default: 'Terima kasih sudah menghubungi kami 🙏 Seberapa puas Anda dengan layanan tadi? Balas angka 1 (kurang puas) sampai 5 (sangat puas).', maxLength: 400, multiline: true, live: true }),
  txt({ key: 'csat.thanksText', group: 'csat', label: 'Teks terima kasih survei', description: 'Dikirim setelah pelanggan menjawab.', default: 'Terima kasih atas penilaian Anda! 🙏', maxLength: 300, multiline: true, live: true }),

  // ── Retensi ───────────────────────────────────────────────────────────────
  num({ ...RET, key: 'retention.aiRequestsDays', label: 'Log permintaan AI', description: 'Log pemakaian & biaya AI lebih tua dari ini dihapus.', default: 180, env: 'RETENTION_AI_REQUESTS_DAYS', impact: 'Log AI > {v} hari dihapus otomatis tiap 6 jam.' }),
  num({ ...RET, key: 'retention.apiLogDays', label: 'Log permintaan API publik', description: 'Riwayat pemanggilan API lebih tua dari ini dihapus.', default: 90, env: 'RETENTION_API_LOG_DAYS' }),
  num({ ...RET, key: 'retention.webhookDeliveriesDays', label: 'Riwayat pengiriman webhook', description: 'Bukti pengiriman webhook keluar.', default: 30, env: 'RETENTION_WEBHOOK_DELIVERIES_DAYS' }),
  num({ ...RET, key: 'retention.automationRunsDays', label: 'Riwayat eksekusi automasi', description: 'Log jalannya aturan automasi.', default: 90, env: 'RETENTION_AUTOMATION_RUNS_DAYS' }),
  num({ ...RET, key: 'retention.moderationDays', label: 'Log moderasi grup', description: 'Catatan tindakan moderasi grup WhatsApp.', default: 180, env: 'RETENTION_GROUP_MODERATION_DAYS' }),
  num({ ...RET, key: 'retention.simulationsDays', label: 'Hasil simulasi AI', description: 'Riwayat uji simulasi asisten.', default: 30, env: 'RETENTION_AI_SIMULATIONS_DAYS' }),
  bool({ key: 'health.dailyCheck', group: 'kesehatan', label: 'Pemeriksaan kesehatan harian', description: 'Sistem memeriksa drift izin/fitur tiap hari dan memberi tahu admin hanya bila ada temuan baru.', default: true, live: true }),
  bool({ key: 'health.autoFixLow', group: 'kesehatan', label: 'Perbaiki otomatis yang berisiko rendah', description: 'Hanya perbaikan yang tidak mengubah akses siapa pun (mis. membersihkan kunci izin usang). Perbaikan lain selalu menunggu persetujuan admin.', default: true, live: true }),
  // Retensi data operasional (ADR-0041). 0 = tidak pernah dihapus otomatis (bawaan aman; hanya admin yang mengaktifkan).
  num({ ...RET, min: 0, key: 'retention.tasksDoneDays', label: 'Tugas selesai', description: 'Tugas berstatus selesai dihapus setelah sekian hari. 0 = simpan selamanya.', default: 0, impact: 'Tugas selesai lebih dari {v} hari dihapus permanen.' }),
  num({ ...RET, min: 0, key: 'retention.ticketsClosedDays', label: 'Tiket selesai/ditutup', description: 'Tiket berstatus resolved/closed dihapus setelah sekian hari. 0 = simpan selamanya.', default: 0, impact: 'Tiket selesai lebih dari {v} hari dihapus permanen.' }),
  num({ ...RET, min: 0, key: 'retention.bookingsPastDays', label: 'Booking yang sudah lewat', description: 'Booking yang sudah berakhir dihapus setelah sekian hari. 0 = simpan selamanya.', default: 0, impact: 'Booking berakhir lebih dari {v} hari lalu dihapus permanen.' }),
];

/** Pengaturan yang sudah punya panel sendiri — ditautkan dari menu Konfigurasi agar tidak ganda (sumber kebenaran tetap di panel itu). */
export interface LinkedSetting { group: string; label: string; description: string; to: string; perm?: Permission }
export const LINKED_SETTINGS: LinkedSetting[] = [
  { group: 'ai', label: 'Efisiensi token & biaya AI', description: 'Saklar fitur, debounce, cache, batas konteks (ADR-0035).', to: '/ai/usage', perm: 'ai.use' },
  { group: 'notifikasi', label: 'Notifikasi: jam kerja, eskalasi, retensi, ringkasan', description: 'Bawaan workspace & preferensi per pengguna (ADR-0030).', to: '/settings/notifications' },
  { group: 'tim', label: 'Keamanan: sesi, 2FA, kebijakan sandi', description: 'Sengaja dipisah — hanya admin, dengan batas aman.', to: '/settings/security', perm: 'users.policy' },
  { group: 'tim', label: 'Peran, divisi & cakupan data', description: 'RBAC (ADR-0027).', to: '/settings/roles', perm: 'users.roles' },
  { group: 'otomasi', label: 'Routing, SLA, round-robin & persetujuan balasan', description: 'Aturan routing & SLA per prioritas.', to: '/settings/routing', perm: 'team.view' },
  { group: 'kampanye', label: 'Pipeline & tahap deal', description: 'Pipeline default & tahap diatur langsung di Pipeline.', to: '/pipeline', perm: 'pipeline.configure' },
  { group: 'booking', label: 'Tipe acara, jam kerja, buffer & pengingat', description: 'Durasi, buffer, jam kerja dan zona waktu diatur per tipe acara.', to: '/calendar', perm: 'calendar.view' },
  { group: 'tim', label: 'Kolom kontak kustom & status prospek', description: 'Field dan status prospek per workspace.', to: '/settings/fields', perm: 'contacts.fields' },
  { group: 'pesan', label: 'Balasan cepat & makro', description: 'Template balasan staf.', to: '/settings/canned' },
];

// ── Fungsi murni (diuji tanpa DB) ───────────────────────────────────────────

export const SETTING_BY_KEY: ReadonlyMap<string, SettingDef> = new Map(SETTINGS_REGISTRY.map((d) => [d.key, d]));

export type SettingValue = number | boolean | string;

export interface CoerceResult { ok: true; value: SettingValue; clamped: boolean }
export interface CoerceError { ok: false; error: string }

/** Validasi tipe + jepit ke rentang aman. Fungsi murni. */
export function coerceSetting(def: SettingDef, raw: unknown): CoerceResult | CoerceError {
  switch (def.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? { ok: true, value: raw, clamped: false } : { ok: false, error: `${def.label}: harus berupa ya/tidak` };
    case 'number': {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: `${def.label}: harus berupa angka` };
      const step = def.step ?? 1;
      let v = Math.round(raw / step) * step;
      if (step < 1) v = Number(v.toFixed(6));
      const lo = def.min ?? -Infinity;
      const hi = def.max ?? Infinity;
      const c = Math.min(hi, Math.max(lo, v));
      return { ok: true, value: c, clamped: c !== raw };
    }
    case 'select': {
      const s = typeof raw === 'string' ? raw : '';
      return def.options?.some((o) => o.value === s) ? { ok: true, value: s, clamped: false } : { ok: false, error: `${def.label}: pilihan tidak dikenal` };
    }
    case 'text': {
      if (typeof raw !== 'string') return { ok: false, error: `${def.label}: harus berupa teks` };
      const t = raw.replace(/\r\n/g, '\n').trim();
      if (!t && def.allowEmpty) return { ok: true, value: '', clamped: false };
      if (!t) return { ok: false, error: `${def.label}: tidak boleh kosong (gunakan Kembalikan bawaan)` };
      if (def.requireText && !t.toLowerCase().includes(def.requireText.toLowerCase())) return { ok: false, error: `${def.label}: wajib memuat "${def.requireText}"` };
      const max = def.maxLength ?? 500;
      return { ok: true, value: t.slice(0, max), clamped: t.length > max };
    }
  }
}

/** Nilai efektif = tersimpan (valid) → bawaan efektif. Nilai rusak jatuh ke bawaan, tidak pernah melempar. */
export function resolveSetting(def: SettingDef, stored: unknown, effectiveDefault: SettingValue = def.default): SettingValue {
  if (stored === undefined || stored === null) return effectiveDefault;
  const r = coerceSetting(def, stored);
  return r.ok ? r.value : effectiveDefault;
}

/** Cari parameter (UI & API): cocokkan label, deskripsi, kunci, dan nama grup. */
export function matchesSetting(def: SettingDef, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const grp = SETTING_GROUPS.find((x) => x.id === def.group)?.label ?? '';
  return [def.label, def.description, def.key, grp].some((s) => s.toLowerCase().includes(q));
}

export const renderImpact = (def: SettingDef, value: SettingValue) =>
  def.impact?.replace(/\{v\}/g, String(value)).replace(/\{d\}/g, String(def.default));
