# Catatan PR: `feat/clickerp-wa-acl-sync`

Pengamanan hak akses multi-inbox untuk integrasi ClickERP. Kontrak: [docs/clickerp_integration_contract.md](docs/clickerp_integration_contract.md). Alasan: [ADR-0050](docs/adr/0050-kunci-integrasi-acl-inbox.md).

## Sebelum dipakai
1. Cadangkan database, lalu jalankan `npm run db:migrate` (`0051` kolom dan indeks, `0052` trigger) **sebelum** berkas baru dipasang. Kode baru gagal tanpa kolom itu.
2. Menyimpan berkas di `packages/*` saat mode dev berjalan me-restart gateway WhatsApp. Pilih waktu sepi.
3. Integrasi yang sudah memanggil `POST /api/v1/messages` harus mengirim `Idempotency-Key`.

## Belum diuji
- Pengiriman, laporan status, dan STOP lewat nomor WhatsApp nyata (perangkat tertaut dan Cloud API). Semua uji memakai simulator dan penerima webhook lokal.
- Sambungan dari ClickERP nyata.
- OTP dengan template AUTHENTICATION dan akun Cloud API nyata.

## Keputusan
- OTP yang diminta pelanggan sendiri tetap terkirim setelah STOP (disetujui pengguna, 2026-12-23). Syaratnya ada di ADR-0050 nomor 9.

## Tindak lanjut (tidak menghambat)
- API lama `/public/v1` masih memakai hak pembuat kunci tanpa ACL inbox. Kunci integrasi sudah ditolak di sana.
- Channel belum punya bagian/departemen, jadi `department_tag` selalu `null`.
