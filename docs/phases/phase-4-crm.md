# Fase 4 — CRM lanjutan

- **Status:** Selesai diimplementasikan (2026-12-07).
- **ADR:** 0006 (unifikasi & merge manual), 0015 (consent)

## Fitur
| Fitur | Implementasi |
|---|---|
| **Status prospek** | Tabel `lead_statuses` per workspace; default Baru/Cold/Warm/Hot/Pelanggan dibuat otomatis; admin dapat mengubah (`PUT /api/lead-statuses`). Terpisah dari tahap pipeline deal. |
| **Tugas & pengingat** | Tabel `tasks` (judul, catatan, tenggat, assignee, kontak/percakapan). Halaman **Tugas** (Terlambat/Hari ini/Mendatang), tunda 1 hari, bagian "Tindak lanjut" di panel kontak. Worker mengirim pengingat realtime (toast + notifikasi browser bila diizinkan) saat tenggat tiba — satu kali per tugas (`reminded_at`), aman dari duplikasi bila worker lebih dari satu (kunci Redis + `FOR UPDATE SKIP LOCKED`). |
| **Impor kontak** | CSV (kutip, `,` `;` tab), Excel `.xlsx`, atau tabel tempel. Pemetaan kolom otomatis dengan koreksi manual, pratinjau, kode negara untuk nomor berawalan 0. Kontak yang sudah ada **hanya diisi field kosong**, tidak ditimpa. Kolom persetujuan hanya berlaku bila pengimpor mencentang atestasi; kontak `opted_out` tidak pernah dikembalikan ke `opted_in` oleh impor (ADR-0015). Maks 5.000 baris per impor. |
| **Persetujuan (consent)** | `contacts.consent_status` sebagai default untuk semua channel + `contact_identities.consent_status` sebagai override per channel (sesuai ADR-0015). Dapat diubah manual dari panel kontak (tercatat sumber & waktunya). |
| **Katalog produk** | Tabel `products` (fisik/digital/layanan, harga, mata uang, deskripsi, foto, stok, info pendukung, aktif). Halaman **Katalog**; tombol 📦 di composer mengirim info produk + foto ke pelanggan. |
| **Gabung kontak** | Manual dari panel kontak (cari kontak lain) atau dari **Saran gabung** (email sama, nomor sama, nama sama). Identitas, percakapan, tugas, tag dipindah; field kosong diisi; status opt-out selalu menang. **Dapat dibatalkan** dari log (`contact_merge_log`). Kontak lama yang dibuka diarahkan ke kontak hasil gabung. |
| **Papan pipeline** | Halaman **Pipeline** (kanban) dengan seret-lepas antar tahap, total nilai deal per kolom, kartu berisi status prospek, tag, pemilik. `contacts.deal_value`. |
| **Halaman Kontak** | Daftar dengan pencarian, filter (status prospek, tahap, tag, persetujuan), paginasi, panel detail di kanan, buat kontak manual. |

## Uji yang dijalankan
Status default terbentuk; impor 5 baris (1 baru, 3 diperbarui, 1 ditolak karena tanpa nomor/email); consent hanya bila diatestasi; gabung → identitas/tag/field berpindah, ID lama diarahkan; batal gabung mengembalikan semua; papan pipeline menghitung total; pengingat tugas terkirim sekali; SKU ganda → 409; parser CSV/TSV/titik koma & tebakan kolom.
