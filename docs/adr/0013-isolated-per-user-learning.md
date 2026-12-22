# ADR-0013: Isolated per-user learning

- **Status:** Accepted (diimplementasikan di Fase 9)
- **Tanggal:** 2026-12-07

## Konteks
AI harus belajar gaya bahasa tiap staf (sapaan, nada, panjang jawaban, kebiasaan) dari pilihan kartu saran dan editan sebelum kirim, tanpa memengaruhi staf lain. Pengetahuan faktual bisnis bersifat global.

## Keputusan
1. **Fakta global terpisah dari gaya per user.** Fakta: `kb_*`, katalog produk. Gaya: `agent_style_profiles`, `agent_style_examples`, `ai_feedback_events` (milik satu user).
2. **Pembelajaran deterministik, tanpa LLM**: ciri gaya (sapaan, panggilan, nada santai/netral/formal, partikel, panjang median, rasio panjang terhadap draf AI, frekuensi emoji, penutup) diekstraksi dari pesan staf sendiri + kartu yang dipilih/diedit. Tidak ada data gaya yang dikirim ke penyedia AI selain petunjuk ringkas saat staf itu sendiri meminta saran.
3. **Isolasi berlapis**:
   - Lapisan aplikasi: semua akses lewat `withUserScope(userId)` (paket `@omni/ai`).
   - Lapisan database: **Row-Level Security** dengan `FORCE`, policy `user_id = current_setting('app.user_id')`. Karena role koneksi aplikasi bisa superuser (melewati RLS), scope menjalankan `SET LOCAL ROLE omni_app` (role NOLOGIN non-superuser) di dalam transaksi — RLS selalu berlaku di sana. Uji: scope A tidak dapat membaca, mengubah, atau menyisipkan baris milik B.
4. **Koreksi fakta**: editan yang menambah harga/besaran atau mengganti angka dicatat di `ai_fact_corrections` (antrian admin), tidak dipakai sebagai contoh gaya. Admin dapat menjadikannya **draf KB** yang tetap melalui alur tinjau-sebelum-terbit (Fase 5).
5. **Contoh gaya disamarkan**: angka, nomor, email, tautan diganti sebelum disimpan; prompt menandai contoh sebagai "jangan salin isinya".
6. **Bandit per user**: urutan tiga kartu (informatif/ramah/closing) diurutkan dengan Thompson sampling dari statistik Beta(a,b) per varian (dipilih +1, diedit +0,6, tidak dipilih +0,5 ke b). Isi kartu tidak diubah.
7. **Kendali pemilik**: halaman "Gaya AI Saya" menampilkan ciri, statistik, dan **teks petunjuk persis yang dikirim ke AI**; staf dapat menonaktifkan, menambah instruksi sendiri, menghitung ulang, atau **menghapus seluruh data gayanya**. Admin/supervisor tidak dapat melihat profil gaya staf lain.
8. Profil gaya **milik CRM**; tidak bergantung pada memori di akun AI eksternal (konsisten dengan ADR-0009 §4).

## Konsekuensi
- Profil dihitung ulang setiap ±2 menit untuk user yang punya umpan balik baru, atau manual.
- Minimal 5 contoh sebelum ciri otomatis dipakai; instruksi manual berlaku segera.

## Terkait
ADR-0009, ADR-0011
