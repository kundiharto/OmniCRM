# Fase 23 — Notifikasi pintar (ADR-0030)

## Cara pakai
- **Lonceng** (rel kiri di desktop, tab *Notifikasi* di ponsel): daftar *Belum dibaca / Semua /
  Ditunda*, saring per jenis, tandai semua dibaca. Klik membuka percakapan, kontak (termasuk
  pesanan/deal), tugas, kampanye, atau channel. Menu ⋯: tandai dibaca/belum, tunda 1 jam / 3 jam /
  besok, bisukan percakapan/kontak/channel, hapus.
- Judul tab menampilkan jumlah belum dibaca; suara & toast untuk yang baru.
- Menu ⋯ pada header chat: **Bisukan notifikasi**.
- **Pengaturan → Notifikasi:** aktifkan push di perangkat ini, jeda sementara, matriks jenis × kanal
  (Aplikasi / Push / Email), jam tenang, hanya jam kerja, zona waktu, suara, sembunyikan isi push,
  ringkasan harian/mingguan, daftar yang dibisukan.
- **Bawaan workspace** (izin `notifications.manage`): matriks bawaan, jam tenang, eskalasi, ambang
  SLA/tugas/channel/AI, retensi, channel Email pengirim.
- **Aksi Otomatis → Kirim notifikasi:** pilihan *Jenis notifikasi* dan *Prioritas*.

## Jenis peristiwa
| Kelompok | Jenis | Penerima |
|---|---|---|
| Percakapan | pesan masuk (milik saya / belum ditugaskan), mention, catatan internal, bisikan, ditugaskan/dialihkan, tunda berakhir, persetujuan balasan | penangani, yang disebut, penyetuju, atau semua yang boleh membalas |
| SLA | hampir/lewat batas, eskalasi | penangani (belum ditugaskan: supervisor); eskalasi: atasan |
| Tugas | diberikan, jatuh tempo, terlambat | penanggung jawab |
| Penjualan | prospek panas (nama status memuat "hot"/"panas"), deal pindah tahap, pesanan baru/dibayar, formulir terkonfirmasi | pemilik kontak/penangani; bila kosong supervisor |
| Kampanye | selesai, gagal/dijeda otomatis | pembuat & penyetuju |
| Sistem | channel terputus, biaya/kuota AI melonjak, sumber AI bermasalah, aksi otomatis dijeda, anti-spam grup, ringkasan | pemegang izin terkait |

## Push di HP
Butuh **HTTPS** (localhost boleh untuk dev). Android: buka di Chrome → *Aktifkan push*.
iPhone/iPad (iOS 16.4+): Safari → Bagikan → *Tambahkan ke Layar Utama*, buka dari ikon, lalu aktifkan.

## API
- `GET /api/notifications?filter=unread|all|snoozed&group=&before=` · `/unread-count`
- `POST /api/notifications/read` (`ids` atau `all`) · `/:id/unread` · `/:id/snooze` · `DELETE /:id`
- `GET|PUT /api/notifications/preferences` · `GET /digest/preview`
- `GET|POST|DELETE /api/notifications/mutes`
- `GET /api/notifications/push` · `POST /push/subscribe|unsubscribe|test`
- `GET|PUT /api/notifications/workspace`
- Dev saja: `POST /api/dev/notifications/tick` (jalankan outbox & pemindai sekarang)
- Socket.IO: `notification`, `notification:sync`; klien mengirim `client:visibility`

## Operasional
```bash
npm run db:migrate            # migrasi 0026–0028
npm run test:notifications    # unit + integrasi (API dev harus berjalan)
```
Env opsional: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_EGRESS_MODE`,
`RETENTION_NOTIFICATIONS_DAYS`, `NOTIF_EMAIL_DELAY_SEC`, `NOTIF_SCAN_MS`. Tautan di email memakai
`PUBLIC_BASE_URL`.

Retensi: notifikasi terbaca dihapus setelah N hari (bawaan 90, diatur per workspace), yang belum
dibaca setelah 2N; outbox yang tertinggal setelah 1 hari.

## Hasil uji (dev, 2026-12-08)
Workspace uji sementara (channel Simulator; email ke SMTP tiruan lokal; layanan push tiruan lokal),
dihapus sesudahnya. Tidak ada kiriman ke pelanggan.
- `npm test`: 50/50 (36 notifikasi + 14 alamat). Cakupan: vektor RFC 8291, VAPID, service worker
  (lingkungan tiruan), jam tenang/zona waktu, dedup, cakupan data, mention, sedang-dilihat, bisukan,
  preferensi, penyamaran, anti-banjir, SLA + eskalasi, penjualan, tugas, channel, biaya AI, aksi
  `notify`, penghapusan data pribadi, SSRF langganan push, kirim push, retensi, email & ringkasan.
- UI di browser pada 375 / 768 / 1280 px (diperiksa manual, bukan tes otomatis): badge & judul tab,
  daftar, klik ke percakapan/tugas, toast realtime, menu aksi, preferensi & bawaan workspace, form
  aksi `notify`; tanpa luapan horizontal.
- Service worker terdaftar & aktif di Chrome headless.

**Belum diuji:** push sungguhan lewat layanan Google/Apple/Mozilla ke perangkat fisik (HP), email lewat
SMTP penyedia nyata, ringkasan mingguan, dan lingkungan produksi.
