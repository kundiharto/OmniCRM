# ADR-0036: Konfigurasi Terpusat (menu Pengaturan → Konfigurasi)

- **Status:** Accepted
- **Tanggal:** 2026-12-12

## Konteks
Pemilik bisnis berubah pikiran: batas frekuensi promosi, jam tenang, masa simpan data, teks pesan otomatis — semuanya tertanam sebagai konstanta (`const FREQ_CAP_PER_WEEK = 3`), env (`RETENTION_*_DAYS`) atau form ad hoc per modul. ADR-0035 sudah membuktikan pola "saklar + ambang per workspace, dijepit ke rentang aman, kembalikan bawaan" untuk efisiensi AI. Kebutuhannya kini seluruh aplikasi, tanpa membuat 50 form berbeda.

## Keputusan
Satu **registry parameter terdeklarasi** + satu tabel nilai + satu layanan + satu API + satu UI generik.

| Lapisan | Lokasi | Peran |
|---|---|---|
| Registry | `packages/shared/src/settings.ts` (`SETTINGS_REGISTRY`, `SETTING_GROUPS`, `LINKED_SETTINGS`) | Satu-satunya tempat mendeklarasikan parameter: kunci `modul.nama`, tipe (`number`/`boolean`/`select`/`text`), bawaan, min/maks/langkah, satuan, deskripsi, grup, izin pengubah (`perm`), `live`, `risk`, pratinjau dampak (`impact`), env lama (`env`). Fungsi murni `coerceSetting` (validasi + jepit), `resolveSetting`, `matchesSetting`, `renderImpact` — dipakai server **dan** web. |
| Penyimpanan | tabel `app_settings (workspace_id, key, value jsonb, updated_by, updated_at)` PK (workspace, key); `app_settings_history` append-only (lama → baru, siapa, `set`/`reset`). Migrasi 0039, non-breaking. | Hanya nilai yang **berbeda dari bawaan** disimpan: menyetel ulang ke bawaan menghapus baris → indikator "Diubah dari bawaan" selalu akurat. |
| Layanan | `packages/db/src/app-settings.ts` → `createSettingsService(db)`; instance `settings` di `apps/api/src/context.ts` dan `apps/worker/src/context.ts` | `get(ws, key)` ber-cache (TTL 15 dtk, invalidasi lokal saat tulis); `set`/`reset` atomik (transaksi) + riwayat; kunci tak terdaftar = error programmer; nilai rusak/DB gagal → **bawaan** (tidak pernah menjatuhkan pemanggil). Urutan nilai: baris DB (valid, dijepit) → env lama (bila didaftarkan) → bawaan registry — deployment lama tidak berubah perilaku. |
| API | `apps/api/src/routes/settings.ts`: `GET /settings/config` (definisi + nilai + bawaan + `changed` + tautan), `PATCH /settings/config` `{values}`, `POST /settings/config/reset` `{keys\|group}`, `GET /settings/config/history?key=` | Generik: menambah parameter **tidak** mengubah route. Validasi tipe & penjepitan di server; tipe salah/kunci asing → 400 dan tidak ada yang tersimpan (atomik). Tiap perubahan juga masuk `audit_logs` (`settings.update`/`settings.reset`, ADR-0023). |
| RBAC (ADR-0027) | izin baru `config.view` (admin & supervisor) dan `config.manage` (admin). Parameter dapat punya `perm` tambahan: mis. retensi bisa diubah pemegang `governance.settings` walau tanpa `config.manage`. | Daftar menandai `editable` per parameter; tanpa hak → "Hanya lihat". |
| UI | `apps/web/src/pages/ConfigSettings.tsx` (Pengaturan → Konfigurasi) | Dirender **sepenuhnya dari registry**: pencarian, chip grup, lencana "Diubah dari bawaan", "hati-hati" untuk `risk: 'careful'` (konfirmasi sebelum simpan), pratinjau dampak, peringatan penjepitan, Kembalikan bawaan per parameter / per grup, riwayat, bilah simpan lengket (mobile-friendly, 375px diperiksa), tautan ke panel yang sudah ada. |

