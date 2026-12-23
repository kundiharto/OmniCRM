# Arsitektur Omni CRM

> Dokumen ini menggambarkan arsitektur sistem **seperti yang berlaku saat ini** dan arah yang sudah disepakati.
> Setiap keputusan penting dicatat sebagai ADR di [`docs/adr/`](adr/README.md). Bila dokumen ini dan ADR berbeda, **ADR yang berlaku**.

## 1. Prinsip arsitektur

| Prinsip | Artinya dalam praktik |
|---|---|
| **Modular** | Core CRM tidak tahu detail channel maupun vendor AI. Channel lewat *Channel Adapter* ([ADR-0003](adr/0003-channel-adapter.md)), AI lewat *LLM Adapter* ([ADR-0007](adr/0007-ai-provider-abstraction.md)). |
| **Vendor-neutral** | Tidak ada vendor (AI, storage, channel) yang tertanam di core. Penggantian vendor = adapter baru, bukan refactor. |
| **Self-hosted friendly** | Infrastruktur wajib hanya PostgreSQL + Redis ([ADR-0002](adr/0002-postgres-redis.md)). Berjalan di satu VPS, Docker, atau mesin lokal. |
| **Secure by design** | Kredensial terenkripsi ([ADR-0004](adr/0004-encrypted-credentials.md)), akses berbasis izin & cakupan data ([ADR-0027](adr/0027-organization-access-control.md)), koneksi keluar lewat *Egress Security Layer* ([ADR-0010](adr/0010-egress-security-layer.md)), audit untuk koneksi eksternal ([ADR-0011](adr/0011-ai-audit-usage-log.md)). |
| **Compliance first** | Integrasi pihak ketiga hanya lewat mekanisme resmi yang diizinkan penyedianya ([ADR-0008](adr/0008-ai-credential-sources.md), [ADR-0014](adr/0014-official-subscription-connections.md)). |
| **Keputusan terdokumentasi** | Perubahan arsitektur = ADR baru yang menggantikan (*supersede*) ADR lama, tidak pernah diam-diam. |

## 2. Komponen

```
                 ┌───────────────────────────────────────────────┐
  Browser ◄─WS──►│ apps/api  (Fastify + Socket.IO)               │
  (apps/web)     │  auth · users · channels · conversations ·    │
         ─HTTP──►│  contacts/CRM · canned · files · ingest worker│
                 └──────┬──────────────────┬─────────────────────┘
                        │ BullMQ / Redis   │ PostgreSQL (Drizzle)
          ┌─────────────┼──────────────────┼────────────────────┐
          ▼             ▼                  ▼                    ▼
   apps/wa-gateway   antrian            data relasional      storage file
   (Baileys, sesi    channel-events     + (Fase 5) pgvector  (lokal; S3/MinIO
   per nomor)        wa-control                              menyusul)
                     wa-out-<channel>
```

| Paket / aplikasi | Tanggung jawab |
|---|---|
| `apps/web` | SPA React + Vite. Inbox 3 kolom, pengaturan. State server via TanStack Query, realtime via Socket.IO. |
| `apps/api` | REST API, Socket.IO, worker *ingest* (`channel-events`), round-robin, kontrol channel. |
| `apps/wa-gateway` | Proses terpisah pemegang koneksi Baileys yang *stateful*. Restart API tidak memutus sesi WhatsApp ([ADR-0001](adr/0001-modular-monolith.md)). |
| `packages/db` | Skema Drizzle, migrasi SQL, seed. |
| `packages/shared` | Tipe isomorfik: `NormalizedInbound`, `OutboundJob`, `ChannelEvent`, nama antrian & event realtime. |
| `packages/server` | Utilitas server: AES-256-GCM, hash password scrypt, abstraksi storage, koneksi Redis, logger. *(Fase 5: `egress/`.)* |
| `packages/ai` *(Fase 5)* | Router AI, registry adapter & connector, kebijakan routing. |

## 3. Alur data

### 3.1 Pesan masuk
1. Gateway channel menerima event → menormalisasi ke `NormalizedInbound` → enqueue `channel-events`.
2. Worker ingest di API:
   identitas (`contact_identities`, unik per channel+identifier) → kontak (unifikasi via nomor telepon, [ADR-0006](adr/0006-contact-unification.md)) → percakapan (satu per channel+identitas, dibuka ulang bila *resolved*) → pesan (unik `channel_id + external_id`, anti-duplikat) → round-robin bila belum ada assignee.
