# Kontrak panel ERP: Omni CRM → ClickERP

Dokumen ini cukup untuk membangun sisi ClickERP tanpa membaca kode Omni CRM. Arah sebaliknya (ClickERP mengirim WhatsApp) ada di [clickerp_integration_contract.md](clickerp_integration_contract.md). Alasan desain: [ADR-0051](adr/0051-panel-erp-stateless.md).

**Status (2026-12-23):** sisi Omni CRM sudah ada dan diuji dengan [server tiruan](../apps/api/test/helpers/clickerp-mock.ts). Sisi ClickERP **belum ada**; daftar pekerjaannya di [bagian 7](#7-yang-perlu-dibuat-di-clickerp).

## 1. Persiapan

1. Di Omni CRM, admin penuh membuka **Pengaturan → ClickERP**, mengisi alamat server, lalu menyimpan.
2. Simpan dua nilai di environment server ClickERP. Rahasia hanya ditampilkan sekali.

| Nama | Isi |
|---|---|
| `OMNICRM_PANEL_CLIENT_ID` | UUID, klaim `iss` |
| `OMNICRM_PANEL_SECRET` | `omni_panel_…`, dipakai apa adanya (UTF-8) sebagai kunci HMAC |

Rahasia ini **berbeda** dari `OMNICRM_ASSERTION_SECRET` milik arah sebaliknya. Mengganti alamat server di Omni CRM membuat rahasia baru.

3. Admin mapping memasangkan akun Omni CRM dengan pengguna ClickERP (K14).

Omni CRM hanya memanggil HTTPS publik. Alamat internal harus didaftarkan di environment Omni CRM `ERP_PANEL_PRIVATE_HOSTS` (nama host atau `host:port`, dipisah koma). Pengalihan (3xx) tidak diikuti.

## 2. Permintaan

Alamat dasar: `<alamat server>/clickerp_connect/v1`. Semua `POST` dengan isi JSON, sehingga nomor telepon tidak masuk URL atau log akses.

| Header | Isi |
|---|---|
| `X-Omni-User-Assertion` | Bukti user, JWT HS256 |
| `Idempotency-Key` | Hanya `POST /drafts` |

Tidak ada API key. Bukti user adalah satu-satunya identitas.

| Klaim | Isi |
|---|---|
| `iss` | `OMNICRM_PANEL_CLIENT_ID` |
| `aud` | `clickerp-omni-panel` |
| `sub` | ID user Omni CRM yang sedang login, dicocokkan dengan `clickerp.wa.user.mapping.omni_user_id` |
| `iat`, `exp` | Detik Unix. `exp − iat` = 60 |
| `jti` | UUID, sekali pakai |
| `req` | SHA-256 heksadesimal dari `POST <jalur>\n<isi mentah>`, mis. `POST /clickerp_connect/v1/documents\n{"partner_id":101,"limit":20}` |

**ClickERP wajib memeriksa berurutan**, dan menjawab `401 invalid_user_assertion` bila salah satu gagal:

1. `alg` tepat `HS256`.
2. Tanda tangan, dengan perbandingan waktu tetap, sebelum klaim dipakai.
3. `iss` dan `aud`.
4. `exp − iat` maksimal 60 detik, dan belum kedaluwarsa. Toleransi selisih jam 30 detik.
5. `req` cocok dengan jalur dan isi mentah yang diterima.
6. `jti` belum pernah dipakai. Simpan minimal 2 menit di tempat yang dipakai bersama semua worker.

```python
import base64, hashlib, hmac, json, time

def verify(token: str, path: str, raw: bytes, client_id: str, secret: str) -> dict | None:
    dec = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    try:
        head, body, sig = token.split(".")
        if json.loads(dec(head)).get("alg") != "HS256":
            return None
        want = hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(want, dec(sig)):
            return None
        c, now = json.loads(dec(body)), time.time()
        ok = (c["iss"] == client_id and c["aud"] == "clickerp-omni-panel"
              and 0 < c["exp"] - c["iat"] <= 60 and c["iat"] <= now + 30 and c["exp"] >= now - 30
              and hmac.compare_digest(c["req"], hashlib.sha256(f"POST {path}\n".encode() + raw).hexdigest()))
        return c if ok else None  # lalu tolak bila c["jti"] pernah dipakai
    except (ValueError, KeyError, TypeError):
        return None
```

Setelah sah, cari pemetaan untuk `sub`. Akses panel punya saklar sendiri, **terpisah** dari "Boleh Mengirim" (`is_active`): staf yang tidak boleh mengirim pesan tetap bisa membuka panel. Jawab `user_unmapped` bila pemetaan tidak ada, dan `user_inactive` bila akses panelnya dimatikan atau pengguna ClickERP-nya nonaktif. Lalu jalankan semuanya **sebagai pengguna itu** (`with_user`), tanpa `sudo()` untuk membaca dokumen.

## 3. Jawaban

Berhasil: `{ "data": { … } }`. Gagal: `{ "error": { "code": "…", "message": "…" } }`. Omni CRM hanya membaca `code`; `message` dibuang. Batas ukuran 256 KB dan batas waktu 5 detik.

| HTTP | `error.code` | Yang dilihat staf |
|---|---|---|
| 401 | `invalid_user_assertion` | Sambungan perlu diperiksa admin |
| 403 | `user_unmapped`, `user_inactive` | Akun belum dipetakan; hubungi admin mapping |
| 403 | `forbidden` | Tidak ada data yang boleh dilihat |
| 404 | `contact_not_found` | Kontak belum ada di ClickERP |
| 409 | `idempotency_conflict` | Formulir perlu dibuka ulang |
| 409 | `idempotency_in_progress` | Hasil belum pasti; coba lagi |
| 429, 5xx | bebas | ClickERP tidak menjawab; chat tetap jalan |

Kode lain atau jawaban yang tidak sesuai bentuk di bawah dianggap salah pasang.

## 4. Peran (K13)

ClickERP yang menentukan peran. Omni CRM hanya membaca dua daftar ini:

| Pengguna | `views` | `actions` |
|---|---|---|
| CS murni | `["summary"]` | `[]` |
| CS merangkap Sales | `["summary", "sales"]` | `["inquiry", "quotation"]`, sesuai hak buatnya |
| Sales tanpa peran CS | `["sales"]` | sama |
| Tanpa hak | `[]` | `[]` |

`actions` diabaikan bila `views` tidak memuat `sales`. Nilai yang tidak dikenal diabaikan.

## 5. Endpoint

### `POST /session`
Dipakai tombol **Uji koneksi**. Isi: `{}`.

```json
{ "data": { "user": { "name": "Rina Wulandari" }, "views": ["summary"], "actions": [] } }
```

### `POST /contacts/resolve`

```json
{ "phones": ["+6281234567890"], "email": "budi@contoh.co.id" }
```

`phones` 0–5 nomor E.164; `email` boleh null. Kontak cocok bila salah satunya sama.

```json
{ "data": { "match_count": 2, "candidates": [
  { "id": 201, "name": "Sari Dewi", "company": "CV Sinar" },
  { "id": 202, "name": "Toko Sinar", "company": null }
] } }
```

`match_count` = jumlah sebenarnya; `candidates` (maks. 20) hanya yang boleh dilihat pengguna itu. Bila `match_count` lebih dari 1, Omni CRM meminta staf memilih dan **tidak** memanggil `/documents` sebelum dipilih.

### `POST /documents`

```json
{ "partner_id": 201, "limit": 20 }
```

```json
{ "data": {
  "partner_id": 201, "views": ["summary", "sales"], "actions": ["inquiry", "quotation"],
  "summary": [{ "number": "INV/2026/0042", "type": "invoice", "total": 12500000, "residual": 4000000, "currency": "IDR", "due_date": "2026-12-10", "status": "partial" }],
  "quotations": [{ "number": "S00041", "date": "2026-12-20", "total": 5000000, "currency": "IDR", "valid_until": "2027-01-15", "status": "sent", "path": "/odoo/sales/41" }],
  "inquiries": [{ "number": "INQ/2026/0007", "date": "2026-12-21", "status": "analyzing", "path": "/odoo/inquiry/7" }],
  "has_more": false
} }
```

| Field | Aturan |
|---|---|
| `partner_id` | Harus sama dengan yang diminta |
| `summary` | Kirim hanya bila `views` memuat `summary`. `type`: `quotation`, `order`, `invoice`. `status`: `quotation`, `order`, `unpaid`, `partial`, `paid`, `cancelled`. CS murni melihat semua jenis. Bila `views` memuat `sales`, Omni CRM hanya menampilkan `invoice` dari sini; penawaran diambil dari `quotations` |
| `quotations` | Hanya dokumen yang lolos Record Rules pengguna itu. `status`: `draft`, `sent`, `confirmed`, `cancelled` |
| `inquiries` | Sama. `status`: `new`, `analyzing`, `matched`, `sourcing`, `quoted`, `won`, `lost`, `unfulfillable`, `cancelled` |
| `path` | Jalur di server ClickERP, diawali satu `/`. Bentuk lain tidak dijadikan tautan |
| Tanggal | `YYYY-MM-DD` atau null |
| Nilai uang | Angka JSON; `currency` kode ISO 4217 |

Jangan mengirim margin, biaya, harga beli, baris barang, atau catatan internal. Omni CRM membuang semua field yang tidak tertulis di sini, tetapi itu pengaman kedua.

### `POST /drafts`

```json
{ "kind": "quotation", "partner_id": 201, "note": "Kaos polos 50 pcs", "conversation_url": "https://crm.contoh.co.id/inbox/5a7e1c90-…" }
```

`kind`: `quotation` atau `inquiry`. `note` (maks. 1.000 karakter) dan `conversation_url` boleh null.

```json
{ "data": { "kind": "quotation", "number": "S00042", "path": "/odoo/sales/42" } }
```

- Periksa ulang hak pengguna; daftar `actions` sebelumnya bukan izin.
- Dokumen selalu berstatus draf dan milik pengguna itu. Persetujuan dan konfirmasi tetap di ClickERP.
- `Idempotency-Key` (`omni-<uuid>`) wajib. Simpan dengan kendala unik (pengguna, kunci) dalam transaksi yang sama dengan drafnya, minimal 24 jam.
- Kunci, pengguna, dan isi yang sama mengembalikan draf pertama. Isi berbeda: `409 idempotency_conflict`.

## 6. Yang dijamin Omni CRM

- `sub` selalu dari sesi login. Browser tidak bisa menyebut user lain, dan tidak pernah menerima rahasia atau bukti user.
- Inbox, cakupan data, dan izin kontak user diperiksa sebelum ClickERP dipanggil.
- Kontak yang diminta harus salah satu kandidat untuk percakapan itu.
- Isi jawaban tidak masuk database atau log. Cache hanya di memori, maksimal 15 detik, terpisah per workspace dan user. Artinya, pencabutan hak di ClickERP terlihat paling lambat 15 detik kemudian, kecuali staf menekan Muat ulang.
- Audit pembuatan draf hanya mencatat pelaku, percakapan, dan jenisnya.

## 7. Yang perlu dibuat di ClickERP

Diperiksa pada `feat/omni-wa-hub-rbac-h1` (belum di-commit saat itu):

| Kebutuhan | Keadaan |
|---|---|
| Pemetaan user (`clickerp.wa.user.mapping`) | Ada, tetapi `is_active` ("Boleh Mengirim") hanya untuk pengiriman. Tambahkan saklar terpisah untuk akses panel, mis. `panel_enabled` ("Boleh Membuka Panel"), dan jangan menyaring panel dengan `is_active` |
| Ringkasan (`clickerp.document.summary.summary_for`) | Ada, tanpa endpoint. Kuncinya berbahasa Indonesia dan statusnya teks, jadi perlu dipetakan ke bentuk di atas. Isinya memuat penawaran dan pesanan semua Sales; itu memang dikehendaki untuk CS murni |
| Modul `clickerp_connect` dengan empat endpoint di atas | Belum ada |
| Pemeriksa bukti user dan penyimpanan `jti` | Belum ada |
| Pencarian kontak dari nomor dan email dengan jumlah kecocokan | Belum ada untuk panel |
| Daftar penawaran dan inquiry sebagai pengguna itu | Belum ada endpoint |
| Pembuatan draf `sale.order` dan `pi.inquiry` dengan idempotensi | Belum ada |
