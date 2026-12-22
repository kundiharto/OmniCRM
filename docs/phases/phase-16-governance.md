# Fase 16 — Data governance, penghapusan aman & audit trail

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0023 · Acuan: UU PDP No. 27/2022, GDPR
- **Kode:** `routes/governance.ts`, `services/audit.ts`, aturan tarik pesan di `services/outbound.ts`, migrasi 0014–0015 (kolom soft delete, `audit_logs` + trigger append-only), UI `pages/Governance.tsx` (Pengaturan → Sampah / Audit Log), tombol di chat & panel kontak.

## Hak per peran
| Aksi | Agent | Supervisor | Admin |
|---|---|---|---|
| Tarik pesan (hapus untuk semua) | pesan sendiri, ≤ N menit (default 60, diatur admin) | semua pesan keluar ≤ 2 hari | sama |
| Pindahkan pesan/percakapan ke Sampah (alasan ≥ 5 karakter) | — | ✅ | ✅ |
| Pindahkan kontak ke Sampah | — | — | ✅ |
| Lihat Sampah | — | ✅ (isi pesan disamarkan) | ✅ |
| Pulihkan · Hapus permanen (password ulang) · Anonimkan · Atur retensi · Audit Log | — | — | ✅ |

Pesan yang ditarik tetap di CRM bertanda "🚫 Pesan ditarik oleh [nama]" (isi asli untuk audit).

## Perlindungan data
- Soft delete: `deleted_at/deleted_by/deletion_reason` (percakapan, kontak), `trashed_at/trashed_by/trash_reason` (pesan; `deleted_at` pesan = ditarik). Semua daftar, pencarian, segmen, kampanye menyaring data di Sampah.
- **Hapus permanen** hanya dari Sampah, admin, verifikasi ulang password (5 gagal → kunci 15 menit). Kontak dengan pesanan/deal menang **ditolak** → gunakan **Anonimkan**.
- **Anonimkan** (satu transaksi): nama → "Anonim-xxxx"; nomor, email, perusahaan, catatan, field kustom, avatar, tag, relasi keluarga, identitas channel, isi & lampiran chat dihapus; status STOP; angka pesanan/deal tetap → omzet & LTV tidak berubah.
- **Retensi**: Sampah dikosongkan otomatis setelah N hari (default 30); kontak bertransaksi dianonimkan, tidak dihapus.

## Audit log
`audit_logs` append-only: trigger DB menolak UPDATE/DELETE/TRUNCATE (termasuk oleh superuser lewat SQL), tidak ada API ubah/hapus, tidak tersentuh retensi. Dicatat: tarik pesan, Sampah, pulihkan, hapus permanen, anonimisasi, retensi, kebijakan, ubah peran/status/password pengguna, buat/cabut API key, batal pesanan terbayar, hapus deal, persetujuan otomasi.

## Uji
Alasan pendek ditolak · pesan di Sampah hilang dari chat (bug filter ditemukan & diperbaiki saat uji) · pulihkan · percakapan di Sampah hilang dari Inbox · password salah ditolak · hapus permanen · kontak bertransaksi ditolak purge → dianonimkan, LTV 455.000 tetap, relasi 0, pesanan 2 · `UPDATE`/`DELETE audit_logs` lewat psql → ERROR · agent: tarik pesan orang lain ditolak, pesan sendiri OK ("ditarik oleh UJI Agent"), Sampah & soft delete ditolak.
