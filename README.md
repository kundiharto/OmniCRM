<div align="center">

# Omni CRM

**Semua chat pelanggan di satu tempat. AI dan otomasi yang mengerjakan sisanya.**

CRM omnichannel sumber terbuka untuk bisnis Indonesia: inbox tim, agen AI spesialis, macro, otomasi tanpa kode, penjualan langsung dari chat, serta API dan webhook untuk ERP atau situs Anda. Berjalan di server Anda sendiri, datanya milik Anda.

[![CI](https://github.com/kundiharto/OmniCRM/actions/workflows/ci.yml/badge.svg)](https://github.com/kundiharto/OmniCRM/actions/workflows/ci.yml)
[![Lisensi MIT](https://img.shields.io/badge/lisensi-MIT-4f46e5.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/Node-22%2B-339933.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6.svg)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169e1.svg)

[Keunggulan](#kenapa-omni-crm) · [Fitur](#fitur-unggulan) · [Channel](#channel-yang-didukung) · [Mulai cepat](#mulai-cepat) · [API](#api-publik) · [Arsitektur](#arsitektur) · [Dokumentasi](#dokumentasi)

![Inbox Omni CRM: daftar percakapan, isi chat, dan detail kontak](docs/images/inbox.png)

</div>

## Kenapa Omni CRM

| | |
|---|---|
| **Tim AI, bukan satu bot** | Agen penjualan, bantuan, dan pembayaran punya persona dan pengetahuan sendiri. Pesan diarahkan ke agen yang tepat, dan ke manusia saat dibutuhkan. |
| **Otomasi untuk semua data** | Aturan "kalau ini terjadi, lakukan itu" berlaku untuk kontak, pesanan, tugas, tiket, dan modul baru, tanpa menulis kode. |
| **Satu perintah, banyak pekerjaan** | Ketik `/kirim`: balasan terisi, tag terpasang, tugas follow-up dibuat, percakapan selesai. |
| **Jualan tanpa keluar dari chat** | Cek ongkir, buat pesanan, dan kirim QRIS dari percakapan, oleh staf atau AI. |
| **Mudah disambungkan** | REST API, webhook bertanda tangan, dan dokumentasi interaktif untuk ERP, situs, n8n, atau aplikasi chat sendiri. |
| **Biaya AI terkendali** | Pakai penyedia AI pilihan Anda. Sapaan ringan dan pertanyaan berulang bisa dijawab tanpa memanggil model. |
| **Dibuat untuk Indonesia** | Antarmuka Indonesia, alamat sampai kelurahan dengan kode pos, filter kata kasar lokal, ongkir, dan QRIS. |

## Fitur unggulan

### Agen AI yang bekerja sebagai tim

![Tiga agen AI spesialis: penjualan, bantuan, dan pembayaran](docs/images/agen-ai.png)

- **Agen spesialis:** tiap agen dipicu oleh niat atau kata kunci, dengan pengetahuan dan aturan serah terima sendiri.
- **Tiga mode per percakapan:** *Auto-Pilot* menjawab sendiri, *Co-Pilot* memberi saran, *Manual* sepenuhnya staf.
- **AI yang bertindak:** cek ongkir, buat pesanan, kirim QRIS, atau panggil API Anda. Harga dan stok selalu dari katalog, bukan karangan model. Kemampuan ini mati sampai Anda menyalakannya.
- **Jam Kerja AI:** AI berjaga di luar jam kerja, lalu mengembalikan percakapan ke tim.
- **Belajar dari koreksi:** beri 👎 dan jawaban yang benar, lalu jadikan draf pengetahuan baru.
- **Bebas pilih penyedia:** kunci API sendiri atau endpoint yang kompatibel dengan OpenAI, termasuk model lokal seperti Ollama.
- **Mulai Cepat:** 10 paket industri berisi persona, pengetahuan, balasan cepat, dan aturan awal.

### Otomasi tanpa kode

![Daftar aturan aksi otomatis yang aktif](docs/images/aksi-otomatis.png)

- **Aksi Otomatis:** pilih data, pemicu, kondisi, lalu aksi. Pemicunya bisa perubahan data, waktu, webhook, atau tombol.
- **Modul baru langsung bisa diotomasi:** tabel baru terdeteksi sendiri dari database.
- **Resep siap pakai:** follow-up pesanan belum dibayar, ucapan ulang tahun, peringatan chat belum ditangani, dan lainnya.
- **Aman dicoba:** ada simulasi tanpa efek, log tiap langkah, pencegah putaran tanpa akhir, dan jeda otomatis bila berlebihan.

**Alur percakapan visual.** Susun menu, pertanyaan, dan serah terima dengan menyeret kotak di kanvas.

![Editor alur percakapan dengan kotak dan panah](docs/images/alur.png)

### Macro: balasan dan pekerjaan dalam satu ketikan

![Daftar macro dengan kode, isi balasan, dan aksi](docs/images/macro.png)

Macro mengisi nama pelanggan dan pesanan terakhir, lalu menjalankan aksi berurutan: tag, status prospek, tahap pipeline, tugas, alihkan, tunda, atau selesaikan. Isinya bisa diperiksa dulu sebelum dikirim.

### Kerja tim tanpa saling tabrak

- **Pembagian chat pintar:** ke staf yang terakhir melayani, lalu tim sesuai keahlian, lalu bergiliran sesuai kapasitas.
- **SLA dan prioritas:** hitung mundur di tiap chat. Pelanggan kesal dan VIP naik ke atas.
- **Serah terima lengkap:** saat AI menyerahkan chat, staf langsung melihat alasan, kebutuhan, status, dan sentimen pelanggan.
- **Bisikan supervisor, @mention, dan catatan internal** yang tidak pernah terlihat pelanggan.
- **Gerbang persetujuan:** diskon besar atau kata sensitif ditahan sampai disetujui.

### CRM yang terisi dari percakapan

| Pipeline penjualan | Kontak |
|---|---|
| ![Papan pipeline penjualan](docs/images/pipeline.png) | ![Daftar kontak](docs/images/kontak.png) |

- **AI menemukan fakta penting** seperti ulang tahun keluarga dan janji follow-up. Staf cukup menekan *Simpan* atau *Abaikan*.
- **Banyak pipeline, tiket komplain, tugas, dan kalender booking** terhubung ke kontak yang sama.
- **Kampanye berbasis peristiwa:** ulang tahun, setelah pembelian, waktunya beli lagi, atau pelanggan yang lama diam.
- **Analitik sampai omzet:** hasil kampanye, sumber iklan, kinerja staf, dan kepuasan pelanggan.

### Aman sejak awal

- **Anti-spam tanpa AI:** tautan berbahaya, banjir pesan, dan kata yang disamarkan ditahan sebelum masuk inbox.
- **Izin rinci:** peran kustom, divisi bertingkat, batas data per tim, dan penyamaran nomor atau email.
- **Kredensial terenkripsi,** 2FA, dan audit log yang tidak bisa diubah.
- **Privasi pelanggan:** promosi hanya ke yang setuju, STOP menghentikan semua pesan otomatis kecuali kode OTP (STOP PROMO hanya promosi), dan data kontak bisa dianonimkan.

## Satu pesan masuk, apa yang terjadi?

```mermaid
flowchart LR
  A[Pesan pelanggan] --> B{Anti-spam}
  B -- mencurigakan --> K[Karantina]
  B -- aman --> C[Kontak dan percakapan]
  C --> D{Aturan, alur, atau AI}
  D -- bisa dijawab --> E[Agen AI membalas]
  D -- perlu manusia --> F[Staf yang tepat]
  E --> G[Pesanan, tag, tugas]
  F --> G
  G --> H[Aksi otomatis dan analitik]
```

## Channel yang didukung

| Channel | Kemampuan | Status uji |
|---|---|---|
| WhatsApp (scan QR, Baileys) | Banyak nomor, media, grup, Status, riwayat panggilan | Kirim dan terima pesan dipakai dengan nomor nyata |
| WhatsApp Cloud API | Template, tombol, jendela 24 jam | Server tiruan |
| Instagram, Messenger, Telegram, Email | Pesan dua arah; komentar Instagram | Server tiruan |
| TikTok DM | Teks dan gambar | Server tiruan; token diganti manual |
| Live chat website | Widget dengan AI dan pelacak kunjungan | Lingkungan pengembangan |
| Channel Custom (API) | Aplikasi chat Anda sendiri lewat REST dan webhook | Lingkungan pengembangan |
| Simulator | Mencoba seluruh alur tanpa akun apa pun | Bawaan |

> [!WARNING]
> Baileys adalah klien WhatsApp **tidak resmi** dan punya risiko pemblokiran nomor. Untuk nomor utama, kiriman massal besar, dan OTP, gunakan WhatsApp Cloud API resmi.

## Mulai cepat

Prasyarat: Node 22+. Di macOS: Homebrew `postgresql@16` dan `redis`. Di Linux/Windows (WSL): Docker.

```bash
git clone https://github.com/kundiharto/OmniCRM.git && cd OmniCRM
cp .env.example .env      # isi APP_ENCRYPTION_KEY, STORAGE_DIR (path absolut), SEED_ADMIN_PASSWORD
npm install
npm run services:start    # macOS: Postgres :5433 & Redis :6380, data di ./.data
                          # Linux/WSL: docker compose up -d, dan di .env pakai
                          # DATABASE_URL=postgres://omni:omni@localhost:5433/omni_crm
npm run db:migrate        # skema + referensi wilayah Indonesia
npm run db:seed           # admin + pipeline + channel Simulator
npm run dev
```

Buka http://localhost:5173 dan masuk dengan `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` dari `.env`.

1. **Coba tanpa nomor asli** lewat channel Simulator.
2. **Siapkan AI** di **AI → Mulai Cepat**.
3. **Hubungkan WhatsApp** di **Pengaturan → Channel → Tambah channel**, lalu scan QR.

Untuk server, ikuti [panduan deploy](docs/DEPLOYMENT.md).

## API publik

Sambungkan ERP, situs, atau n8n lewat REST dan webhook bertanda tangan. Buat kunci di **Pengaturan → Developer**, lalu:

```bash
curl -X POST http://localhost:3001/api/v1/contacts/upsert \
  -H "Authorization: Bearer $OMNI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"phone_e164":"+6281234567890","name":"Budi Santoso","source":"form-web"}'
```

- [Panduan API](docs/api/README.md): autentikasi, scope, batas permintaan, dan daftar 84 endpoint
- [Webhook](docs/api/webhooks.md): 23 event dan contoh verifikasi tanda tangan
- [Resep](docs/api/recipes.md): kirim WhatsApp, form situs, ERP, n8n, dan Channel Custom
- [OpenAPI 3.1](docs/api/openapi.yaml) dan [koleksi Postman](docs/api/postman_collection.json)

Dokumentasi interaktif terbuka di http://localhost:3001/docs/api saat aplikasi berjalan.

## Arsitektur

```text
apps/web         Antarmuka: React, Vite, TanStack Query, Tailwind
apps/api         REST, Socket.IO, dan mesin otomasi: Fastify, BullMQ
apps/worker      Pengiriman channel, webhook, dan pekerjaan latar
apps/wa-gateway  Pemegang sesi WhatsApp, terpisah agar tidak putus saat API restart
packages/        Database (Drizzle), AI, adapter channel, dan kode bersama
```

PostgreSQL menyimpan data, Redis menangani antrean. Setiap channel dan penyedia AI adalah adapter, jadi bisa ditambah tanpa mengubah inti aplikasi.

## Dokumentasi

| Dokumen | Isi |
|---|---|
| [Arsitektur](docs/ARCHITECTURE.md) | Gambaran sistem, alur data, keamanan, dan status tiap fase |
| [API & webhook](docs/api/README.md) | REST `/api/v1`, webhook, resep integrasi, OpenAPI |
| [Catatan perubahan](CHANGELOG.md) | Yang baru di tiap pembaruan, termasuk migrasi database |
| [Deploy](docs/DEPLOYMENT.md) | Server, pemantauan, backup, dan rotasi kunci |
| [Panduan per fitur](docs/phases/) | Cara kerja dan hasil uji tiap modul |
| [Keputusan arsitektur](docs/adr/README.md) | Alasan di balik setiap pilihan teknis (ADR) |
| [Panduan desain](docs/design.md) | Warna, komponen, dan aturan tampilan |

## Status proyek

Fitur di halaman ini sudah dibuat dan diuji di lingkungan pengembangan. **Belum diuji di server produksi**, dan beberapa layanan luar (Google, Meta, TikTok, dan pembayaran QRIS) belum diuji penuh dengan akun nyata. API publik juga belum diuji dengan ERP atau n8n sungguhan. Cobalah di server uji lebih dulu.

Belum tersedia: menjawab panggilan WhatsApp dari CRM, transkripsi pesan suara, dan modul invoice. Rinciannya ada di [status tiap fase](docs/ARCHITECTURE.md#8-roadmap--status-fase).

## Berkontribusi

Ide, laporan bug, dan pull request diterima dengan senang hati. Mulai dari [CONTRIBUTING.md](CONTRIBUTING.md). Untuk celah keamanan, ikuti [SECURITY.md](SECURITY.md).

## Lisensi

[MIT](LICENSE): bebas dipakai, diubah, dan dijual kembali. Lisensi pihak ketiga ada di [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md). Semua data pada gambar adalah data contoh.
