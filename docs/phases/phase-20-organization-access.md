# Fase 20 — Organisasi, peran & akses pengguna (ADR-0027)

**UI (Pengaturan):** *Pengguna* · *Divisi* · *Peran & izin* · *Keamanan*; *Profil Saya* (2FA & sesi); halaman `/invite`.

## Cara pakai singkat
1. **Divisi:** buat pohon (mis. Penjualan → Penjualan Jakarta), pilih kepala divisi & anggota. Tab *Garis pelaporan* menampilkan atasan–bawahan.
2. **Peran & izin:** mulai dari template (Sales, CS Junior, Manajer Divisi, Marketing, Peninjau) atau duplikat peran; atur tingkat, cakupan data, akses channel, penyamaran, dan matriks izin.
3. **Pengguna:** *Tambah / undang* → peran, divisi, atasan, jabatan, channel, tim, jam kerja. *Kelola → Keamanan* untuk tautan atur sandi, reset sandi/2FA, paksa keluar, nonaktifkan (chat yang belum selesai dilepas ke antrean).
4. **Pratinjau akses** (ikon mata): jumlah data yang terlihat, channel, orang dalam cakupan, bidang disamarkan, dan izin per modul — dihitung dengan helper yang sama dengan penegakan API.

## API
- `GET /api/users` (daftar rekan) · `GET /api/org/users` · `POST /api/users` · `PATCH /api/users/:id`
- `POST /api/users/:id/{invite,logout,2fa/reset}` · `GET /api/users/:id/{sessions,access}`
- `GET|POST /api/org/divisions` · `PATCH|DELETE /api/org/divisions/:id` · `PUT /api/org/divisions/:id/members`
- `GET|POST /api/org/roles` · `PUT|DELETE /api/org/roles/:id` · `POST /api/org/roles/:id/{duplicate,reset}`
- `GET|PUT /api/org/security-policy`
- `POST /api/auth/invite/{info,accept}` · `GET /api/me/sessions` · `POST /api/me/sessions/revoke` · `POST /api/me/2fa/{setup,enable,disable}`
- `GET /api/contacts/export`

## Untuk pengembang
- Izin baru: tambahkan di `packages/shared/src/permissions.ts` (dengan bawaan `g`/`s`/`a`), lalu `requirePerm(req, 'modul.aksi')`. Peran yang izinnya sudah disesuaikan admin **tidak** otomatis mendapat izin baru.
- Data pelanggan: pakai `conversationScope`, `contactScope`, `ownerScope`, `taskScope`, `assertContactAccess`, `loadAccessibleConversation`.
- Bidang sensitif baru: daftarkan nama kuncinya di `services/masking.ts`.
- Setelah mengubah peran/keanggotaan, panggil `refreshAccess(workspaceId)` agar room Socket.IO dihitung ulang.

## Migrasi
`0023_material_epoch` (tabel `divisions`, `roles`; kolom baru `users`, `sessions`, `teams`) dan `0024_system_roles_backfill` (peran sistem per workspace + tautan user lama). Jalankan `npm run db:migrate`.

## Hasil uji (dev, 2026-12-08)
Workspace uji terpisah, dihapus sesudahnya (baris `audit_logs`-nya tetap ada karena append-only).
- API & realtime: 87/87 — kompatibilitas role lama, cakupan data, penyamaran, hanya-baca, anti-eskalasi, 2FA, sesi, undangan, kebijakan sandi, nonaktif, audit.
- UI (Chrome headless): 27/27 pada layar admin, CS Junior, wajib ganti sandi, dan peninjau.
- `npm run typecheck` & `npm run build:web` lolos.
- Belum diuji: pemindaian QR 2FA dengan aplikasi autentikator sungguhan (kode diverifikasi terhadap vektor RFC 6238), jam kerja pada pembagian chat langsung, kebijakan batas diam & kedaluwarsa sandi.

## Batasan sadar
Lihat bagian *Konsekuensi* di ADR-0027 (modul tingkat workspace, jangkauan penyamaran). Undangan tidak dikirim lewat email — admin menyalin tautan.
