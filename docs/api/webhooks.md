# Webhook

Omni CRM mengirim `POST` JSON ke URL Anda saat sesuatu terjadi, sehingga aplikasi Anda tidak perlu bertanya berulang kali.

## Memasang

Buka **Pengaturan → Developer → Webhook → Tambah webhook**, atau lewat API (scope `webhooks:manage`):

```bash
curl -X POST https://crm.domainanda.com/api/v1/webhooks \
  -H "Authorization: Bearer $OMNI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://erp.contoh.co.id/webhook/omni","events":["message.received","order.paid"]}'
```

Respons memuat `secret` untuk memeriksa tanda tangan. Isi `events` dengan `["*"]` untuk menerima semua event. Tombol **Kirim ping** mengirim event `ping` untuk menguji koneksi.

URL harus HTTPS dan mengarah ke alamat publik. Alamat internal ditolak. Untuk pengembangan lokal, setel `WEBHOOK_EGRESS_MODE=open` di server Omni CRM Anda.

## Event

<!-- otomatis:event -->
| Event | Dikirim saat |
|---|---|
| `message.received` | Pesan masuk dari pelanggan |
| `message.sent` | Pesan keluar diterima channel |
| `message.status_updated` | Status kirim berubah (terkirim, sampai, dibaca) |
| `message.failed` | Pesan keluar gagal dikirim |
| `message_status.sent` | Pesan dari API diterima channel (tanpa isi chat) |
| `message_status.delivered` | Pesan dari API sampai di perangkat pelanggan (tanpa isi chat) |
| `message_status.read` | Pesan dari API dibaca pelanggan (tanpa isi chat) |
| `message_status.failed` | Pesan dari API gagal dikirim (tanpa isi chat) |
| `message_status.replied` | Pelanggan pertama kali membalas pesan dari API (tanpa isi chat) |
| `conversation.created` | Percakapan baru dibuat |
| `conversation.assigned` | Penanggung jawab percakapan berubah |
| `conversation.handover_to_human` | AI menyerahkan percakapan ke staf |
| `conversation.handover_changed` | Serah terima ke staf dimulai atau selesai (tanpa isi chat) |
| `conversation.resolved` | Percakapan diselesaikan |
| `contact.created` | Kontak baru dibuat |
| `contact.updated` | Data kontak berubah |
| `contact.opt_out_changed` | Tingkat berhenti pelanggan berubah: promosi saja, semua pesan otomatis, atau aktif lagi |
| `contact.merged` | Dua kontak digabung |
| `deal.created` | Deal baru dibuat |
| `deal.stage_changed` | Deal pindah tahap |
| `deal.won` | Deal dimenangkan |
| `deal.lost` | Deal kalah |
| `ticket.created` | Tiket baru dibuat |
| `ticket.updated` | Tiket diubah |
| `ticket.resolved` | Tiket diselesaikan |
| `order.created` | Pesanan baru dibuat |
| `order.paid` | Pesanan dibayar |
| `order.cancelled` | Pesanan dibatalkan |
| `broadcast.completed` | Broadcast selesai dikirim |
| `ai.out_of_kb` | Pertanyaan di luar pengetahuan AI |
<!-- /otomatis:event -->

Status `delivered` dan `read` dikirim sebagai `message.status_updated`. `message.sent` dikirim sekali, saat channel menerima pesan.

Event `message_status.*`, `contact.opt_out_changed`, dan `conversation.handover_changed` dibuat untuk sistem luar yang tidak boleh menyimpan chat: isinya hanya ID, waktu, status, dan penanda. `message_status.*` hanya untuk pesan yang dikirim lewat `POST /api/v1/messages`.

## Format kiriman

```json
{
  "id": "evt_4f1c9e2ab0d14c7f8a6e",
  "event_id": "evt_4f1c9e2ab0d14c7f8a6e",
  "event": "order.paid",
  "timestamp": "2026-12-23T03:32:10.000Z",
  "workspace_id": "3c9d1a77-0b52-4d0f-9b1e-6a2f7c8d9e10",
  "data": { "order": { "id": "…", "number": "ORD-2026-0042", "status": "paid" } }
}
```

| Header | Isi |
|---|---|
| `X-OmniCRM-Event` | Nama event |
| `X-OmniCRM-Delivery-Id` | ID pengiriman, untuk dicocokkan dengan riwayat |
| `X-OmniCRM-Signature` | `t=<detik Unix>,v1=<HMAC-SHA256 heksadesimal>` |

Bentuk lengkap `data` tiap event ada di bagian `webhooks` pada [openapi.yaml](openapi.yaml).

### Contoh: `conversation.handover_to_human`

Dikirim saat AI, alur otomatis, atau staf menyerahkan percakapan ke manusia. `reason_code` ditentukan aturan, sedangkan `last_status_summary` dibaca dari database. `sentiment` bernilai `tidak_diketahui` bila AI tidak sempat menilainya.

