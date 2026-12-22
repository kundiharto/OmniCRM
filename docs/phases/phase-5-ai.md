# Fase 5 — AI Fondasi, Multi-Provider & Co-Pilot

- **Status:** **Diimplementasikan** (2026-12-07) sesuai spesifikasi ini. Diuji dengan adapter `mock` dan server tiruan kompatibel OpenAI; **belum** diuji terhadap API vendor sungguhan (OpenAI/Anthropic/DeepSeek) karena memerlukan API key.

> **Catatan implementasi**
> - Egress Security Layer: `packages/server/src/egress.ts` (26 uji unit/integrasi lolos: metadata cloud, allowlist host/port/CIDR/wildcard, rebinding, `public_only`, HTTP polos, kredensial di URL, skema, denylist infrastruktur, header terlarang & CRLF, redirect, batas ukuran, timeout, audit).
> - Lapisan AI: `packages/ai` (router, chain, adapter `openai_chat_completions` / `anthropic_messages` / `mock`, knowledge, prompt, Co-Pilot, simulasi, feedback).
> - Pencarian KB: leksikal (full-text + prefix) selalu aktif; vektor (pgvector) otomatis aktif bila ekstensi tersedia **dan** workspace punya sumber dengan tujuan `embed` — digabung dengan Reciprocal Rank Fusion. Tabel vektor per model `kb_vec_<hash>` dibuat dinamis (ADR-0012).
> - Adapter Anthropic: SDK resmi dengan *custom fetch* lewat Egress Layer, `maxRetries: 0` (retry diatur Router), `effort: low` untuk model generasi baru, *server-side fallbacks* untuk model yang mendukung.
> - Belum ada connector Official Subscription yang diaktifkan (menunggu gerbang ADR-0014).
- **ADR yang mengikat:** [0007](../adr/0007-ai-provider-abstraction.md) · [0008](../adr/0008-ai-credential-sources.md) · [0009](../adr/0009-ai-routing-fallback.md) · [0010](../adr/0010-egress-security-layer.md) · [0011](../adr/0011-ai-audit-usage-log.md) · [0012](../adr/0012-vendor-neutral-embeddings.md) · [0013](../adr/0013-isolated-per-user-learning.md) *(Proposed)* · [0014](../adr/0014-official-subscription-connections.md)
- **Evaluasi provider:** [phase-5-ai-provider-compliance.md](phase-5-ai-provider-compliance.md)

## 1. Tujuan & lingkup

**Termasuk Fase 5**
- Lapisan AI vendor-neutral: Router, registry Adapter & Connector.
- Sumber AI: **BYOK**, **Custom OpenAI-Compatible Endpoint**, **Workspace Default** — milik user maupun workspace.
- Mode routing **Individual / Workspace / Hybrid** dan smart fallback.
- **Egress Security Layer** dan kebijakan jaringan per workspace.
- Test Connection, health check, pemantauan latensi.
- Audit, usage, biaya, budget.
- **Profil asisten AI:** persona, gaya bahasa, panjang jawaban, instruksi, hal yang dilarang.
- **Knowledge base global** (FAQ, kebijakan, panduan, informasi produk) + RAG, dengan **alur tinjau sebelum terbit**.
- **Simulasi percakapan AI:** menguji jawaban AI atas pertanyaan produk/harga/layanan **tanpa mengirim pesan ke WhatsApp**.
- **Co-Pilot:** 2–3 kartu saran di atas kolom ketik, klik kirim / Edit.
- Pencatatan feedback (pilihan kartu & edit-delta) sebagai bahan Fase 9.

**Tidak termasuk Fase 5**
- Auto-Pilot, tool use CRM, smart handover, auto-reply kata kunci, flow builder, pengumpulan pesanan & formulir → **Fase 6** (memakai Router, profil asisten, dan knowledge base yang sama).
- Pembelajaran gaya per user → **Fase 9** (ADR-0013).
- Katalog produk terstruktur → **Fase 4**; Fase 5 membacanya sebagai sumber fakta (lihat §4).
- Connector Official Subscription → masing-masing menunggu lolos gerbang kepatuhan ADR-0014 §2; skema & antarmuka disiapkan agar penambahannya tidak mengubah core.

## 2. Konsep

