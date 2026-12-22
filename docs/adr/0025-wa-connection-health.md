# ADR-0025: Kesehatan koneksi WhatsApp, rakit ulang socket & tautan tanpa QR

- **Status:** Accepted
- **Tanggal:** 2026-12-08

## Konteks
Koneksi Baileys sering putus/macet: (1) gateway dev dijalankan dengan `tsx watch` sehingga setiap simpan file memutus WhatsApp; (2) dua proses yang memegang sesi sama menghasilkan `connectionReplaced`, dan kode lama berhenti selamanya; (3) `sendMessage` bisa menggantung tanpa error — antrean kirim per nomor (concurrency 1) ikut macet; (4) kegagalan `connect()` tidak dijadwalkan ulang; (5) VPS kerap ditolak saat tautan lewat QR.

## Keputusan
1. **Kunci pemilik sesi** (`wa:owner:<channel>` di Redis, TTL 45 dtk, diperpanjang 15 dtk, dilepas saat shutdown): hanya satu proses gateway boleh memegang socket sebuah nomor. Kunci hilang → socket dilepas tanpa logout.
2. **Deteksi macet (stall):** `sendMessage` dibungkus timeout (30 dtk teks, 120 dtk media). Timeout → socket **dirakit ulang**. Detak 20 dtk: tidak ada frame masuk > 75 dtk **dan** ping aktif gagal → rakit ulang; status "menyambung" > 90 dtk → rakit ulang. Keepalive Baileys dirapatkan ke 20 dtk.
3. **Rakit ulang** = tutup socket lama **tanpa logout**, baca ulang auth state dari DB, sambungkan lagi (~2–5 dtk). Kredensial/kunci tidak dihapus, worker antrean tetap hidup. Batas 5×/10 menit; lebih dari itu jeda 60 dtk (mencegah membanjiri WhatsApp). Dapat dipicu manual dari UI.
4. **Pengiriman tanpa ganda:** ID pesan deterministik per job (`3EB0` + md5 job:indeks) & didaftarkan sebelum kirim → percobaan ulang setelah macet tidak mengirim dua kali, echo dari HP tidak tercatat dobel. Worker menunggu hingga 45 dtk saat sedang menyambung, sehingga percobaan ulang BullMQ tidak habis percuma.
5. **Reconnect:** backoff + jitter, penghitung backoff di-reset hanya setelah stabil 2 menit, `connect()` yang gagal dijadwalkan ulang. `connectionReplaced` dicoba ulang (15/30 dtk), berhenti hanya bila 3× dalam 10 menit.
6. **Observabilitas:** snapshot kesehatan & riwayat 50 kejadian di Redis → UI Channel → Kesehatan, `GET /channels/:id/health`, metrik Prometheus (`omni_wa_rebuilds_total`, `omni_wa_send_stalls_total`, `omni_wa_last_frame_age_seconds`).
7. **Tautan tanpa QR di server:** (a) **kode tautan** (`requestPairingCode`, diketik di HP); (b) **pindah sesi**: ekspor berkas `.omniwa` (gzip + AES-256-GCM, kunci scrypt dari passphrase, butuh password ulang; sumber otomatis dihentikan & dinonaktifkan) lalu impor di server tujuan — identitas perangkat **dipindahkan**, bukan disalin.
8. **Ditolak: ekstensi browser yang mengambil sesi dari web.whatsapp.com.** Itu mengambil kredensial perangkat tertaut lain milik staf (setara akses penuh ke akun), dan membuat dua klien memakai identitas yang sama → WhatsApp memutus keduanya / risiko pemblokiran. Kebutuhan yang sama (tanpa QR di VPS) dipenuhi oleh butir 7.
9. **Dev:** gateway tidak lagi memakai `tsx watch` (`npm run dev:watch -w @omni/wa-gateway` bila memang perlu).

## Konsekuensi
- Berkas `.omniwa` setara kunci akun: wajib passphrase kuat, hapus setelah impor.
- Rakit ulang menambah 2–5 dtk jeda; pesan dalam antrean menunggu & tetap terkirim.

## Terkait
ADR-0004, ADR-0005, ADR-0016
