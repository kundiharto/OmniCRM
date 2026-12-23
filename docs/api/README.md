# API publik Omni CRM

Hubungkan ERP, situs, atau aplikasi Anda dengan Omni CRM lewat REST dan webhook.

| Berkas | Isi |
|---|---|
| [openapi.yaml](openapi.yaml) | Spesifikasi lengkap (OpenAPI 3.1): semua endpoint, skema, dan contoh |
| [webhooks.md](webhooks.md) | Event, format kiriman, verifikasi tanda tangan, percobaan ulang |
| [recipes.md](recipes.md) | Contoh siap pakai: kirim WhatsApp, form situs, ERP, n8n, Channel Custom |
| [postman_collection.json](postman_collection.json) | Koleksi Postman; isi variabel `base_url` dan `api_key` |

Versi interaktif dengan tombol "Kirim permintaan" ada di `/docs/api` pada server Anda. Halaman itu menyala di pengembangan dan mati di produksi sampai `ENABLE_PUBLIC_API_DOCS=1`. Spesifikasi mesin selalu tersedia di `/api/v1/openapi.json`.

## Mulai

1. Buka **Pengaturan → Developer → Buat API key**. Pilih izin seperlunya, lalu salin kunci. Kunci hanya ditampilkan sekali.
2. Periksa kuncinya:

```bash
curl https://crm.domainanda.com/api/v1/me \
  -H "Authorization: Bearer $OMNI_API_KEY"
```

3. Ambil ID channel, lalu kirim pesan pertama:

```bash
curl https://crm.domainanda.com/api/v1/channels -H "Authorization: Bearer $OMNI_API_KEY"

curl -X POST https://crm.domainanda.com/api/v1/messages \
  -H "Authorization: Bearer $OMNI_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: pesanan-10021-dikirim" \
  -d '{"channel_id":"<id channel>","phone_e164":"+6281234567890","text":"Pesanan Anda sudah kami kirim."}'
```

Pesan ini benar-benar terkirim ke nomor tujuan. Untuk mencoba tanpa mengirim ke siapa pun, pakai channel **Simulator**.

## Alamat dan versi

- Alamat dasar: `https://<server Anda>/api/v1`.
- Field baru dan endpoint baru bisa muncul di `v1` kapan saja, jadi abaikan field yang tidak Anda kenal.
- Perubahan yang merusak (menghapus atau mengganti arti field) hanya terjadi di versi baru, misalnya `/api/v2`.
- API lama `/public/v1` tetap berjalan. Satu kunci bisa dipakai di keduanya dan memakai kuota yang sama.

## Autentikasi

Kirim `Authorization: Bearer <api_key>`. Bila header itu tidak bisa dipakai, gunakan `X-API-Key: <api_key>`.

- Izin efektif = scope kunci **dan** izin peran pembuatnya. Data yang disamarkan untuk peran itu juga disamarkan di API.
- Bila pembuat kunci dinonaktifkan, kuncinya ikut berhenti.
- Kunci bisa diberi masa berlaku dan daftar IP. **Ganti** membuat kunci baru dan langsung mencabut yang lama.
- **Kunci integrasi** (untuk ERP yang dipakai banyak staf) tidak meminjam hak pembuatnya. Tiap permintaan membawa bukti user bertanda tangan di `X-Omni-User-Assertion`, dan hak user itulah yang berlaku. Lihat [kontrak integrasi ClickERP](../clickerp_integration_contract.md).
- Simpan kunci di server. Jangan menaruhnya di JavaScript situs atau aplikasi ponsel.

### Scope

<!-- otomatis:scope -->
| Scope | Memberi akses ke |
|---|---|
| `directory:read` | Lihat daftar user & inbox (untuk pemetaan integrasi) |
| `channels:read` | Lihat channel & status koneksi |
| `channels:manage` | Kirim pesan masuk ke Channel Custom |
| `messages:read` | Baca isi pesan |
| `messages:send` | Kirim pesan ke pelanggan |
| `otp:send` | Kirim kode OTP lewat template resmi (tetap sampai walau pelanggan membalas STOP) |
| `conversations:read` | Lihat percakapan & catatan internal |
| `conversations:write` | Ubah status, tugaskan, serahkan, dan catat |
| `contacts:read` | Lihat kontak & riwayatnya |
| `contacts:write` | Buat, ubah, dan hapus kontak |
| `deals:read` | Lihat pipeline & deal |
| `deals:write` | Buat, ubah, dan pindahkan deal |
| `tickets:read` | Lihat tiket |
| `tickets:write` | Buat, ubah, dan selesaikan tiket |
| `orders:read` | Lihat pesanan & cek ongkir |
| `orders:write` | Buat pesanan & konfirmasi pembayaran |
| `broadcasts:read` | Lihat template & hasil broadcast |
| `broadcasts:write` | Buat, jadwalkan, dan batalkan broadcast |
| `ai:read` | Lihat agen AI, pengetahuan, evaluasi, dan serah terima |
| `ai:manage` | Ubah agen & pengetahuan AI, jalankan uji coba |
| `events:write` | Kirim event pelacakan, tautan, dan picu alur manual |
| `analytics:read` | Lihat analitik |
| `webhooks:manage` | Kelola webhook & riwayat pengiriman |
| `audit:read` | Baca log audit |
<!-- /otomatis:scope -->

