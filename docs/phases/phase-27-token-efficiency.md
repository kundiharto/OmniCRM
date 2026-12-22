# Fase 27 — Token Efficiency & Cost-Control Engine

- **Status:** Selesai diimplementasikan (2026-12-12).
- **ADR:** 0035 (Accepted)

## Alur Co-Pilot setelah Fase 27
1. Pesan masuk pelanggan → `triggerCopilot` → antrian debounce Redis (2,5 dtk) → satu `generateSuggestions` untuk seluruh pesan beruntun.
2. **Gate**: semua pesan beruntun basa-basi/stiker → saran statis `ai_quick_replies` (0 token).
3. **Semantic cache**: pertanyaan mandiri dengan kemiripan ≥ 0,92 (workspace sama, cap pengetahuan sama) → jawaban tersimpan (0 token).
4. **Prompt**: `system` statis (persona + aturan + format) → konteks (TOP-3 KB, produk key-value, ringkasan bergulir, ringkasan gaya + TOP-2 contoh) → 5 pesan terakhir.
5. **Keluaran**: JSON ringkas ≤30 kata/opsi → validasi/perbaikan/fallback → simpan set saran (+ simpan ke cache bila layak).
6. Latar: batch ekstraksi (resolved / kelipatan 6) memakai model tier `utility` dan menyegarkan ringkasan bergulir; tiap 25 pesan terkirim staf, `ai_style_summary` diperbarui.

## Data (migrasi 0038, non-breaking)
`ai_sources.tier`, `ai_requests.tier`, `agent_style_profiles.{ai_style_summary, ai_style_summary_at, sent_since_summary}`; tabel `ai_semantic_cache`, `ai_efficiency_events`, `ai_quick_replies`, `ai_conversation_summaries`; konfigurasi di `ai_policies.data.efficiency`.

## API
- `GET/PATCH /ai/efficiency/config` — ambang & flag per workspace (PATCH: `ai.admin`, divalidasi, parsial).
- `GET /ai/efficiency/stats?days=` — token/biaya dihindari, cache hit rate, gate skip, debounce, ekstraksi dilewati, format, prompt-cache rate, tier (`ai.admin`).
- `GET/PATCH /ai/quick-replies` — balasan cepat statis.
- `POST/PATCH /ai/sources` menerima `tier: standard|utility`.

## Layar
**AI → Pemakaian & audit** (admin): kartu penghematan + panel "Pengaturan efisiensi" (flag & ambang, tombol kembalikan bawaan). **AI → Sumber** : pilihan "Tier model".

## Uji
- `apps/api/test/efficiency-unit.test.ts` — logika murni: konfigurasi & penjepitan, gate (basa-basi vs pertanyaan), validasi keluaran 30 kata, format produk, sliding window, ringkasan gaya ≤60 token, tier, privasi cache, trigger kelipatan 6.
- `apps/api/test/efficiency.test.ts` — Postgres/Redis nyata + adapter mock: debouncer (jendela, batas tunggu, klaim atomik), gate (0 panggilan AI), semantic cache (hit lintas kontak, ambang, isolasi workspace, invalidasi KB & harga produk, flag), batas chunk, sliding window (5 pesan + ringkasan, konfigurasi), keluaran panjang/rusak, trigger batch, tiering, TOP-2 contoh gaya terisolasi & ringkasan tiap N pesan.
- `apps/api/test/efficiency-api.test.ts` — rute konfigurasi/statistik/tier/balasan cepat + alur simulator: 3 pesan beruntun → 1 panggilan Co-Pilot, basa-basi → 0.
Tanpa penyedia AI nyata dan tanpa pengiriman ke pelanggan nyata; data uji dihapus di akhir tiap berkas.

## Catatan & batas
- Semua angka penghematan adalah estimasi dari rata-rata `ai_requests`; biaya baru terisi bila price book/penyedia melaporkan biaya.
- Ringkasan bergulir berbasis LLM butuh sumber AI; tanpa itu dipakai ringkasan ekstraktif.
- Prompt caching hanya efektif pada penyedia yang mendukung (Anthropic: `cache_control`; OpenAI-compatible: otomatis bila prefiks cukup panjang).
- Belum diuji dengan penyedia AI nyata (hanya adapter mock).


## Amandemen: Co-Pilot on-demand

Flag `autoSuggest` (default **mati**): pesan masuk tidak lagi memicu Co-Pilot otomatis. Saran dibuat hanya saat staf menekan **Minta saran AI** di kolom balasan (`POST /conversations/:id/ai/suggestions`), sehingga nol token terpakai untuk percakapan yang tidak membutuhkannya. Workspace yang ingin saran otomatis menyalakan flag ini di AI → Pemakaian & audit → Efisiensi token; debouncer 2,5 dtk lalu berlaku untuk jalur otomatis itu.
