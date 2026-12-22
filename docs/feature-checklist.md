# Definition of Done — fitur/modul baru (ADR-0041)
- [ ] Daftarkan di `packages/shared/src/features.ts`: izin (modul), rute, halaman, menu, tabel.
- [ ] Setiap rute: `requirePerm(...)`; publik hanya via token/API key/tanda tangan → isi `publicRoutes` + alasan; cukup-login → `sessionRoutes`.
- [ ] Izin baru di `permissions.ts` dengan tingkat bawaan (g/s/a) yang aman; tinjau di Peran & izin.
- [ ] Nyatakan kemampuan: Aksi Otomatis (DENY_TABLES bila rahasia), notifikasi, segmen, ekspor, audit, retensi, data scope, konfigurasi, API publik (yes+bukti / na+alasan / gap).
- [ ] Jalankan: `npx tsx --test apps/api/test/features-unit.test.ts`.
