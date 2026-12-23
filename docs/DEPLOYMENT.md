# Panduan Deploy Produksi

Ringkas, untuk satu server (VPS) — cukup untuk puluhan staf dan beberapa nomor WhatsApp. Diuji di lingkungan pengembangan; **belum diuji pada server produksi sungguhan** — lakukan uji coba di server staging lebih dulu.

## 1. Kebutuhan
- Linux x86_64/arm64, 2 vCPU, 4 GB RAM (mulai), disk SSD ≥ 40 GB.
- Node.js ≥ 22, PostgreSQL 16 + ekstensi **pgvector** & **pg_trgm**, Redis 7.
- Domain + reverse proxy HTTPS (Caddy/Nginx).
- (Opsional) `docker compose up -d` dari `docker-compose.yml` untuk Postgres (pgvector) & Redis.

## 2. Proses yang dijalankan
| Proses | Perintah | Catatan |
|---|---|---|
| API + Socket.IO + worker antrian | `npm run start -w @omni/api` | Port `API_PORT` (default 3001), **1 instance** (scheduler kampanye & retensi memakai kunci Redis, aman bila lebih) |
| Gateway WhatsApp (Baileys) | `npm run start -w @omni/wa-gateway` | **Tepat 1 instance** — sesi WA bersifat stateful |
| Worker channel HTTP | `npm run start -w @omni/worker` | Cloud API, Telegram, Meta, Email |
| Web | `npm run build:web` → sajikan `apps/web/dist` statis | Lewat reverse proxy |

Jalankan dengan systemd atau PM2 (restart otomatis). Contoh unit systemd:
```ini
[Service]
WorkingDirectory=/opt/omni-crm
ExecStart=/usr/bin/npm run start -w @omni/api
Restart=always
Environment=NODE_ENV=production
User=omni
```

## 3. Konfigurasi `.env` produksi
- `NODE_ENV=production` → cookie `Secure`, HSTS, simulator nonaktif.
- `APP_ENCRYPTION_KEY` — **simpan juga di secret store terpisah**. Hilang = kredensial channel/AI/sesi WA tidak dapat dibuka.
- `PUBLIC_BASE_URL=https://crm.domainanda.com` — dipakai URL webhook Meta/Telegram & lampiran bertanda tangan.
- Kalender & booking ([ADR-0032](adr/0032-smart-calendar-booking.md)): `APP_WEB_URL` bila berbeda dari `PUBLIC_BASE_URL`, `GOOGLE_CLIENT_ID/SECRET`, `MICROSOFT_CLIENT_ID/SECRET`; reverse proxy harus menyajikan `/book/*` sebagai aplikasi web. Lihat [phase-25](phases/phase-25-calendar-booking.md).
- `STORAGE_DIR` path absolut yang sama untuk api & wa-gateway.
- `METRICS_TOKEN` untuk Prometheus; hapus `WEBHOOK_EGRESS_MODE` (default `public_only`).
- Buat admin pertama: `npm run db:migrate && npm run db:seed` dengan `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` (ganti password setelah login).
- `db:migrate` juga mengimpor referensi wilayah (`packages/db/data/`, ADR-0029; ± 91 ribu baris, hanya bila versinya berubah). Setelah upgrade dari versi tanpa alamat berjenjang: `npm run addresses:map` (simulasi) lalu `-- --apply`.
- Role DB aplikasi boleh superuser maupun bukan; migrasi membuat role `omni_app` untuk isolasi RLS (ADR-0013) — user migrasi perlu hak `CREATEROLE` sekali saat migrasi pertama.

## 4. Reverse proxy (Caddy)
```
crm.domainanda.com {
  encode gzip
  handle /api/*       { reverse_proxy 127.0.0.1:3001 }
  handle /socket.io/* { reverse_proxy 127.0.0.1:3001 }
  handle /public/*    { reverse_proxy 127.0.0.1:3001 }
  handle /docs/api*   { reverse_proxy 127.0.0.1:3001 }   # Dokumentasi API; aktif bila ENABLE_PUBLIC_API_DOCS=1
  handle /widget/*    { reverse_proxy 127.0.0.1:3001 }
  handle /livechat/*  { reverse_proxy 127.0.0.1:3001 }   # Live Chat Website: widget.js + API pengunjung (CORS terbuka/terbatas per channel)
  handle /tracker/*   { reverse_proxy 127.0.0.1:3001 }   # Tracker website: skrip + penerima event
  handle /hooks/*     { reverse_proxy 127.0.0.1:3001 }   # Webhook masuk pihak ketiga (Qrisly: pembayaran QRIS)
  handle { root * /opt/omni-crm/apps/web/dist
           header /sw.js Cache-Control "no-cache"
           try_files {path} /index.html
           file_server }
}
```
**Panel ClickERP (ADR-0051):** hanya HTTPS publik. Bila ClickERP ada di jaringan internal, isi `ERP_PANEL_PRIVATE_HOSTS` dengan nama host atau `host:port`-nya. Alamat dan rahasianya diatur di Pengaturan → ClickERP.