3. Broadcast realtime ke room channel.

### 3.2 Pesan keluar
1. `POST /api/conversations/:id/messages` menyimpan pesan berstatus `pending`.
2. Pesan di-enqueue ke `wa-out-<channelId>` (satu antrian per nomor, [ADR-0005](adr/0005-per-number-outbound-queue.md)).
3. Gateway mengirim (simulasi mengetik, rate-limit) → event `message.status` → API memperbarui status ✓/✓✓/dibaca/gagal.

### 3.3 Realtime (Socket.IO)
| Room | Isi |
|---|---|
| `user:{id}` | Notifikasi pribadi (hanya lewat mesin notifikasi, ADR-0030) |
| `ws:{workspaceId}` | Status channel, QR, presence |
| `ch:{channelId}` | Percakapan & pesan (hanya anggota channel) |
| `wsadmin:{workspaceId}` | Semua channel + bisikan (izin `inbox.whisper`, tanpa batasan cakupan/penyamaran) |
| `chr:{channelId}` | Peran bercakupan terbatas/penyamaran: event disaring & disamarkan per socket |
| `conv:{id}` | *Collision detection* — hanya user yang berhak atas percakapan |

Handler socket didaftarkan sinkron dan diproses berurutan per socket (mencegah event awal hilang dan balapan *view*).

### 3.4 Notifikasi ([ADR-0030](adr/0030-smart-notifications.md))
`kode aplikasi` ─┐
`trigger DB → notification_events` ─┼─► `notify()` (izin & cakupan → preferensi → dedup → jadwal) ─► tabel `notifications` ─► Socket.IO · Web Push · email staf
`pemindai berkala` (SLA, tugas, channel, AI, eskalasi, ringkasan) ─┘

### 3.5 Kunci Redis
`presence:{userId}` (set socket aktif), `viewers:{convId}` (hash viewer/typing), `rr:{channelId}` (pointer round-robin), `wa:qr:{channelId}` (QR terakhir, TTL 60 dtk). Pub/sub `wa:live` untuk QR, `notify` untuk notifikasi dari worker. Notifikasi: `notif:rate:*` (anti-banjir), `notif:pushg:*` (jeda push per kelompok), `notif:once:*` (pemindai idempoten), `notif:actor:*` (pelaku perubahan), `notif:chdown` (channel putus). Hemat token (ADR-0035): `ai:debounce` (+`:first`) antrian debounce Co-Pilot, `extract:cnt:{convId}` cacah pesan untuk batch ekstraksi, `extract:force:{convId}` penanda batch resolved.

## 4. Model data (ringkas)

| Domain | Tabel |
|---|---|
| Identitas & tim | `workspaces`, `users`, `sessions` |
| Channel | `channels`, `channel_members`, `wa_auth_keys` |
| Kontak & CRM | `contacts`, `contact_identities`, `tags`, `contact_tags`, `pipeline_stages` |
| Percakapan | `conversations`, `messages`, `canned_responses`, `assignment_log` |
| Notifikasi *(Fase 23)* | `notifications`, `notification_prefs`, `notification_mutes`, `push_subscriptions`, `notification_settings`, `notification_events` |
| Kalender & booking *(Fase 25)* | `event_types`, `event_type_hosts`, `booking_resources`, `event_type_resources`, `bookings`, `booking_links`, `calendar_connections`, `external_calendars`, `external_busy_blocks`, `booking_external_events`, `calendar_feeds` |
| AI *(Fase 5, belum ada)* | `ai_sources`, `ai_oauth_tokens`, `ai_policies`, `ai_requests`, `ai_price_book`, KB & Co-Pilot — lihat [phase-5-ai.md](phases/phase-5-ai.md) |

Semua tabel domain memiliki `workspace_id` (siap multi-tenant).

## 5. Keamanan dasar

