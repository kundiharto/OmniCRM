# Panduan desain Omni CRM

Rujukan: Attio, Linear, Cal.com. Keputusan: [ADR-0033](adr/0033-modern-saas-design-system.md).
Semua token & utilitas ada di `apps/web/src/index.css`; komponen di `apps/web/src/components/ui.tsx`
dan `layout.tsx`.

## Warna
| Peran | Kelas |
|---|---|
| Latar aplikasi | `bg-slate-50` |
| Kartu, panel, bilah | `bg-white` + `border-slate-200` |
| Judul & nama utama | `text-slate-900` |
| Teks isi (bawaan `body`) | `text-slate-600` |
| Metadata, placeholder | `text-slate-400` / `text-slate-500` |
| Aksen (aksi utama & aktif) | `indigo-600`, latar aktif `indigo-50` |

Jangan memakai hitam pekat atau blok warna solid selain `btn-primary` dan penanda kecil
(angka belum dibaca, titik status, sakelar, tanggal hari ini).

## Garis, bayangan, ruang
- Hairline 1px `border-slate-200`; pemisah baris `border-slate-100`.
- Bayangan hanya untuk elemen melayang (`shadow-lg`/`shadow-xl`). Kartu tidak berbayang.
- Halaman: utilitas `page` (16/24/32px). Kartu: `p-4`. Jarak antarblok: `gap-3`/`gap-4`.

## Tipografi
Inter (disertakan lewat `@fontsource-variable/inter`), cadangan font sistem. Judul halaman `text-xl font-semibold`; header kartu/dialog
`text-sm font-semibold`; isi tabel `text-sm`; label kecil `label` / `text-xs`.
Angka sudah `tabular-nums` secara global.

## Komponen
| Kebutuhan | Pakai |
|---|---|
| Tombol | `btn-primary`, `btn-outline`, `btn-ghost`, `btn-danger`, `btn-success`, `btn-warning` |
| Isian | `input`, `label` |
| Kartu | `card` |
| Badge status | `badge tone-{slate,indigo,emerald,amber,red,sky,violet,orange,pink,teal,rose}` |
| Badge warna dari data | `badge tone-custom` + `style={{ '--tone': warna } as CSSProperties}` |
| Pil filter | `chip-on` / `chip-off` |
| Menu samping modul | `nav-item` + `nav-item-on` / `nav-item-off` di dalam `subnav` |
| Tab garis bawah | `border-b-2`, aktif `border-indigo-600 text-indigo-700` |
| Dialog / drawer / popover | `Modal`, `SidePanel`, `Popover` |
| Kosong / muat | `Empty`, `ListSkeleton`, `PageSkeleton`, utilitas `skeleton` |

## Petunjuk & keadaan kosong (ADR-0034)
- Jangan menulis "buka menu X → Y". Beri tombol: `Empty actions`, `ActionHint`, atau `HintActions`.
- Error API yang bisa ditindaklanjuti: `hintError()` di server; sebaris di web pakai `ErrorHint`.
- Selalu isi `perm`; tanpa izin komponen menampilkan siapa yang bisa.
- Deep link `?do=` (`useDeepLink`) hanya membuka form, tidak menyimpan.

## Interaksi & ikon
- Transisi 150ms sudah diterapkan global pada tautan, tombol, tab, baris, dan isian.
- Ikon Lucide outline; ketebalan 1.75 diatur global (`.lucide`), tidak perlu `strokeWidth`.
- Hormati `prefers-reduced-motion` (sudah global).
- Responsif mengikuti [ADR-0028](adr/0028-responsive-ui.md); periksa 375 / 768 / 1280px.
