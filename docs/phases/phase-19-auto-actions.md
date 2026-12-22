# Fase 19 — Aksi Otomatis (ADR-0026)

**UI:** Otomasi → *Aksi otomatis* (`/automation/actions`): Aturan · Resep siap pakai · Log eksekusi · Model & cakupan.

## Cara kerja singkat
`tabel apa pun → trigger auto_capture → auto_events (outbox) → mesin: cocokkan aturan → kondisi → aksi berurutan → auto_runs (log per langkah)`.

## Menambah modul baru (tanpa kode otomasi)
1. Buat tabel lewat migrasi seperti biasa (punya `workspace_id`, atau FK ke tabel yang punya).
2. Selesai: ≤5 menit kemudian (atau **Pindai sekarang**) tabel muncul di daftar model, lengkap field/relasi/enum.
3. Opsional: tambahkan label Indonesia di `MODEL_LABELS` / `COL_LABELS` (`apps/api/src/services/auto-meta.ts`); sembunyikan tabel sensitif lewat `DENY_TABLES`.

## API (`/api/auto/…`)
`GET meta` · `POST rescan` · `GET|POST rules` · `GET|PUT|DELETE rules/:id` · `POST rules/:id/{toggle,duplicate,simulate,preview-time,run}` · `GET records` · `GET runs` · `POST runs/:id/retry` · `GET stats` · `GET recipes` · `POST recipes/:key/use` · publik `POST /api/auto/hook/:token`.

## Webhook masuk
`POST` JSON ke URL aturan. Bila secret diatur: header `x-omni-timestamp` (±5 menit) dan `x-omni-signature: v1=HMAC_SHA256(secret, "<ts>.<body>")`. Batas 120 permintaan/menit/token.

## Batasan sadar
- Tidak ada aksi "jalankan kode Python/JS" seperti Odoo (risiko keamanan) — gunakan webhook keluar untuk logika eksternal.
- Tabel rahasia/sistem (`DENY_TABLES`) tidak dapat diotomasi.
