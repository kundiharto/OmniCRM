# ADR-0003: Channel Adapter & format `NormalizedInbound`

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Pesan datang dari banyak platform (WhatsApp Baileys, WhatsApp Cloud API, Telegram, Instagram, Messenger, Email) dengan format berbeda. Staf tidak boleh dipusingkan oleh perbedaan teknis antarplatform.

## Keputusan
- Setiap channel menormalisasi pesan masuk ke satu format: `NormalizedInbound` (`packages/shared`), lalu mengirimnya ke antrian `channel-events`.
- Satu jalur *ingest* di API menangani semua channel: identitas → kontak → percakapan → pesan (anti-duplikat via unik `channel_id + external_id`) → assignment → realtime.
- Pesan keluar memakai `OutboundJob`; status kembali sebagai `ChannelEvent` `message.status`.
- Perbedaan kemampuan channel (template, jendela 24 jam, tipe media) dinyatakan sebagai *capabilities* channel, dibaca oleh UI — bukan percabangan `if (channel === ...)` di core.
- Channel `simulator` memakai jalur ingest yang sama, untuk pengujian tanpa akun eksternal.

## Alternatif yang ditolak
- Tabel/logika per channel di core: setiap channel baru akan mengubah core.

## Konsekuensi
- Menambah channel = adapter/gateway baru + registrasi; core tidak berubah.
- Semua channel otomatis mendapat fitur inbox (notes, canned, collision, round-robin, CRM).

## Terkait
ADR-0001, ADR-0006
