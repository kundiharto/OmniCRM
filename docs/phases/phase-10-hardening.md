# Fase 10 — Hardening

- **Status:** Selesai diimplementasikan (2026-12-07). Panduan: [../DEPLOYMENT.md](../DEPLOYMENT.md)
- **ADR:** 0004 (kredensial terenkripsi), 0010, 0011

| Area | Implementasi | Uji |
|---|---|---|
| Rotasi kunci enkripsi | Key ring `APP_ENCRYPTION_KEY` + `APP_ENCRYPTION_KEYS_OLD`; `npm run keys:rotate` mengenkripsi ulang channel, sesi WA, sumber AI, token, secret webhook (idempoten) | Siklus penuh di memori (lama→baru→hapus lama); no-op pada 8.885 nilai nyata, 0 gagal |
| Rate limit login | 8 gagal/akun, 30 gagal/IP per 15 menit (Redis) | Percobaan ke-9 → 429 |
| Header keamanan | nosniff, X-Frame-Options, Referrer-Policy, HSTS (produksi) | Header terlihat di respons |
| Simulator | Nonaktif saat `NODE_ENV=production` (kecuali `ENABLE_SIMULATOR=1`) | — |
| Health & metrik | `/api/health`, `/api/health/ready` (503 bila DB/Redis gagal), `/api/metrics` Prometheus (token/admin) | Ready OK; metrik 401 tanpa auth, tampil dengan sesi admin |
| Retensi data | Tiap 6 jam, kunci Redis, batas hari via env | Dijalankan manual: OK |
| Backup | `npm run backup`: pg_dump + arsip lampiran, rotasi 14 | Dipulihkan ke DB uji sementara: jumlah pesan & kontak cocok |
| Uji beban | `scripts/dev/load-ingest.mts` (simulator saja, membersihkan diri) | 300 pesan / 1,8 dtk (~170/dtk) |

## Belum termasuk (di luar lingkup / perlu lingkungan nyata)
- Uji deploy di server produksi sungguhan, Dockerfile aplikasi, CI.
- Uji beban pengiriman WhatsApp nyata (dibatasi oleh WhatsApp, bukan server).
- Rate limit global per IP untuk seluruh API sesi (saat ini: login + API publik per key).
