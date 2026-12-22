# ADR-0043: Ongkir sebagai intent mandiri di Auto-Pilot

- **Status:** Accepted
- **Tanggal:** 2026-12-14
- **Dasar:** melanjutkan [ADR-0039](0039-gelombang3-commerce-ai-tools-ads.md) (alat `cek_ongkir`), [ADR-0035](0035-token-efficiency-cost-control.md), [ADR-0029](0029-indonesian-region-addresses.md) dan [ADR-0036](0036-centralized-configuration.md).

## Masalah (kasus nyata)
Pelanggan: *"Cek ongkir bisa nggak ya? Kalau berat produk anda 3 kg, kirim ke Jalan Medan Merdeka Selatan No. 8-9, Jakarta Pusat berapa biayanya"* → AI menyerahkan ke manusia dengan alasan "Pertanyaan harga/stok tanpa data pendukung di katalog/pengetahuan"; ringkasan handover berisi "Balasan terakhir: cek".

## Akar masalah (terbukti dari kode & tes)
1. **Guardrail 3 menyamakan ongkir dengan harga/stok.** `PRICE_QUESTION` memuat `ongkir|biaya|berapa`. Pengecualian ongkir hanya berlaku bila *daftar alat* ada — dan `aitools.enabled` **mati secara bawaan** (ADR-0039). Alat mati / RajaOngkir belum diisi → daftar kosong → pertanyaan ongkir tanpa produk/KB dianggap "harga tanpa data" → handover dengan alasan yang salah.
2. **`cek_ongkir` tidak punya argumen berat.** Berat hanya dari `produk[]` / pesanan terakhir / berat bawaan; "3 kg" dari pelanggan tidak bisa diteruskan, dan tanpa produk dipakai berat bawaan diam-diam (ongkir salah).
3. **Tujuan harus kecocokan persis satu pencarian.** Alamat lengkap (jalan + nomor) hampir pasti "tidak ditemukan"; banyak kelurahan dalam satu kota dianggap "ambigu".
4. **Ringkasan handover deterministik** memakai balasan terakhir apa pun (mis. "cek") dan mengabaikan alasan eskalasi.

## Keputusan
| Butir | Implementasi |
|---|---|
| Ongkir = intent mandiri | `isShippingQuestion()` (autopilot.ts). Bila alat siap → guardrail harga/stok dilewati; prompt menegaskan: tanpa produk, cukup berat + tujuan; bila kurang → **satu** pertanyaan singkat, jangan handover. |
| Argumen berat | `cek_ongkir {tujuan, berat_kg \| berat_gram \| produk[], kurir}`. Prioritas: berat eksplisit → produk → pesanan terakhir → **tanya** (tidak lagi menebak berat bawaan). Maks. 100 kg. |
| Penyelesaian tujuan | `destinationCandidates()` membuang jalan/nomor/RT/RW → kode pos → kecamatan+kota → kota; `resolveDestination()`: beberapa kecamatan dalam satu kota → ambil teratas (ditandai perkiraan); beda kota → tanya pelanggan. (Pencarian tujuan memakai data RajaOngkir; data wilayah ADR-0029 tetap untuk alamat kontak.) |
| Handover jujur | `toolCatalog().shippingBlock` memberi alasan nyata: alat AI belum diaktifkan / cek ongkir dimatikan / RajaOngkir belum dikonfigurasi / asal pengiriman belum diatur. Kegagalan API → "Alat cek ongkir gagal (…)". Pelanggan menerima kalimat jembatan ("kami hitung dulu bersama tim"). |
| Ringkasan handover | Prompt AI memuat alasan eskalasi; cadangan deterministik: kebutuhan = pesan pelanggan bermakna terakhir (≥12 huruf), status = "Dialihkan ke staf — <alasan>" + balasan terakhir hanya bila bermakna. |
| Konfigurasi (ADR-0036) | `ai.handoverNoData` (bawaan nyala): menyalakan/mematikan eskalasi "harga/stok tanpa data". Saklar ongkir tetap `aitools.enabled` + `aitools.shipping`. |

## Batasan
- Nama alat (`cek_ongkir`) tetap tetap di kode (kontrak dengan prompt & tes); yang dapat diatur: saklar, kurir aktif, asal, berat bawaan produk.
- Ongkir pada tingkat kota bersifat perkiraan sampai kecamatan/kode pos diketahui; hasil mencantumkan catatan itu.
- Agar fitur berfungsi di workspace: Pengaturan → Alat AI → "Izinkan AI memakai alat" + "Alat: cek ongkir", dan Integrasi RajaOngkir (API key + asal).

