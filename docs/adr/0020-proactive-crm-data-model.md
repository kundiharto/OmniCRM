# ADR-0020: Model data CRM proaktif (field dinamis, relasi keluarga, pesanan, multi-pipeline)

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Keputusan
1. **Field dinamis kontak**: definisi di `contact_field_defs` (kunci, label, 12 tipe — teks/teks panjang/angka/nominal/tanggal/pilihan/pilihan ganda/ya-tidak/URL/email/telepon/media sosial — opsi, wajib, urutan, grup, placeholder, keterangan, tampil di daftar/panel, paket preset Indonesia); nilai tetap di `contacts.custom_attrs` (JSONB) — tanpa ALTER TABLE saat admin menambah field. Tipe `date` dapat dipakai segmentasi ("bulan ulang tahun").
2. **Relasi keluarga**: `contact_relationships` (kontak utama, nama, hubungan: pasangan/anak/orang tua/saudara/lainnya, tanggal lahir/momen penting + label momen, catatan, opsional `related_contact_id` bila juga kontak CRM).
3. **Katalog**: `products` (sudah ada) + `product_variants` (SKU, nama varian, harga, stok). Produk & varian tetap menjadi sumber jawaban AI (pencarian produk, ADR-0012), tidak diduplikasi ke KB.
4. **Pesanan**: `orders` + `order_items` (snapshot nama & harga). Status: draft → confirmed → paid → shipped → completed / cancelled. Dibuat dari panel chat, formulir pesanan (Fase 6), atau API. **LTV** & total belanja dihitung dari pesanan `paid/shipped/completed` (diturunkan, bukan disimpan manual).
5. **Multi-pipeline**: `pipelines` + `pipeline_stages.pipeline_id` + `deals` (kontak, pipeline, tahap, judul, nilai, status open/won/lost, tautan pesanan). Pipeline lama dimigrasikan menjadi pipeline default "Penjualan"; `contacts.pipeline_stage_id` lama dikonversi menjadi deal dan **tetap dipertahankan sebagai cermin** deal terbaru di pipeline default (trigger DB `contacts_mirror_default_deal`), agar fitur lama — kampanye, Auto-Pilot, filter kontak — tidak berubah. Kanban per pipeline.
6. **Atribusi**: `orders.attribution` & `deals.attribution` diisi otomatis (last-touch 14 hari) dari pesan kampanye/lifecycle terakhir yang diterima kontak.
7. **Tugas & pengingat**: memakai `tasks` (Fase 4) — ditambah pembuatan dari panel chat & dari kartu ekstraksi AI.

## Terkait
ADR-0006, ADR-0015, ADR-0021, ADR-0022
