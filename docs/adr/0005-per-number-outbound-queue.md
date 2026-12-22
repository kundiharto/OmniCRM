# ADR-0005: Satu antrian kirim per nomor WhatsApp

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Nomor WhatsApp via Baileys berisiko diblokir bila mengirim terlalu cepat atau tidak natural. Urutan pesan ke pelanggan juga harus terjaga.

## Keputusan
- Setiap channel WA memiliki antrian BullMQ sendiri: `wa-out-<channelId>`, dikonsumsi gateway dengan `concurrency: 1` dan `limiter` (default 20 pesan/menit, dapat diatur admin per channel).
- Sebelum kirim: simulasi "sedang mengetik" yang durasinya sebanding panjang teks (dapat dimatikan per channel).
- Job ber-`jobId` = id pesan (idempoten), retry eksponensial 5×; kegagalan final → status `failed` dengan alasan.

## Alternatif yang ditolak
- Satu antrian global: rate-limit tidak bisa per nomor; satu nomor lambat menahan yang lain.

## Konsekuensi
- Risiko blokir berkurang, **tetapi tidak hilang** — Baileys adalah klien tidak resmi. Nomor bisnis utama disarankan memakai WhatsApp Cloud API resmi (Fase 2).

## Terkait
ADR-0001, ADR-0003
