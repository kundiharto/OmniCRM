# ADR-0017: API publik, webhook, widget & link WhatsApp

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Fase 8 membuka CRM untuk aplikasi lain: kirim pesan, kelola kontak & percakapan, broadcast, OTP, grup, dan cek status nomor; serta widget/link WhatsApp untuk website dan toko online. API publik memperluas permukaan serangan dan dapat disalahgunakan untuk spam atau *scraping* nomor.

## Keputusan

### API publik (`/public/v1`)
- **API key per workspace**, disimpan sebagai hash (hanya prefix yang ditampilkan), dengan **scope** (`messages:send`, `contacts:read`, `contacts:write`, `conversations:read`, `broadcasts:write`, `groups:read`, `groups:write`, `numbers:check`, `otp:send`, `webhooks:manage`), masa berlaku opsional, dan IP allowlist opsional.
- **Rate limit** per key & per endpoint; header `Idempotency-Key` wajib untuk endpoint yang mengirim pesan.
- Semua pesan dari API melewati aturan yang sama dengan UI: consent & kategori (ADR-0015), kemampuan engine (ADR-0016), antrian & rate-limit nomor (ADR-0005).
- **OTP** hanya lewat channel **Cloud API** memakai template autentikasi; tidak disediakan untuk Baileys (volume OTP dari klien tidak resmi menyerupai spam dan berisiko blokir).
- **Cek status nomor** dibatasi ketat: batch kecil, kuota per jam per channel, hasil di-cache, tercatat di audit. Tidak disediakan endpoint pengecekan massal.
- Setiap request API dicatat (key, endpoint, status, latensi) — audit dapat dilihat admin.

### Webhook keluar
- Event: `message.received`, `message.status`, `conversation.updated`, `contact.updated`, `campaign.recipient.updated`, `group.moderation`, dll.
- Ditandatangani **HMAC-SHA256** dengan timestamp (anti-replay), retry eksponensial, log pengiriman, nonaktif otomatis setelah gagal berulang.
- URL webhook adalah URL yang diisi pengguna → **wajib lewat Egress Security Layer** (ADR-0010).

### Widget & link WhatsApp
- Generator link `wa.me` dengan teks awal & **kode sumber** (mis. `#ref:promo-desember`) yang dikenali saat pesan pertama masuk dan dicatat sebagai sumber prospek kontak.
- Tombol/widget JS statis yang dapat ditempel di website/toko; **tanpa cookie pelacak** secara default.

## Alternatif yang ditolak
- API key global tanpa scope: satu kebocoran membuka seluruh akses.
- OTP lewat Baileys: risiko blokir nomor.

## Konsekuensi
- Dokumentasi API (OpenAPI) dihasilkan dari skema Zod yang sama dengan validasi server.

## Terkait
ADR-0005, ADR-0010, ADR-0015, ADR-0016, ADR-0018