## Tambahan: pemahaman produk (kasus "ada alat ukur MC-7825G?")
Gejala: produk ada & deskripsinya lengkap, tetapi AI menjawab "informasi tidak tersedia di katalog" lalu handover.
**Akar masalah:** mode hemat token (Micro-RAG, ADR-0035) hanya mengirim `nama | harga | stok | atribut` ke model — **deskripsi dibuang**. Produk tanpa atribut terlihat sebagai "MC-7825G, Rp…, stok 2" saja, sehingga model jujur mengatakan tidak tahu itu alat apa.
**Perbaikan (bukan regex tambahan):**
1. `productSnippet()`: sisipkan `info=` ke baris produk — kalimat pembuka (identitas) + baris deskripsi yang paling cocok dengan pertanyaan terakhir, maks. 520 karakter. Biaya token kecil dan dibatasi `kbTopK`.
2. `searchProducts()` diurutkan menurut relevansi (nama/SKU bobot 3, deskripsi 1) dan `searchTerms()` tahan akhiran ("baterainya" → "baterai", "akurasinya" → "akurasi").
3. Prompt Auto-Pilot: pertanyaan singkat/ambigu dicocokkan ke katalog; bila masih ambigu → satu klarifikasi; handover hanya bila informasinya benar-benar tidak ada.
**Prinsip:** aturan deterministik (regex) hanya untuk pagar keselamatan (komplain, minta manusia, batas balasan, ongkir tanpa alat). Pemahaman maksud diserahkan ke model, dengan syarat model diberi data yang cukup — mayoritas "AI bodoh" sebenarnya "AI tidak diberi datanya".
**Uji dengan model asli (DeepSeek, percakapan sementara di Simulator, dihapus):** 25 variasi — identitas produk, kegunaan (gabah/beras/jagung/kopi/tepung), spesifikasi (baterai, layar, akurasi), stok/harga, produk tak ada (timbangan, alat suhu → ditolak sopan), garansi/diskon tanpa data → handover, komplain → handover, ongkir lengkap/kurang → panggil alat atau tanya satu hal.

## Tambahan: katalog besar — kolom pencarian & indeks (migrasi 0045)
Pertanyaan: bagaimana bila katalog ribuan/puluhan ribu produk? Jawab: AI tidak pernah menerima katalog; hanya `kbTopK` (3, maks. 10) produk teratas hasil pencarian, masing-masing satu baris + cuplikan ≤520 karakter, sehingga token per pesan tetap kira-kira konstan. Yang berubah dengan ukuran katalog adalah **kualitas & kecepatan pencarian**, maka:
| Butir | Implementasi |
|---|---|
| Kolom baru `products` | `category`, `brand`, `keywords` (istilah awam & sinonim, dipisah koma), `unit`; di form Katalog (kategori dengan saran dari kategori yang sudah ada, filter kategori di daftar, endpoint `GET /products/categories`). |
| `search_text` | Kolom *generated stored* (huruf kecil): nama + SKU + kategori + merek + kata kunci + deskripsi + nama/SKU tanpa tanda baca ("mc7825g" cocok "MC-7825G"). Indeks GIN trigram (`products_search_trgm`) → `ILIKE '%…%'` memakai indeks, aman untuk puluhan ribu baris. Indeks `(workspace_id, category)`. |
| Ranking | nama/SKU 3, kategori/merek/kata kunci 2, deskripsi 1; kata tanya umum ("pakai", "gimana", "berapa", …) dibuang dari kata kunci agar tidak menyamarkan produk lain. |
| Salah ketik | Bila tanpa hasil: cadangan `similarity()` trigram pada nama & kata kunci (> 0,3). |
| Konteks AI | Baris produk memuat `kategori=`, `merek=`, `satuan=` bila ada. |
**Belum dikerjakan (sengaja):** pencarian makna dengan embedding produk (butuh sumber embedding & job pengindeksan). Selama kolom `keywords` diisi, istilah awam sudah tertangkap; embedding baru perlu bila katalog sangat besar dan istilah pelanggan sulit diprediksi. Tes: `product-search.test.ts` (7).
