# ADR-0044: Pencarian menu global (command palette)

- **Status:** Accepted
- **Tanggal:** 2026-12-14
- **Dasar:** [ADR-0036](0036-centralized-configuration.md) (registry Konfigurasi), [ADR-0041](0041-registry-fitur-izin-terpantau.md) (registry fitur & izin), [ADR-0034](0034-actionable-hints.md) (tautan dalam `?do=`), [ADR-0027](0027-organization-access-control.md) (izin).

## Konteks
Menu aplikasi sudah > 80 halaman/tab dan > 100 parameter Konfigurasi; pengguna sulit menemukan letak sebuah menu atau opsi (mis. "di mana mematikan cek ongkir AI?").

## Keputusan
**Palette pencarian global** (Cmd/Ctrl+K, tombol 🔍 di rel samping, dan kolom "Cari menu" di lembar *Lainnya* pada ponsel).

| Butir | Keputusan |
|---|---|
| Sumber data | SATU indeks di `packages/shared/src/menu-index.ts`: **halaman & tab** (`MENU_PAGES`: nama, deskripsi, sinonim, izin), **opsi pengaturan** (diturunkan otomatis dari `SETTINGS_REGISTRY` + `SETTING_GROUPS`, jadi parameter baru otomatis dapat dicari), **aksi cepat** (`MENU_ACTIONS`, memakai `?do=` ADR-0034). |
| Anti-basi | Tes `apps/web/test/menu-search.test.tsx` memindai kode web: setiap tautan menu (`NAV` di App.tsx, `NavLink` di Settings/AI/Automation/Campaigns/Calendar) HARUS punya entri indeks dan sebaliknya; izin entri harus sama dengan `features.ts → menu` dan dengan pagar `can()` di Settings.tsx; tiap aksi cepat menunjuk halaman terdaftar & niat `useDeepLink` yang nyata. |
| Pencarian | Dinormalkan (huruf kecil, tanpa diakritik), pelepasan akhiran ringan (-nya, -lah, -kah, -kan, -an), kelompok sinonim (ongkir ↔ pengiriman ↔ kurir, sandi ↔ password, …), toleran salah ketik (Damerau-Levenshtein ≤ 1/2 menurut panjang kata), semua kata kueri harus cocok (AND). Bobot: nama > sinonim/kata kunci > jalur menu > deskripsi; judul pendek yang pas lebih tinggi. Tanpa dependensi/pustaka baru, berjalan sepenuhnya di klien. |
| Tampilan | Hasil dikelompokkan *Halaman · Opsi pengaturan · Aksi cepat*, dengan jalur menu (breadcrumb), cuplikan deskripsi di sekitar kata cocok, kata cocok ditebalkan. Kueri kosong → pintasan terakhir dipakai (localStorage, hanya id entri) + halaman utama. |
| Deep link opsi | `/settings/config?key=<kunci>`: Konfigurasi mengosongkan filter, menggulir opsi ke tengah, memfokuskan kontrolnya, dan menyorotnya ±3,5 dtk (menghormati `prefers-reduced-motion`). Memilih opsi yang sama dua kali tetap menyorot (efek bergantung `location.key`). |
| Izin | Entri disembunyikan bila pengguna tak memegang SALAH SATU izin yang disyaratkan (sama dengan penjaga menu). Ini hanya UI; penegakan tetap di API. Opsi Konfigurasi butuh `config.view`. |
| Aksesibilitas | Pola *combobox* + *listbox* (`aria-activedescendant`), panah/Home/End(Ctrl)/Enter/Esc, fokus kembali ke pemicu saat ditutup, `aria-live` jumlah hasil; layar penuh pada ponsel, target sentuh ≥ 44 px. |

## Alternatif yang ditolak
- **Daftar menu manual kedua tanpa tes** — pasti basi. Ditolak; diganti turunan registry + tes pemindai.
- **Pencarian di server** — tidak perlu: indeks statis kecil (±150 entri), tanpa data pelanggan, dan izin sudah ada di klien.
- **Pustaka fuzzy pihak ketiga** (fuse.js dsb.) — sinonim & akhiran bahasa Indonesia tetap harus ditulis sendiri; tambahan dependensi tidak sebanding.

## Batasan
- Belum ada saklar "fitur mati" di runtime selain izin; entri untuk fitur yang dimatikan lewat Konfigurasi tetap tampil (tujuannya memang tempat menyalakannya).
- Isi data (kontak, percakapan, produk) tidak dicari — hanya menu, opsi, dan aksi. Pencarian data tetap di tiap modul.
- Menambah halaman/tab baru: tambahkan entri di `MENU_PAGES` (tes akan gagal bila lupa). Parameter Konfigurasi baru otomatis ikut.

## Terkait
`packages/shared/src/menu-index.ts` · `apps/web/src/components/CommandPalette.tsx` · `apps/web/src/pages/ConfigSettings.tsx` (deep link) · [Fase 34](../phases/phase-34-pencarian-menu-global.md)
