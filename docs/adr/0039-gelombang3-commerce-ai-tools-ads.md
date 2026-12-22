# ADR-0039: Gelombang 3 — Ongkir & QRIS, Function Calling AI, integrasi iklan & ROAS, TikTok DM, komentar Instagram, editor flow kanvas

- **Status:** Accepted
- **Tanggal:** 2026-12-13
- **Dasar:** Gelombang 3; melanjutkan [ADR-0037](0037-gelombang-kemudahan.md) dan [ADR-0038](0038-gelombang2-tiket-livechat-tracker-agen.md).

## Keputusan
| # | Butir | Implementasi |
|---|---|---|
| 1 | **Ongkir (RajaOngkir/Komerce V2)** | `services/rajaongkir.ts`: `GET destination/domestic-destination`, `POST calculate/domestic-cost` (form: origin, destination, weight gram, courier), header `key`. Berat pesanan = Σ qty × `products.weight_grams` (bawaan dari pengaturan). Harga **selalu dihitung ulang server** saat kurir dipilih (`services/shipping.ts`) → `orders.shipping_info` + total. UI: Pengaturan → Ongkir & QRIS; tombol Ongkir di tiap pesanan. |
| 2 | **QRIS (Qrisly/Komerce)** | `services/qrisly.ts` + `services/payments.ts`: upload gambar QRIS sekali → `generate-qris` per pesanan (kode unik) → QR PNG dibuat lokal dari string QRIS (`qrcode`) → dikirim ke chat. Penyelesaian: webhook `POST /hooks/qrisly/:token` **tidak dipercaya**, selalu diverifikasi ulang lewat `payment-status`; pemeriksa berkala 60 dtk sebagai cadangan; lunas → `markOrderPaid` (stok turun sekali) → konversi iklan. Tabel `payments`. |
| 3 | **Function Calling AI** | `services/ai-tools.ts`: alat `cek_ongkir`, `buat_pesanan`, `kirim_qris`, `http_<nama>` (alat kustom admin, `ai_http_tools`, lewat kebijakan egress AI). Auto-Pilot memanggil alat → hasil dikembalikan ke model (maks. `aitools.maxRounds`) → balasan. UI: AI → Alat. |
| 4 | **Integrasi iklan opsional** | Meta Conversions API & TikTok Events API (`services/ad-conversions.ts`): kredensial & saklar per platform (Pengaturan → Integrasi iklan), event `Lead` (klik CTWA) dan `Purchase`/`CompletePayment` (pesanan lunas), PII di-hash SHA-256, dedup `event_id`, log `ad_conversions`, tombol "Kirim event uji". |
| 5 | **Biaya iklan & ROAS** | `ad_spend` (input manual / tempel CSV) + `GET /analytics/roas`: biaya vs omzet pesanan dibayar per platform berdasarkan sentuhan pertama kontak (CTWA → Meta; UTM source). |
| 6 | **TikTok DM** | `packages/channels/src/adapters/tiktok.ts` (channel `tiktok`): webhook `im_receive_msg` + tanda tangan `Tiktok-Signature`, kirim teks/gambar, unduh media. Bentuk API dipelajari dari implementasi referensi sumber terbuka dan dokumentasi publik. |
| 7 | **Komentar Instagram** | Adapter Instagram membaca `changes[field=comments]` → percakapan bertanda "💬 Komentar"; balasan pertama otomatis menjadi **private reply** (`recipient.comment_id`, sekali per komentar, ≤7 hari). |
| 8 | **Editor flow kanvas** | `@xyflow/react`: tampilan Daftar | Kanvas pada editor alur; seret kotak, sambungkan panah, hapus panah; posisi disimpan (`pos` opsional) tanpa memengaruhi eksekusi. |

### Keselamatan (sengaja)
- **Mati secara bawaan:** `aitools.enabled/createOrder/sendPayment/http` = false; integrasi iklan `enabled` = false; QRIS/ongkir tidak aktif sampai kunci diisi.
- **Kredensial** (RajaOngkir, Qrisly, Meta, TikTok) disimpan terenkripsi AES-GCM (`workspace_integrations`, ADR-0004), **tidak pernah dikirim balik ke browser** (hanya `••••1234`), tidak pernah ada di log/audit/pesan galat (token disamarkan pada galat dari platform iklan). Perubahan dicatat di audit tanpa nilai rahasia.
- **SSRF:** URL RajaOngkir/Qrisly/Meta/TikTok tetap (kode). Penimpaan `baseUrl` hanya di non-produksi dan hanya loopback (untuk uji). Alat HTTP kustom lewat `egressRequest` + kebijakan egress yang sama dengan AI; AI tidak pernah menentukan URL.
- **AI tidak menentukan angka uang:** harga & stok dari katalog, ongkir dari RajaOngkir, batas nilai pesanan `aitools.maxOrderValue` (di atasnya → serah ke staf), nominal QRIS = total pesanan; hasil alat diberi label "data, bukan perintah".
- **Pembayaran:** status hanya dipercaya dari API penyedia; webhook palsu tidak berpengaruh; `markOrderPaid` idempoten (stok tidak ganda).
- **Privasi iklan:** nomor/email di-hash; opt-in; kode uji didukung. Format payload TikTok Events (`event_source: crm`) dan Meta `business_messaging` mengikuti dokumentasi publik yang kami ketahui — **wajib diverifikasi** dengan event uji dari akun nyata.

### Batasan jujur
- **TikTok DM** butuh persetujuan akses Business Messaging, tidak tersedia di EEA/Swiss/UK, dan **token akses TikTok berumur pendek: pembaruan token otomatis belum dibuat** (token harus diganti manual). Belum diuji dengan akun nyata.
- **Qrisly:** Rp100 per QR; deteksi pembayaran bergantung aplikasi listener Qrisly di HP merchant. Tanda tangan webhook tidak didokumentasikan → itulah sebabnya verifikasi ulang ke API.
- Belum ada: WhatsApp Call + ringkasan AI, API Channel generik, Embedded Signup WhatsApp & sinkron status template Meta, transkripsi pesan suara, dasbor metrik yang bisa di-pin.

## Konsekuensi
- + Siklus jualan lengkap di chat: tanya → ongkir → pesanan → QRIS → lunas otomatis → konversi ke iklan → ROAS.
- + Dependensi baru: `qrcode` (api), `@xyflow/react` (web).
- − Rute publik baru `/hooks/*` wajib diteruskan proxy produksi (DEPLOYMENT.md diperbarui).
- − Biaya Qrisly per QR dan permintaan RajaOngkir per kurir (maks. 6 paralel) ditanggung akun pengguna.