- **Autentikasi:** cookie sesi `httpOnly`, `SameSite=Lax`, token acak 32 byte; DB hanya menyimpan SHA-256-nya. Password: scrypt.
- **Otorisasi ([ADR-0027](adr/0027-organization-access-control.md)):** peran → izin `modul.aksi` (`requirePerm`), cakupan data (`services/scope.ts`), akses channel, penyamaran bidang (`services/masking.ts`, terpusat). Akses percakapan dicek ulang di REST **dan** socket. Organisasi: `divisions` (bertingkat), `users.manager_id`, `roles`.
- **Akun:** sesi cookie dengan daftar & cabut paksa, kebijakan sandi/sesi per workspace, TOTP 2FA, undangan sekali pakai.
- **Kredensial:** AES-256-GCM dengan `APP_ENCRYPTION_KEY` ([ADR-0004](adr/0004-encrypted-credentials.md)).
- **File:** disajikan lewat API yang mewajibkan login; kunci storage divalidasi terhadap path traversal; `X-Content-Type-Options: nosniff`.
- **Koneksi keluar ke URL yang diisi pengguna** *(Fase 5)*: wajib lewat Egress Security Layer ([ADR-0010](adr/0010-egress-security-layer.md)).

## 6. Deployment

- **Development:** `npm run services:start` menjalankan Postgres (:5433) & Redis (:6380) dengan data di `./.data`; `npm run dev` menjalankan api, wa-gateway, dan web.
- **Server:** `docker-compose.yml` untuk Postgres (image pgvector) & Redis. Proses aplikasi: `api`, `wa-gateway`, web statis (`apps/web/dist`) di belakang reverse proxy.
- **Skala:** API stateless (kecuali Socket.IO yang perlu Redis adapter saat >1 instance); gateway WA dapat di-*shard* per channel.

## 7. Lapisan AI (Fase 5 & 9 — diimplementasikan)

Ringkasan; spesifikasi lengkap di [phases/phase-5-ai.md](phases/phase-5-ai.md).

- Core memanggil `aiRouter.run(purpose, actor, request)`; tidak pernah SDK vendor langsung ([ADR-0007](adr/0007-ai-provider-abstraction.md)).
- Tiga jenis sumber AI: **Official Subscription Connection**, **Personal API Key (BYOK)**, **Custom OpenAI-Compatible Endpoint**, plus **Workspace Default** ([ADR-0008](adr/0008-ai-credential-sources.md), [ADR-0014](adr/0014-official-subscription-connections.md)).
- Mode routing workspace: **Individual / Workspace / Hybrid**, fallback hanya ke sumber yang diizinkan untuk tujuan tersebut ([ADR-0009](adr/0009-ai-routing-fallback.md)).
- Konteks percakapan selalu dari database CRM; tidak memakai riwayat/memori di akun AI eksternal.
- Retry & fallback berbatas (waktu, jumlah percobaan) dengan kunci idempotensi; seluruh token, biaya, dan kegagalan dicatat ([ADR-0011](adr/0011-ai-audit-usage-log.md)).
- **Token Efficiency & Cost-Control Engine (Fase 27, [ADR-0035](adr/0035-token-efficiency-cost-control.md))** — `packages/ai/src/efficiency/`: debouncer pesan (Redis, 2,5 dtk) → Zero-Token Gate (`ai_quick_replies`) → Semantic Cache FAQ (`ai_semantic_cache` + pgvector, per workspace, cap pengetahuan) → Micro-RAG TOP-3 + produk key-value → ringkasan gaya ≤60 token (`ai_style_summary`) + TOP-2 contoh → sliding window 5 pesan + ringkasan bergulir (`ai_conversation_summaries`) → keluaran JSON ≤30 kata (validasi + fallback). Latar: ekstraksi batch (resolved / kelipatan 6) dan ringkasan di sumber AI ber-tier `utility`. Konfigurasi per workspace di `ai_policies.data.efficiency`; penghematan di `ai_efficiency_events` → AI → Pemakaian & audit.
- **Konfigurasi Terpusat (Fase 28, [ADR-0036](adr/0036-centralized-configuration.md))** — registry `SETTINGS_REGISTRY` (`packages/shared/src/settings.ts`) → tabel `app_settings` + `app_settings_history` → `createSettingsService` (`packages/db/src/app-settings.ts`, cache 15 dtk, jepit, fallback bawaan; instance `settings` di konteks api & worker) → `GET|PATCH /settings/config`, `POST /settings/config/reset`, `GET /settings/config/history` (izin `config.view|manage`, audit log) → UI generik Pengaturan → Konfigurasi. Panel lama (efisiensi AI, notifikasi, keamanan, routing/SLA, pipeline, kalender) tetap sumber kebenaran masing-masing dan ditautkan.

## 8. Roadmap & status fase

Urutan pengerjaan mengikuti nomor fase. Setiap fase dimulai dengan dokumen spesifikasi di `docs/phases/` yang merujuk ADR terkait.