| Istilah | Definisi |
|---|---|
| **Purpose** | Tujuan request: `copilot`, `simulate`, `autopilot` (Fase 6), `classify`, `summarize`, `embed`, `health_check`. |
| **Actor** | `user:<id>` (assignee terbaru / pemicu aksi interaktif) atau `system`. |
| **Source** | Satu konfigurasi sumber AI: jenis (`byok`, `custom_endpoint`, `official_subscription`), pemilik (`user`/`workspace`), adapter, model, prioritas, tujuan. |
| **Chain** | Daftar sumber yang layak, terurut, untuk satu request (ADR-0009). |
| **Mode routing** | Pengaturan workspace: `individual`, `workspace` *(default)*, `hybrid`. |

## 3. Struktur kode yang direncanakan

```
packages/ai/
  router.ts              aiRouter.run(purpose, actor, request) — satu-satunya pintu masuk dari core
  chain.ts               pembentukan chain sesuai mode + filter kelayakan
  reliability.ts         deadline, retry, idempotensi (Redis), circuit breaker
  registry.ts            registrasi adapter & connector
  adapters/
    openai-chat.ts       /chat/completions & /embeddings generik (HTTP, tanpa SDK)
    anthropic.ts         SDK resmi Anthropic (custom fetch → EgressClient)
    mock.ts              simulasi latensi/429/5xx/timeout/invalid
  connectors/
    api-key.ts           BYOK
    custom-endpoint.ts   Base URL + key + headers
    (official/*)         hanya setelah lolos gerbang ADR-0014
  prompts/               perakitan prompt (prefix stabil → cache-friendly)
packages/server/egress/  EgressClient (ADR-0010)
```

## 4. Model data

### `ai_sources`
| Kolom | Keterangan |
|---|---|
| `id`, `workspace_id` | |
| `owner_user_id` | `NULL` = milik workspace |
| `source_type` | `byok` · `custom_endpoint` · `official_subscription` |
| `adapter_kind` | `openai_chat_completions` · `anthropic_messages` · `mock` · … |
| `connector_kind` | `api_key` · `custom_endpoint` · `oauth_*` |
| `name` | label bebas, mis. "Co-Pilot harian", "Cadangan" |
| `base_url` | untuk `custom_endpoint` (dan override opsional) |
| `api_key_enc` | opsional (mis. Ollama tanpa key); AES-GCM |
| `model_id` | **teks bebas**, tidak ada daftar hardcoded |
| `custom_headers_enc` | JSON terenkripsi, divalidasi (ADR-0010) |
| `timeout_ms` | default 30 000, maks 120 000 |
| `priority` | urutan dalam chain pemilik |
| `purposes` | array tujuan yang boleh dilayani |
| `enabled`, `disabled_by_admin` | |
| `attestations` | JSON, mis. `{ geminiPaidTier: true }` |
| `health` | ringkasan uji terakhir: `ok`, `latency_ms`, `ttfb_ms`, `error_class`, `checked_at` |
| `created_at`, `updated_at` | |

### `ai_oauth_tokens` *(untuk ADR-0014; dipakai hanya oleh connector yang lolos gerbang kepatuhan)*
`source_id`, `access_token_enc`, `refresh_token_enc`, `expires_at`, `granted_scopes`, `provider_account_ref`, `connected_at`, `revoked_at`.

### `ai_policies` (satu baris per workspace)
| Kolom | Default |
|---|---|
| `routing_mode` | `workspace` |
| `allowed_source_types` | `['byok','custom_endpoint']` |
| `network_mode` | **`allowlist`** |
| `allowed_hosts` | `[]` (hostname / IP / CIDR, opsional `:port`) |
| `denied_hosts` | host:port Postgres & Redis CRM |
| `allow_plain_http` | `private_only` |
| `max_response_bytes` | 2 MB |
| `default_timeout_ms` | 30 000 |
| `purpose_deadlines_ms` | `{copilot: 20000, autopilot: 45000, classify: 10000, summarize: 30000}` |
| `user_daily_budget` / `workspace_monthly_budget` | `null` (tanpa batas) |
| `log_retention_days` | 90 |

### `ai_price_book`
`source_id` (atau pola model), `model_id`, `input_per_mtok`, `output_per_mtok`, `cached_input_per_mtok`, `currency`, `effective_from`.

### `ai_requests`
Sesuai [ADR-0011](../adr/0011-ai-audit-usage-log.md). Tanpa isi prompt/respons.

### Co-Pilot & feedback
- `ai_suggestion_sets(id, conversation_id, trigger_message_id, user_id, request_key, created_at)`
- `ai_suggestions(id, set_id, variant, text, rank, served_by_source_id)`
- `ai_feedback_events(id, user_id, suggestion_id, action: picked|edited|ignored|regenerated|typed_own, original_text, final_text, edit_delta, edit_distance, length_ratio, created_at)` — RLS per user (ADR-0013).

