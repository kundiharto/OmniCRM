# ADR-0033 — Standar desain "Modern SaaS Minimalism"

Status: diterima (2026-12-08)

## Konteks
Setiap modul memilih warna, badge, bayangan, dan keadaan muat sendiri: rel navigasi gelap, blok warna
solid, avatar mencolok, tiga gaya menu samping, dan teks "Memuat…" yang berbeda-beda.

## Keputusan
1. **Token di satu tempat** (`apps/web/src/index.css`): font, warna garis, radius, bayangan, durasi
   transisi, ketebalan ikon, dan `tabular-nums`. Modul tidak menetapkan nilai sendiri.
2. **Latar off-white (slate-50), permukaan putih.** Hierarki dibentuk garis hairline, bukan bayangan.
   Bayangan hanya untuk yang melayang (dropdown, popover, modal, drawer, toast).
3. **Satu aksen: indigo**, hanya untuk aksi utama dan penanda aktif. Navigasi utama menjadi terang.
4. **Warna semantik selalu pastel** (`tone-*`); warna dari data pengguna memakai `tone-custom`.
   Violet dipertahankan sebagai tint lembut penanda fitur AI, bukan warna tombol.
5. **Keadaan kosong & muat** memakai `Empty`, `ListSkeleton`, `PageSkeleton`.

Panduan pemakaian: [docs/design.md](../design.md).

## Konsekuensi
- Mengubah tampilan seluruh aplikasi cukup lewat token/utilitas.
- `--color-slate-200` dan `--radius-xl/2xl` di-override: nilainya lebih lembut daripada bawaan Tailwind.
- Aturan `main .rounded-xl/.rounded-2xl` berbingkai → latar putih (utilitas `bg-*` tetap menang).
- Metadata `slate-400` berkontras rendah (± 2,6:1); jangan dipakai untuk informasi yang wajib terbaca.
- Font Inter disertakan dalam build (`@fontsource-variable/inter`, lisensi OFL-1.1, diimpor di `main.tsx`);
  tidak ada permintaan ke server font pihak ketiga, termasuk dari halaman booking publik.