### Hubungan dengan pengaturan yang sudah ada (tidak ganda)
Sumber kebenaran tetap di panelnya: efisiensi AI (`ai_policies.data.efficiency`, ADR-0035), notifikasi (`notification_settings`, ADR-0030), kebijakan keamanan (`workspaces.settings.security`), orkestrasi/SLA/routing (`orchestration_settings`), pipeline, tipe acara kalender, field kontak, alur persetujuan. Menu Konfigurasi **menautkan** ke sana (`LINKED_SETTINGS`, ditampilkan menurut izin) sehingga pemilik punya satu pintu masuk tanpa dua tempat mengubah hal yang sama.

### Yang SENGAJA tidak dijadikan pengaturan
Rahasia/kunci (`APP_ENCRYPTION_KEY*`, token, VAPID, `METRICS_TOKEN`, kredensial), mode egress/SSRF, TTL token & cookie sesi, rate-limit login/booking publik per IP, panjang token, hash, trigger append-only, port/URL infrastruktur (`DATABASE_URL`, `REDIS_URL`, `API_PORT`), interval poller internal (`NOTIF_SCAN_MS`), kunci kunci-Redis (TTL lock). Alasan: melemahkan/salah-setel membuka celah atau merusak konsistensi. Parameter "hati-hati" (OTP, batas aksi grup, kedalaman rantai otomasi) punya rentang sempit dan peringatan. Tes `settings-unit` menolak kunci yang bernuansa rahasia di registry.

## Cara menambah parameter (checklist 3 langkah)
1. **Deklarasi** — tambah satu entri di `SETTINGS_REGISTRY` (`packages/shared/src/settings.ts`). Bila grup baru, tambahkan ke `SETTING_GROUPS`. Contoh:
   ```ts
   num({ key: 'campaign.freqCapPerWeek', group: 'kampanye', label: 'Maks. pesan promosi per pelanggan / minggu',
         description: '…', default: 3, min: 1, max: 50, unit: 'pesan/minggu', live: true, risk: 'careful',
         impact: 'Satu pelanggan menerima paling banyak {v} pesan promosi dalam 7 hari (bawaan {d}).' }),
   ```
   `default` **harus** sama dengan nilai lama di kode (perilaku bawaan tak berubah). Bila sebelumnya dari env, isi `env`.
2. **Pakai** — di tempat nilai dibutuhkan: `await settings.get(workspaceId, 'campaign.freqCapPerWeek')` (`settings` dari `context.ts` api/worker; untuk teks: `settings.get<string>(…)`). Hapus konstanta lama.
3. **Tes** — `npm test` (registry diuji otomatis: kunci unik, bawaan dalam rentang, izin valid, tak ada kunci rahasia). Tidak perlu mengubah UI, API, atau migrasi.

Parameter yang tipenya belum ada (mis. daftar kata/aturan terstruktur) cukup diwakili `text` multiline dahulu; tipe baru ditambah di `SettingType` + `coerceSetting` + `Control` (web).

## Inventaris & status migrasi
Lihat [phase-28](../phases/phase-28-konfigurasi-terpusat.md) (tabel lengkap: parameter, lokasi, bawaan, kategori, layak?, status).

## Konsekuensi
- Nilai efektif berubah dalam ≤ 15 detik di tiap proses (cache per proses); di proses yang menyimpan, langsung.
- Retensi kini **per workspace** (sebelumnya global); batas bawah 7 hari menggantikan 1 hari. Env `RETENTION_*_DAYS` tetap menjadi bawaan efektif.
- `RETENTION` di `services/ops.ts`, `NO_SHOW_AFTER_MIN` di `@omni/shared`, dan konstanta lain yang dimigrasi dihapus/dialihkan; jam tenang kampanye dipindah ke `services/quiet-hours.ts` (murni, teruji) dan mendukung jendela yang melewati tengah malam maupun dinonaktifkan (mulai = selesai).
- Sengaja tidak ada Redis pub/sub invalidasi — sederhana dan cukup untuk parameter yang jarang berubah.