### Profil asisten (global per workspace)
`ai_assistant_profiles(id, workspace_id, name, persona, tone, language, reply_length: short|medium|long, instructions, forbidden_topics, handover_rules, version, status: draft|published, published_by, published_at)`.
- Satu profil `published` aktif per workspace (kelak bisa per channel). Perubahan dibuat sebagai **draft**, diuji di simulasi, lalu diterbitkan; versi lama disimpan untuk *rollback*.
- Profil asisten mengatur **suara brand**; gaya pribadi staf (Fase 9) dilapis di atasnya hanya untuk Co-Pilot milik staf tersebut.

### Knowledge base (global) dengan alur tinjau
- `kb_documents(id, workspace_id, kind: faq|policy|guide|product_info|file|url, title, body, source_ref, status: draft|in_review|published|archived, version, author_id, reviewer_id, reviewed_at, review_note)`
- `kb_chunks(id, document_id, document_version, content, metadata)`, `kb_embeddings_<model>(chunk_id, embedding vector(n))` (ADR-0012).
- **Hanya dokumen `published` yang dipakai AI** (percakapan nyata). Simulasi dapat memilih memakai *published* saja atau *published + draft* untuk menguji materi sebelum terbit.
- Alur: penulis (supervisor/admin, atau agent bila diizinkan) membuat draft → reviewer (admin/supervisor) menyetujui/menolak dengan catatan → terbit memicu indexing. Impor file/URL menghasilkan **draft** yang wajib ditinjau.
- Koreksi fakta dari editan staf (ADR-0013) masuk sebagai draft ke antrian tinjauan yang sama.
- Data **katalog produk** (Fase 4) dibaca langsung sebagai fakta terstruktur (harga, stok, varian) — tidak diubah menjadi teks bebas — sehingga harga selalu dari sumber yang sama.

### Simulasi percakapan
`ai_simulations(id, workspace_id, user_id, profile_version, kb_scope: published|published_and_draft, messages jsonb, created_at)`.
- Berjalan lewat Router dengan `purpose = simulate` dan aturan routing biasa (sumber yang dipakai terlihat di hasil).
- **Tidak pernah** membuat pesan di tabel `messages`, tidak menyentuh antrian channel, dan tidak memanggil gateway WhatsApp.
- Setiap jawaban menampilkan **sumber pengetahuan yang dipakai** (dokumen KB / produk) agar dapat diperiksa, serta tanda bila AI akan melakukan handover.
- Skenario uji dapat disimpan (pertanyaan + jawaban yang diharapkan) untuk diuji ulang setelah profil atau KB berubah.

## 5. Routing

```
function buildChain(purpose, actor, policy):
  ws   = eligible(workspaceSources, purpose)
  if policy.mode == 'workspace' or actor == 'system' or purpose == 'embed':
      return ws
  mine = eligible(sourcesOf(actor.userId), purpose)        // tidak pernah milik user lain
  if policy.mode == 'individual': return mine              // tanpa fallback ke workspace
  if policy.mode == 'hybrid':     return mine ++ ws

eligible(s) = enabled ∧ ¬disabled_by_admin ∧ purpose ∈ purposes
            ∧ source_type ∈ policy.allowed_source_types ∧ adapter mendukung kemampuan yang diminta
            ∧ circuit tertutup ∧ budget pemilik tersedia
            ∧ (source_type ≠ official_subscription ∨ (lolos gerbang ADR-0014 ∧ purpose interaktif ∧ actor = pemilik))
```

**Eksekusi** (ADR-0009 §5):
1. Ambil kunci idempotensi `hash(purpose, conversationId, triggerMessageId, actor)` → `SET NX` di Redis. Bila sudah ada → tunggu/kembalikan hasil yang sama (`status = deduplicated`).
2. Untuk setiap sumber di chain (maks 3): `timeout = min(source.timeout_ms, sisaDeadline)`. Kelas `transient` sebelum byte pertama → 1 retry. Selain itu → sumber berikutnya. Setiap percobaan dicatat di `ai_requests`.
3. Perbarui circuit breaker & tandai `auth`/`config` sebagai "perlu diperbaiki".
4. Semua gagal → hasil `unavailable` (Co-Pilot: UI non-blokir; Auto-Pilot di Fase 6: handover ke manusia).

**Konteks:** dirakit dari DB CRM saja: pesan percakapan (window terakhir + ringkasan), catatan internal (opsional, dapat dimatikan), profil kontak, hasil RAG knowledge base. Request stateless; `store: false` bila didukung (ADR-0009 §4).

