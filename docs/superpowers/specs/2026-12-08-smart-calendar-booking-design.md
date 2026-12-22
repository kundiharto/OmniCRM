# Smart Calendar & Booking — Audit (Tahap 1) & rancangan

- Tanggal: 2026-12-08 · Status: **disetujui & dilaksanakan** — lihat ADR-0032 dan `docs/phases/phase-25-calendar-booking.md`
- Spesifikasi: `~/Downloads/gemini-code-1796703382370.md`
- Nomor berikutnya: ADR-0032, fase 25, migrasi 0031
- Dasar: `npm run typecheck` bersih. Tes tidak dijalankan pada tahap audit.

## Tujuan
Alternatif Cal.com di dalam CRM, terhubung Smart Contact, Smart Task, Smart CS, dan kalender pribadi/kantor staf.
90% aturan deterministik; AI hanya lewat tombol dengan pratinjau.

Bukan tujuan: menulis ulang modul lama; mengubah arti `tasks.due_at`, formulir "booking" di Otomasi, atau
kalender pengiriman di Kampanye.

## Yang sudah ada (dipakai ulang)
| Kebutuhan | Yang ada |
|---|---|
| PIC pelanggan | `contacts.owner_user_id` (spesifikasi menyebutnya `assigned_user_id`) |
| Jam kerja & zona staf | `users.work_hours`, `isWithinWorkHours`, `timezoneOfRegion` (WIB/WITA/WIT) |
| Tim | `teams`, `team_members` |
| Alamat berjenjang | `contacts.region_code`, `contact_addresses`, `services/address.ts` |
| Catatan tersemat | `contact_notes.is_pinned` |
| Tugas | `tasks` (`type` termasuk meeting/visit, `dedupe_key`, `source_kind`/`source_id`), `createOnce`, `pickAssignee` |
| Slash command | `Composer.tsx` (macro & template balasan) |
| Kirim pesan | `services/outbound.ts` `sendMessage` (jendela 24 jam, channel Simulator) |
| Notifikasi staf | `services/notifications.ts` `notify()` |
| Rahasia & jaringan keluar | `encrypt/decrypt`, `packages/server/src/egress.ts` |
| Penjadwal | `apps/worker/src/scheduler.ts` `every()` |
| Akses | `requirePerm`, `services/scope.ts`, `services/masking.ts` |
| Produk | `products`, `product_variants` |

## Yang belum ada
- Tabel jadwal/event/booking, ketersediaan, atau kalender eksternal.
- OAuth Google/Microsoft, CalDAV, ICS. (`ai_oauth_tokens` hanya untuk sumber AI.) `GOOGLE_CLIENT_ID` dan
  `MICROSOFT_CLIENT_ID` tidak ada di `.env`.
- Komponen kalender harian/mingguan. (Tab Kalender di Kampanye hanya daftar kiriman per bulan.)
- Jam mulai/selesai pada tugas (hanya `due_at`).
- Titik koordinat pada kontak/alamat.
- Unit demo sebagai barang yang bisa dibooking (`products` hanya punya `stock`).
- Halaman publik di aplikasi web (semua rute React butuh login).
- Kolom "produk diminati" (harus diturunkan dari deal, pesanan, percakapan).

## Tambahan skema (semua tabel baru atau kolom nullable/ber-default)
| Tabel baru | Isi |
|---|---|
| `event_types` | nama, slug, durasi, jenis (online/onsite/demo), buffer sebelum/sesudah, jeda minimum, horizon, jam default, cara tautan rapat, status kontak setelah konfirmasi, tugas persiapan, pengingat |
| `event_type_hosts` | anggota yang melayani jenis acara, aktif, penanda giliran |
| `booking_resources`, `event_type_resources` | unit demo/alat, opsional merujuk `products` |
| `bookings` | jenis, kontak, percakapan, host, resource, mulai, selesai, buffer, zona, status (confirmed/cancelled/completed/no_show), lokasi, tautan rapat, kode wilayah, catatan kebutuhan, hash token kelola, jejak reschedule |
| `booking_links` | hash token `/booking` yang terikat `contact_id`, kedaluwarsa |
| `calendar_connections` | per user: penyedia (google/microsoft/caldav/simulator), kredensial terenkripsi, status |
| `external_calendars` | kalender di tiap koneksi: dipakai cek bentrok?, pribadi?, satu target tulis per user |
| `external_busy_blocks` | **hanya** mulai, selesai, all-day, status, penanda perjalanan, id eksternal. Tanpa judul/isi |
| `booking_external_events` | pemetaan booking ↔ acara eksternal (etag) untuk sync dua arah |
| `calendar_feeds` | hash token ICS privat, bisa diganti |