| Fase | Lingkup | ADR utama | Status |
|---|---|---|---|
| **0. Fondasi** | Monorepo, skema DB, auth sesi, role Admin/Supervisor/Agent, dev services | 0001, 0002, 0004 | ✅ |
| **1. Core Inbox** | Inbox 3 kolom, realtime, catatan internal, template balasan, lampiran, collision detection, round-robin, panel kontak dasar, profil & ganti password | 0003 | ✅ |
| **2. WhatsApp dual-engine** | Baileys (QR, multi-nomor, media, typing, rate-limit, balas/reaksi/edit/hapus, tanda dibaca) · WhatsApp Cloud API (webhook, template, jendela 24 jam) | 0003, 0005, 0016 | ✅ ([phase-2-3](phases/phase-2-3-channels.md)) |
| **3. Channel lain** | Telegram, Instagram DM, Facebook Messenger, Email (IMAP/SMTP, threading) | 0003 | ✅ (diuji dengan server tiruan) |
| **4. CRM lanjutan** | **Status prospek** (Baru/Cold/Warm/Hot/Pelanggan, dapat diatur admin, terpisah dari pipeline deal) · **pengingat & tugas follow-up manual** · **impor kontak** (CSV/Excel/tempel tabel, dengan kolom consent) · **katalog produk** fisik & digital (harga, deskripsi, gambar, info pendukung) · merge kontak manual + saran merge · papan pipeline (kanban) | 0006, 0015 | ✅ ([phase-4](phases/phase-4-crm.md)) |
| **5. AI fondasi & Co-Pilot** | Router multi-provider, BYOK, endpoint OpenAI-compatible, Workspace Default, Egress Layer, audit & biaya · **profil asisten** (persona, gaya, panjang jawaban, instruksi) · **knowledge base** (FAQ, kebijakan, panduan, info produk) dengan **alur tinjau sebelum terbit** · **simulasi percakapan AI** (tanpa kirim ke WhatsApp) · Co-Pilot 3 kartu saran | 0007–0012, 0014 | ✅ ([phase-5](phases/phase-5-ai.md)) |
| **6. Otomasi** | **Auto-reply kata kunci** · **flow builder** (tombol WA / pilihan bernomor, engine-agnostik) · AI Auto-Pilot + tool use CRM + smart handover · **pengumpulan pesanan & formulir layanan** (booking, pendaftaran, konsultasi, survei; field dapat diatur; **konfirmasi pelanggan** sebelum dicatat) · percakapan baru ke nomor/channel lain | 0009, 0015, 0016 | ✅ ([phase-6](phases/phase-6-automation.md)) |
| **7. Kampanye** | **Template kampanye** (dipakai ulang di Inbox & kampanye) · **blast + variabel dinamis** dari CSV/Excel/tempel tabel, lampiran, pratinjau, jeda, riwayat · **jadwal & kalender pengiriman** (nomor pribadi & grup) · **follow-up sequence** otomatis (berhenti saat membalas/STOP) · **Status/Story WhatsApp** (teks/tautan, foto, video; sekarang atau terjadwal; pratinjau & riwayat) | 0015, 0016 | ✅ ([phase-7](phases/phase-7-campaigns.md)) |
| **8. Integrasi & Grup** | **Widget & link WhatsApp** (kode sumber prospek) · **API publik** (pesan, kontak, percakapan, broadcast, OTP, grup, status nomor) + webhook bertanda tangan · **manajemen grup & Anti-Spam Grup** | 0010, 0015–0018 | ✅ ([phase-8](phases/phase-8-integrations.md)) |
| **9. Isolated per-user learning** | Profil gaya per staf dari pilihan kartu & edit-delta, RLS, bandit varian, antrian koreksi fakta | 0013 | ✅ ([phase-9](phases/phase-9-style-learning.md)) |
| **10. Hardening** | Observability, backup, rotasi kunci enkripsi, load test, panduan deploy produksi | 0004 | ✅ ([phase-10](phases/phase-10-hardening.md), [DEPLOYMENT](DEPLOYMENT.md)) — belum diuji di server produksi nyata |
| **11. Anti-Spam Gatekeeper** | Middleware deterministik (Redis, < 5 ms, nol AI) sebelum Inbox/AI: normalisasi anti-obfuscation, berkas berbahaya, terusan massal, threat feed (URLhaus/OpenPhish/kustom) & TLD berisiko, banjir sliding-window, regex kustom, blacklist bersama & whitelist · karantina DM, blokir opsional, hapus/peringatan/kick di grup · halaman Anti-Spam Shield | 0019 | ✅ ([phase-11](phases/phase-11-gatekeeper.md)) |
| **12. CRM proaktif — data** | Field dinamis kontak · relasi keluarga & momen penting · varian produk · pesanan dari panel chat + LTV · multi-pipeline (deal) · tugas dari chat | 0020 | ✅ ([phase-12](phases/phase-12-crm-data.md)) |
| **13. AI Passive Extraction** | Deteksi fakta keluarga/momen & janji follow-up dari chat → kartu konfirmasi 1-klik | 0021 | ✅ ([phase-13](phases/phase-13-extraction.md)) |
| **14. Kampanye berbasis peristiwa** | Segmen dinamis (ultah, relasi, RFM, pasif) · pemicu harian (ultah kontak/keluarga, anniversary, post-purchase, repeat, win-back) · AI composer · antrean persetujuan / auto-send · safe delivery 08–20 | 0022 | ✅ ([phase-14](phases/phase-14-lifecycle.md)) |
| **15. Analitik & atribusi** | Atribusi omzet kampanye/lifecycle (terkirim → dibalas → pesanan/deal) · FRT, waktu selesai, nilai closing per agen & channel | 0020, 0022 | ✅ ([phase-15](phases/phase-15-analytics.md)) |
| **16. Data governance & audit** | RBAC hapus (tarik pesan / soft delete+alasan / restore / purge dgn password) · folder Sampah & retensi otomatis · anonimisasi kontak bertransaksi (UU PDP/GDPR) · `audit_logs` append-only + halaman Audit Log | 0023 | ✅ ([phase-16](phases/phase-16-governance.md)) |
| **17. Orkestrasi multi-agen** | Sticky routing · intent/skill routing (tim & keahlian) · kapasitas & auto-reassign · @mention · warm handover + ringkasan AI · SLA dinamis & prioritas VIP/sentimen · snooze · whisper supervisor · approval gate · smart macro (template + aksi) | 0024 | ✅ ([phase-17](phases/phase-17-collaboration.md)) |
| **18. Stabilitas WhatsApp** | Kunci pemilik sesi · deteksi kirim macet & lalu lintas senyap → rakit ulang socket tanpa logout · ID pesan deterministik (tanpa ganda) · reconnect berjitter · kode tautan tanpa QR · pindah sesi terenkripsi antar-server · panel & metrik kesehatan | 0025 | ✅ ([ADR-0025](adr/0025-wa-connection-health.md)) |
| **19. Aksi Otomatis** | Model+pemicu+kondisi+aksi · penemuan tabel otomatis (modul baru langsung tersedia) · pemicu data/waktu/webhook/manual · simulasi, log, resep · proteksi loop & batas per jam | 0026 | ✅ ([ADR-0026](adr/0026-auto-actions.md)) |
| **20. Organisasi & akses** | Divisi bertingkat & atasan · peran kustom + matriks izin · cakupan data, batas channel, penyamaran · kelola user (undang, jam kerja, sesi, 2FA, kebijakan sandi) · pratinjau akses | 0027 | ✅ dev ([phase-20](phases/phase-20-organization-access.md)) |
| **21. UI responsif** | Percakapan fokus, tata letak ponsel/tablet | 0028 | ✅ dev ([phase-21](phases/phase-21-responsive-ui.md)) |
| **22. Alamat berjenjang** | Referensi wilayah global + kode pos · validasi server satu pintu · filter segmen/kampanye/aksi otomatis · pemetaan data lama | 0029 | ✅ dev ([phase-22](phases/phase-22-region-addresses.md)) |
| **23. Notifikasi pintar** | Mesin `notify()` tunggal · outbox trigger + pemindai · pusat notifikasi, Web Push, email staf · preferensi, jam tenang, dedup, anti-banjir, eskalasi, retensi | 0030 | ✅ dev ([phase-23](phases/phase-23-notifications.md)) |
| **25. Smart Calendar & Booking** | Mesin ketersediaan deterministik · booking publik & tautan personal · kalender internal & tim · sinkronisasi dua arah (Google, Microsoft, CalDAV, ICS) · pengingat & tidak hadir · 2 tombol AI | 0032 | ✅ ([phase-25](phases/phase-25-calendar-booking.md)) — penyedia kalender nyata belum diuji |
| **26. Petunjuk yang bisa diklik** | Katalog petunjuk bersama · `hint` pada error API · deep link `?do=` · aksi menurut izin | 0034 | ✅ ([phase-26](phases/phase-26-actionable-hints.md)) |
| **27. Token Efficiency & Cost-Control** | Debouncer · Zero-Token Gate · semantic cache · Micro-RAG · gaya terkompresi · sliding window · keluaran ringkas · ekstraksi batch · model tiering · metrik penghematan | 0035 | ✅ dev ([phase-27](phases/phase-27-token-efficiency.md)) — belum diuji dengan penyedia AI nyata |
| **28. Konfigurasi Terpusat** | Registry parameter · nilai per workspace · API & UI generik · riwayat · kembalikan bawaan · migrasi kampanye/notifikasi/booking/retensi/teks sistem/API/grup/otomasi/AI | 0036 | ✅ dev ([phase-28](phases/phase-28-konfigurasi-terpusat.md)) |
| **29. Kemudahan** | Mulai Cepat + paket industri · Jam Kerja AI · preset AI · Evaluasi AI (👎→KB) · tahapan customer · CSAT · sumber kontak & UTM | 0037 | ✅ dev ([phase-29](phases/phase-29-kemudahan.md)) |
| **30. Gelombang 2** | Tiket & komplain · Live Chat Website (channel `web`) · Tracker + funnel · agen AI spesialis · impor PDF/DOCX | 0038 | ✅ dev ([phase-30](phases/phase-30-gelombang2.md)) |
| **31. Gelombang 3** | Ongkir & QRIS · Function Calling AI · CAPI/ROAS · TikTok DM · komentar IG · flow kanvas | 0039 | ✅ dev ([phase-31](phases/phase-31-gelombang3.md)) |
| **32. Kontak: relasi, calon kontak, sinkron** | Relasi dua arah · kartu keputusan kontak baru (`verification_status`) · vCard/CSV · Google People API · CardDAV | 0040 | ✅ dev ([phase-32](phases/phase-32-kontak-relasi-sinkron.md)) |
| **33. Registry fitur & kesehatan izin** | `features.ts` (registry) · `features-unit.test.ts` (guard CI) · `permission-review.ts` (sinkron boot, notifikasi `permission.new`) · pemantau rute live · `/system/health` | 0041 | ✅ dev ([phase-33](phases/phase-33-registry-fitur-izin.md)) |
| **33b. Filter kata kasar** | `indonesian-badwords` (MIT, versi dikunci) · mesin murni + lapisan workspace · tabel `profanity_terms`/`profanity_events` (tanpa isi pesan) · pemicu di ingest, kirim keluar, aturan grup · model Aksi Otomatis | 0042 | ✅ dev ([phase-33](phases/phase-33-filter-kata-kasar.md)) |
| **34. Pencarian menu global** | Indeks pusat dari registry (halaman + opsi Konfigurasi + aksi cepat) · pencarian toleran salah ketik/sinonim · palette Cmd/Ctrl+K · deep link `?key=` · tes anti-basi | 0044 | ✅ dev ([phase-34](phases/phase-34-pencarian-menu-global.md)) |
| **35. Panggilan WhatsApp** | event `call` Baileys → `call.event` → `services/calls.ts` (aturan murni `decideCall`) · tabel `call_events` · RPC `rejectCall` · notifikasi `call.missed` · model Aksi Otomatis · belum bisa menjawab panggilan | 0047 | ✅ dev, belum diuji dengan panggilan nyata |
| **36. WhatsApp Business** | `channel.limits`/`label.*` dari gateway → `services/wa-business.ts` · `channels.wa_limits`, `wa_labels`, `wa_label_chats`, `products.wa_product_id` · RPC `catalog`, `orderDetails`, `chatLabel` | 0048 | ✅ dev, belum diuji dengan akun Business nyata |
| **37. API v1 & serah terima AI** | `api-v1/route()` → validasi, OpenAPI, Postman, `/docs/api` · trigger → `webhook_events` → pengiriman bertanda tangan · `services/handover.ts` (kode alasan dari aturan, kartu & pil internal) · Channel Custom · layar Developer | 0049 | ✅ dev ([docs/api](api/README.md)) — belum diuji dengan sistem luar nyata |
