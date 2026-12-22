# Fase 22 — Alamat berjenjang & wilayah Indonesia (ADR-0029)

## Cara pakai
- **Panel kontak → Alamat** (ikon pensil), **Kontak baru → + Tambah alamat**: negara → provinsi →
  kab/kota → kecamatan → kelurahan/desa. Mengetik kode pos mengisi wilayah; bila satu kode pos
  mencakup beberapa desa, pilih dari daftar. Memilih kelurahan mengisi kode pos.
- **Daftar kontak:** *Filter wilayah* dan *Alamat perlu dicek*.
- **Segmen** (Domisili) dan **Kampanye → Kontak CRM** (Filter wilayah): pilihan mencakup semua
  wilayah di bawahnya.
- **Pesanan:** alamat kirim disalin dari kontak, bisa diubah sampai sebelum dikirim.
- **Formulir layanan:** tipe field *Wilayah / kode pos* — pelanggan menjawab kode pos atau
  "Kelurahan, Kecamatan", lalu memilih nomor.
- **Pengaturan → Alamat usaha** (izin `users.policy`).
- **Aksi Otomatis:** field *Wilayah* (kontak) / *Wilayah pengiriman* (pesanan) dengan operator
  *berada di wilayah*.

## API
- `GET /api/regions?parent=` · `/api/regions/search?q=&level=` · `/api/regions/postal/:kodepos` ·
  `/api/regions/:kode` · `/api/regions/labels?codes=` · `/api/regions/meta` (perlu login, di-cache)
- `PUT /api/contacts/:id/address` · `GET|PUT /api/org/address`
- `POST /api/contacts`, `POST|PATCH /api/orders` menerima `address` / `shippingAddress`
- `GET /api/contacts?region=32.73,35&addressIssue=1`
- API publik: `address: { country, regionCode, postalCode, street, landmark }`; nama wilayah di
  `customAttrs` juga divalidasi.

## Operasional
```bash
npm run db:migrate                  # migrasi 0025 + impor referensi
npm run addresses:map               # simulasi pemetaan data lama
npm run addresses:map -- --apply    # terapkan; laporan di .data/address-mapping-report.csv
npm run test:address                # uji integrasi (API dev harus berjalan)
```

## Hasil uji (dev, 2026-12-08)
Workspace uji terpisah dengan channel Simulator, dihapus sesudahnya (baris `audit_logs` tetap ada
karena append-only). Tidak ada kiriman ke pelanggan; kampanye uji hanya draf.
- `npm run test:address`: 14/14 — referensi & cascade, kode pos, validasi/penolakan, impor, gabung
  kontak, segmen, kampanye, pesanan, API publik, alamat usaha, Aksi Otomatis, formulir percakapan.
- UI diperiksa manual di browser (bukan tes otomatis): editor di panel kontak (kode pos → wilayah),
  cascade di lebar 375px, segmen, alamat usaha, dialog pesanan, kondisi Aksi Otomatis.
- `npm run typecheck` & `npm run build:web` lolos.
- Data lama dev: simulasi awal menemukan 1 kontak beralamat teks (cocok penuh). Saat diterapkan sudah
  tidak ada yang perlu dipetakan.
- Belum diuji: formulir wilayah lewat channel sungguhan, impor ribuan baris (pencocokan berjalan per
  baris), ekspor oleh peran dengan penyamaran.