## Format

- Nama field memakai `snake_case`. Waktu memakai ISO 8601 UTC. Uang memakai rupiah penuh tanpa desimal (`150000`).
- Nomor telepon memakai E.164: `+6281234567890`.
- Field yang tidak dikenal di permintaan ditolak (422) agar salah ketik langsung ketahuan.

Respons sukses:

```json
{ "data": { "id": "…" }, "meta": { "request_id": "req-8f2k" } }
```

Respons gagal:

```json
{
  "error": {
    "code": "validation_error",
    "message": "Isi permintaan tidak valid",
    "details": [{ "path": "phone_e164", "message": "Gunakan format E.164, mis. +6281234567890" }]
  },
  "request_id": "req-8f2k"
}
```

Sertakan `request_id` (juga ada di header `X-Request-Id`) saat melaporkan masalah.

## Halaman

Endpoint daftar menerima `page` (mulai 1) dan `limit` (bawaan 25, maksimal 100). Hasilnya memuat `meta.pagination` berisi `page`, `limit`, `total`, `total_pages`, dan `has_more`. Untuk sinkron berkala, pakai `updated_since` pada endpoint yang menyediakannya.

## Aman diulang: `Idempotency-Key`

Bila koneksi putus setelah Anda mengirim `POST`, Anda tidak tahu apakah permintaannya sampai. Sertakan `Idempotency-Key` (8–128 karakter, unik per aksi; **wajib** untuk `POST /messages`), lalu ulangi dengan kunci yang sama:

- Hasil pertama disimpan 24 jam dan dikembalikan lagi dengan header `Idempotent-Replay: true`. Khusus `POST /messages`, kunci diingat selama pesannya ada.
- Kunci sama dengan isi berbeda menghasilkan `409 idempotency_conflict`.
- Kesalahan 4xx tidak disimpan, jadi isi bisa diperbaiki dan dikirim ulang.
- Kesalahan 5xx **disimpan**, karena pesan mungkin sudah terkirim. Periksa datanya dulu, lalu pakai kunci baru bila memang belum terjadi.

Endpoint yang mendukungnya mencantumkan header ini di [openapi.yaml](openapi.yaml).

## Batas permintaan

Bawaan 120 permintaan per menit per kunci, bisa diatur 10–1200 saat membuat kunci. Beberapa endpoint yang berat punya batas sendiri.

Setiap respons memuat `X-RateLimit-Limit`, `X-RateLimit-Remaining`, dan `X-RateLimit-Reset` (detik Unix). Bila terlampaui, Anda menerima `429` dengan `Retry-After` dalam detik.

Batas ini berbeda dari batas kirim WhatsApp. Pesan yang diterima API tetap antre mengikuti batas aman nomor pengirim.

## Kode kesalahan

