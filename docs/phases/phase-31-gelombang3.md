# Fase 31 — Gelombang 3: ongkir & QRIS, alat AI, iklan & ROAS, TikTok, komentar IG, flow kanvas (ADR-0039)

Status: ✅ dev. Kredensial nyata tidak dipakai saat uji — semua diuji dengan server tiruan loopback.

## Yang perlu Anda isi (RajaOngkir/Komerce)
| Layanan | Di dashboard Komerce | Di Omni CRM |
|---|---|---|
| Cek ongkir | Developer → Settings → API Key → **Shipping Cost** | Pengaturan → **Ongkir & QRIS** → API key, cari & pilih **asal pengiriman**, centang **kurir**, berat bawaan |
| QRIS | Developer → API Settings → API key **Qrisly** (mulai **Sandbox**) | API key, lingkungan, **unggah gambar QRIS statis** toko (sekali), salin **URL webhook** → daftarkan di Webhook → QRISLY → Outbound Webhook |
| Katalog | — | Isi **Berat kirim (gram)** per produk (Katalog → ubah produk) |

## Fitur
| Fitur | Di mana |
|---|---|
| Ongkir & QRIS per pesanan | Panel kontak → Pesanan: tombol **Ongkir** (cari tujuan → pilih layanan termurah/tercepat) dan **QRIS** (buat → tampil QR → kirim ke chat → cek status) |
| Alat AI | Konfigurasi → *Alat AI* (saklar, batas nilai, putaran) + AI → **Alat** (alat HTTP kustom) |
| Integrasi iklan (opsional) | Pengaturan → **Integrasi iklan**: Meta (Dataset ID, token, WABA ID, kode uji) & TikTok (event source ID, token, kode uji) + log |
| Biaya iklan & ROAS | Analitik → *Biaya iklan & ROAS*: input manual / tempel CSV `tanggal,platform,kampanye,jumlah` |
| TikTok DM | Tambah channel → TikTok DM (eksperimental). Callback webhook = URL webhook channel |
| Komentar Instagram | Langgani bidang `comments` di webhook Meta; komentar → percakapan; balasan pertama = DM pribadi |
| Flow kanvas | Otomasi → Alur percakapan → ubah alur → **Kanvas** |

## API baru
`/integrations/commerce|rajaongkir|qrisly[/upload|/test]`, `/commerce/capabilities`, `/shipping/destinations`, `/orders/:id/{shipping-options,shipping,payments,payment}`, `/payments/:id/{qr.png,send,refresh}`, publik `POST /hooks/qrisly/:token` · `/integrations/ads|meta-ads|tiktok-ads`, `/integrations/ads/test`, `/ads/{spend,spend/import,conversions}`, `/analytics/roas` · `/ai/tools[/:id/test]`.

## Skema (migrasi 0042)
enum `channel_type` + `tiktok`; `workspace_integrations`, `payments`, `ad_spend`, `ad_conversions`, `ai_http_tools`; kolom `orders.shipping_info`, `products.weight_grams`; `contacts.first_touch.ctwaClid`.

## Tes
- `wave3-api.test.ts` (12): RajaOngkir (kunci tak bocor, berat 800 g, urut termurah, harga klien diabaikan), Qrisly (unggah, QR PNG, kirim ke chat, **webhook bohong tak berpengaruh**, lunas → paid + stok turun 1×, webhook ulang tak ganda), CAPI Meta/TikTok (payload, hash, token, dedup, galat tanpa bocor), ROAS (upsert, impor CSV dengan baris salah), Function Calling end-to-end (mock:tools: terkunci saat mati, batas nilai → serah staf, harga dari katalog, ongkir dihitung ulang, QRIS oleh AI), alat HTTP kustom (validasi, header tak bocor, loopback diblokir egress).
- `wave3-unit.test.ts` (7): TikTok (tanda tangan sah/palsu/kedaluwarsa, parse teks/gambar/echo, kirim teks & gambar, error kode, unduh media) dan komentar Instagram + private reply.
- Diperiksa manual di browser: kanvas flow (render, edge, panel).
- `npm test`: 368/368 API + 7/7 web; typecheck & build bersih; data uji dihapus.

## Belum diuji dengan layanan nyata
RajaOngkir, Qrisly, Meta CAPI, TikTok Events API, TikTok DM, komentar IG (webhook nyata). Format payload mengikuti dokumentasi publik — verifikasi dengan akun sandbox/kode uji sebelum produksi.

## Hasil uji sandbox Komerce asli (13 Des 2026)
| Hal | Hasil |
|---|---|
| Cari tujuan (`domestic-destination`) | ✅ bentuk respons sesuai asumsi (id, label, province/city/district/subdistrict, zip) |
| Hitung ongkir (`domestic-cost`) | ✅ berhasil; **beberapa kurir dalam satu permintaan dipisah `:`** (terverifikasi) → kode kini memakai satu permintaan untuk semua kurir terpilih (sebelumnya dibatasi 6 permintaan terpisah) |
| Upload QRIS (`upload-qris`) | ✅ diterima sandbox (qris_id numerik berupa string); nama merchant tidak selalu dikembalikan |
| Generate QRIS | ⛔ ditolak **"insufficient balance"** — saldo dompet Komerce akun belum cukup (Rp100/QR). Pesan galat kini jelas bagi pengguna. Setelah saldo diisi: ulangi uji generate → status → bayar via listener |
| Belum terverifikasi | format `expiry_time` & `paid_at` asli, kode unik pada generate kedua, `payment-status` setelah bayar, webhook asli (butuh URL publik) |

## Perbaikan 14 Des 2026 — ongkir sebagai intent mandiri (ADR-0043)
Kasus nyata: pelanggan menanyakan ongkir "3 kg ke Jalan Medan Merdeka Selatan, Jakarta Pusat" tanpa menyebut produk → AI menyerahkan ke manusia ("harga/stok tanpa data pendukung"). Perbaikan: guardrail membedakan ongkir dari harga/stok; `cek_ongkir` menerima `berat_kg`/`berat_gram` dan alamat bebas (jalan/nomor dibuang, kota/kecamatan/kode pos dicari; beda kota → tanya); data kurang → satu pertanyaan klarifikasi; handover hanya bila alat mati/tidak terkonfigurasi/gagal, dengan alasan sebenarnya; ringkasan handover memuat alasan. Saklar baru `ai.handoverNoData`. Syarat agar jalan di workspace: Konfigurasi → Alat AI (aktif + cek ongkir) dan Integrasi RajaOngkir (API key + asal). Tes: `shipping-intent-unit.test.ts`, `wave3-api.test.ts` (Function Calling AI, 5 kasus baru).

Catatan lanjutan (ADR-0043): kolom produk `category/brand/keywords/unit`, `search_text` + indeks trigram (migrasi `0045_product_search`), ranking berbobot & cadangan salah ketik, konteks AI memuat cuplikan deskripsi. Tes `product-search.test.ts`.