## 6. Egress Security Layer

Spesifikasi di [ADR-0010](../adr/0010-egress-security-layer.md). Catatan implementasi:
- Resolver kustom + validasi IP; koneksi ke IP tervalidasi (`connect`/`lookup` kustom pada HTTP agent) dengan SNI/Host asli.
- `redirect: 'error'`; pembacaan body dengan batas byte; timeout koneksi & total terpisah.
- Fungsi murni `evaluatePolicy(url, resolvedIps, policy) → allow | deny(reason)` agar mudah diuji unit.
- Dipakai juga oleh tombol Test Connection.

## 7. API

| Method & path | Fungsi | Akses |
|---|---|---|
| `GET /api/ai/sources?scope=me\|workspace` | Daftar sumber (key tersamar, health, latensi p50/p95 24 jam) | me: pemilik · workspace: admin |
| `POST /api/ai/sources` | Buat sumber | pemilik (scope workspace: admin) |
| `PATCH /api/ai/sources/:id` | Ubah (key kosong = tidak diubah) | pemilik; admin hanya `disabled_by_admin` |
| `DELETE /api/ai/sources/:id` | Hapus | pemilik / admin |
| `POST /api/ai/sources/test` | Uji konfigurasi yang **belum disimpan** | user login (rate limit 10/menit) |
| `POST /api/ai/sources/:id/test` | Uji sumber tersimpan | pemilik / admin |
| `GET/PATCH /api/ai/policy` | Kebijakan workspace | admin |
| `GET /api/ai/usage` | Agregat pemakaian & biaya | user: miliknya · admin: semua |
| `GET /api/ai/requests` | Audit log (filter user/sumber/status) | admin |
| `POST /api/conversations/:id/ai/suggestions` | Minta saran Co-Pilot | user yang berhak atas percakapan |
| `POST /api/ai/suggestions/:id/feedback` | Catat pilihan/edit | pemilik saran |
| `GET/POST/PATCH /api/ai/assistant-profile` · `POST …/publish` · `POST …/rollback` | Profil asisten | admin / supervisor |
| `/api/ai/kb/documents/*` · `POST …/:id/submit` · `POST …/:id/review` · `POST …/:id/publish` | Knowledge base & alur tinjau | penulis / reviewer sesuai role |
| `POST /api/ai/simulations` · `POST /api/ai/simulations/:id/messages` | Simulasi percakapan (tanpa kirim) | user dengan izin AI |

**Hasil Test Connection** — rincian per tahap beserta durasinya:
`validasi_url → kebijakan → dns (IP hasil) → tcp/tls → GET /models (informatif; model ditemukan?) → chat minimal ke model_id (max 1–5 token)` + `ttfb_ms`, `total_ms`, `error_class`, pesan error tersanitasi.

## 8. UI

- **Profil → AI Saya** *(tampil bila mode `individual`/`hybrid` dan diizinkan kebijakan)*
  - Kartu sumber: nama, jenis, host, model, status, latensi p50, uji terakhir, tujuan.
  - Form: jenis sumber; preset yang **hanya mengisi Base URL** (OpenAI, DeepSeek, OpenRouter, Groq, Together, Ollama, LM Studio, LiteLLM, vLLM, Custom); API key (password, tersamar); Model ID teks bebas; Custom Headers (editor JSON tervalidasi); timeout; tujuan; prioritas.
  - Tombol **Test** menampilkan tahapan & latensi; tombol simpan aktif walau test gagal (dengan peringatan).
  - Pengingat: kepatuhan endpoint yang dipasang menjadi tanggung jawab pemiliknya (ADR-0008).
- **Pengaturan → Asisten AI** (admin/supervisor): form profil asisten (persona, gaya, panjang jawaban, instruksi, larangan), riwayat versi, tombol terbitkan/rollback.
- **Pengaturan → Pengetahuan**: daftar dokumen per status (Draft · Perlu ditinjau · Terbit · Arsip), editor FAQ/kebijakan/panduan, impor file/URL, tampilan tinjau berdampingan (versi lama vs baru), setujui/tolak dengan catatan.
- **Simulasi AI**: jendela chat uji dengan pilihan profil (terbit/draft) & cakupan KB, jawaban menampilkan sumber pengetahuan dan endpoint yang melayani; label jelas "Simulasi — tidak dikirim ke pelanggan"; simpan sebagai skenario uji.
- **Pengaturan → AI Workspace** (admin): mode routing, sumber workspace, kebijakan jaringan (mode, allowlist, denylist), jenis sumber yang diizinkan, budget, deadline per tujuan, retensi log, penampil audit log & dashboard pemakaian.
- **Chat (Co-Pilot)**
  - Saat ada pesan masuk dan mode AI percakapan = Co-Pilot, assignee melihat 2–3 kartu varian (Informatif / Ramah / Closing) di atas kolom ketik.
  - Klik = kirim langsung; tombol **Edit** = masuk ke kolom ketik.
  - Keterangan kecil "via <nama sumber>" dan tanda bila terjadi fallback.
  - Bila AI tidak tersedia: pesan non-blokir.

