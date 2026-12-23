# Fase 8 — Integrasi, Grup & Anti-Spam

> API publik terbaru adalah `/api/v1` (ADR-0049). Lihat [panduan API](../api/README.md). `/public/v1` di halaman ini tetap berjalan.

- **Status:** Selesai diimplementasikan (2026-12-07).
- **ADR:** 0010 (egress), 0015 (consent), 0016 (kemampuan engine), 0017 (API publik, webhook, widget), 0018 (grup & anti-spam)

## API publik `/public/v1`
- **Autentikasi:** `Authorization: Bearer omni_live_…` (atau `X-Api-Key`). Key disimpan sebagai SHA-256, hanya prefix yang terlihat; ditampilkan sekali saat dibuat (Pengaturan → Integrasi & API, khusus admin).
- **Scope:** `messages:send`, `contacts:read`, `contacts:write`, `conversations:read`, `broadcasts:write`, `groups:read`, `groups:write`, `numbers:check`, `otp:send`, `webhooks:manage`. Opsional: IP allowlist (alamat/CIDR), masa berlaku, batas request/menit (default 120). Key otomatis tidak berlaku bila pembuatnya dinonaktifkan.
- **Idempotency-Key** wajib di endpoint pengirim (`/messages`, `/broadcasts`, `/otp`, `/groups/messages`): respons disimpan 24 jam, kiriman ulang mengembalikan hasil yang sama (`Idempotency-Replay: true`); request paralel dengan key sama → 409.
- **Audit:** setiap request dicatat (`api_request_log`: key, metode, path, status, latensi, IP) dan terlihat di halaman Integrasi.
- **Dokumentasi:** `GET /public/v1/openapi.json` (OpenAPI 3.1 dari skema Zod yang sama dengan validasi).

| Endpoint | Catatan |
|---|---|
| `POST /messages` | Ke nomor/email baru, `contactId`, atau `conversationId`. `category: marketing` hanya ke kontak opt-in (ditolak **sebelum** kontak dibuat). Cloud API di luar 24 jam → wajib `template`. |
| `GET/POST/PATCH /contacts` | Upsert berdasarkan nomor/email, mengisi field kosong; consent hanya berubah bila dikirim eksplisit. |
| `GET /conversations`, `/conversations/:id/messages` | Catatan internal tidak pernah dikembalikan. |
| `POST /broadcasts`, `GET /broadcasts/:id` | Memakai mesin kampanye Fase 7 (jeda, batas harian, jam tenang, consent). |
| `POST /otp` | **Hanya Cloud API** + template kategori AUTHENTICATION; maks 5/jam/nomor; kode tidak disimpan di CRM. |
| `POST /numbers/check` | Hanya Baileys, maks 10 nomor/request, kuota 60 pengecekan/jam/channel, hasil di-cache 24 jam. |
| `GET /groups`, `POST /groups/messages` | Baileys. |
| `GET/POST/DELETE /webhooks` | Secret ditampilkan sekali. |

## Webhook keluar
Event: `message.received`, `message.status`, `contact.updated`, `campaign.recipient.updated`, `group.moderation` (atau `*`). Body `{id, event, createdAt, data}`; header `X-Omni-Event`, `X-Omni-Delivery`, `X-Omni-Timestamp`, `X-Omni-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`. Penerima sebaiknya menolak timestamp > 5 menit (anti-replay).
- Retry eksponensial 6× (mulai 10 dtk); 20 kegagalan beruntun → webhook dinonaktifkan dengan alasan.
- Dikirim lewat **Egress Security Layer**: default `public_only` + HTTPS (tanpa redirect, DNS pinning, batas ukuran/waktu). Dev lokal: `WEBHOOK_EGRESS_MODE=open`.
- Riwayat pengiriman & tombol "Uji" per webhook.

## Link & widget WhatsApp
Pengaturan → Link & Widget WA: link `wa.me` dengan teks awal + `#ref:<kode>`; skrip widget `<script src="…/widget/<id>.js">` (tombol mengambang, tanpa cookie). Pesan pertama yang memuat `#ref:<kode>` mengisi **sumber prospek** kontak (`ref:<kode>`) dan menambah hitungan prospek link.

## Grup WhatsApp
- **Grup di Inbox** (opsional per channel, default mati): grup menjadi percakapan dengan nama pengirim di setiap pesan; **AI, auto-reply, alur, sequence, dan auto-assign tidak pernah berjalan di grup**. Kontak grup ditandai `is_group` dan dikecualikan dari daftar kontak, kampanye, dan API kontak.
- Gateway hanya meneruskan pesan grup bila grup di Inbox aktif **atau** grup itu punya aturan anti-spam (`wa:modgroups:<channel>` di Redis). Media grup yang hanya dimoderasi tidak diunduh.

## Anti-Spam Grup (Otomasi → Anti-Spam Grup)
- Aturan per grup: tautan (allowlist domain), pesan berulang, banjir pesan per menit, terusan berkali-kali, kata terlarang, anggota baru (< N jam) mengirim tautan/media/terusan.
- **Mode Pantau** (default): catat + notifikasi admin + webhook. **Mode Tindak**: hapus pesan, peringatan (mention), keluarkan setelah 3 pelanggaran/24 jam — hanya bila nomor kita admin (dicek dari metadata grup sebelum tiap tindakan). Admin grup & whitelist dikecualikan.
- Batas 10 tindakan/menit/nomor (melindungi nomor dari pola abnormal). Semua tindakan tercatat di `group_moderation_actions`; anggota yang dikeluarkan dapat **diundang ulang** dari layar tinjauan.

## Uji
API: key & scope, 401/403/429, idempotensi (replay), consent marketing, OTP & cek nomor ditolak di channel yang salah, OpenAPI (16 path), webhook diterima dengan tanda tangan. Link: kode duplikat ditolak, widget JS, `#ref:` → sumber kontak & hitungan prospek. Grup: pesan grup masuk Inbox (nama pengirim, AI mati, tanpa auto-assign), pelanggaran tautan tercatat di mode pantau, pesan grup moderasi-saja tidak masuk Inbox; semua detektor anti-spam diuji dengan data palsu (tanpa menyentuh grup nyata).
