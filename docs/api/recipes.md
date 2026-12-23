# Resep integrasi

Semua contoh memakai dua variabel:

```bash
export OMNI_URL=https://crm.domainanda.com/api/v1
export OMNI_API_KEY=omni_live_...
```

## Kirim WhatsApp dari sistem Anda

Scope: `channels:read`, `messages:send`, `messages:read`.

1. Ambil ID channel dari `GET /channels`.
2. Kirim pesan. `Idempotency-Key` membuat percobaan ulang tidak mengirim dua kali:

```bash
curl -X POST $OMNI_URL/messages \
  -H "Authorization: Bearer $OMNI_API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: kirim-SO-10021" \
  -d '{"channel_id":"<id channel>","phone_e164":"+6281234567890","contact_name":"Budi Santoso","text":"Pesanan SO-10021 sudah kami kirim."}'
```

3. Pantau lewat webhook `message.status_updated` dan `message.failed`, atau `GET /messages/{id}`.

Pada WhatsApp Cloud API, pesan di luar jendela 24 jam butuh `template`. Pesan promosi wajib memakai `"category":"marketing"` dan hanya terkirim ke kontak yang sudah setuju.

## Form situs menjadi kontak

Scope: `contacts:write`. Panggil dari server situs, bukan dari browser, agar kunci tidak terlihat pengunjung.

```bash
curl -X POST $OMNI_URL/contacts/upsert \
  -H "Authorization: Bearer $OMNI_API_KEY" -H "Content-Type: application/json" \
  -d '{"phone_e164":"+6281234567890","name":"Budi Santoso","source":"form-web","consent":"opted_in"}'
```

Kontak dicocokkan menurut `external_id`, lalu nomor, lalu email. Isi `consent` dengan `opted_in` hanya bila pengunjung mencentang persetujuan promosi. Untuk `custom_fields`, lihat kunci yang tersedia di `GET /contact-fields`.

## ERP dua arah

Scope: `contacts:write`, `orders:read`, `orders:write`, `webhooks:manage`.

**ERP ke Omni CRM.** Simpan ID milik ERP di `external_id`, sehingga Anda tidak perlu menyimpan pemetaan sendiri:

1. `POST /contacts/upsert` dengan `external_id` = kode pelanggan. Ambil `data.contact.id` dari responsnya.
2. `POST /orders` dengan `contact_id` itu, `external_id` = nomor SO, dan `Idempotency-Key` = nomor SO.
3. Setelah lunas di ERP: `POST /orders/{id}/confirm-payment`. Endpoint ini mencatat status saja, tidak memindahkan uang.

```bash
curl -X POST $OMNI_URL/orders \
  -H "Authorization: Bearer $OMNI_API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: SO-10021" \
  -d '{"contact_id":"<id kontak>","external_id":"SO-10021","status":"confirmed","shipping":18000,"items":[{"name":"Kopi Arabika 1 kg","price":150000,"quantity":2}]}'
```

**Omni CRM ke ERP.** Pasang webhook `contact.created`, `contact.updated`, `order.created`, `order.paid`, dan `order.cancelled`.

**Mencegah putaran tanpa akhir.** Perubahan yang ditulis ERP juga memicu webhook. Bila `external_id` sudah ada dan isinya sama dengan data ERP, abaikan event itu.

**Mengejar yang terlewat.** Sekali sehari, ambil `GET /orders?updated_since=<waktu terakhir>` dan cocokkan.

## n8n

1. **Memanggil API:** pakai node *HTTP Request* dengan autentikasi *Header Auth*. Isi nama `Authorization` dan nilai `Bearer omni_live_...`. Anda juga bisa mengimpor contoh cURL di atas.
2. **Menerima event:** buat node *Webhook* (metode POST, nyalakan opsi isi mentah), salin *Production URL*, lalu daftarkan di **Pengaturan → Developer → Webhook**.
3. Periksa tanda tangan di node *Code* sebelum memproses. Contoh kodenya ada di [webhooks.md](webhooks.md#memeriksa-tanda-tangan).
4. Pakai node *Switch* pada `event` untuk memisahkan alur.

Bila n8n berjalan di jaringan internal, URL-nya ditolak secara bawaan. Buka n8n lewat HTTPS publik, atau setel `WEBHOOK_EGRESS_MODE` di server Omni CRM dengan memahami risikonya.

## Channel Custom: sambungkan aplikasi chat Anda

Scope: `channels:read`, `channels:manage`, `webhooks:manage`.

Cocok untuk chat di aplikasi ponsel, marketplace, atau kanal lain yang belum didukung. Inbox, otomasi, dan AI bekerja seperti di channel biasa.

1. **Pengaturan → Channel → Tambah channel → Channel Custom (API)**, lalu catat ID-nya.
2. Teruskan pesan pelanggan:

```bash
curl -X POST $OMNI_URL/channels/custom/<id channel>/inbound \
  -H "Authorization: Bearer $OMNI_API_KEY" -H "Content-Type: application/json" \
  -d '{"external_id":"MSG-2026-0001","from":{"identifier":"user-8812","name":"Budi Santoso"},"text":"Kopi 1 kg masih ada?"}'
```

3. Simpan `data.conversation_id` bersama ID pengguna Anda.
4. Terima balasan staf dan AI lewat webhook `message.sent`. Saring `data.message.channel_id` = ID channel ini, lalu tampilkan `data.message.text` ke pengguna pemilik `conversation_id` tersebut.

`external_id` yang sama tidak diproses dua kali, jadi aman diulang. `accepted: false` berarti pesan ditahan filter spam.

## Serahkan ke staf dari sistem Anda

Scope: `conversations:write`, dan `ai:read` untuk riwayatnya.

```bash
curl -X POST $OMNI_URL/conversations/<id percakapan>/handover \
  -H "Authorization: Bearer $OMNI_API_KEY" -H "Content-Type: application/json" \
  -d '{"reason_code":"complaint_detected","reason_label":"Barang diterima rusak"}'
```

AI berhenti membalas, staf menerima kartu ringkasan, dan event `conversation.handover_to_human` terkirim. Pelanggan tidak menerima pesan apa pun. Untuk mengembalikan ke AI, panggil `POST /conversations/{id}/ai-mode` dengan `{"ai_mode":"auto"}`. Riwayatnya ada di `GET /ai/handovers`.
