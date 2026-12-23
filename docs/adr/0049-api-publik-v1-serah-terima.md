# ADR-0049 — API publik `/api/v1`, webhook v1, dan serah terima AI terstruktur

- Status: Accepted. Diterapkan (2026-12-23) · diuji di lingkungan pengembangan, belum dengan sistem luar nyata
- **Memperluas:** ADR-0017 (API publik), ADR-0024 (warm handover), ADR-0043 (alasan handover jujur)
- **Terkait:** ADR-0027, ADR-0030, ADR-0036, ADR-0041

## Konteks
`/public/v1` hanya mencakup sebagian data, formatnya tidak seragam, dan spesifikasinya ditulis tangan sehingga bisa menyimpang dari kode. Event webhook dikirim dari titik-titik tertentu di kode, jadi perubahan lewat jalur lain (otomasi, impor) terlewat. Serah terima AI hanya berupa catatan teks tanpa kode alasan, sehingga tidak bisa dibaca sistem lain.

## Keputusan

### API `/api/v1`
1. **Satu deklarasi per endpoint.** `route()` di `apps/api/src/api-v1/core.ts` memuat skema Zod, scope, contoh, dan handler. Validasi, penegakan akses, OpenAPI, Postman, dan halaman `/docs/api` berasal dari deklarasi itu. Respons juga disaring lewat skema, jadi field yang tidak didokumentasikan tidak bisa keluar.
2. **Izin = scope kunci ∩ izin peran pembuatnya.** Cakupan data dan penyamaran peran tetap berlaku. Kunci berhenti bila pembuatnya dinonaktifkan.
3. **Logika bisnis tidak ditulis ulang.** Endpoint memanggil service yang sama dengan UI, atau rute internal di dalam proses (`app.inject`) dengan identitas pembuat kunci. Header `x-internal-call` berisi nilai acak per proses, sehingga tidak bisa dipalsukan dari luar.
4. **Tanpa AI.** Tidak ada endpoint yang memanggil model, kecuali simulasi dan evaluasi AI yang memang diminta.
5. **Idempotensi 24 jam di Redis.** Hasil 5xx ikut disimpan, karena pesan atau pesanan mungkin sudah terjadi.
6. **`/public/v1` tidak diubah.** Kunci dan kuotanya dipakai bersama.

### Webhook v1
1. **Outbox lewat trigger database** (`webhook_events`). Perubahan dari semua jalur tulis tertangkap, dan tidak hilang bila API mati. Trigger hanya menulis bila ada webhook v1 aktif yang berlangganan.
2. **Isi dibangun saat pengiriman** dari serializer yang sama dengan API. Outbox hanya menyimpan ID dan penanda perubahan.
3. **Tanda tangan** `t=…,v1=HMAC-SHA256("<t>.<isi>")`. URL diperiksa saat disimpan dan saat dikirim, termasuk hasil DNS-nya.
4. **Webhook lama dan v1 dipisah** dengan kolom `webhooks.api_version`. Penerima lama tetap menerima format lama.

### Serah terima AI ke manusia
1. **Satu fungsi** `services/handover.ts` untuk Auto-Pilot, alur, Jam Kerja AI, tombol di chat, dan API.
2. **Kode alasan berasal dari aturan**, bukan tebakan model. Status dibaca dari pesanan dan pesan terakhir.
3. **Paling banyak satu panggilan AI** untuk kebutuhan dan sentimen. Bila gagal atau lebih dari 20 detik, kebutuhan diambil dari pesan pelanggan dan sentimen menjadi `tidak diketahui`.
4. **Riwayat disimpan di `assignment_log`** (`reason = 'ai_handover'`), bukan tabel baru. `released_at` kosong berarti AI tidak boleh membalas. Mengaktifkan Auto-Pilot lagi mengisi kolom itu.
5. **Pil dan kartu adalah catatan internal.** Keduanya tidak pernah masuk antrean channel.

### Channel Custom
Jenis channel `custom` menerima pesan lewat API dan mengirim balasan lewat webhook `message.sent`. Aplikasi luar mendapat inbox, otomasi, dan AI tanpa adapter baru.

## Konsekuensi
- Endpoint baru wajib lewat `route()`. Tes `api-v1-openapi.test.ts` gagal bila `docs/api` belum dibuat ulang.
- Event baru wajib masuk `WEBHOOK_V1_EVENTS`, trigger, dan pembangun isi di `webhooks-v1.ts`.
- Trigger menambah satu pemeriksaan berindeks pada tiap perubahan kontak, percakapan, deal, tiket, dan pesanan.
- Event `call.summary_ready` dan `ai.watcher_alert` tidak dibuat, karena modul ringkasan panggilan dan pemantau AI belum ada.
- Pengiriman minimal sekali: penerima harus mengabaikan `id` yang sudah diproses.
