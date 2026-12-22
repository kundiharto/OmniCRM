# ADR-0023: Data governance, penghapusan aman & audit trail

- **Status:** Accepted
- **Tanggal:** 2026-12-07
- **Regulasi acuan:** UU No. 27/2022 (PDP), GDPR (hak penghapusan, minimisasi data)

## Keputusan
1. **Hak hapus per peran (RBAC)**
   | Aksi | Agent | Supervisor | Admin |
   |---|---|---|---|
   | Tarik pesan keluar miliknya (hapus untuk semua, ≤ 2 hari, channel yang mendukung) | ✅ | ✅ | ✅ |
   | Soft delete pesan/percakapan → Sampah (alasan wajib) | — | ✅ | ✅ |
   | Pulihkan dari Sampah | — | — | ✅ |
   | Hapus permanen (konfirmasi ulang password) | — | — | ✅ |
   | Anonimkan kontak | — | — | ✅ |
   | Atur retensi Sampah otomatis | — | — | ✅ |
   Pesan yang ditarik **tidak hilang** dari CRM: ditandai "Pesan ditarik oleh [nama]" (isi asli tetap untuk audit, ADR-0016).
2. **Soft delete**: kolom `deleted_at`, `deleted_by`, `deletion_reason` di `conversations` dan `contacts`. Pada `messages`, `deleted_at` sudah bermakna "ditarik/dihapus untuk semua" (ADR-0016), sehingga Sampah pesan memakai `trashed_at`, `trashed_by`, `trash_reason`, dan penarik pesan dicatat di `revoked_by`. Semua daftar & pencarian menyaring baris terhapus; folder **Sampah** menampilkannya.
3. **Hapus permanen**: hanya dari Sampah, oleh admin, dengan verifikasi ulang password (bukan sesi saja). **Ditolak** untuk kontak yang punya pesanan atau deal *won* — gunakan **Anonimkan**.
4. **Anonimkan kontak** (satu transaksi): nama → "Anonim-xxxx", hapus nomor/email/perusahaan/catatan/field kustom/avatar/identitas channel, relasi keluarga, isi & lampiran pesan (diganti penanda), percakapan; angka pesanan/deal & tanggal **dipertahankan** di bawah label anonim sehingga omzet & LTV tetap benar. Tidak dapat dibatalkan.
5. **Retensi**: auto-purge Sampah setelah N hari (default 30, dapat diatur admin) — memakai jalur hapus permanen yang sama (tetap tidak menghapus kontak bertransaksi; kontak itu dianonimkan).
6. **Audit log immutable**: tabel `audit_logs` *append-only* — trigger database menolak `UPDATE`/`DELETE`, aplikasi tidak menyediakan API ubah/hapus. Isi: aktor, peran, aksi, jenis & ID target, alasan, metadata, IP, waktu. Dicatat untuk: tarik pesan, soft delete, restore, purge, anonimisasi, perubahan retensi, serta aksi sensitif lain (hapus API key, ubah peran). Halaman **Audit Log** hanya untuk admin.
   - Retensi data operasional (ADR Fase 10) tidak menyentuh `audit_logs`.

## Konsekuensi
- Pemulihan dari Sampah mengembalikan percakapan & pesan apa adanya.
- Penghapusan permanen tetap meninggalkan jejak di audit log (tanpa PII isi pesan).

## Terkait
ADR-0004, ADR-0006, ADR-0016, ADR-0020