## 9. Co-Pilot — detail

- **Pemicu:** pesan masuk baru pada percakapan ber-mode `copilot` yang punya assignee. Saran dibuat untuk assignee saja (dikirim ke room `user:<id>`), atau dibuat ulang manual lewat tombol.
- **Satu request menghasilkan 3 varian** (structured output bila adapter mendukung; selain itu JSON dengan parser toleran).
- **Prompt:** prefix stabil (persona brand + aturan + fakta KB) lalu bagian variabel (riwayat percakapan, pesan terakhir) → ramah prompt caching.
- **Feedback:** pilihan kartu & editan sebelum kirim dicatat ke `ai_feedback_events` (bahan Fase 9).

## 10. Kriteria penerimaan & rencana uji

| # | Skenario | Hasil yang diharapkan |
|---|---|---|
| 1 | Mode Hybrid, sumber user `mock:timeout` | Fallback ke workspace dalam deadline; 2 baris `ai_requests` (timeout, ok) |
| 2 | Mode Individual, sumber user gagal | Tidak ada fallback ke workspace; UI "AI tidak tersedia"; kolom ketik tetap jalan |
| 3 | Mode Workspace | Sumber pribadi tidak pernah dipakai, UI AI Saya tersembunyi |
| 4 | Percakapan dipindah A → B | Request berikutnya memakai chain B; tidak ada data A di request B |
| 5 | Klik "minta saran" 3× cepat / 2 tab | Hanya 1 panggilan provider; sisanya `deduplicated` |
| 6 | Sumber mengembalikan 429 + `Retry-After: 30` | Circuit terbuka 30 dtk; request berikutnya langsung melewati sumber itu |
| 7 | Base URL `http://169.254.169.254/` | Ditolak `blocked` di semua mode; tercatat di audit |
| 8 | Hostname publik yang resolve ke `10.0.0.5` pada mode `allowlist` tanpa entri | Ditolak; dengan entri allowlist → diizinkan |
| 9 | DNS rebinding (resolve publik lalu privat) | Koneksi memakai IP tervalidasi pertama; tidak menjangkau IP privat |
| 10 | Endpoint mengembalikan redirect 302 | Ditolak (`blocked: redirect`) |
| 11 | Respons > batas ukuran | Dipotong, `invalid_response` |
| 12 | Header kustom `Host: x` | Ditolak saat validasi |
| 13 | Test Connection > 10×/menit | 429 dari CRM |
| 14 | Agent lain mencoba `GET` sumber milik user lain | 403/404; key tidak pernah ada di respons API mana pun |
| 15 | Biaya | `cost_usd` terisi dari provider atau price book; dashboard menjumlah per user |
| 16 | Endpoint Ollama lokal (`http://localhost:11434/v1`) dengan entri allowlist | Test sukses, latensi ditampilkan, saran Co-Pilot terbentuk |
| 17 | Simulasi menanyakan harga produk | Jawaban menyebut harga dari katalog & menampilkan sumbernya; **tidak ada** baris baru di `messages` dan tidak ada job di antrian WhatsApp |
| 18 | Dokumen KB masih draft | Tidak dipakai di percakapan nyata; dipakai di simulasi hanya bila cakupan "published + draft" dipilih |
| 19 | Profil asisten diubah (draft) | Percakapan nyata tetap memakai versi terbit; setelah terbit, versi baru dipakai dan rollback mengembalikan versi lama |
| 20 | Agent tanpa izin mencoba menerbitkan KB | 403 |

Semua skenario routing/fallback diuji otomatis dengan adapter `mock`; skenario egress diuji unit (`evaluatePolicy`) + integrasi dengan server HTTP lokal.

## 11. Pertanyaan terbuka (diputuskan saat Fase 5 dimulai)
- Window riwayat percakapan & strategi ringkasan untuk percakapan panjang.
- Apakah catatan internal ikut dikirim sebagai konteks (default: ya, dapat dimatikan admin).
- Format file KB yang didukung pada rilis pertama (usulan: PDF, CSV katalog, URL, teks).
