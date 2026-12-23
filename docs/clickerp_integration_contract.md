# Kontrak integrasi ClickERP ↔ Omni CRM

Dokumen ini cukup untuk membangun sisi ClickERP tanpa membaca kode Omni CRM. Skema mesin lengkap: `GET /api/v1/openapi.json` di server Omni CRM, atau [api/openapi.yaml](api/openapi.yaml). Alasan desain: [ADR-0050](adr/0050-kunci-integrasi-acl-inbox.md).

**Pembagian peran.** Omni CRM memegang percakapan dan pengiriman WhatsApp. ClickERP memegang transaksi dan persetujuannya. ClickERP menyimpan ID, status, dan tautan, bukan isi chat.

## 1. Persiapan

1. Di Omni CRM, admin penuh membuka **Pengaturan → Developer → Buat API key**, lalu memilih **User yang sedang bekerja (ClickERP)**.
2. Simpan tiga nilai di server ClickERP. Kunci dan rahasia hanya ditampilkan sekali.

| Nilai | Dipakai untuk |
|---|---|
| API key (`omni_live_…`) | Header `Authorization` |
| Client ID (UUID) | Klaim `iss` pada bukti user |
| Rahasia tanda tangan (`omni_sign_…`) | Menandatangani bukti user |

3. Isi daftar IP server ClickERP pada kunci itu.
4. Petakan user: cocokkan `GET /users` dengan user ClickERP, lalu simpan `id`-nya. Admin memeriksa pemetaan itu; jangan memetakan otomatis hanya dari email yang bisa diubah user.
5. Daftarkan webhook (bagian 7).

**Ganti kunci** menghasilkan API key dan rahasia tanda tangan baru. Yang lama langsung mati, sedangkan Client ID tetap, jadi riwayat idempotensi dan rekonsiliasi tidak terputus.

Scope bawaan tombol itu: `directory:read`, `messages:send`, `messages:read`, `conversations:read`, `contacts:read`, `contacts:write`. Tambahkan `webhooks:manage` bila webhook dikelola lewat API, dan `otp:send` hanya bila ClickERP mengirim kode OTP.

## 2. Header

Alamat dasar: `https://<server Omni CRM>/api/v1`

| Header | Wajib | Isi |
|---|---|---|
| `Authorization` | Selalu | `Bearer <API key>` |
| `X-Omni-User-Assertion` | Selalu, kecuali endpoint layanan di bawah | Bukti user bertindak (JWT) |
| `Idempotency-Key` | Semua `POST` yang mendukungnya, termasuk `POST /messages` | 8–128 karakter: huruf, angka, `.` `_` `:` `-` |
| `Content-Type` | Bila ada isi | `application/json` |

**Endpoint layanan** (boleh tanpa bukti user, untuk tugas terjadwal dan layar admin): `GET /me`, `GET /users`, `GET /inboxes`, `POST /messages/status`.

`X-User-Id` atau header serupa tidak dibaca.

### Bukti user

JWT dengan `alg` **HS256**, ditandatangani memakai rahasia tanda tangan (teks apa adanya, UTF-8).

| Klaim | Isi |
|---|---|
| `iss` | Client ID |
| `aud` | `omnicrm-api-v1` |
| `sub` | ID user Omni CRM (dari `GET /users`) |
| `iat`, `exp` | Detik Unix, bilangan bulat. `exp − iat` maksimal 300. Toleransi selisih jam 30 detik |

Buat bukti baru untuk tiap permintaan, dan ambil `sub` dari sesi login ClickERP di server, **bukan** dari parameter yang dikirim browser.

```python
import base64, hashlib, hmac, json, time

def user_assertion(client_id: str, secret: str, omni_user_id: str) -> str:
    b64 = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    now = int(time.time())
    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    body = b64(json.dumps({"iss": client_id, "aud": "omnicrm-api-v1", "sub": omni_user_id, "iat": now, "exp": now + 60}).encode())
    sig = hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}.{b64(sig)}"
```

Setelah bukti sah, hak **user itu** yang berlaku: izin peran, inbox, cakupan data, penyamaran nomor, dan gerbang persetujuan pesan. Hak pembuat kunci tidak dipakai.

## 3. Bentuk respons

```json
{ "data": { }, "meta": { "request_id": "req-8f2k" } }
```

```json
{ "error": { "code": "inbox_access_denied", "message": "…", "details": { "inbox_id": "…" } }, "request_id": "req-8f2k" }
```

