# Catatan perubahan

Perubahan yang terasa oleh pengguna dan pengembang integrasi. Rincian teknis ada di [ADR](docs/adr/README.md).

## Belum dirilis

### Ditambahkan
- **API publik `/api/v1`:** 90 endpoint untuk percakapan, pesan, kontak, deal, tiket, pesanan, broadcast, AI, analitik, dan webhook. Ada `Idempotency-Key`, scope, batas permintaan, dan format kesalahan yang seragam. Mulai dari [docs/api](docs/api/README.md).
- **Webhook v1:** 30 event bertanda tangan, riwayat pengiriman, kirim ulang, dan ping.
- **Dokumentasi interaktif** di `/docs/api`, OpenAPI 3.1, dan koleksi Postman yang dibuat dari kode.
- **Pengaturan → Developer** menggantikan "Integrasi & API": kunci, webhook, riwayat pengiriman, dan log permintaan.
- **Channel Custom (API):** sambungkan aplikasi chat sendiri ke inbox, otomasi, dan AI.
- **Serah terima AI ke manusia:** penanda di chat, kartu berisi kebutuhan, status, dan sentimen, tombol Ambil alih dan Buat tiket, serta menu "Serahkan ke manusia".
- **Kunci integrasi (ClickERP):** ERP bertindak atas nama user yang sedang bekerja lewat bukti bertanda tangan, sehingga staf hanya bisa memakai inbox miliknya. Ada daftar user dan inbox, pemeriksaan sebelum kirim, rekonsiliasi status, dan webhook status tanpa isi chat. Lihat [kontraknya](docs/clickerp_integration_contract.md).
- **Panel ClickERP di chat:** tagihan, penawaran, dan inquiry pelanggan tampil di samping percakapan sesuai hak tiap staf di ClickERP, dengan tombol Buat Draft Inquiry dan Buat Draft Quotation. Data dibaca langsung dan tidak disimpan di Omni CRM. Sambungkan di **Pengaturan → ClickERP**; sisi ClickERP perlu mengikuti [kontraknya](docs/clickerp_panel_contract.md).
- **OTP di API v1:** `POST /api/v1/messages/otp` mengirim kode verifikasi lewat template resmi, dengan scope `otp:send`. Kodenya tidak disimpan, dan pemakaiannya masuk log audit.
- **Berhenti dua level:** pelanggan bisa berhenti dari promosi saja atau dari semua pesan otomatis. Staf mengaturnya di panel kontak.

### Diubah
- Balasan **STOP** sekarang menghentikan semua pesan otomatis, termasuk pesanan dan tagihan. Hanya kode OTP yang diminta pelanggan sendiri yang tetap terkirim. **STOP PROMO** hanya menghentikan promosi. Kontak yang sudah berhenti sebelumnya tetap di level promosi. Staf tetap bisa membalas chat.
- `POST /api/v1/messages` wajib menyertakan `Idempotency-Key`, dan pelakunya harus punya izin membalas.
- Inbox yang tidak boleh diakses dijawab `403 inbox_access_denied`, bukan `404`, dan dicatat di log audit. Broadcast lewat API ikut dibatasi per inbox.
- Kampanye, sequence, Status WhatsApp, dan kalendernya mengikuti hak akses channel. Staf tidak lagi bisa melihat, mengubah, atau menjalankannya di channel yang bukan haknya.
- Nomor atau email yang dipakai beberapa kontak dijawab `409 contact_ambiguous` beserta kandidatnya. Sebelumnya API memilih kontak tertua.
- Setelah serah terima, AI tidak membalas sampai mode Auto-Pilot dipilih lagi.

### Diperbaiki
- `npm run keys:rotate` sekarang ikut mengenkripsi ulang kredensial integrasi (ongkir, QRIS, iklan, ClickERP). Sebelumnya terlewat, sehingga integrasi itu putus setelah kunci lama dihapus.

### Pembaruan database
- Migrasi `0049` sampai `0052` hanya menambah kolom, tabel, indeks, dan trigger. Jalankan `npm run db:migrate` sebelum menyalakan versi baru.

### Kompatibilitas
- `/public/v1` dan webhook format lama tetap berjalan tanpa perubahan.
