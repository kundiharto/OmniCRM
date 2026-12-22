# ADR-0027: Struktur organisasi, peran kustom, cakupan data & keamanan akun

- **Status:** Accepted
- **Tanggal:** 2026-12-08

## Konteks
Hanya ada tiga peran tetap (Admin/Supervisor/Agent) yang dicek langsung di kode (`requireRole`), tanpa divisi, garis pelaporan, matriks izin, atau batas data. Pemilik produk meminta pengaturan pengguna yang lengkap, termasuk tingkatannya.

## Keputusan
1. **Katalog izin di kode** (`packages/shared/src/permissions.ts`), format `modul.aksi`, dipakai API dan UI. Tiap izin punya bawaan `g`/`s`/`a` yang **meniru persis** aturan role lama pada route yang digantikannya. Semua `requireRole`/`isManager` diganti `requirePerm`/`can`; keputusan akses tidak lagi membaca nama role.
2. **Peran** (`roles`) per workspace: izin, tingkat (1–100), cakupan data, akses channel, bidang disamarkan. Tiga peran sistem tidak dapat dihapus. **Admin selalu penuh dan terkunci**; Supervisor/Agent boleh diubah izinnya dan dikembalikan ke bawaan (`permissions = NULL` berarti ikut katalog). `users.role` dipertahankan sebagai *peran dasar* yang disinkronkan, untuk label dan notifikasi; peran kustom tidak pernah berperan dasar admin.
3. **Organisasi:** `divisions` bertingkat dengan kepala divisi; satu user satu divisi; `users.manager_id` sebagai garis pelaporan (lingkaran ditolak). Tim (routing) tetap terpisah dan boleh ditautkan ke divisi.
4. **Cakupan data:** `own` · `division` · `division_tree` (divisi sendiri/yang dipimpin + turunannya + bawahan berantai) · `workspace`; opsi menyertakan data belum dipegang. Ditegakkan pada percakapan (assignee), kontak (pemilik / percakapan), deal (pemilik), pesanan & rekaman formulir (lewat kontak), tugas, analitik, Sampah, dan realtime.
5. **Akses channel:** `assigned` (keanggotaan, perilaku agent lama) · `selected` (daftar di peran) · `all`.
6. **Penyamaran bidang** (telepon, email, nilai uang) dilakukan **terpusat** di hook `preSerialization` dan pada event Socket.IO. Bidang yang disamarkan tidak bisa dicari atau ditulis balik. Ekspor CSV adalah izin tersendiri, ikut cakupan & penyamaran, dan diaudit.
7. **Anti-eskalasi:** selain admin, hanya dapat mengelola user bertingkat lebih rendah yang aksesnya tidak melampaui miliknya, dan memberi peran yang tidak melampaui izin, cakupan, channel, dan penyamaran miliknya; tidak dapat mengubah akses sendiri. Admin aktif terakhir tidak dapat dinonaktifkan/diturunkan.
8. **Akun:** undangan/atur sandi lewat tautan sekali pakai 72 jam (token di fragmen URL, disimpan sebagai hash); kebijakan sandi, kedaluwarsa, masa sesi, batas diam, batas perangkat; **TOTP 2FA** (RFC 6238, tanpa dependensi, rahasia terenkripsi, kode pemulihan sekali pakai); daftar sesi & paksa keluar.
9. **Jam kerja** hanya memengaruhi pembagian chat otomatis, bukan hak masuk.
10. **Audit** (`audit_logs`) untuk setiap perubahan peran, izin, divisi, user, sesi, 2FA, kebijakan, dan ekspor.
11. Tabel `roles` & `divisions` masuk `DENY_TABLES` Aksi Otomatis agar otomasi tidak dapat menaikkan hak akses.

## Alternatif yang ditolak
- **Pustaka RBAC/ABAC (CASL, Casbin):** aturan kita sederhana; menambah dependensi dan bahasa kebijakan baru.
- **Row-Level Security Postgres:** pool koneksi & worker bersama membuat konteks per user rumit dan berisiko diam-diam menyaring pekerjaan latar.
- **Penyamaran per route:** mudah terlewat saat route baru dibuat.
- **Mengganti enum `users.role`:** memutus data dan kode yang ada tanpa manfaat.

## Konsekuensi
- User lama tidak berubah perilakunya (migrasi `0024` menautkan peran sistem). Perubahan kecil: tugas hanya dapat ditautkan ke kontak/percakapan yang boleh diakses; membuang ke Sampah dan menyetujui balasan hanya pada percakapan yang boleh diakses; user baru yang diberi password awal wajib menggantinya saat masuk pertama.
- Route baru **wajib** memakai `requirePerm` dan, bila menyentuh data pelanggan, helper di `services/scope.ts`.
- **Belum dibatasi cakupan** (tingkat workspace): kampanye & penerimanya, segmen/siklus hidup, Aksi Otomatis, daftar anti-spam, API publik (diatur scope API key). Karena itu izin modul-modul tersebut sebaiknya tidak diberikan ke peran bercakupan sempit.
- Penyamaran berbasis nama bidang & pola; angka di dalam isi pesan, notifikasi, dan lampiran tidak disamarkan. Berkas `/api/files/*` hanya mensyaratkan login (kunci acak).
- Cakupan dihitung per permintaan; untuk organisasi sangat besar perlu cache.
- Realtime menyaring per socket (server tunggal); bila API diskalakan, perlu adapter dan penyaringan lintas node.

## Terkait
ADR-0004, ADR-0019, ADR-0023, ADR-0024, ADR-0026