Kolom baru: `tasks.scheduled_start`, `tasks.scheduled_end`; `contacts` dan `contact_addresses` `latitude`, `longitude`.

Ikut disentuh: izin modul `calendar`, jenis notifikasi baru, `DENY_TABLES` (token/kredensial/busy block),
gabung kontak (`MOVABLE`), anonimisasi/hapus data.

## Pendekatan
**Sinkronisasi** — dipilih A (usulan):
- **A. Adapter sendiri per penyedia** di balik satu antarmuka, pola ADR-0003, plus adapter Simulator untuk tes.
  Data tetap di server sendiri; kita yang merawat tiga integrasi.
- B. Layanan gabungan (Nylas, Cronofy): lebih cepat, berbayar per akun, data kalender lewat pihak ketiga.
- C. Menempelkan Cal.com self-host: user dan kontak jadi ganda, bertentangan dengan permintaan integrasi penuh.

**Slot** — dihitung saat diminta dari booking + tugas terjadwal + busy block (fungsi murni di `packages/shared`),
bukan tabel slot yang dimaterialkan. Booking ganda dicegah dengan kunci transaksi per host/resource lalu cek ulang.

## Batasan yang perlu diketahui
1. Google/Outlook asli baru bisa diuji setelah pemilik aplikasi mendaftarkan OAuth app dan mengisi client id/secret
   di `.env`. Push/webhook butuh URL HTTPS publik; tanpa itu dipakai polling berkala.
2. Apple CalDAV memakai app-specific password dan tidak punya push (polling). ICS feed hanya satu arah.
3. Pengingat WhatsApp Cloud API di luar jendela 24 jam butuh template yang disetujui Meta.
4. Tidak ada commit sama sekali di repo; perubahan tidak bisa dikembalikan lewat git.

## Keputusan bawaan (usulan; koreksi bila perlu)
1. PIC kontak bukan host jenis acara tersebut, atau nonaktif → round-robin.
2. Staf tanpa jam kerja → jam default jenis acara (Sen–Jum 09.00–17.00), bukan 24 jam.
3. Tautan rapat otomatis: Google Meet / Teams lewat kalender utama; selain itu tautan custom. Zoom API menyusul.
4. Koordinat diisi manual (tempel tautan Maps); tanpa geocoding berbayar. Tanpa koordinat, tautan Maps memakai teks alamat.
5. Area clustering: cocokkan kode kecamatan, lalu kota.
6. Deteksi perjalanan vs privasi: judul acara hanya diperiksa di memori saat sync; yang disimpan penanda
   "perjalanan" saja.
7. Pengingat H-24 dan H-1: percakapan terakhir kontak; di luar jendela WA → template bila ada, lalu email, lalu
   tugas untuk staf. Kontak opt-out tidak dikirimi.
8. Unit demo = tabel `booking_resources` (bukan mengurangi stok produk).

## Urutan pengerjaan setelah disetujui
1. Skema, mesin ketersediaan, routing PIC, tes unit.
2. Sinkronisasi: Simulator → ICS feed → CalDAV → Google → Outlook.
3. Halaman booking publik, kalender internal (hari/minggu/bulan, layer, tim), panel pengaturan sinkronisasi.
4. `/booking`, tugas persiapan, pengingat, no-show, tombol AI.

Tiap tahap: tes, typecheck, build, ADR/fase/README/ARCHITECTURE, data uji dibersihkan, hanya channel Simulator.

## Koordinasi
ADR-0031 / fase 24 (Smart Contact & Smart Task) sudah tertulis berstatus selesai; sesi terkait sedang idle.
Skema `tasks` dan `contacts` akan ditambah lagi, jadi cek ulang kedua modul sebelum mulai menulis kode.