Endpoint daftar memakai `page` dan `limit` (maks. 100) dan mengembalikan `meta.pagination`: `page`, `limit`, `total`, `total_pages`, `has_more`. Tentukan alur dari `error.code`, bukan dari `message`. Abaikan field baru yang tidak dikenal.

| HTTP | `error.code` | Tindakan ClickERP |
|---|---|---|
| 400 | `bad_request` | Perbaiki permintaan |
| 400 | `idempotency_key_required` | Sertakan `Idempotency-Key` |
| 401 | `unauthorized` | Kunci salah, dicabut, atau kedaluwarsa. Beri tahu admin |
| 401 | `user_assertion_required` | Sertakan bukti user |
| 401 | `invalid_user_assertion` | Lihat `details.reason`: `malformed`, `algorithm`, `signature`, `claims`, `issuer`, `audience`, `lifetime`, `expired`, `unknown_user` |
| 403 | `inbox_access_denied` | User tidak berhak atas `details.inbox_id`. Jangan coba lagi dengan user lain |
| 403 | `acting_user_inactive` | User nonaktif di Omni CRM. Nonaktifkan pemetaannya |
| 403 | `forbidden` | Peran atau cakupan data user tidak mengizinkan, atau IP ditolak |
| 403 | `insufficient_scope` | Kunci tidak punya scope di `details.required_scope` |
| 404 | `not_found` | Data tidak ada di workspace ini |
| 409 | `contact_ambiguous` | Minta user memilih dari `details.candidates`, lalu kirim `contact_id` |
| 409 | `send_blocked` | Tampilkan `details.blockers` |
| 409 | `idempotency_conflict` | Kunci dipakai untuk isi atau user lain, atau masih diproses (ada `Retry-After`) |
| 409 | `conflict` | Status data tidak mengizinkan |
| 422 | `validation_error` | `details` = daftar `{ path, message }` |
| 429 | `rate_limited` | Tunggu `Retry-After` detik |
| 500 | `internal_error` | Cek `POST /messages/status` sebelum mengirim lagi (bagian 5) |

Penolakan hak akses (403, kecuali scope dan IP) serta bukti user palsu tercatat di log audit Omni CRM: `api_v1.access_denied` dan `api_v1.assertion_rejected`.

## 4. Endpoint

| Endpoint | Scope | Bukti user |
|---|---|---|
| `GET /me` | – | Opsional |
| `GET /users` | `directory:read` | Opsional |
| `GET /inboxes` | `directory:read` | Opsional |
| `POST /contacts/lookup` | `contacts:read` | Wajib |
| `POST /messages/preflight` | `messages:send` | Wajib |
| `POST /messages` | `messages:send` | Wajib |
| `POST /messages/otp` | `otp:send` | Wajib |
| `POST /messages/status` | `messages:send` | Opsional |