<!-- otomatis:handover -->
```json
{
  "id": "evt_4f1c9e2ab0d14c7f8a6e",
  "event_id": "evt_4f1c9e2ab0d14c7f8a6e",
  "event": "conversation.handover_to_human",
  "timestamp": "2026-12-23T03:32:10.000Z",
  "workspace_id": "3c9d1a77-0b52-4d0f-9b1e-6a2f7c8d9e10",
  "data": {
    "handover": {
      "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "conversation_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "contact_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "reason_code": "out_of_kb",
      "reason_label": "Pertanyaan harga/stok tanpa data pendukung di katalog/pengetahuan",
      "from_actor_type": "ai",
      "to_agent_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "to_agent_name": "Rina Wulandari",
      "to_team_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "to_team_name": "Tim Penjualan",
      "need_summary": "Menanyakan ongkir 3 kg ke Coblong, Bandung",
      "last_status_summary": "Balasan terakhir: Baik Kak, kami cek dulu ya",
      "sentiment": "netral",
      "metadata": {
        "berat": "3 kg",
        "lokasi": "Bandung"
      },
      "active": true,
      "released_at": "2026-12-23T03:32:10.000Z",
      "created_at": "2026-12-23T03:32:10.000Z"
    },
    "conversation": {
      "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "channel_id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
      "channel_type": "wa_baileys",
      "status": "open",
      "priority": "normal",
      "ai_mode": "auto",
      "handled_by": "ai",
      "assignee": {
        "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
        "name": "Rina Wulandari"
      },
      "contact": {
        "id": "0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10",
        "name": "Budi Santoso",
        "phone_e164": "+6281234567890",
        "external_id": "CUST-0091"
      },
      "labels": [
        "Reseller"
      ],
      "unread_count": 2,
      "last_message_preview": "Ongkir ke Bandung berapa, Kak?",
      "last_message_at": "2026-12-23T03:32:10.000Z",
      "last_customer_message_at": "2026-12-23T03:32:10.000Z",
      "intent": "produk",
      "sentiment": "netral",
      "is_group": false,
      "deep_link": "https://crm.contoh.co.id/inbox/…",
      "created_at": "2026-12-23T03:32:10.000Z",
      "resolved_at": "2026-12-23T03:32:10.000Z"
    }
  }
}
```
<!-- /otomatis:handover -->

## Memeriksa tanda tangan

Tanda tangan dihitung dari `"<t>.<isi mentah>"` dengan `secret` webhook. Tiga hal yang wajib:

1. Pakai isi **mentah**, sebelum diurai menjadi JSON.
2. Bandingkan dengan fungsi waktu-tetap.
3. Tolak bila `t` lebih tua dari 5 menit, agar kiriman lama tidak bisa diputar ulang orang lain.

**Node.js / TypeScript**

```ts
import { createHmac, timingSafeEqual } from 'node:crypto';

export function sah(isiMentah: string, header: string, secret: string, toleransiDetik = 300) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((x) => x.split('=', 2)));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > toleransiDetik) return false;
  const harap = Buffer.from(createHmac('sha256', secret).update(`${t}.${isiMentah}`).digest('hex'));
  const terima = Buffer.from(v1);
  return harap.length === terima.length && timingSafeEqual(harap, terima);
}
```

Dengan Express, ambil isi mentah lewat `express.raw({ type: 'application/json' })`.

**Python**

```python
import hashlib, hmac, time

def sah(isi_mentah: bytes, header: str, secret: str, toleransi_detik: int = 300) -> bool:
    bagian = dict(x.split("=", 1) for x in header.split(",") if "=" in x)
    t, v1 = bagian.get("t", ""), bagian.get("v1", "")
    if not t.isdigit() or abs(time.time() - int(t)) > toleransi_detik:
        return False
    harap = hmac.new(secret.encode(), t.encode() + b"." + isi_mentah, hashlib.sha256).hexdigest()
    return hmac.compare_digest(harap, v1)
```

## Menjawab kiriman

- Balas `2xx` dalam 10 detik. Kerjakan proses yang lama setelah membalas.
- Simpan `id` event dan abaikan yang sudah pernah diproses. Kiriman yang sama bisa datang lebih dari sekali.
- Urutan kedatangan tidak dijamin. Pakai `timestamp`, atau ambil data terbaru lewat API.

## Bila gagal

- Selain `2xx` atau tanpa jawaban, kiriman dicoba sampai 5 kali dengan jeda sekitar 10, 20, 40, dan 80 detik.
- Setelah itu statusnya **Gagal** dan disimpan di **Pengaturan → Developer → Riwayat pengiriman**. Setelah 20 kiriman gagal berturut-turut, webhook dimatikan otomatis.
- **Kirim ulang** dari riwayat, atau `POST /api/v1/webhooks/deliveries/{id}/replay`. Kiriman ulang memakai `id` event yang sama.
- `ping` hanya dikirim sekali.

Jumlah percobaan dan batas waktu diatur lewat `WEBHOOK_MAX_ATTEMPTS` dan `WEBHOOK_TIMEOUT_MS`.

## Webhook format lama

Webhook yang dibuat lewat `/public/v1` tetap menerima format lama (`X-Omni-Signature`). Untuk pindah, buat webhook baru di layar Developer, sesuaikan penerima, lalu hapus yang lama.
