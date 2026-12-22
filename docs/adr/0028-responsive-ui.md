# ADR-0028 — Tata letak responsif & percakapan yang fokus

Status: diterima (2026-12-08)

## Konteks
Panel detail kontak selalu terbuka di Inbox, memakan ruang chat dan memotong tombol header.
Aplikasi dibuat dengan lebar tetap (sidebar, panel, grid) sehingga tidak terpakai di ponsel.

## Keputusan
1. **Percakapan dulu.** Panel detail tertutup secara bawaan. ≥ 1280px: kolom samping, pilihan
   buka/tutup disimpan di `localStorage` per pengguna (`omni.inbox.detail.<userId>`).
   < 1280px: drawer (ponsel: layar penuh) yang selalu mulai tertutup.
2. **Aksi cepat** (tahap, status prospek, penangan, tag, catatan) ada di baris di bawah header,
   memakai endpoint yang sama dengan panel detail dan mengikuti izin ADR-0027.
3. **Header mengukur dirinya** (`ResizeObserver`), bukan lebar layar, karena daftar dan panel ikut
   memakan ruang. Aksi yang tidak muat pindah ke menu "⋯". CSS container query tidak dipakai di sini
   karena `container-type` mengubah acuan posisi elemen `fixed` di dalamnya.
4. **Satu kumpulan primitif** di `components/layout.tsx` (`Popover`, `SidePanel`, `useMediaQuery`,
   `useElementWidth`). `Modal`, popover, dan drawer dirender lewat portal; di ponsel menjadi sheet.
5. **Breakpoint:** < 640 popover → sheet; < 768 bilah navigasi bawah, satu kolom, tabel → kartu atau
   geser mendatar; ≥ 1280 panel detail menempel.
6. **Menu modul** (Pengaturan, AI, Otomasi, Kampanye) memakai utilitas `module` / `subnav` /
   `module-body` di `index.css`.

## Konsekuensi
- Modul baru memakai utilitas di atas; jangan menambah sidebar `w-56` atau grid formulir tanpa
  awalan `sm:`.
- Modal di dalam menu yang menutup diri saat klik di luar harus melepas pendengarnya selama modal
  terbuka (portal membuat klik di modal terhitung "di luar").
- Aturan target sentuh global (`index.css`) berada di `@layer components` agar utilitas tetap menang.