Endpoint `/api/v1` lain ([daftar](api/README.md#semua-endpoint)) juga bisa dipakai, dengan bukti user.

### `GET /users`

Kueri: `page`, `limit`, `email`, `active` (`true`/`false`). Bila memakai bukti user, user itu perlu izin melihat staf.

```json
{ "data": [{ "id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "name": "Rina Wulandari", "email": "rina@contoh.co.id", "role": "agent", "role_name": "CS Penjualan", "is_active": true }], "meta": { "request_id": "req-8f2k", "pagination": { "page": 1, "limit": 25, "total": 1, "total_pages": 1, "has_more": false } } }
```

`role`: `admin`, `supervisor`, atau `agent`.

### `GET /inboxes`

`id` di sini sama dengan `channel_id` di endpoint lain. Tanpa bukti user, semua inbox tampil untuk pemetaan admin. Dengan bukti user, hanya inbox yang boleh diakses user itu; pakai ini untuk mengisi pilihan nomor pengirim.

```json
{ "data": [{ "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "name": "WhatsApp Toko", "phone_e164": "+628123456789", "channel_type": "wa_baileys", "department_tag": null, "is_active": true, "connected": true }], "meta": { "request_id": "req-8f2k", "pagination": { "page": 1, "limit": 25, "total": 1, "total_pages": 1, "has_more": false } } }
```

- `channel_type`: `wa_baileys` (WhatsApp lewat perangkat tertaut), `wa_cloud` (WhatsApp Cloud API), dan jenis lain.
- `phone_e164` null untuk kanal selain WhatsApp atau yang belum tersambung.
- `department_tag` selalu null. Omni CRM belum menyimpan bagian per inbox, jadi pemetaan bagian disimpan di ClickERP.

### `POST /contacts/lookup`

```json
{ "phone_e164": "+6281234567890" }
```

```json
{ "data": { "match_count": 2, "ambiguous": true, "candidates": [
  { "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "name": "Budi Santoso", "updated_at": "2026-12-23T03:32:10.000Z" },
  { "id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "name": "Pak Budi", "updated_at": "2026-11-02T07:10:00.000Z" }
], "contact_id": null }, "meta": { "request_id": "req-8f2k" } }
```

`contact_id` terisi hanya bila tepat satu kontak cocok dan user boleh melihatnya. `match_count` adalah jumlah sebenarnya (dihitung sampai 100); `candidates` (maks. 20) hanya memuat kontak dalam cakupan user.

### `POST /messages/preflight`

Menilai tujuan tanpa mengirim dan tanpa membuat kontak atau percakapan. Isi `conversation_id`, atau `channel_id` bersama salah satu dari `phone_e164`, `email`, `contact_id`. Opsional: `category` (`transactional` bawaan, atau `marketing`) dan `uses_template` (boolean).

```json
{ "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "phone_e164": "+6281234567890", "category": "transactional" }
```

```json
{ "data": {
  "can_send": false,
  "blockers": [{ "code": "human_handover_active", "message": "Staf sedang menangani serah terima di percakapan ini" }],
  "inbox_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "contact_id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33",
  "conversation_id": "5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "conversation_url": "https://crm.contoh.co.id/inbox/5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65",
  "contact_match": { "match_count": 1, "ambiguous": false, "candidates": [{ "id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "name": "Budi Santoso", "updated_at": "2026-12-23T03:32:10.000Z" }] },
  "marketing_opt_out": false, "transactional_opt_out": false,
  "reply_window": { "applies": false, "open": true, "closes_at": null },
  "human_handover_active": true
}, "meta": { "request_id": "req-8f2k" } }
```

| `blockers[].code` | Arti | Jalan keluar |
|---|---|---|
| `inbox_inactive` | Inbox dimatikan | Pilih inbox lain |
| `contact_ambiguous` | Nomor dipakai beberapa kontak | Kirim dengan `contact_id` |
| `hard_dnc` | Pelanggan berhenti dari semua pesan otomatis | Tidak ada. Hubungi lewat staf. Hanya `POST /messages/otp` yang tidak ditahan |
| `marketing_opt_out` | Pelanggan berhenti dari promosi | Jangan kirim promosi |
| `marketing_not_opted_in` | Belum ada persetujuan promosi | Minta persetujuan dulu |
| `reply_window_closed` | Di luar jendela 24 jam | Pakai `template` resmi |
| `customer_must_start` | Channel melarang bisnis memulai chat | Tunggu pelanggan |
| `human_handover_active` | Staf sedang menangani | Tunggu, atau kirim dengan `allow_during_handover: true` |

`reply_window.applies` bernilai false untuk `wa_baileys`. `contact_match` null bila tujuan ditulis sebagai `conversation_id` atau `contact_id`.

### `POST /messages`

Menjalankan pemeriksaan yang sama dengan preflight, lalu mengantrekan pesan. Preflight tidak wajib dipanggil lebih dulu.

| Field | Keterangan |
|---|---|
| `conversation_id` | Balas percakapan yang ada |
| `channel_id` + `phone_e164` / `email` / `contact_id` | Tujuan baru |
| `contact_name` | Nama bila kontak baru dibuat |
| `text` | Maks. 4096 karakter |
| `media` | `{ url, kind?, filename? }`, maks. 25 MB, URL publik |
| `template` | `{ id | name, language?, params[] }` untuk `wa_cloud` |
| `interactive`, `location`, `reply_to_message_id` | Lihat OpenAPI |
| `category` | `transactional` (bawaan) atau `marketing` |
| `allow_during_handover` | Bawaan false |

```json
{ "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "contact_id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "text": "Halo Pak Budi, tagihan INV-2026-0042 sudah terbit." }
```

Respons `201`. Simpan `id`, `conversation_id`, dan `status`; pesan yang tersimpan belum tentu sudah terkirim.

```json
{ "data": { "id": "c3d2a7f4-51be-4c08-9e6d-7a1b0f3c5e82", "conversation_id": "5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "external_message_id": null, "direction": "out", "sender_type": "system", "sender_id": "0d4b8e12-7c3f-4a95-b6d8-2e9f1a5c7b30", "type": "text", "text": "Halo Pak Budi, tagihan INV-2026-0042 sudah terbit.", "attachments": [], "interactive": null, "location": null, "status": "pending", "awaiting_approval": false, "error": null, "reply_to_message_id": null, "created_at": "2026-12-23T03:32:10.000Z" }, "meta": { "request_id": "req-8f2k" } }
```

- `sender_id` = user yang bertindak. `sender_type` tetap `system`, jadi penugasan percakapan tidak berpindah.
- `awaiting_approval: true` berarti pesan ditahan sampai supervisor Omni CRM menyetujuinya. Bila ditolak, statusnya `failed` dengan `error_code: approval_rejected`.
- `409 conflict` dengan `details.code` berarti filter kata kasar meminta teksnya diperbaiki.

### `POST /messages/otp`

Mengirim kode verifikasi yang **diminta pelanggan sendiri**, mis. saat masuk ke portal. Ini satu-satunya pesan yang tetap terkirim setelah pelanggan membalas STOP. Jangan memakainya untuk pesanan, tagihan, pengingat, atau promosi.

| Field | Keterangan |
|---|---|
| `channel_id` | Wajib. Harus `wa_cloud` |
| `phone_e164` atau `contact_id` | Isi tepat satu |
| `code` | Wajib. 4–8 angka. Tidak disimpan di Omni CRM |
| `template` | Wajib. `{ id | name, language? }`, kategori AUTHENTICATION dan sudah disetujui Meta |
| `allow_during_handover` | Bawaan false |

```json
{ "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "phone_e164": "+6281234567890", "code": "482915", "template": { "name": "kode_verifikasi", "language": "id" } }
```

Respons `201` sama dengan `POST /messages`, dengan `text` berisi keterangan pengganti, bukan kodenya. Pesannya ikut rekonsiliasi dan webhook `message_status.*`.

- Kalimatnya berasal dari template. Permintaan tidak bisa menambahkan teks.
- Hak inbox, `Idempotency-Key`, kontak ganda, dan serah terima tetap diperiksa. Buat `Idempotency-Key` baru untuk tiap kode baru.
- Tiap nomor dibatasi 5 OTP per jam (bisa diatur 1–20). Selebihnya dijawab `429 rate_limited` dengan `Retry-After`.
- Channel atau template yang tidak sesuai dijawab `400 bad_request`.
- Setiap pemakaian tercatat di log audit sebagai `message.otp_sent`, termasuk apakah pelanggannya sudah berhenti.
- `POST /messages` tetap ditahan `hard_dnc`, walau memakai template AUTHENTICATION.
- Omni CRM tidak bisa membuktikan bahwa pelanggan memang meminta kodenya. ClickERP yang bertanggung jawab hanya memanggil endpoint ini setelah permintaan pelanggan.

## 5. Aman diulang

- Pakai kunci yang tetap per aksi bisnis, mis. `INV-2026-0042-kirim`. Kirim ulang yang disengaja memakai kunci baru, mis. `INV-2026-0042-kirim-2`.
- Kunci, isi, dan user yang sama mengembalikan pesan pertama dengan header `Idempotent-Replay: true`, juga berhari-hari kemudian. Status di respons ulang bisa sudah usang; status terbaru ada di `POST /messages/status`.
- Kunci sama dengan isi atau user berbeda: `409 idempotency_conflict`.
- Penolakan 4xx tidak memakai kunci, jadi boleh diperbaiki lalu diulang dengan kunci yang sama.
- **Batas waktu atau koneksi putus:** ulangi dengan kunci yang sama.
- **Respons 500:** cek `POST /messages/status` dengan `idempotency_keys`. Bila kunci ada di `not_found`, pesan belum tersimpan; kirim lagi dengan kunci baru.

## 6. Rekonsiliasi: `POST /messages/status`

Hanya memuat pesan yang dikirim dengan Client ID ini, tanpa isi chat. Pilih salah satu cara:

```json
{ "idempotency_keys": ["INV-2026-0042-kirim"], "message_ids": ["c3d2a7f4-51be-4c08-9e6d-7a1b0f3c5e82"] }
```

```json
{ "updated_since": "2026-12-23T00:00:00Z", "limit": 100 }
```

```json
{ "data": {
  "items": [{ "message_id": "c3d2a7f4-51be-4c08-9e6d-7a1b0f3c5e82", "idempotency_key": "INV-2026-0042-kirim", "inbox_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "conversation_id": "5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "conversation_url": "https://crm.contoh.co.id/inbox/5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "status": "read", "awaiting_approval": false, "error_code": null, "sent_at": "2026-12-23T03:32:10.000Z", "delivered_at": "2026-12-23T03:32:12.000Z", "read_at": "2026-12-23T03:35:40.000Z", "failed_at": null, "replied_at": null, "created_at": "2026-12-23T03:32:10.000Z", "updated_at": "2026-12-23T03:35:40.000Z" }],
  "not_found": { "message_ids": [], "idempotency_keys": [] },
  "next_cursor": null
}, "meta": { "request_id": "req-8f2k" } }
```

- Maksimal 100 ID dan 100 kunci per permintaan. `limit` maksimal 200.
- Selama `next_cursor` tidak null, kirim `{ "cursor": "…", "limit": 100 }`.
- Untuk tugas terjadwal, mulai `updated_since` 5 menit sebelum waktu mulai tugas sebelumnya. Data yang terbaca dua kali aman ditimpa.
- `not_found` juga berisi pesan yang tidak boleh dilihat user, bila bukti user disertakan.
- `status`: `pending`, `sent`, `delivered`, `read`, `failed`. Balasan ditandai lewat `replied_at`.
- Bila channel melewatkan laporan, waktu tahap yang terlewat disamakan dengan tahap berikutnya.
- `replied_at` = balasan pertama atas pesan itu: pesan yang dikutip, atau pesan API terakhir di percakapan (maks. 7 hari).
- `error_code`: `recipient_not_found`, `reply_window_closed`, `hard_dnc`, `approval_rejected`, `channel_<angka>` (kode dari Meta), atau `send_failed`.

## 7. Webhook

Daftarkan di **Pengaturan → Developer → Webhook**, atau `POST /webhooks` dengan bukti user admin. **Jangan pakai `*`** dan jangan berlangganan `message.*`: event itu membawa isi chat. Pakai tujuh event ini:

```json
{ "url": "https://erp.contoh.co.id/omni/webhook", "events": ["message_status.sent", "message_status.delivered", "message_status.read", "message_status.failed", "message_status.replied", "contact.opt_out_changed", "conversation.handover_changed"] }
```

Respons memuat `secret` (`whsec_…`), berbeda dari rahasia tanda tangan bukti user.

### Header dan tanda tangan

| Header | Isi |
|---|---|
| `X-OmniCRM-Signature` | `t=<detik Unix>,v1=<HMAC-SHA256 heksadesimal>` |
| `X-OmniCRM-Event` | Nama event |
| `X-OmniCRM-Delivery-Id` | ID pengiriman (berbeda tiap kirim ulang) |

Tanda tangan dihitung atas `"<t>." + isi mentah`. Periksa **sebelum** membaca JSON, dan jangan menyusun ulang JSON-nya.

```python
import hashlib, hmac, re, time

def verify_webhook(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    m = re.fullmatch(r"t=(\d+),v1=([0-9a-f]{64})", header or "")
    if not m or abs(time.time() - int(m[1])) > tolerance:
        return False
    want = hmac.new(secret.encode(), m[1].encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, m[2])
```

Balas `2xx` dalam 10 detik, lalu proses di latar. Selain itu, kiriman dicoba ulang bertahap; setelah 20 kegagalan berturut-turut webhook dimatikan. Buang duplikat berdasarkan `event_id`, yang tetap sama pada percobaan ulang. Urutan tidak dijamin, jadi jangan menurunkan status: bandingkan waktunya.

### Amplop

```json
{ "id": "evt_4f1c9e2ab0d14c7f8a6e", "event_id": "evt_4f1c9e2ab0d14c7f8a6e", "event": "message_status.replied", "timestamp": "2026-12-23T03:36:02.000Z", "workspace_id": "3c9d1a77-0b52-4d0f-9b1e-6a2f7c8d9e10", "data": { } }
```

### `message_status.sent` · `.delivered` · `.read` · `.failed` · `.replied`

`data` = item rekonsiliasi (bagian 6) ditambah tiga field:

```json
{ "message_id": "c3d2a7f4-51be-4c08-9e6d-7a1b0f3c5e82", "idempotency_key": "INV-2026-0042-kirim", "inbox_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "conversation_id": "5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "conversation_url": "https://crm.contoh.co.id/inbox/5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "status": "read", "awaiting_approval": false, "error_code": null, "sent_at": "2026-12-23T03:32:10.000Z", "delivered_at": "2026-12-23T03:32:12.000Z", "read_at": "2026-12-23T03:35:40.000Z", "failed_at": null, "replied_at": "2026-12-23T03:36:02.000Z", "created_at": "2026-12-23T03:32:10.000Z", "updated_at": "2026-12-23T03:36:02.000Z", "contact_id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "contact_external_id": "CUST-0091", "reply_summary": "Pelanggan membalas dengan teks." }
```

- Hanya untuk pesan yang dikirim lewat `POST /api/v1/messages`. Bila ada beberapa integrasi, semuanya menerima event; abaikan `idempotency_key` yang bukan milik Anda.
- `reply_summary` hanya terisi pada `.replied`. Isinya jenis balasan (teks, gambar, pilihan tombol, dan sejenisnya), bukan kutipan. Baca chat lewat `conversation_url`.
- Channel boleh melewatkan tahap. WhatsApp tidak mengirim `.read` bila pelanggan mematikan tanda baca.

### `contact.opt_out_changed`

```json
{ "contact_id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "contact_external_id": "CUST-0091", "phone_e164": "+6281234567890", "marketing_opt_out": true, "transactional_opt_out": true, "previous_level": "none", "level": "all" }
```

| `level` | `marketing_opt_out` | `transactional_opt_out` | Yang diblokir |
|---|---|---|---|
| `none` | false | false | Tidak ada. Promosi tetap butuh persetujuan |
| `marketing` | true | false | Promosi dan pesan massal |
| `all` | true | true | Semua pesan otomatis dan pesan ERP, kecuali OTP lewat `POST /messages/otp` |

Kata kunci pelanggan: `STOP`, `BERHENTI`, `UNSUBSCRIBE` → `all`. `STOP PROMO`, `BERHENTI PROMO` → `marketing`. `MULAI`, `START` → `none`. Omni CRM membalas sesuai level yang diterapkan dan menyebut cara memilih level lain. Bila nomor dipakai beberapa kontak, semuanya ikut berubah dan masing-masing menghasilkan event.

ClickERP tetap bisa membaca `marketing_opt_out` dan `transactional_opt_out` pada kontak, tetapi penegakannya selalu ada di Omni CRM. Mengirim `consent: "opted_in"` tidak membatalkan `transactional_opt_out`.

### `conversation.handover_changed`

```json
{ "handover_id": "a90b7d3e-6f21-4c58-8e4a-1b5d0c7f9e26", "conversation_id": "5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "conversation_url": "https://crm.contoh.co.id/inbox/5a7e1c90-2b4d-4f6a-8c31-9d0e7f2a4b65", "inbox_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10", "contact_id": "7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33", "reason_code": "user_requested_human", "assigned_user_id": "0d4b8e12-7c3f-4a95-b6d8-2e9f1a5c7b30", "assigned_team_id": null, "started_at": "2026-12-23T03:32:10.000Z", "ended_at": null, "active": true }
```

`active: false` berarti serah terima selesai.

## 8. Daftar periksa sisi ClickERP

- [ ] API key, rahasia tanda tangan, dan rahasia webhook disimpan di server, tidak di browser atau log.
- [ ] `sub` diambil dari sesi login, dan pemetaan user hanya bisa diubah admin.
- [ ] `403` ditampilkan ke user, bukan diulang dengan user admin.
- [ ] Kunci idempotensi tetap per aksi bisnis.
- [ ] Webhook memeriksa HMAC atas isi mentah, umur `t`, dan duplikat `event_id`.
- [ ] Rekonsiliasi terjadwal berjalan, karena webhook bisa terlewat.
- [ ] Uji pertama memakai channel **Simulator**, yang tidak mengirim ke siapa pun.

## 9. Batasan saat ini

- Belum diuji dengan nomor WhatsApp nyata maupun ClickERP nyata.
- Siapa pun yang memegang rahasia tanda tangan bersama API key bisa mewakili semua user. Ganti kunci segera bila bocor.
- Omni CRM tidak menyimpan transaksi atau persetujuan ERP.
