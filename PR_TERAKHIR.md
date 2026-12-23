# Catatan PR: `feat/panel-erp-chat`

Panel ClickERP di layar chat: tagihan, penawaran, dan inquiry dibaca langsung atas nama staf yang login, ditambah pemicu draf. Kontrak: [docs/clickerp_panel_contract.md](docs/clickerp_panel_contract.md). Alasan: [ADR-0051](docs/adr/0051-panel-erp-stateless.md). Cabang ini berdiri di atas `feat/clickerp-wa-acl-sync`, jadi cabang itu harus masuk lebih dulu.

## Sebelum dipakai
1. Tidak ada migrasi baru. Panel mati sampai admin penuh mengisi **Pengaturan → ClickERP**.
2. ClickERP harus lebih dulu menyediakan empat endpoint di kontrak; saat ini belum ada satu pun.
3. Bila ClickERP ada di jaringan internal, isi `ERP_PANEL_PRIVATE_HOSTS`.
4. Memasang berkas di `packages/*` saat mode dev berjalan me-restart gateway WhatsApp. Pilih waktu sepi.

## Belum diuji
- Sambungan ke ClickERP nyata: Record Rules, hak buat draf, dan idempotensi baru diuji dengan server tiruan.
- `npm run keys:rotate` dengan kredensial integrasi pada database nyata.

## Keputusan
- CS murni melihat faktur, penawaran, dan pesanan semua Sales di ringkasan (disetujui pengguna, 2026-12-23). CS merangkap Sales tetap hanya melihat penawaran miliknya.
- Saklar "Boleh Mengirim" di pemetaan user ClickERP tidak menutup panel. ClickERP perlu saklar akses panel tersendiri (disetujui pengguna, 2026-12-23).

# Bagian sebelumnya: `feat/clickerp-wa-acl-sync` (belum masuk `main`)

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
