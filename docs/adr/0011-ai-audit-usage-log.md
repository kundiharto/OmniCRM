# ADR-0011: Audit, usage, biaya & keandalan request AI

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Biaya AI harus terkendali dan dapat ditelusuri per user, per sumber, dan per tujuan. Kegagalan provider harus terlihat. Koneksi eksternal harus dapat diaudit.

## Keputusan
- Tabel **`ai_requests`** mencatat **setiap percobaan** (termasuk yang gagal, diblokir, atau dari cache idempotensi):
  `workspace_id, request_key (idempotensi), attempt_no, purpose, actor_user_id, conversation_id, source_id, source_type, owner_scope (user/workspace), adapter_kind, host, resolved_ip, egress_policy, model_requested, model_served, status (ok/error/blocked/deduplicated), error_class, http_status, latency_ms, ttfb_ms, input_tokens, output_tokens, cached_input_tokens, cost_usd, cost_source (provider/price_book/plan/unknown), fallback_from_attempt, created_at`.
- **Isi prompt dan respons tidak disimpan** di `ai_requests` (privasi). Konten yang relevan sudah ada di tabel pesan/saran CRM.
- **Biaya:**
  1. Bila provider melaporkan biaya (mis. OpenRouter) → `cost_source = provider`.
  2. Selain itu dihitung dari **`ai_price_book`** (harga per 1 juta token input/output/cached per sumber+model, diisi admin/pemilik) → `price_book`.
  3. Official Subscription → `cost_source = plan`, biaya uang `null`; sisa kuota dicatat bila provider menyediakannya.
  4. Tidak diketahui → `unknown` (tetap mencatat token).
- **Budget:** batas token/biaya harian per user dan bulanan per workspace (opsional). Sumber yang melewati budget dianggap tidak layak (ADR-0009); apakah workspace mengambil alih bergantung pada mode routing.
- **Dashboard:** pemakaian per user/sumber/tujuan, tingkat error per kelas, latensi p50/p95 (dihitung dari `ai_requests`).
- **Retensi:** default 90 hari (dapat diatur), agregat harian disimpan lebih lama.
- **Keandalan:** aturan batas waktu, jumlah percobaan, idempotensi, dan circuit breaker ditetapkan di ADR-0009 dan diukur lewat tabel ini.

## Konsekuensi
- Audit egress (ADR-0010) dan usage AI berada di satu tabel; koneksi non-AI kelak memakai `purpose` tersendiri.
- Kebijakan privasi CRM dapat menyatakan bahwa prompt tidak disimpan oleh lapisan AI.

## Terkait
ADR-0009, ADR-0010
