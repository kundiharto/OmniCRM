# ADR-0026: Aksi Otomatis (gaya Odoo) & penemuan modul otomatis

- **Status:** Accepted
- **Tanggal:** 2026-12-08

## Konteks
Otomasi yang ada (auto-reply, alur, siklus hidup) masing-masing terikat satu modul. Dibutuhkan mesin umum seperti *Automated Actions* Odoo (model + pemicu + kondisi + aksi) dan **setiap modul/fitur baru harus otomatis bisa diotomasi** tanpa mengubah kode.

## Keputusan
1. **Penemuan otomatis dari database.** `auto-meta.ts` membaca `information_schema`, FK, enum, dan PK untuk membangun daftar model, field (tipe, opsi enum, relasi) dan relasi. Registri label (Indonesia) hanya memperkaya tampilan; tabel/kolom tanpa label tetap muncul (ditandai ✦). Tabel tanpa `workspace_id` dipetakan lewat FK pertama ke tabel milik workspace. Field kustom kontak muncul sebagai `custom_attrs.<kunci>`.
2. **Trigger Postgres generik + outbox.** Setiap tabel yang layak dipasangi trigger `auto_capture` (boot + tiap 5 menit, idempoten, fungsi memuat hash versi). Trigger hanya menulis ke `auto_events` bila ada aturan **aktif** untuk workspace+model itu; kolom sensitif (`hash/secret/token/password/_enc/api_key/…`) tidak pernah disalin. Karena di level DB, **semua jalur tulis** (API, worker, gateway, migrasi/modul baru) otomatis terekam.
3. **Pemicu:** dibuat, diubah (field dipantau + syarat sebelum/sesudah), dibuat-atau-diubah, dihapus, waktu (field tanggal ± selisih, tahunan, toleransi, dedupe lewat `auto_runs.occasion`, tanpa backfill), webhook masuk (token URL, HMAC opsional, pencarian record), manual.
4. **Kondisi:** grup bersarang SEMUA/SALAH SATU, 19 operator, jalur relasi (`contact.name`), `old.`, `payload.`. **Templat** `{{path | filter}}`.
5. **Aksi tetap & tervalidasi (bukan "jalankan kode"):** ubah data, buat data, kirim pesan (hormati STOP & opt-in), catatan internal, notifikasi, alihkan, tag, status prospek, tahap pipeline, tugas, webhook keluar (Egress Layer + HMAC), tunggu, berhenti; syarat "hanya jika" per aksi. Dipilih agar tidak ada eksekusi kode bebas dari UI.
6. **Pengaman:** rantai penyebab lewat `set_config('omni.auto_ctx')` → tidak pernah memicu diri sendiri & maksimum 3 tingkat; jeda per record; batas eksekusi per jam → aturan **dijeda otomatis** + notifikasi admin; aturan baru selalu nonaktif; simulasi (dry-run) tanpa efek; audit pada setiap perubahan; log per langkah + ulangi; deny-list tabel rahasia/sistem.
7. **Resep** siap pakai (12) dibuat nonaktif.

## Konsekuensi
- Tabel baru → ≤5 menit (atau tombol "Pindai sekarang") sudah menjadi model yang bisa diberi aturan; tidak perlu kode.
- Trigger menambah sedikit biaya tulis, tetapi early-exit bila tidak ada aturan aktif.
- Pemicu waktu belum untuk model tanpa `workspace_id` langsung.

## Terkait
ADR-0010, ADR-0015, ADR-0020, ADR-0022, ADR-0023
