# Fase 34 — Pencarian menu global (ADR-0044)

Command palette untuk menemukan menu, halaman, dan opsi pengaturan berdasarkan nama maupun deskripsi.

## Cara pakai
- Tekan **Ctrl+K** (Windows/Linux) atau **⌘K** (Mac), atau klik ikon 🔍 di rel samping (ponsel: *Lainnya → Cari menu*).
- Ketik nama/isi menu, mis. `ongkir`, `jam tenang`, `kata sandi`. Salah ketik & sinonim ringan tetap ditemukan.
- ↑/↓ memilih, **Enter** membuka, **Esc** menutup. Memilih *opsi pengaturan* membuka Konfigurasi, menggulir, dan menyorot opsi itu.

## Yang dibangun
| Area | Berkas |
|---|---|
| Indeks & mesin cari (murni) | `packages/shared/src/menu-index.ts` |
| UI palette + pintasan | `apps/web/src/components/CommandPalette.tsx`, tombol di `App.tsx` |
| Deep link opsi | `apps/web/src/pages/ConfigSettings.tsx` (`?key=`) |
| Tes | `apps/web/test/menu-search.test.tsx` (indeks ↔ kode, izin, sinonim, salah ketik, sorotan) |

## Merawat indeks
Halaman/tab baru → tambahkan satu entri di `MENU_PAGES` (nama, deskripsi, kata kunci, izin sama dengan penjaga menu). Parameter Konfigurasi baru otomatis ikut. `npm run test:web` mengingatkan bila ada yang terlewat.
