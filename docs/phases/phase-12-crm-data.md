# Fase 12 — CRM proaktif: data

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0020
- **Kode:** `routes/crm-plus.ts`, `services/attribution.ts`, migrasi 0012–0013 (backfill + trigger cermin), UI `ContactExtras.tsx`, `Pipeline.tsx`, `Catalog.tsx`, `ContactFields.tsx`.

## Fitur
- **Field dinamis** (Pengaturan → Field kontak): teks/angka/tanggal/pilihan/ya-tidak; nilai di `contacts.custom_attrs`, divalidasi server terhadap definisi.
- **Keluarga & momen** (panel kontak): nama, hubungan, tanggal lahir (tahun opsional), momen penting lain, catatan; label "N hari lagi" bila ≤ 14 hari.
- **Varian produk** (Katalog → produk): nama, SKU, harga (kosong = ikut produk), stok, aktif.
- **Pesanan** (panel kontak → +, atau Katalog → Pesanan): dari produk/varian, diskon, ongkir, catatan; alur draft → dikonfirmasi → dibayar → dikirim → selesai / dibatalkan (transisi divalidasi; batal setelah bayar butuh supervisor & tercatat di audit log). Stok berkurang saat dibayar, kembali bila dibatalkan. Formulir pesanan otomasi (Fase 6) yang dikonfirmasi pelanggan → pesanan *dikonfirmasi*.
- **LTV**: total pesanan dibayar/dikirim/selesai, jumlah transaksi, rata-rata, pesanan pertama/terakhir.
- **Multi-pipeline**: pipeline default "Penjualan" + pipeline tambahan (contoh siap pakai: Repeat Order, Komplain/Garansi); kanban per pipeline; deal per kontak di panel kontak.
- **Atribusi last-touch 14 hari** pada pesanan & deal (dipakai Fase 15).

## Profil kontak lengkap (pembaruan 2026-12-07)
- **12 tipe isian:** teks singkat/panjang, angka, nominal Rp, tanggal, pilihan tunggal/ganda, ya/tidak, URL, email, nomor telepon, akun media sosial — nilai dikonversi & divalidasi server (`services/contact-fields.ts`), mis. "17/08/1990" → 1990-08-17, "Rp 5.000.000" → 5000000, URL Instagram → @username, "0812…" → 62812….
- **Paket siap pakai (31 field):** Identitas (panggilan, jenis kelamin, tanggal lahir, pekerjaan, jabatan, status pernikahan) · Kontak lain (telepon & email lain, Instagram, TikTok, Facebook, website) · Alamat (alamat, kelurahan, kecamatan, kota, 38 provinsi, kode pos, patokan kurir) · Bisnis (tipe pelanggan, nama & bidang usaha, termin pembayaran, limit kredit, referensi) · Preferensi (channel favorit, waktu dihubungi, bahasa, minat, ukuran, catatan). Data sensitif UU PDP (agama, kesehatan, dll.) sengaja tidak disediakan.
- **Pengelola** (Pengaturan → Field kontak): pasang paket per grup (idempoten), buat/ubah field (label, grup, tipe, opsi, placeholder, keterangan, wajib), urutkan, tampilkan sebagai kolom daftar, sembunyikan dari panel.
- **Panel kontak:** grup terlipat dengan hitungan terisi, skor kelengkapan profil (field wajib, atau semua field), mode "Isi lengkap", umur dari tanggal lahir, tautan cepat (WhatsApp, email, Instagram/TikTok, Google Maps), sumber prospek & pemilik kontak dapat diubah.
- **Daftar kontak:** kolom field pilihan, filter per field (pilihan, ya/tidak, bulan lahir, rentang angka, teks, terisi/kosong), pencarian menjangkau semua nilai field, urut terbaru/terlama/nama.
- **Impor:** kolom CSV/Excel dapat dipetakan ke field mana pun (ditebak dari judul kolom); nilai tidak valid dilaporkan per baris, data lama tidak ditimpa.
- **Dipakai di mana-mana:** variabel `{{kunci}}` di Blast, macro, dan otomasi siklus hidup; konteks pelanggan untuk Co-Pilot/Auto-Pilot.

## Kompatibilitas
`contacts.pipeline_stage_id`/`deal_value` dipertahankan sebagai **cermin deal terbaru di pipeline default** — dijaga trigger DB (semua jalur tulis lama: UI, Auto-Pilot, otomasi, impor, API publik) dan kode deal (arah sebaliknya). Migrasi mengubah tahap lama menjadi deal tanpa kehilangan data.

## Uji
Field (nilai valid tersimpan, pilihan tak valid ditolak), relasi, varian, pesanan 2×XL + 1 produk + ongkir = Rp355.000, dibayar → LTV & stok benar, transisi ilegal ditolak, pipeline baru + deal → won, ubah tahap kontak → deal default ikut berubah.