| HTTP | `error.code` | Arti dan yang perlu dilakukan |
|---|---|---|
| 400 | `bad_request` | Permintaan tidak terbaca atau ditolak aturan bisnis. Baca `message`. |
| 400 | `idempotency_key_required` | Header `Idempotency-Key` belum ada. |
| 401 | `user_assertion_required`, `invalid_user_assertion` | Khusus kunci integrasi: bukti user belum ada atau tidak sah. Lihat `details.reason`. |
| 401 | `unauthorized` | Kunci tidak ada, salah, dicabut, atau kedaluwarsa. |
| 403 | `insufficient_scope` | Kunci tidak punya scope yang disebut di `details.required_scope`. |
| 403 | `forbidden` | IP tidak diizinkan, atau peran pelaku tidak punya izin. |
| 403 | `inbox_access_denied` | Pelaku tidak berhak atas inbox di `details.inbox_id`. Tercatat di log audit. |
| 403 | `acting_user_inactive` | User yang bertindak sudah dinonaktifkan. |
| 404 | `not_found` | Data tidak ada, atau di luar cakupan data pembuat kunci. |
| 409 | `conflict` | Data sudah ada, atau statusnya tidak mengizinkan aksi ini. |
| 409 | `contact_ambiguous` | Lebih dari satu kontak memakai nomor/email itu. Pilih dari `details.candidates`, lalu kirim `contact_id`. |
| 409 | `send_blocked` | Khusus kunci integrasi: pengiriman ditahan. Alasannya di `details.blockers`. Setelah STOP, hanya `POST /messages/otp` yang tetap bisa. |
| 409 | `idempotency_conflict` | `Idempotency-Key` sudah dipakai untuk isi lain, atau masih diproses. |
| 422 | `validation_error` | Isi tidak valid. `details` menyebut field dan alasannya. |
| 429 | `rate_limited` | Tunggu sesuai `Retry-After`. |
| 500 | `internal_error` | Kesalahan server. Laporkan `request_id`. |

## Semua endpoint

Endpoint tanpa scope khusus cukup memakai kunci yang aktif.

