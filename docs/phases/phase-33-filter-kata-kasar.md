# Fase 33 — Filter kata kasar (ADR-0042)

Deteksi kata kasar bahasa Indonesia **tanpa AI** untuk pesan masuk, balasan agen/AI, dan grup WhatsApp, berbasis paket MIT
`indonesian-badwords@2.8.2` (versi dikunci). Lihat [ADR-0042](../adr/0042-filter-kata-kasar.md) untuk riset, lisensi & keputusan.

## Yang dibangun
| Area | Berkas |
|---|---|
| Mesin murni | `apps/api/src/services/profanity-engine.ts` (deteksi, tingkat, kata kustom/pengecualian, `decideOutbound`) |
| Lapisan workspace | `apps/api/src/services/profanity.ts` (pengaturan + kata dari DB, log, notifikasi, `screenInbound/Outbound/GroupText`) |
| API | `apps/api/src/routes/profanity.ts`: `GET /profanity/overview`, `POST/DELETE /profanity/terms`, `POST /profanity/check` |
| DB | `profanity_terms`, `profanity_events` (migrasi `0044_purple_unus`; additive) |
| Registry | izin `profanity.*` (`permissions.ts`), notifikasi `profanity.detected`, pengaturan grup "Filter kata kasar" (`settings.ts`), fitur `profanity` (`features.ts`), resep Aksi Otomatis, model `profanity_events` |
| Integrasi | `ingest.ts` (masuk), `outbound.ts` (keluar + konfirmasi/penahanan AI), `groups.ts` (aturan `profanity`), `routes/settings.ts` (cache) |
| UI | Pengaturan → **Kata kasar** (`ProfanitySettings.tsx`), Konfigurasi → Filter kata kasar, dialog konfirmasi & toast di `Composer.tsx`, penanda header di `ChatPanel.tsx`, aturan di editor grup (`AntiSpam.tsx`) |

## Cara pakai (admin/supervisor)
1. Pengaturan → Konfigurasi → *Filter kata kasar*: pilih tindakan pesan masuk/keluar, ambang tingkat, kecermatan.
2. Pengaturan → **Kata kasar**: tambah *kata kustom* (mis. nama pesaing, cakupan "pesan keluar") dan *pengecualian* (nama tempat/marga). Gunakan **Uji teks** untuk memeriksa kalimat/rancangan kampanye.
3. Grup WhatsApp: Otomasi → Anti-spam → Grup → centang aturan *Kata kasar*; pilih Pantau/Tindak seperti aturan lain.
4. Aksi Otomatis → Resep: *Pelanggan memakai kata kasar berat*, *Balasan keluar mengandung kata kasar/terlarang* (nonaktif sampai diaktifkan admin). Jalankan **Pindai ulang** di Aksi Otomatis bila model `profanity_events` belum muncul (dilakukan otomatis saat API boot).

## Memperbarui daftar kata (terkontrol)
```bash
npm install indonesian-badwords@<versi> --save-exact -w @omni/api
npx tsx --test apps/api/test/profanity-unit.test.ts
```
Baca CHANGELOG upstream, jalankan tes (termasuk positif palsu), lalu perbarui versi di ADR-0042 & `docs/THIRD_PARTY_NOTICES.md`.

## Tes
`apps/api/test/profanity-unit.test.ts` (15, mesin murni, termasuk positif palsu) dan `profanity-api.test.ts` (12, API + simulator,
workspace sementara dihapus di akhir). Registri fitur: `features-unit.test.ts`.

## Belum / catatan
- Form layanan publik & nama kontak sengaja tidak diperiksa (lihat ADR-0042).
- Penegakan blokir di klien hanya `confirm()` bawaan browser; penegakan sebenarnya di server (409).
- Keanggotaan "wilayah" (Jawa/Sunda) di data pustaka belum dipakai sebagai filter; kata daerah lain → kata kustom.
