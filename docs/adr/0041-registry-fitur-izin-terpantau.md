# ADR-0041 — Registry fitur: izin, rute, menu, data & integrasi terpantau otomatis

Status: diterima.

## Konteks
Audit (2026-12-13): izin ADR-0027 tidak pernah dipantau terhadap modul baru. Tidak ada mekanisme yang memaksa fitur baru
mendaftarkan izin, menu, tabel, atau keterkaitan ke Aksi Otomatis/notifikasi/audit/retensi/API publik. Temuan: 12 izin BCC
dicadangkan tanpa rute; sejumlah celah audit/retensi/ekspor/API publik di Tugas, Tiket, Pesanan, Kalender, dll.; menu web
hanya disembunyikan (rute web tidak dipagari, server tetap menegakkan).

## Keputusan
1. `packages/shared/src/features.ts` = sumber kebenaran tunggal per fitur (izin, rute, rute publik/cukup-login + alasan, halaman, menu, tabel, kemampuan integrasi yes/na/gap + bukti).
2. `apps/api/test/features-unit.test.ts` GAGAL bila rute/halaman/menu/izin/tabel baru belum terdaftar, rute tanpa penjaga, izin yatim, atau klaim "yes" tak terbukti.
3. Boot: `syncPermissionCatalog()` membandingkan katalog izin dengan yang dikenal tiap workspace; izin baru → daftar "perlu ditinjau" + notifikasi `permission.new` ke admin. Peran kustom & peran sistem yang sudah diubah TIDAK mendapat izin baru (deny-by-default); peran sistem yang belum diubah mengikuti tingkat bawaan (g/s/a); admin selalu penuh.
4. Pemantau rute live (onRoute/onResponse) menandai rute yang melayani tanpa requireUser/requirePerm dan tak dideklarasikan.
5. Izin baru `system.health` (admin): `GET /api/system/health`, `POST /system/health/{resync,fix}`; `/api/org/permission-review{,/ack,/apply-defaults}`.
6. UI: Pengaturan → Kesehatan izin; panel "Izin baru perlu ditinjau" di Peran & izin (`?review=1`).

## Konsekuensi
Perilaku akses tidak melemah. Izin `system.health` hanya admin.

## Perbaikan-diri terkendali (tambahan)
- Temuan digolongkan risiko: **rendah** (tak mengubah akses/data; otomatis bila `health.autoFixLow`), **sedang** (mengubah izin/retensi; satu klik admin + audit), **tinggi** (butuh kode/keputusan; jadi "permintaan perbaikan" teks siap tempel — aplikasi TIDAK pernah menulis kode sendiri).
- Pemeriksaan harian (`health.dailyCheck`): perbaikan risiko rendah, lalu notifikasi `health.new` ke admin hanya untuk temuan BARU.
- "Sengaja, abaikan" menyimpan pengecualian beralasan (dapat dipulihkan) agar temuan sama tak muncul lagi.
- Endpoint: `/system/health/{run,fix,dismiss,restore,requests}`; state di `workspaces.settings.healthState` (tanpa migrasi).
- Celah integrasi yang dulu `gap` ditutup: audit otomatis terpusat (`autoAudit`), retensi tugas/tiket/booking (Konfigurasi, bawaan mati), ekspor CSV tiket/pesanan/booking (`*.export`), API publik baca-saja deals/tasks/orders/bookings/tickets, filter segmen booking.

## Belum selesai
Tes UI untuk panel; pemagaran rute web per izin; uji HTTP endpoint API publik baru.
