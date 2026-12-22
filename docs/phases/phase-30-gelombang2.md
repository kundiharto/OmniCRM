# Fase 30 — Gelombang 2: tiket, live chat, tracker/funnel, agen spesialis, impor berkas (ADR-0038)

Status: ✅ dev.

## Yang bisa dilakukan
| Fitur | Di mana | Catatan |
|---|---|---|
| Tiket & komplain | Menu **Tiket**; tombol 🛟 di header percakapan | Pesan berisi keluhan/refund/barang bermasalah → tiket otomatis (prioritas tinggi/mendesak, batas waktu dari Konfigurasi → Tiket). Satu tiket aktif per percakapan; pesan lebih mendesak menaikkan prioritas. Status Baru/Diproses/Menunggu/Selesai/Ditutup, penanggung jawab, catatan, riwayat. |
| Live Chat Website | Pengaturan → Channel → Tambah → *Live Chat Website* → **Pasang & atur widget** | Salin satu baris `<script>`. Judul, warna, posisi, sapaan, minta nama, batasi origin. Pesan masuk Inbox seperti channel lain (AI, Jam Kerja AI, tiket, CSAT). |
| Tracker & funnel | Analitik → Funnel website & Tracker | Satu script; `data-omni-cta="Daftar"` pada tombol; `omni.track('nama_event', {…})`. Sumber: langsung/organik/iklan/UTM/sosial/asisten AI/situs lain. Funnel: kunjungan → CTA/form → chat → pembeli. |
| Agen spesialis | AI → Agen spesialis | Template Sales/Support/Billing; pemicu niat + kata kunci; pengetahuan khusus per agen; batas channel; nonaktifkan sewaktu-waktu. Tak cocok → profil utama. |
| Impor berkas | AI → Pengetahuan → **Impor berkas** | PDF/DOCX/TXT/MD/CSV ≤15 MB → draft untuk ditinjau. PDF hasil pindai (gambar) ditolak dengan pesan jelas. |

## API baru
`/tickets*`, `/conversations/:id/tickets` · `POST /channels` type `web`, `GET /channels/:id/livechat`, publik `/livechat/:channelId/{widget.js,session,messages}` · `GET /tracker/config`, publik `/tracker/:key.js`, `POST /tracker/:key/e`, `GET /analytics/funnel` · `/ai/agents*` · `POST /ai/kb/import-file`.

## Skema (migrasi 0041)
enum `channel_type` + `web`; tabel `tickets`, `ticket_events`, `tracker_events`, `ai_agents`.

## Tes
- `apps/api/test/wave2-unit.test.ts` (10): deteksi komplain, klasifikasi sumber, event kustom, pemilihan agen, ekstraksi TXT/DOCX/PDF nyata & berkas rusak.
- `apps/api/test/wave2-api.test.ts` (9): live chat (sesi, token palsu, polling tanpa catatan privat, riwayat, CORS/preflight), tracker (kunci, skrip, validasi, funnel), tiket (otomatis, eskalasi, riwayat, selesai→tiket baru, manual, saklar), agen, impor berkas.
- Diperiksa manual di browser: widget tampil, kirim pesan → kontak & pesan masuk di database.
- `npm test`: 349/349 API + 7/7 web; typecheck & build bersih. Data uji dihapus.

## Belum diuji
Beban banyak pengunjung serentak pada polling; widget di perangkat ponsel nyata & banyak peramban; pemasangan di website berdomain lain (CORS terbatas diuji lewat header, bukan peramban lintas-situs); proxy produksi untuk `/livechat` & `/tracker`.