**API publik (ADR-0049):** isi `PUBLIC_BASE_URL`, karena alamat ini muncul di dokumentasi dan tautan lampiran. `/docs/api` mati di produksi sampai `ENABLE_PUBLIC_API_DOCS=1`; `/api/v1/openapi.json` selalu ada. Jalankan `npm run db:migrate` sebelum API versi baru. Biarkan `WEBHOOK_EGRESS_MODE` pada bawaannya di produksi.

API memakai `trustProxy`, sehingga IP asli dipakai untuk rate limit login & IP allowlist API key — pastikan API hanya mendengarkan di `127.0.0.1`.

**Notifikasi (ADR-0030):** Web Push butuh HTTPS. API harus boleh membuka koneksi HTTPS keluar ke layanan push browser (`fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`). Isi `VAPID_SUBJECT` dengan `mailto:` yang valid. Mengganti kunci VAPID membuat semua perangkat harus mengaktifkan push lagi. Jalankan satu instance API (lihat konsekuensi ADR-0030).

## 5. Pemantauan
- Liveness: `GET /api/health` · Readiness (Postgres + Redis): `GET /api/health/ready` (503 bila gagal).
- Prometheus: `GET /api/metrics` (Bearer `METRICS_TOKEN`) — antrian per status, channel per status koneksi, pesan & permintaan/biaya AI 1 jam terakhir, memori & uptime.
- Peringatan yang disarankan: `omni_queue_jobs{state="failed"}` naik, `omni_channels{status!="connected"}` > 0, readiness 503, biaya AI melonjak.
- Log JSON (pino) di stdout — kirim ke Loki/ELK. Konten prompt AI tidak pernah dicatat (ADR-0011).

## 5b. Stabilitas WhatsApp (ADR-0025)
- Jalankan **satu** proses `wa-gateway` per database. Kunci `wa:owner:<channel>` di Redis mencegah dua proses memegang nomor yang sama.
- Pemantau otomatis merakit ulang socket yang macet (tanpa logout). Lihat **Pengaturan → Channel → Kesehatan**, atau metrik `omni_wa_rebuilds_total`, `omni_wa_send_stalls_total`, `omni_wa_last_frame_age_seconds`. Peringatan disarankan: `rate(omni_wa_rebuilds_total[15m]) > 3`.
- QR ditolak di VPS? Pakai **Tanpa QR… → Kode tautan**, atau tautkan di laptop lalu **Pindahkan sesi ke server lain** → impor `.omniwa` di VPS. Dua server tidak boleh memakai sesi yang sama.

## 6. Backup & pemulihan
- `npm run backup` (cron harian), hasil di `BACKUP_DIR`: dump Postgres (format custom) + arsip lampiran; menyimpan `BACKUP_KEEP` terakhir. **Salin ke luar server** (S3/rclone).
- Pulihkan: `pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" omni-db-<waktu>.dump` lalu ekstrak arsip lampiran ke `STORAGE_DIR`.
- Uji pemulihan berkala ke database terpisah (sudah diverifikasi di dev: jumlah baris cocok).

## 7. Rotasi kunci enkripsi
1. `openssl rand -base64 32` → kunci baru.
2. `APP_ENCRYPTION_KEY=<baru>`, `APP_ENCRYPTION_KEYS_OLD=<lama>`, restart semua proses.
3. `npm run keys:rotate` — mengenkripsi ulang semua kolom (channel, sesi WA, sumber AI, token, secret webhook); idempoten.
4. Setelah 0 gagal: hapus `APP_ENCRYPTION_KEYS_OLD`, restart.

## 8. Retensi data
Berjalan otomatis tiap 6 jam (kunci Redis): `ai_requests` 180 hari, log API 90, pengiriman webhook 30, log otomasi 90, log moderasi grup 180, simulasi AI 30, sesi kedaluwarsa, notifikasi (terbaca 90 hari — bisa diatur per workspace; belum dibaca dua kalinya). Masa simpan kini diatur per workspace di **Pengaturan → Konfigurasi → Retensi data** (ADR-0036); env `RETENTION_*_DAYS` tetap berlaku sebagai nilai bawaan.

## 9. Keamanan
- Rate limit login: 8 gagal/akun & 30 gagal/IP per 15 menit.
- Header: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, HSTS (produksi).
- Egress Security Layer untuk semua URL dari pengguna (sumber AI, webhook) — ADR-0010.
- WhatsApp Baileys adalah klien tidak resmi: risiko pembatasan nomor tetap ada; gunakan Cloud API untuk volume besar & OTP.

## 10. Kapasitas (uji beban dev)
`scripts/dev/load-ingest.mts` (channel simulator): 300 pesan masuk tersimpan & diproses otomasi dalam 1,8 dtk (~170 pesan/dtk) di laptop pengembangan. Bottleneck nyata biasanya batas kirim WhatsApp per nomor, bukan server.
