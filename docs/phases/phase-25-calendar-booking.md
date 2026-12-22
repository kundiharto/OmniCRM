# Fase 25 — Smart Calendar & Booking (ADR-0032)

Status: **selesai dikerjakan**; Google, Outlook, dan Apple **belum diuji dengan akun nyata**.

## Migrasi
`0031` (11 tabel baru; kolom `tasks.scheduled_start/end`, `contacts`/`contact_addresses` `latitude/longitude`),
`0032` (trigger hapus data pribadi booking). `npm run db:migrate`.

## Pemakaian
1. **Kalender → Jenis acara:** buat jenis (online / onsite / demo), pilih anggota. Tanpa anggota tidak bisa dibooking.
   Jam kerja dari profil pengguna; bila kosong Senin–Jumat 09.00–17.00. Unit demo ditambahkan di halaman yang sama.
2. **Di chat:** ketik `/booking` (atau ikon kalender) → tautan personal muncul di kotak tulis. Ikon kalender berkaca
   pembesar = *Sarankan slot kosong* (AI).
3. **Pelanggan** memilih tanggal & jam; lewat tautan personal tanpa mengisi data. Ubah/batal lewat tautan di pesan.
4. **Kalender → Jadwal:** hari / minggu / bulan, lapisan booking, tenggat tugas, ulang tahun VIP. **Tim:** semua anggota
   berdampingan. Klik booking: tandai hadir, ubah jadwal, batalkan, briefing.
5. **Kalender → Sinkronisasi:** tiap staf menghubungkan akunnya, memilih kalender untuk cek bentrok dan satu kalender
   kerja, atau membuat tautan ICS privat.
6. **Kontak → Ringkasan:** jadwal kontak dan titik lokasi (tempel tautan Maps). **Tugas:** isi *Jam pengerjaan* agar
   menutup slot.

## Konfigurasi `.env`
`APP_WEB_URL` (bawaan `PUBLIC_BASE_URL`), `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET`, `BOOKING_WRITE_LIMIT`.

- **Google:** Google Cloud Console → aktifkan Calendar API → OAuth client "Web application" → redirect URI
  `<APP_WEB_URL>/api/calendar/oauth/google/callback`.
- **Microsoft:** Entra ID → App registration → redirect URI `…/api/calendar/oauth/microsoft/callback`, izin delegasi
  `Calendars.ReadWrite`, `User.Read`, `offline_access`.
- **Apple:** tidak perlu konfigurasi server; staf memakai app-specific password.
- Push langsung aktif bila `PUBLIC_BASE_URL` berawalan `https://` (Google juga mensyaratkan domain terverifikasi).

## API utama
| Keperluan | Rute |
|---|---|
| Jenis acara, unit | `/calendar/event-types`, `/calendar/resources`, `/calendar/options` |
| Ketersediaan & booking | `GET /calendar/availability`, `/calendar/bookings[/:id[/slots\|reschedule\|cancel\|outcome\|resolve-change]]` |
| Tampilan | `GET /calendar/events`, `/calendar/team` |
| Tautan chat | `POST /calendar/links` |
| Publik | `/book/link/:token`, `/book/event/:id`, `/book/manage/:token` |
| Sinkronisasi | `/calendar/connections`, `/calendar/external/:id`, `/calendar/oauth/:provider/*`, `/calendar/push/*`, `/calendar/feed` |
| AI | `POST /ai/calendar/briefing/:id`, `/ai/calendar/suggest-slots` |

Izin: `calendar.view`, `.book`, `.team`, `.sync`, `.manage`. Halaman web publik: `/book/*`.

## Uji
`npm run test:calendar` (API dev harus jalan): aturan murni, booking, sinkronisasi dengan penyedia Simulator, adapter
Google/Outlook/CalDAV dengan HTTP tiruan, dan tombol AI dengan adapter `mock`. Workspace sementara + channel Simulator.

## Belum
Uji dengan akun Google/Outlook/iCloud nyata · Zoom API · geocoding alamat · pengaturan jam khusus per jenis acara di UI
(API sudah menerima `hours`).
