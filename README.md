# Omni CRM

Omnichannel AI-First CRM yang ringan: semua percakapan pelanggan masuk ke satu inbox 3 kolom.

**Status saat ini:** Fase 0–36 diimplementasikan dan diuji di lingkungan pengembangan (channel selain WhatsApp Baileys diuji dengan server tiruan; panggilan dan fitur WhatsApp Business diuji dengan data tiruan). Belum diuji di server produksi — lihat [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Prinsip arsitektur

**Modular · Vendor-neutral · Self-hosted friendly · Secure by design · Compliance first.**
Setiap keputusan arsitektur dicatat sebagai ADR; implementasi wajib mengikutinya dan perubahan keputusan dilakukan lewat ADR baru, tidak diam-diam.

| Dokumen | Isi |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Gambaran sistem, alur data, keamanan, deployment, status fase |
| [docs/adr/](docs/adr/README.md) | Architecture Decision Records (0001–0048) & aturan perubahannya |
| [docs/design.md](docs/design.md) | Panduan desain UI: token, komponen & badge ([ADR-0033](docs/adr/0033-modern-saas-design-system.md)) |
| [docs/phases/](docs/phases/) | Spesifikasi & hasil uji per fase |
| [docs/phases/phase-5-ai-provider-compliance.md](docs/phases/phase-5-ai-provider-compliance.md) | Evaluasi integrasi langganan resmi per provider AI |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Panduan deploy produksi, pemantauan, backup, rotasi kunci |
| [docs/phases/whatsapp-baileys-features.md](docs/phases/whatsapp-baileys-features.md) | Cakupan fitur Baileys vs baileys.wiki |

## Yang sudah jalan

- **Inbox 3 kolom.**
  - Kolom kiri: daftar percakapan dengan filter *Milik Saya / Belum Diambil / AI / Semua / Selesai*, badge belum dibaca, pencarian (nama, nomor, isi pesan), dan filter per channel.
  - Kolom tengah: ruang chat dengan balasan, lampiran (termasuk paste gambar), template balasan cepat lewat `/kode`, **catatan internal**, **collision detection** ("X juga melihat" / "X sedang mengetik…"), status kirim ✓ ✓✓ dibaca, assignment, sakelar mode AI, dan tombol Selesai/Buka lagi.
  - Kolom kanan (CRM): profil kontak yang bisa diedit langsung, pipeline *New Lead → Qualified → Proposal → Won/Lost*, tag, catatan, dan riwayat percakapan lintas channel.
- **WhatsApp (Baileys).**
  - Multi-nomor lewat scan QR yang tampil langsung di UI.
  - Media masuk dan keluar (gambar, video, audio, dokumen, stiker).
  - Simulasi jeda mengetik yang natural.
  - *Rate-limit* per nomor (antrian BullMQ terpisah per nomor).
  - Reconnect otomatis.
  - Kredensial sesi disimpan **terenkripsi di Postgres**.
  - Pesan yang dikirim langsung dari HP ikut tercatat.
- **Panggilan WhatsApp:** panggilan masuk tercatat di chat dan riwayat panggilan, notifikasi & tindak lanjut panggilan tak terjawab, tolak otomatis dan balasan "silakan chat" (keduanya bawaan mati). Panggilan tetap dijawab dari HP, belum dari CRM. Belum diuji dengan panggilan nyata ([ADR-0047](docs/adr/0047-panggilan-whatsapp.md)).
- **WhatsApp Business:** peringatan pembatasan nomor dengan jeda kampanye otomatis, sinkron label HP ↔ tag (bawaan mati), impor katalog, dan keranjang pelanggan menjadi pesanan draft. Belum diuji dengan akun WhatsApp Business nyata ([ADR-0048](docs/adr/0048-whatsapp-business.md)).
- **Tim.**
  - **Divisi bertingkat** & garis pelaporan; **peran kustom** dengan matriks izin per modul, tingkatan, cakupan data (milik sendiri / divisi / divisi + bawahan / seluruh workspace), batas channel, dan penyamaran telepon/email/nilai deal. Bawaan Admin / Supervisor / Agent tetap ada. Ditegakkan di API ([ADR-0027](docs/adr/0027-organization-access-control.md), [panduan](docs/phases/phase-20-organization-access.md)).
  - Keamanan akun: undangan lewat tautan, kebijakan sandi, 2FA (TOTP), daftar sesi & paksa keluar.
  - Distribusi chat **round-robin** ke anggota yang online dan belum mencapai batas chat bersamaan.
  - Status ketersediaan Online/Away/Offline.
- **Alamat berjenjang:** negara → provinsi → kab/kota → kecamatan → kelurahan/desa dengan kode pos dua arah, dari data wilayah terbuka (MIT); segmen & kampanye menyaring berdasarkan kode wilayah ([panduan](docs/phases/phase-22-region-addresses.md)).
- **Notifikasi pintar:** lonceng & pusat notifikasi realtime, Web Push (PWA) dan email ke staf, prioritas, penggabungan pesan beruntun, jam tenang, bisukan/tunda, eskalasi, ringkasan berkala; hanya untuk data yang boleh dilihat penerima ([panduan](docs/phases/phase-23-notifications.md)).
- **Smart Calendar & Booking:** jenis acara (online/onsite/demo), tautan booking tanpa formulir lewat `/booking` di chat, ubah/batal mandiri, PIC lengket & round-robin, kalender harian/mingguan/bulanan & tampilan tim, pengingat H-24/H-1, sinkronisasi Google/Outlook/Apple (belum diuji dengan akun nyata) ([panduan](docs/phases/phase-25-calendar-booking.md)).
- **Contact unification dasar:** nomor telepon yang sama di channel berbeda otomatis digabung ke satu kontak.
- **Channel Simulator:** untuk mencoba seluruh alur tanpa nomor WhatsApp asli.

## Arsitektur

```
apps/web         React + Vite SPA (TanStack Query, Tailwind, Socket.IO client)
apps/api         Fastify REST + Socket.IO + worker ingest (BullMQ)
apps/wa-gateway  Proses terpisah pemegang sesi Baileys (restart API tidak memutus WA)
packages/db      Skema Drizzle + migrasi + seed (PostgreSQL)
packages/shared  Tipe & konstanta bersama (format pesan ternormalisasi, nama event/antrian)
packages/server  Utilitas server: enkripsi AES-GCM, password scrypt, storage, Redis, logger
```

Alur pesan:

1. Gateway channel menormalisasi pesan ke `NormalizedInbound`.
2. Pesan masuk ke antrian `channel-events`.
3. API memproses *ingest*: kontak/identitas → percakapan → pesan (anti-duplikat) → round-robin → realtime ke browser.
4. Pesan keluar: API menyimpan pesan lalu memasukkannya ke antrian `wa-out-<channelId>`.
5. Gateway mengirim pesan (dengan simulasi mengetik dan rate-limit), lalu mengembalikan status.

Channel baru (WhatsApp Cloud API, Telegram, IG/FB, Email) cukup membuat adapter yang menghasilkan format yang sama.

## Menjalankan (development, macOS)

Prasyarat: Node 22+, Homebrew `postgresql@16` dan `redis`.

```bash
cp .env.example .env      # lalu isi APP_ENCRYPTION_KEY, STORAGE_DIR (path absolut), SEED_ADMIN_PASSWORD
npm install
npm run services:start    # Postgres :5433 & Redis :6380, data di ./.data (tanpa Docker)
npm run db:migrate        # skema + referensi wilayah Indonesia
npm run db:seed           # admin + pipeline + channel Simulator
npm run dev               # api :3001, wa-gateway, web :5173
```

Buka http://localhost:5173 dan login dengan `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` dari `.env`.

Untuk menghubungkan WhatsApp: buka **Pengaturan → Channel → Tambah channel → WhatsApp**, lalu scan QR dari *WhatsApp → Perangkat tertaut*.

Di server, Postgres dan Redis bisa dijalankan lewat `docker-compose.yml`.

> ⚠️ Baileys adalah klien WhatsApp **tidak resmi**. Rate-limit dan jeda mengetik menurunkan risiko pemblokiran, tetapi tidak menghilangkannya. Untuk nomor bisnis utama, blast volume besar, dan OTP, gunakan WhatsApp Cloud API resmi (sudah didukung).

## Status & roadmap

Detail lingkup tiap fase: [docs/ARCHITECTURE.md §8](docs/ARCHITECTURE.md#8-roadmap--status-fase).

| Fase | Isi | Status |
|---|---|---|
| 0 | Fondasi: monorepo, skema DB, auth, role | ✅ |
| 1 | Core Inbox 3 kolom, realtime, catatan internal, template, collision, round-robin, profil & ganti password | ✅ |
| 2 | WhatsApp dual-engine: Baileys (balas/reaksi/edit/hapus, tanda dibaca, mengetik) + Cloud API | ✅ |
| 3 | Telegram, Instagram DM, Facebook Messenger, Email | ✅ (diuji dengan server tiruan) |
| 4 | CRM lanjutan: status prospek, pengingat follow-up, impor kontak, katalog produk, merge kontak, kanban | ✅ |
| 5 | AI multi-provider & Co-Pilot, profil asisten, knowledge base dengan tinjauan, simulasi AI | ✅ |
| 6 | Otomasi: auto-reply, flow builder, AI Auto-Pilot, pesanan & formulir, percakapan baru ke nomor/channel lain | ✅ |
| 7 | Kampanye: template, blast + variabel, jadwal & kalender, follow-up sequence, Status WhatsApp | ✅ |
| 8 | Integrasi & Grup: widget & link WA, API publik + webhook, grup di Inbox, Anti-Spam Grup | ✅ |
| 9 | Gaya AI per staf (terisolasi, RLS), bandit kartu, antrian koreksi fakta | ✅ |
| 10 | Hardening: metrik, readiness, backup, rotasi kunci, retensi, rate limit login, uji beban | ✅ (belum diuji di server produksi) |
| 11 | Zero-AI Anti-Spam Gatekeeper: normalisasi anti-samaran, berkas berbahaya, threat feed, banjir, regex kustom, blacklist bersama, karantina DM, tindakan grup | ✅ |
| 12 | CRM proaktif: field dinamis, keluarga & momen penting, varian produk, pesanan + LTV, multi-pipeline | ✅ |
| 13 | AI Passive Extraction: fakta keluarga & janji follow-up dari chat → kartu konfirmasi 1-klik | ✅ |
| 14 | Kampanye berbasis peristiwa: segmen dinamis, ulang tahun/anniversary/post-purchase/repeat/win-back, AI composer, antrean persetujuan, jam kirim aman | ✅ |
| 15 | Analitik: atribusi omzet kampanye & otomasi, FRT, waktu selesai, nilai closing per agen & channel | ✅ |
| 16 | Data governance: tarik pesan per peran, Sampah + alasan, hapus permanen (password), anonimisasi UU PDP/GDPR, audit log append-only | ✅ |
| 17 | Orkestrasi multi-agen: sticky & routing niat/keahlian, kapasitas & auto-reassign, @mention, handover AI, SLA & prioritas, snooze, bisikan, gerbang persetujuan, smart macro | ✅ |
| 18 | Stabilitas WhatsApp: pemantau kesehatan, deteksi macet & rakit ulang socket otomatis, kode tautan tanpa QR, pindah sesi terenkripsi | ✅ |
| 19 | Aksi Otomatis ala Odoo: model/pemicu/kondisi/aksi, penemuan modul baru otomatis, simulasi, log, resep | ✅ |
| 20 | Organisasi & akses: divisi bertingkat, peran kustom + matriks izin, cakupan data, penyamaran, kelola user, 2FA & sesi | ✅ dev |
| 21 | Tata letak responsif & percakapan fokus ([ADR-0028](docs/adr/0028-responsive-ui.md)) | ✅ dev |
| 22 | Alamat berjenjang: referensi wilayah Indonesia + kode pos, dipakai kontak, pesanan, formulir, segmen/kampanye, Aksi Otomatis ([ADR-0029](docs/adr/0029-indonesian-region-addresses.md)) | ✅ dev |
| 23 | Notifikasi pintar: pusat notifikasi, Web Push, preferensi per user & workspace, eskalasi, ringkasan ([ADR-0030](docs/adr/0030-smart-notifications.md)) | ✅ dev |
| 25 | Smart Calendar & Booking: availability engine, halaman booking, sinkronisasi kalender dua arah | ✅ (penyedia nyata belum diuji) |
| 26 | Petunjuk yang bisa diklik: empty state, peringatan & error menjadi aksi atau deep link ([ADR-0034](docs/adr/0034-actionable-hints.md)) | ✅ dev |
| 27 | Token Efficiency & Cost-Control Engine: debouncer 2,5 dtk, Zero-Token Gate, semantic cache FAQ, Micro-RAG TOP-3, gaya terkompresi, sliding window, keluaran ringkas, ekstraksi batch & model tiering — terukur di AI → Pemakaian ([ADR-0035](docs/adr/0035-token-efficiency-cost-control.md)) | ✅ dev |
| 28 | Konfigurasi Terpusat: registry parameter → menu Pengaturan → Konfigurasi (pencarian, grup, jepit ke rentang aman, riwayat, kembalikan bawaan, RBAC); kampanye, notifikasi, booking, retensi, teks sistem, API, grup, otomasi, AI, Odoo ([ADR-0036](docs/adr/0036-centralized-configuration.md)) | ✅ dev |
| 29 | Gelombang kemudahan: Mulai Cepat + 10 paket industri, Jam Kerja AI, preset AI, 👎 & Evaluasi AI, tahapan customer otomatis, CSAT, sumber kontak & UTM ([ADR-0037](docs/adr/0037-gelombang-kemudahan.md), [panduan](docs/phases/phase-29-kemudahan.md)) | ✅ dev |
| 30 | Gelombang 2: tiket & komplain otomatis, Live Chat Website berAI, Tracker + funnel, agen AI spesialis + pengetahuan per agen, impor PDF/DOCX ([ADR-0038](docs/adr/0038-gelombang2-tiket-livechat-tracker-agen.md), [panduan](docs/phases/phase-30-gelombang2.md)) | ✅ dev |
| 31 | Gelombang 3: ongkir RajaOngkir + QRIS Qrisly, Function Calling AI (cek ongkir/buat pesanan/kirim QRIS/alat HTTP), CAPI Meta & TikTok + ROAS, TikTok DM, komentar Instagram, editor flow kanvas ([ADR-0039](docs/adr/0039-gelombang3-commerce-ai-tools-ads.md), [panduan](docs/phases/phase-31-gelombang3.md)) | ✅ dev (layanan nyata belum diuji) |
| 32 | Kontak: relasi orang dua arah (kontak sungguhan), calon kontak dari chat dengan kartu keputusan (mode per workspace), impor/ekspor vCard/CSV & sinkron Google Contacts / Apple iCloud dengan pratinjau ([ADR-0040](docs/adr/0040-kontak-relasi-calon-kontak-sinkron.md), [panduan](docs/phases/phase-32-kontak-relasi-sinkron.md)) | ✅ dev (Google/Apple belum diuji akun nyata) |
| 33 | Registry fitur & pemantauan izin: tiap modul terdaftar di satu registry; tes CI gagal bila rute/halaman/menu/izin/tabel baru belum terdaftar; izin baru → admin dinotifikasi + panel "perlu ditinjau"; Pengaturan → Kesehatan izin ([ADR-0041](docs/adr/0041-registry-fitur-izin-terpantau.md), [checklist](docs/feature-checklist.md), [panduan](docs/phases/phase-33-registry-fitur-izin.md)) | ✅ dev |
| 33 | Filter kata kasar bahasa Indonesia tanpa AI: tingkat ringan/sedang/berat, kata kustom & pengecualian per workspace, tindakan terkonfigurasi (tandai/peringatkan/blokir dengan konfirmasi/aksi grup), Aksi Otomatis & notifikasi; paket MIT `indonesian-badwords` ([ADR-0042](docs/adr/0042-filter-kata-kasar.md), [panduan](docs/phases/phase-33-filter-kata-kasar.md), [lisensi](docs/THIRD_PARTY_NOTICES.md)) | ✅ dev |
| 34 | Pencarian menu global (Cmd/Ctrl+K): cari menu, halaman, dan opsi pengaturan menurut nama & deskripsi; tahan salah ketik/sinonim; deep link opsi Konfigurasi; hormati izin ([ADR-0044](docs/adr/0044-pencarian-menu-global.md), [panduan](docs/phases/phase-34-pencarian-menu-global.md)) | ✅ dev |
| 35 | Panggilan WhatsApp: riwayat & tindak lanjut panggilan tak terjawab, notifikasi, tolak otomatis di luar jam kerja dan balasan "silakan chat" (bawaan mati), daftar pengecualian ([ADR-0047](docs/adr/0047-panggilan-whatsapp.md)) | ✅ dev (panggilan nyata belum diuji) |
| 36 | WhatsApp Business: peringatan & jeda kampanye saat nomor dibatasi, sinkron label HP dengan tag, impor katalog, keranjang pelanggan menjadi pesanan draft ([ADR-0048](docs/adr/0048-whatsapp-business.md)) | ✅ dev (akun WhatsApp Business nyata belum diuji) |

### Pengiriman pesan massal & otomasi — ringkasan keputusan

- **Consent first:** pesan marketing (blast, sequence, promosi via API) hanya ke kontak `opted_in`; STOP menghentikan semua kiriman, dicek tepat saat pesan akan dikirim ([ADR-0015](docs/adr/0015-consent-bulk-messaging.md)).
- **Perbedaan engine terlihat jelas:** tombol interaktif di Cloud API, otomatis menjadi pilihan bernomor di Baileys; Status & grup hanya di Baileys ([ADR-0016](docs/adr/0016-whatsapp-engine-capabilities.md)).
- **API publik** ber-scope, rate-limited, webhook bertanda tangan; OTP via Cloud API ([ADR-0017](docs/adr/0017-public-api-integrations.md)). **Anti-spam grup** hanya di grup tempat nomor kita admin, mode monitor secara default ([ADR-0018](docs/adr/0018-groups-anti-spam.md)).

### Lapisan AI (Fase 5) — ringkasan keputusan

- **Vendor-neutral:** core hanya memanggil router AI; setiap vendor/protokol berupa adapter, setiap cara autentikasi berupa connector ([ADR-0007](docs/adr/0007-ai-provider-abstraction.md)).
- **Sumber AI:** Personal API Key (BYOK), Custom OpenAI-Compatible Endpoint (LiteLLM, vLLM, Ollama, LM Studio, OpenRouter, Groq, Together, gateway internal, server inferensi), dan Workspace Default. Official Subscription Connection hanya lewat mekanisme resmi provider yang lolos gerbang kepatuhan ([ADR-0008](docs/adr/0008-ai-credential-sources.md), [ADR-0014](docs/adr/0014-official-subscription-connections.md)).
- **Mode routing:** Individual · Workspace · Hybrid; fallback hanya ke sumber yang diizinkan; konteks selalu dari database CRM ([ADR-0009](docs/adr/0009-ai-routing-fallback.md)).
- **Egress Security Layer:** default `allowlist`; jaringan privat tetap didukung dengan proteksi metadata cloud, anti DNS-rebinding, tanpa redirect, timeout & batas ukuran, audit ([ADR-0010](docs/adr/0010-egress-security-layer.md)).
- **Keandalan & biaya:** batas waktu, batas percobaan, idempotensi, circuit breaker; token, biaya, dan kegagalan tercatat per user ([ADR-0011](docs/adr/0011-ai-audit-usage-log.md)).
- **Hemat token (Fase 27):** pesan beruntun digabung, basa-basi tanpa AI, FAQ dari semantic cache per workspace, TOP-3 pengetahuan, 5 pesan terakhir + ringkasan, keluaran JSON ≤30 kata, ekstraksi batch dengan model ringan; semua ambang & flag per workspace, penghematan terukur ([ADR-0035](docs/adr/0035-token-efficiency-cost-control.md)).
- **Konfigurasi terpusat (Fase 28):** batas, jadwal, retensi, dan teks otomatis dapat diubah pemilik bisnis dari Pengaturan → Konfigurasi tanpa menyentuh kode; menambah parameter cukup satu entri registry ([ADR-0036](docs/adr/0036-centralized-configuration.md), [cara menambah](docs/adr/0036-centralized-configuration.md#cara-menambah-parameter-checklist-3-langkah)).

## Lisensi

[MIT](LICENSE). Pemberitahuan lisensi pihak ketiga: [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).
