# ADR-0029 — Alamat berjenjang & referensi wilayah Indonesia

Status: diterima (2026-12-08)

## Konteks
Alamat diisi sebagai teks bebas ("Bandung", "Kota Bdg", "bandung kota"), sehingga segmen dan kampanye
berdasarkan wilayah meleset. Dibutuhkan satu daftar resmi dan satu cara mengisi di semua form.

## Keputusan
1. **Referensi global** di tabel `regions` + `region_meta`: tanpa `workspace_id`, tanpa RLS
   (`omni_app` hanya boleh membaca), tidak menjadi model Aksi Otomatis. Kunci = kode Kemendagri
   bertitik (`32.73.02.1004`). Karena hierarkis, filter provinsi/kota/kecamatan cukup mencocokkan
   awalan kode.
2. **Sumber data** (disalin ke repo sebagai `packages/db/data/wilayah-id.tsv.gz`, lisensi MIT):

   | Isi | Sumber | Versi (commit, tanggal) |
   |---|---|---|
   | Kode & nama wilayah | [cahyadsn/wilayah](https://github.com/cahyadsn/wilayah) | `c2eff0881e`, 2026-11-10 |
   | Kode pos per kelurahan/desa | [cahyadsn/wilayah_kodepos](https://github.com/cahyadsn/wilayah_kodepos) | `ba8497156c`, 2026-07-17 |

   Isi: 38 provinsi, 514 kab/kota (416 + 98), 7.285 kecamatan, 83.762 kelurahan/desa, semuanya
   berkode pos, tanpa kode yatim. Dasar hukum menurut header berkas data: Kepmendagri
   No. 300.2.2-2138 Tahun 2025; README repositori menyebut pemutakhiran No. 300.2.2-2430 Tahun 2025.
   Keduanya **belum dicocokkan dengan dokumen resmi JDIH**, dan kode pos berasal dari komunitas,
   bukan Pos Indonesia.
3. **Impor idempoten** dijalankan `npm run db:migrate` (dilewati bila versi sama; paksa dengan
   `--force-regions`). Kode yang hilang pada versi baru ditandai `active = false`, tidak dihapus.
4. **Penyimpanan alamat**: kolom `country_code`, `region_code` (FK), `postal_code`; nama kanonik dan
   jalan tetap di `custom_attrs` (`provinsi`, `kota`, `kecamatan`, `kelurahan`, `kode_pos`, `alamat`,
   `patokan`, `negara`) agar variabel pesan `{{kota}}` dan aturan lama tetap jalan. Pesanan menyimpan
   snapshot `shipping_*`; alamat usaha di `workspaces.settings.address`.
5. **Satu pintu tulis** (`services/address.ts`) untuk editor, field profil, impor, API publik, Aksi
   Otomatis, formulir chat, dan gabung kontak. Indonesia: wilayah di luar referensi atau kode pos yang
   tidak sesuai ditolak (400). Wilayah boleh sebagian (mis. hanya sampai kota). Negara lain: teks bebas.
6. **Tidak menebak.** Nama ambigu ("Bandung" = Kota atau Kabupaten) hanya dipetakan ke leluhur bersama
   dan dilaporkan. Teks lama disalin ke `contacts.address_legacy` sebelum diubah.
7. **Konvensi untuk modul baru:** kolom bernama `region_code` / `*_region_code` otomatis tampil sebagai
   tipe *wilayah* di Aksi Otomatis (operator *berada di wilayah* / *di luar wilayah*). Tulisan ke kolom
   itu divalidasi; modul baru sebaiknya menambah FK ke `regions.code`.

## Konsekuensi
- Integrasi lama yang mengirim nama wilayah salah lewat API publik kini menerima 400.
- Impor CSV tetap membuat kontak; alamat yang tidak cocok dilaporkan per baris dan disimpan sebagai
  teks lama (saring "Alamat perlu dicek").
- Variabel `{{provinsi}}` memakai nama resmi, mis. "Daerah Khusus Ibukota Jakarta".
- Tabel referensi ± 78 MB beserta indeks.
- Memperbarui data: lihat `scripts/ops/build-region-data.py`.
- Belum ditangani: penggabungan/pemekaran wilayah (kontak berkode lama tidak dipindahkan otomatis),
  alamat yang tertulis di catatan pesanan lama (tidak diurai), dan tarif ongkir per wilayah.
