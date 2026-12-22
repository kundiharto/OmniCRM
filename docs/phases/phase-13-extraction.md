# Fase 13 — AI Passive Extraction

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0021
- **Kode:** `services/extraction.ts`, rute di `routes/crm-plus.ts` (`extractionRoutes`), UI `ExtractionCards.tsx` (panel kanan chat).

## Alur
1. Pesan pelanggan masuk → dijadwalkan di Redis ZSET `extract:due` (+2 menit; pesan berikutnya menggeser).
2. Worker tiap 30 dtk mengambil yang jatuh tempo → `run({purpose: 'extract'})` lewat router AI (routing, fallback, budget, audit `ai_requests` berlaku). Konteks: 20 pesan terakhir, nama pelanggan, data relasi/field yang sudah ada, hari & tanggal zona workspace.
3. Hasil divalidasi server (tanggal valid, relasi dari daftar, maks 5 fakta + 3 follow-up, buang duplikat 30 hari & yang sudah tersimpan) → `ai_extractions` status `pending` → event `extraction:new`.
4. Staf melihat kartu ungu "Temuan AI dari chat": dapat mengoreksi nama/tanggal lalu **Simpan** (membuat/menambah relasi keluarga atau tugas follow-up) atau **Abaikan**. Tombol 🔍 memindai sekarang.

## Batas & privasi
- Tidak berjalan untuk grup, karantina, percakapan di Sampah, atau bila `features.extraction = false` di kebijakan AI.
- Maks 1×/10 menit per percakapan, kuota harian per workspace (`EXTRACTION_DAILY_QUOTA`, default 300).
- Purpose baru `extract` & `compose` otomatis diizinkan untuk sumber AI yang sebelumnya boleh `classify`/`summarize`; admin dapat mencabutnya per sumber.
- Tidak ada penulisan otomatis ke profil.

## Uji
Dengan sumber mock yang **hanya** boleh extract/compose/classify/summarize (tidak bisa membalas pelanggan): chat "anak saya Rara ulang tahun… kabari saya hari jumat" → 2 kartu → simpan → relasi Rara 20/12 & tugas Jumat; pindai ulang → 0 kartu (tanpa duplikat).