<!-- otomatis:endpoint -->
| Endpoint | Kegunaan | Scope |
|---|---|---|
| `GET /users` | Daftar user | `directory:read` |
| `GET /inboxes` | Daftar inbox | `directory:read` |
| `POST /contacts/lookup` | Cari kontak menurut nomor | `contacts:read` |
| `POST /messages/preflight` | Periksa sebelum kirim | `messages:send` |
| `POST /messages/status` | Rekonsiliasi status pesan | `messages:send` |
| `GET /channels` | Daftar channel | `channels:read` |
| `GET /channels/{id}` | Detail channel | `channels:read` |
| `GET /channels/{id}/status` | Status koneksi channel | `channels:read` |
| `POST /channels/custom/{id}/inbound` | Kirim pesan masuk ke Channel Custom | `channels:manage` |
| `GET /conversations` | Daftar percakapan | `conversations:read` |
| `GET /conversations/{id}` | Detail percakapan | `conversations:read` |
| `PATCH /conversations/{id}` | Ubah percakapan | `conversations:write` |
| `POST /conversations/{id}/assign` | Tugaskan percakapan | `conversations:write` |
| `POST /conversations/{id}/handover` | Serahkan dari AI ke manusia | `conversations:write` |
| `POST /conversations/{id}/resolve` | Selesaikan percakapan | `conversations:write` |
| `POST /conversations/{id}/ai-mode` | Ubah mode AI | `conversations:write` |
| `GET /conversations/{id}/notes` | Daftar catatan internal | `conversations:read` |
| `POST /conversations/{id}/notes` | Tulis catatan internal | `conversations:write` |
| `GET /conversations/{id}/messages` | Riwayat pesan | `messages:read` |
| `GET /messages/{id}` | Detail & status pesan | `messages:read` |
| `POST /messages` | Kirim pesan | `messages:send` |
| `POST /messages/otp` | Kirim kode OTP | `otp:send` |
| `GET /ai/agents` | Daftar agen AI | `ai:read` |
| `GET /ai/agents/{id}` | Detail agen AI | `ai:read` |
| `PATCH /ai/agents/{id}` | Ubah agen AI | `ai:manage` |
| `GET /ai/kb` | Daftar pengetahuan AI | `ai:read` |
| `POST /ai/kb` | Tambah pengetahuan | `ai:manage` |
| `PATCH /ai/kb/{id}` | Ubah pengetahuan | `ai:manage` |
| `DELETE /ai/kb/{id}` | Hapus pengetahuan | `ai:manage` |
| `POST /ai/kb/reindex` | Bangun ulang indeks pengetahuan | `ai:manage` |
| `POST /ai/playground` | Uji jawaban AI | `ai:manage` |
| `GET /ai/evaluations` | Daftar evaluasi balasan AI | `ai:read` |
| `POST /ai/evaluations` | Nilai balasan AI | `ai:manage` |
| `GET /ai/handovers` | Riwayat serah terima ke manusia | `ai:read` |
| `GET /health` | Cek kesehatan API | tanpa kunci |
| `GET /me` | Identitas API key | kunci apa pun |
| `POST /events` | Kirim event pelacakan | `events:write` |
| `GET /tracking-links` | Daftar tautan pelacakan | `analytics:read` |
| `POST /tracking-links` | Buat tautan pelacakan | `events:write` |
| `GET /analytics/overview` | Ringkasan kinerja | `analytics:read` |
| `GET /analytics/funnel` | Funnel situs ke pembelian | `analytics:read` |
| `GET /analytics/agents` | Kinerja staf | `analytics:read` |
| `GET /analytics/handovers` | Analitik serah terima AI | `analytics:read` |
| `GET /workflows` | Daftar alur manual | `events:write` |
| `POST /workflows/{id}/trigger` | Jalankan alur | `events:write` |
| `GET /audit-logs` | Log audit | `audit:read` |
| `GET /webhooks` | Daftar webhook | `webhooks:manage` |
| `POST /webhooks` | Daftarkan webhook | `webhooks:manage` |
| `PATCH /webhooks/{id}` | Ubah webhook | `webhooks:manage` |
| `DELETE /webhooks/{id}` | Hapus webhook | `webhooks:manage` |
| `POST /webhooks/{id}/rotate-secret` | Ganti rahasia webhook | `webhooks:manage` |
| `POST /webhooks/{id}/test` | Kirim ping | `webhooks:manage` |
| `GET /webhooks/{id}/deliveries` | Riwayat pengiriman | `webhooks:manage` |
| `POST /webhooks/deliveries/{deliveryId}/replay` | Kirim ulang | `webhooks:manage` |
| `GET /contacts` | Daftar kontak | `contacts:read` |
| `POST /contacts` | Buat kontak | `contacts:write` |
| `POST /contacts/upsert` | Buat atau perbarui kontak | `contacts:write` |
| `GET /contacts/{id}` | Detail kontak | `contacts:read` |
| `PATCH /contacts/{id}` | Ubah kontak | `contacts:write` |
| `DELETE /contacts/{id}` | Hapus kontak | `contacts:write` |
| `GET /contacts/{id}/timeline` | Riwayat kontak | `contacts:read` |
| `GET /contacts/{id}/relationships` | Relasi kontak | `contacts:read` |
| `POST /contacts/{id}/relationships` | Tambah relasi | `contacts:write` |
| `GET /contact-fields` | Definisi field kustom | `contacts:read` |
| `GET /pipelines` | Daftar pipeline | `deals:read` |
| `GET /pipelines/{id}/stages` | Tahap pipeline | `deals:read` |
| `GET /deals` | Daftar deal | `deals:read` |
| `POST /deals` | Buat deal | `deals:write` |
| `GET /deals/{id}` | Detail deal | `deals:read` |
| `PATCH /deals/{id}` | Ubah deal | `deals:write` |
| `POST /deals/{id}/move-stage` | Pindahkan tahap deal | `deals:write` |
| `GET /tickets` | Daftar tiket | `tickets:read` |
| `POST /tickets` | Buat tiket | `tickets:write` |
| `GET /tickets/{id}` | Detail tiket | `tickets:read` |
| `PATCH /tickets/{id}` | Ubah tiket | `tickets:write` |
| `POST /tickets/{id}/resolve` | Selesaikan tiket | `tickets:write` |
| `GET /orders` | Daftar pesanan | `orders:read` |
| `POST /orders` | Buat pesanan | `orders:write` |
| `GET /orders/{id}` | Detail pesanan | `orders:read` |
| `PATCH /orders/{id}` | Ubah pesanan | `orders:write` |
| `POST /orders/{id}/confirm-payment` | Konfirmasi pembayaran | `orders:write` |
| `POST /shipping/quote` | Cek ongkir | `orders:read` |
| `GET /templates` | Daftar template WhatsApp | `broadcasts:read` |
| `GET /broadcasts` | Daftar broadcast | `broadcasts:read` |
| `POST /broadcasts` | Buat broadcast (draft) | `broadcasts:write` |
| `GET /broadcasts/{id}` | Detail broadcast | `broadcasts:read` |
| `GET /broadcasts/{id}/stats` | Hasil broadcast | `broadcasts:read` |
| `GET /broadcasts/{id}/recipients` | Penerima broadcast | `broadcasts:read` |
| `POST /broadcasts/{id}/schedule` | Jadwalkan broadcast | `broadcasts:write` |
| `POST /broadcasts/{id}/cancel` | Batalkan broadcast | `broadcasts:write` |
<!-- /otomatis:endpoint -->

## Untuk pengembang Omni CRM

Tabel di atas, `openapi.yaml`, dan koleksi Postman dibuat dari kode dengan `npm run generate:openapi`. Tes gagal bila berkasnya basi. Aturan menambah endpoint ada di [CLAUDE.md](../../CLAUDE.md), alasannya di [ADR-0049](../adr/0049-api-publik-v1-serah-terima.md).
