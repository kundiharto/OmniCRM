# ADR-0051 — Panel ERP di layar chat tanpa menyimpan data

- Status: Accepted. Diterapkan (2026-12-23) · diuji dengan server ClickERP tiruan, belum dengan ClickERP nyata
- **Membuka ulang terbatas:** keputusan 16 Desember 2026 ([ADR-0045](0045-hapus-odoo-approval-ringkasan.md)), sesuai persetujuan K10
- **Tetap berlaku dari ADR-0045:** tidak ada salinan transaksi ERP dan tidak ada pusat persetujuan di Omni CRM. Modul, tabel, dan izin lama tidak dihidupkan lagi
- **Memperluas:** [ADR-0050](0050-kunci-integrasi-acl-inbox.md) ke arah sebaliknya

## Konteks
CS perlu melihat tagihan dan memulai penawaran tanpa meninggalkan chat. Memakai satu API key admin akan membuat semua staf melihat semua dokumen, dan menyalin transaksi akan mengulang masalah yang membuat integrasi lama dihapus.

## Keputusan
1. **Baca langsung, atas nama user yang login.** Server Omni CRM menandatangani JWT HS256 60 detik per permintaan. `sub` diambil dari sesi, dan `req` mengikat bukti itu ke jalur dan isinya. Tidak ada API key.
2. **Rahasia tersendiri per arah.** Rahasia ADR-0050 tidak dipakai ulang, sehingga kebocoran satu arah tidak membuka arah lainnya. Mengganti alamat server selalu membuat rahasia baru; tanpa itu, orang yang bisa mengubah alamat dapat menampung bukti user lalu memakainya di server asli.
3. **Hanya admin penuh** yang mengatur sambungan, karena rahasianya bisa mewakili siapa pun.
4. **Peran dari ClickERP** (K13) lewat `views` dan `actions`. Omni CRM tidak menebak dari peran lokal. Akses panel terpisah dari saklar "Boleh Mengirim" di pemetaan user, supaya staf yang tidak boleh mengirim tetap bisa melihat tagihan (keputusan pemilik, 2026-12-23).
5. **Daftar izin field di server.** Jawaban dibangun ulang field demi field, status berupa kode, dan pesan galat ClickERP tidak diteruskan. Margin dan biaya berhenti di server walau ClickERP keliru mengirimnya.
6. **Ringkasan CS murni memuat faktur, penawaran, dan pesanan** dari semua Sales, terbatas pada nomor, jenis, total, sisa, tanggal, dan status (keputusan pemilik, 2026-12-23). CS merangkap Sales hanya melihat faktur di ringkasan; penawarannya lewat daftar yang disaring Record Rules, supaya penawaran Sales lain tidak terlihat.
7. **Kontak ganda dipilih manusia** sebelum transaksi dimuat. Pilihan hanya diingat di tab browser dan harus salah satu kandidat percakapan itu.
8. **Cache memori 15 detik**, dengan kunci workspace, sambungan, dan user. Tidak ada tabel baru; yang tersimpan hanya konfigurasi terenkripsi di `workspace_integrations`.
9. **Kendala ClickERP tidak menyentuh chat.** Batas waktu 5 detik, lalu 10 detik tanpa mencoba lagi kecuali staf memintanya. Semua kendala dijawab `200` dengan keadaan yang bisa ditampilkan.
10. **Draf aman diulang.** Satu kunci per formulir; permintaan bersamaan digabung di server, dan ClickERP menjadi pengaman akhir lewat `Idempotency-Key`. Bila jawabannya hilang, staf diminta mencoba lagi dengan kunci yang sama.
11. **Jaringan:** HTTPS publik saja. Alamat internal didaftarkan pengelola server di `ERP_PANEL_PRIVATE_HOSTS`, bukan dari layar.

## Konsekuensi
- Setelah hak dicabut di ClickERP, data lama masih bisa terlihat paling lama 15 detik.
- Setiap membuka panel menambah dua permintaan ke ClickERP.
- Penggabungan klik ganda berlaku dalam satu proses API. Bila nanti ada beberapa proses, jaminannya bergantung pada idempotensi ClickERP.
- Panel baru berguna setelah ClickERP membuat empat endpoint di [kontraknya](../clickerp_panel_contract.md).
