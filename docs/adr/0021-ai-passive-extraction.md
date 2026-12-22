# ADR-0021: AI Passive Extraction dengan konfirmasi manusia

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Keputusan
1. Setelah percakapan **tenang ±2 menit** sejak pesan pelanggan terakhir, job latar belakang memanggil router AI (purpose `extract`, mengikuti routing & kebijakan workspace — ADR-0009; tidak berjalan bila tidak ada sumber AI yang diizinkan).
2. Masukan: maksimal 20 pesan terakhir + profil ringkas (nama, relasi yang sudah ada) — dari database CRM saja. Keluaran JSON vendor-neutral:
   - `facts[]`: `{type: relationship|important_date|preference|custom_field, relation?, name?, date?, label, field_key?, value?, evidence}`
   - `followups[]`: `{title, due_date, evidence}`
3. **Tidak ada penulisan otomatis.** Hasil disimpan sebagai `ai_extractions` (status `pending`) dan tampil sebagai kartu 1-klik di panel kanan chat: **Simpan** (membuat relasi/field/tugas) atau **Abaikan**. Kartu duplikat (fakta yang sudah ada) dibuang deterministik.
4. Tanggal relatif ("minggu depan", "Jumat") diselesaikan oleh model terhadap tanggal hari ini (zona waktu workspace) yang disertakan di prompt, lalu divalidasi server.
5. Batas biaya: maks 1 ekstraksi per percakapan per 10 menit & kuota harian per workspace; percakapan grup/karantina tidak diekstraksi. Biaya tercatat di `ai_requests` (ADR-0011).

> **Diubah oleh ADR-0035:** jadwal "tenang ±2 menit di tiap pesan" (§1) diganti pemicu batch — saat percakapan `resolved` atau tiap kelipatan 6 pesan pelanggan — dan tugas ini memakai sumber AI tier `utility` bila tersedia. Flag `batchExtraction` mati = perilaku di atas.

## Terkait
ADR-0009, ADR-0011, ADR-0013, ADR-0020
