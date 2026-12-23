# Catatan perubahan

Perubahan yang terasa oleh pengguna dan pengembang integrasi. Rincian teknis ada di [ADR](docs/adr/README.md).

## Belum dirilis

### Ditambahkan
- **API publik `/api/v1`:** 84 endpoint untuk percakapan, pesan, kontak, deal, tiket, pesanan, broadcast, AI, analitik, dan webhook. Ada `Idempotency-Key`, scope, batas permintaan, dan format kesalahan yang seragam. Mulai dari [docs/api](docs/api/README.md).
- **Webhook v1:** 23 event bertanda tangan, riwayat pengiriman, kirim ulang, dan ping.
- **Dokumentasi interaktif** di `/docs/api`, OpenAPI 3.1, dan koleksi Postman yang dibuat dari kode.
- **Pengaturan → Developer** menggantikan "Integrasi & API": kunci, webhook, riwayat pengiriman, dan log permintaan.
- **Channel Custom (API):** sambungkan aplikasi chat sendiri ke inbox, otomasi, dan AI.
- **Serah terima AI ke manusia:** penanda di chat, kartu berisi kebutuhan, status, dan sentimen, tombol Ambil alih dan Buat tiket, serta menu "Serahkan ke manusia".

### Diubah
- Setelah serah terima, AI tidak membalas sampai mode Auto-Pilot dipilih lagi.

### Pembaruan database
- Migrasi `0049` dan `0050` hanya menambah kolom, tabel, indeks, dan trigger. Jalankan `npm run db:migrate` sebelum menyalakan versi baru.

### Kompatibilitas
- `/public/v1` dan webhook format lama tetap berjalan tanpa perubahan.
