# Fase 33 — Registry fitur & pemantauan izin (ADR-0041)

**Jawaban atas "apakah peran & izin selalu ter-update?"** Sebelumnya tidak: tak ada mekanisme yang memaksanya. Kini ada.

## Komponen
- `packages/shared/src/features.ts` — registry: izin, rute (publik/cukup-login + alasan), halaman, menu, tabel, kemampuan integrasi (yes+bukti / na / gap).
- `apps/api/test/features-unit.test.ts` — guard CI (`npx tsx --test apps/api/test/features-unit.test.ts`).
- `apps/api/test/features-api.test.ts` — alur peninjauan izin & kesehatan (butuh API jalan).
- Boot: `syncPermissionCatalog()` → izin baru per workspace → notifikasi `permission.new` → panel di Peran & izin (`?review=1`).
- Pemantau rute live → temuan di Pengaturan → Kesehatan izin (izin `system.health`, admin).

## Aturan akses izin baru (tidak ada yang dilemahkan)
Admin selalu penuh · peran sistem yang belum diubah mengikuti tingkat bawaan (g/s/a) · peran sistem yang sudah diubah dan semua peran kustom TIDAK mendapatkannya sampai admin menetapkan (tombol "Terapkan bawaan ke peran sistem" hanya menyentuh Supervisor/Agent yang diubah).

## Celah yang diketahui
Terdaftar sebagai `gap` di registry dan tampil di panel (audit, ekspor, retensi, API publik untuk Tugas/Tiket/Pesanan/Kalender, dll.). Tutup satu per satu lalu ubah statusnya.
