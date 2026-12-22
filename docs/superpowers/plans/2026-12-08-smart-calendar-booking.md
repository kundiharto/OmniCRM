# Smart Calendar & Booking — rencana pelaksanaan

**Tujuan:** modul booking & kalender (fase 25, ADR-0032) sesuai `../specs/2026-12-08-smart-calendar-booking-design.md`.

**Arsitektur:** aturan murni di `packages/shared/src/calendar.ts`; pemuatan data & efek samping di
`apps/api/src/services`; penyedia kalender di balik satu antarmuka; penjadwal di proses API (butuh `sendMessage`
dan `notify`) dengan kunci Redis.

**Batasan global:** skema hanya bertambah · tanpa dependensi npm baru · jaringan keluar lewat `egressRequest` ·
kredensial lewat `encrypt()` · busy block tanpa judul/isi · AI hanya via tombol + pratinjau · tes hanya
workspace sementara + channel Simulator · tanpa commit · UI & pesan berbahasa Indonesia.

## Tugas
1. **Skema** — `packages/db/src/schema.ts`, migrasi `0031` (tabel/kolom), `0032` (trigger hapus data pribadi).
   Verifikasi: `npm run db:generate && npm run db:migrate`.
2. **Mesin** — `shared/src/calendar.ts`: `computeSlots`, `routeHosts`, `pickHost`, `zonedToUtc`, `areaScore`,
   `buildIcs`, `classifyTravel`. Tes `apps/api/test/calendar-unit.test.ts` (tanpa server).
3. **Booking** — `services/availability.ts`, `services/booking.ts`, `routes/calendar.ts`, izin `calendar.*`,
   jenis notifikasi, gabung kontak, anonimisasi. Tes `calendar.test.ts`: booking ganda ditolak, PIC lengket,
   round-robin, tugas persiapan, reschedule/batal, cakupan data.
4. **Sinkronisasi** — `services/calendar-providers/{types,simulator,google,microsoft,caldav,ics}.ts`,
   `services/calendar-sync.ts`, `routes/calendar-sync.ts` (koneksi, OAuth, webhook, ICS feed). Tes
   `calendar-providers.test.ts` (http palsu) dan `calendar-sync.test.ts` (Simulator): privasi, all-day, geser/hapus dari HP.
5. **Publik** — `routes/booking-public.ts` (`/api/book/*`, rate limit), `web/src/pages/book/*`.
6. **UI internal** — `web/src/pages/Calendar.tsx` + `components/calendar/*`; panel sinkronisasi; tugas terjadwal.
7. **Integrasi** — `/booking` di Composer, `services/booking-messages.ts` (konfirmasi, H-24, H-1), no-show.
8. **AI** — `routes/calendar-ai.ts`: briefing, sarankan slot; saran buffer perjalanan (deterministik).
9. **Tutup** — typecheck, build, seluruh tes, cek UI di browser, ADR-0032, fase 25, README, ARCHITECTURE, catatan sesi.

## Review Focus
1. Dua orang mengambil slot yang sama bersamaan → tepat satu berhasil.
2. Acara all-day "Free" (hari libur/ulang tahun) tidak menutup slot.
3. Judul acara pribadi tidak muncul di DB, API tim, atau halaman publik.
4. Pelanggan di zona WITA/WIT melihat jam yang benar dan yang tersimpan benar (UTC).
5. Acara CRM yang ditulis ke kalender tidak terbaca balik sebagai busy block ganda.
