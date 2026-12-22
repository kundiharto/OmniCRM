# ADR-0046 — Upgrade Baileys 7.1.1 → 7.2.4

- Status: Accepted. Diterapkan (2026-12-22) · belum diuji dengan koneksi WhatsApp nyata
- **Terkait:** ADR-0025 (stabilitas WhatsApp), ADR-0016

## Konteks
Paket yang dipakai adalah `baileys` (bukan `@whiskeysockets/baileys`). Terpasang 7.1.1 (`^7.1.1`). Rilis **stabil** terbaru di npm (`latest`) adalah **7.2.4** (17 Des 2026); tidak ada pre-release di atasnya. Rilis 7.2.2 memuat **perbaikan keamanan**. Node minimum paket: ≥ 20 (proyek memakai 22).

## Keputusan
Versi dikunci tepat `baileys: 7.2.4` di `apps/wa-gateway/package.json`. Dependensi transitif baru: `baileys-core@0.6.1` (inti Rust/WASM), `libsignal@7.0.1`, `protococktail`; `music-metadata` dan beberapa paket lain tidak lagi ditarik.

## Perubahan kode
| Berkas | Perubahan | Alasan |
|---|---|---|
| `apps/wa-gateway/src/auth-state.ts` | Tambah `keys.listIds(type)` | 7.2 menyimpan `message-secret` di key store dan memakai `listIds` untuk membersihkannya. Format baris `wa_auth_keys` **tidak berubah** (tipe baru hanya tambahan baris `message-secret:<id>`), jadi sesi lama terbaca apa adanya. |
| `apps/wa-gateway/src/session.ts` | `getMessage` hanya mengembalikan pesan bila `key.fromMe` | Panduan migrasi 7.2: `getMessage` hanya cadangan dan harus cocok `fromMe`. |
| `apps/wa-gateway/src/session.ts` | `recentMessageCache: { maxMessages: 512, ttlMs: 300000 }` | Bawaan 7.2 berubah (256 tanpa batas waktu); perilaku 7.1 dipertahankan. |

Tidak perlu diubah (sudah diperiksa): `requestPairingCode` sudah di dalam try/catch; aplikasi tidak mengirim `buttonsMessage` (tombol di Baileys sudah dirender sebagai pilihan bernomor); status masuk (`status@broadcast`) sudah disaring di `normalize.ts`; `messages.update` hanya dipakai untuk status kirim pesan keluar, edit, hapus, dan polling.

## Perubahan perilaku yang perlu diketahui
- **Pemetaan error stream mengikuti WhatsApp Web:** konflik tipe selain `replaced` dan kode 516 kini menjadi 401 (`loggedOut`). Handler `loggedOut` di `session.ts` menghapus kredensial sesi (perilaku yang sudah ada untuk perangkat yang dikeluarkan). Stream error tanpa kode kini 408 (`connectionLost`, bukan 500) → ditangani sebagai sambung ulang biasa dengan backoff.
- Pengisian pre-key: 812 per unggahan (sebelumnya 5); sedikit lebih banyak trafik saat login.
- Unggah media: host tanpa kemajuan 60 dtk ditinggalkan, host berikutnya dicoba (`mediaUploadTimeoutMs`).
- `buttonsMessage` ditolak dengan 400 (tidak dipakai di proyek ini).

## Cadangan & rollback
Sebelum upgrade, tabel `wa_auth_keys`, `wa_links`, `channels` dicadangkan (pg_dump, format custom, izin 600) ke berkas cadangan lokal — di luar repo, berisi kredensial terenkripsi. Rollback:
1. Hentikan gateway.
2. Kembalikan `apps/wa-gateway/package.json` dan `package-lock.json` ke versi sebelumnya (`git checkout -- apps/wa-gateway/package.json package-lock.json`, atau set `"baileys": "7.1.1"`) lalu `npm install`.
3. Sesi umumnya tetap terbaca (format kredensial sama). Hanya bila baris `wa_auth_keys` rusak: `pg_restore --data-only --clean -t wa_auth_keys -d "$DATABASE_URL" sesi-wa.dump` (hentikan gateway dulu).

## Yang belum terverifikasi
Koneksi nyata ke server WhatsApp (sambung ulang sesi, kirim/terima, QR/kode tautan, status, grup) belum dijalankan agar sesi pengguna tidak terganggu. Langkah uji: restart gateway (`npm run dev -w @omni/wa-gateway`), pastikan status kembali **Tersambung** tanpa QR, kirim pesan ke nomor uji sendiri, lalu cek log `reason`/`replaced` di riwayat koneksi.
