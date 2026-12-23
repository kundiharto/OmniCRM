# Panduan untuk agen AI & kontributor

Bahasa proyek: Indonesia, untuk UI, dokumen, komentar kode, dan pesan commit. Aturan umum ada di [CONTRIBUTING.md](CONTRIBUTING.md).

## Peta kode

| Lokasi | Isi |
|---|---|
| `apps/api/src/routes` | Rute internal untuk UI |
| `apps/api/src/api-v1` | API publik `/api/v1` |
| `apps/api/src/services` | Logika bisnis, dipakai UI dan API publik |
| `apps/web/src` | React; helper kelas di `index.css`, aturan tampilan di [docs/design.md](docs/design.md) |
| `apps/worker`, `apps/wa-gateway` | Pengiriman latar; pemegang sesi WhatsApp |
| `packages/shared` | Kontrak bersama: izin, fitur, event, label |
| `packages/db` | Skema Drizzle dan migrasi |

## Perintah

```bash
npm run typecheck
npm run test:api-v1        # API publik; butuh API berjalan dan WEBHOOK_EGRESS_MODE=open
npm run test:web
npm run test:erp-panel     # panel ClickERP dengan server tiruan; butuh API berjalan dan ERP_PANEL_PRIVATE_HOSTS=127.0.0.1
npm test                   # semua; butuh API berjalan
npm run generate:openapi   # setelah mengubah endpoint, skema, scope, atau event
```

Di komputer pengembang, menyimpan berkas di `packages/*` me-restart gateway WhatsApp yang mungkin tersambung ke nomor nyata. Uji perubahan besar di salinan repo dengan database, Redis, dan port sendiri. Tes tidak boleh mengirim ke pelanggan nyata.

## Menambah endpoint `/api/v1`

1. Deklarasikan dengan `route()` di `apps/api/src/api-v1/`. Jangan memakai `app.get`/`app.post` langsung.
2. Wajib diisi: `operationId`, `tag`, `summary`, `description`, `scope`, skema `body`/`query`/`data` dengan contoh. Pakai `z.strictObject` untuk masukan.
3. `POST` yang membuat data atau mengirim pesan: `idempotent: true`.
4. Panggil service yang ada, atau `c.internal()` untuk rute internal. Jangan menulis ulang aturan bisnis.
5. Periksa izin dengan `c.need()` dan batasi ke workspace serta cakupan data pembuat kunci. Tambahkan tes isolasi antar-workspace.
6. Jangan memanggil model AI.
7. Perubahan yang merusak tidak boleh masuk `v1`.
8. Jalankan `npm run generate:openapi`, lalu sertakan perubahan di `docs/api`.

## Menambah event webhook

1. Daftarkan di `WEBHOOK_V1_EVENTS` (`packages/shared/src/api-v1.ts`).
2. Perubahan data: tambahkan ke trigger lewat migrasi baru. Kejadian tanpa perubahan data: panggil `emitV1`.
3. Bangun isinya dengan serializer di `api-v1/entities.ts`, lalu tambahkan tes di `api-v1.test.ts`.

## Serah terima AI ke manusia

- Selalu lewat `services/handover.ts`. Jangan menulis catatan handover sendiri.
- Alasan baru: tambahkan kode di `HANDOVER_REASONS` (`packages/shared/src/handover.ts`). Kode dipilih oleh aturan, bukan model.
- Pil dan kartu tidak boleh terkirim ke pelanggan. Selama serah terima aktif, AI tidak membalas.

## Panel ERP di chat

- Data ClickERP tidak boleh masuk tabel, log, atau audit. Field baru ditambahkan di [kontrak](docs/clickerp_panel_contract.md), lalu di `services/clickerp-panel.ts`; yang tidak disebut di sana dibuang.
- Identitas selalu dari sesi, hak selalu dari ClickERP. Jangan menebak peran dari Omni CRM.

## Selalu

- Migrasi yang sudah dirilis tidak diedit.
- Modul baru terdaftar di `packages/shared/src/features.ts` ([checklist](docs/feature-checklist.md)) dan punya petunjuk di layarnya. Isian draf maksimal 5 kolom wajib.
- Jangan menaruh rahasia, isi database, data pelanggan, atau nama produk pesaing di repo ini.
- Catat perubahan yang terasa oleh pengguna di [CHANGELOG.md](CHANGELOG.md).
