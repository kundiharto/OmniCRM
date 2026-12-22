# ADR-0022: Kampanye berbasis peristiwa, segmentasi dinamis & AI composer

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Keputusan
1. **Segmen dinamis** (`segments`): kombinasi filter tersimpan — tag, status prospek, bulan ulang tahun (field tanggal), punya relasi (anak/pasangan/orang tua), RFM (recency hari sejak pesanan terakhir, frekuensi, nilai belanja), tidak aktif ≥ X hari, consent. Dievaluasi saat dipakai (bukan disalin).
2. **Pemicu siklus hidup** (`lifecycle_rules`), dievaluasi cron harian (BullMQ repeat, kunci Redis, zona waktu workspace):
   ulang tahun kontak / relasi (H-0 atau H-1), anniversary pelanggan (pesanan pertama), post-purchase (H+N setelah pesanan selesai), repeat/maintenance (H+30/60/90), win-back (pasif X hari).
   Satu kejadian per kontak per aturan per tanggal (`lifecycle_runs` unik) — tidak pernah terkirim ganda.
3. **AI contextual composer**: saat pemicu aktif, AI (purpose `compose`) menulis draf personal dari profil + relasi + riwayat chat singkat + panduan aturan. Bila AI tidak tersedia → template aturan dengan variabel (deterministik). Variasi kalimat berasal dari personalisasi nyata per penerima — **bukan** teknik untuk mengelabui deteksi spam.
4. **Mode eksekusi**: `approval` (default — masuk **Antrean Persetujuan**, staf menyetujui/mengedit/menolak) atau `auto` (langsung ke antrean kirim).
5. **Safe Delivery Engine** (dipakai bersama kampanye Fase 7): jeda acak per aturan (default 20–60 dtk), kuota harian per nomor, **jam kirim 08.00–20.00** zona waktu workspace (dapat diatur), prioritas rendah di antrean nomor (balasan Inbox didahulukan), henti otomatis bila WA terputus/gagal tinggi.
6. **Consent tetap berlaku** (ADR-0015): pesan promosi hanya ke kontak opt-in; ucapan non-promosi (ulang tahun, post-purchase) dikategorikan `relationship` dan tetap dilewati bila kontak STOP.
7. **Atribusi**: pesan lifecycle menandai `meta.lifecycleRuleId`; pesanan/deal yang lahir ≤14 hari setelahnya diatribusikan (ADR-0020 §6).

## Terkait
ADR-0005, ADR-0015, ADR-0017, ADR-0020, ADR-0021
