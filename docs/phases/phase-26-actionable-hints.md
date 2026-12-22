# Fase 26 — Petunjuk yang bisa diklik

Keputusan: [ADR-0034](../adr/0034-actionable-hints.md). Tanpa migrasi database.

## Inventaris & perlakuan
| Area | Sebelumnya | Sekarang |
|---|---|---|
| Kalender & booking | "Belum ada jenis acara aktif ber-anggota. Buat di Kalender → Jenis acara." (3 dialog) | Buat jenis acara di tempat (terisi "Demo online 30 menit", Anda sebagai anggota); aktifkan / tambahkan saya bila sudah ada |
| | Daftar jenis acara kosong / tanpa anggota | Tombol contoh; "Tambahkan saya" |
| | Tidak ada slot | "Cek dua minggu berikutnya" |
| Inbox | "Belum diambil" | Tombol **Ambil** di daftar & bilah aksi chat |
| | Daftar kosong | Lihat yang belum diambil / semua / mulai percakapan / tambah channel |
| | Template WA kosong, produk kosong, AI tidak tersedia, channel terputus | Sinkronkan, tambah produk, tambah sumber AI, hubungkan |
| Kontak & panel | Kontak, field profil, relasi, pesanan, deal, alamat, NPWP, field "jabatan" | Tombol tambah/impor/isi langsung |
| Tugas, Pipeline, Katalog | Empty state tanpa langkah; "Tambah deal dari panel kontak" | Tombol buat; tautan ke Kontak |
| Kampanye | "Belum ada segmen — buat di tab Segmen", "…Pengaturan → Template Balasan", tanpa WA/tag/field tanggal, dijeda karena WA putus | Buat segmen / field di tempat, tautan, hubungkan |
| Otomasi | Auto-reply, alur, formulir, rekaman, Aksi Otomatis (resep, dijeda) | Buat / lihat resep / periksa / aktifkan lagi |
| AI | Sumber & dokumen kosong, mode routing, "terbitkan di menu Pengetahuan" | Tambah, ubah mode, buka Pengetahuan |
| Pengaturan | Channel, WhatsApp, anti-spam grup, notifikasi, tim, macro, divisi, pengguna, API key, webhook | Tombol/tautan langsung, `?focus=` menyorot channel |
| API | 409/400 berisi teks saja | `hint` untuk jenis acara, WhatsApp, template, Aksi Otomatis, peran, tahap pipeline, sumber AI |
| Notifikasi & email | Tautan ke halaman umum | Langsung ke channel / kampanye / pemakaian AI; email memuat URL preferensi |

Sengaja dibiarkan sebagai teks: status tanpa langkah (riwayat, log, analitik), instruksi di HP
(Perangkat tertaut), dan konfigurasi `.env` server (OAuth kalender).

## Deep link
| `do` | Halaman |
|---|---|
| `new-type`, `edit-type&id` | `/calendar/types` |
| `new-contact`, `import-contacts` | `/contacts` |
| `new-task` · `new-product` | `/tasks` · `/catalog` |
| `new-blast` · `new-sequence` · `new-segment` | `/campaigns/{blasts,sequences,segments}` |
| `new-autoreply` · `new-flow` · `new-form` | `/automation/{rules,flows,forms}` |
| `new-rule`, `edit-rule&id` | `/automation/actions` |
| `new-source` · `new-doc` | `/ai/{my-sources,workspace}` · `/ai/knowledge` |
| `add-channel&type`, `link-wa&id` (+ `?focus=id`) | `/settings/channels` |
| `new-field&type&label` | `/settings/fields` |
| `new-team` · `new-macro` · `new-api-key`, `new-webhook` | `/settings/{routing,macros,integrations}` |

## Uji
`npm test` (API + `test:web`), `npm run typecheck`, `npm run build:web`.
Berkas: `apps/api/test/hints*.test.ts`, `apps/web/test/action-hint.test.tsx`.
Diperiksa di browser: dialog booking → buat jenis acara, ambil percakapan, deep link field & channel,
simulasi AI tanpa sumber (ponsel), peran agent tanpa izin, aktifkan jenis acara satu-klik.
Belum dicoba di browser: hubungkan WhatsApp, sinkron template, aktifkan push (butuh perangkat/akun nyata).
