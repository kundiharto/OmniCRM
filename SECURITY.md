# Keamanan

## Melaporkan celah

Laporkan secara tertutup lewat tab **Security → Report a vulnerability** di repositori ini. Jangan membuka issue publik.

Sertakan langkah untuk mengulangi masalah, dampaknya, dan versi (hash commit) yang dipakai. Jangan kirim data pelanggan, token, atau sesi WhatsApp asli.

## Versi yang didukung

Perbaikan keamanan hanya untuk versi terbaru di branch `main`.

## Bila Anda menjalankan Omni CRM sendiri

- Simpan `APP_ENCRYPTION_KEY` di tempat aman dan terpisah dari backup. Kunci ini membuka sesi WhatsApp dan token channel.
- Jalankan di belakang HTTPS. Jangan buka port Postgres dan Redis ke internet.
- Aktifkan 2FA untuk akun admin.
- Baileys adalah klien WhatsApp tidak resmi. Baca peringatannya di [README](README.md#channel-yang-didukung).

Panduan lengkap: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
