# Berkontribusi

Terima kasih sudah tertarik membantu Omni CRM. Bahasa proyek ini Indonesia: antarmuka, dokumen, komentar kode, dan pesan commit.

## Menyiapkan

Ikuti [Mulai cepat](README.md#mulai-cepat) di README. Channel **Simulator** cukup untuk mencoba hampir semua alur tanpa nomor WhatsApp.

## Sebelum mengirim pull request

```bash
npm run typecheck
npm run build:web
npm test
```

- `npm test` membutuhkan API yang sedang berjalan (`npm run dev`) dan memakai database di `.env`. Tes membuat workspace sementara lalu menghapusnya. **Jangan arahkan ke database produksi.**
- Tes yang mengimpor `apps/api/src/context.ts` membuka koneksi Redis dan Postgres. Tutup di `after()`, kalau tidak prosesnya tidak selesai.
- GitHub menjalankan pemeriksaan yang sama di setiap pull request.

## Aturan perubahan

- **Keputusan arsitektur** dicatat sebagai [ADR](docs/adr/README.md). Mengubah keputusan lama berarti menulis ADR baru.
- **Modul baru** wajib terdaftar di registry fitur; ikuti [checklist](docs/feature-checklist.md). Tes gagal bila rute, halaman, izin, atau tabel belum terdaftar.
- **Skema database** diubah di `packages/db/src/schema.ts`, lalu `npm run db:generate`. Migrasi yang sudah dirilis tidak diedit.
- **Tampilan** mengikuti [panduan desain](docs/design.md). Layar baru perlu petunjuk yang jelas bagi pengguna.
- Jangan sertakan `.env`, dump database, sesi WhatsApp, atau data pelanggan, termasuk di tangkapan layar.
- Satu pull request untuk satu hal, dengan pesan commit singkat.

Menemukan celah keamanan? Jangan buka issue publik, ikuti [SECURITY.md](SECURITY.md).
