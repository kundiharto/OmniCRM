# Fase 9 — Gaya AI per staf (isolated per-user learning)

- **Status:** Selesai diimplementasikan (2026-12-07).
- **ADR:** 0013 (Accepted)

## Alur
1. Staf memakai/mengedit/mengabaikan kartu Co-Pilot → `ai_feedback_events` (disimpan dalam scope RLS staf tsb) + hook `emitFeedback`.
2. Listener API menandai user "perlu dihitung ulang" dan memeriksa **koreksi fakta** (harga/besaran/angka berubah) → `ai_fact_corrections`.
3. Setiap ±2 menit: `recomputeStyle(user)` membaca pesan keluar staf sendiri (200 terakhir, tanpa catatan/AI/kampanye) + kartu terpilih → ciri gaya, statistik varian, contoh tersamarkan.
4. Saat Co-Pilot membuat saran untuk staf itu: petunjuk gaya (bila aktif & ≥5 contoh, atau ada instruksi manual) ditambahkan ke konteks sebagai "GAYA STAF INI (hanya untuk penulisan, bukan fakta)", dan urutan kartu diatur bandit.

## Layar
- **AI → Gaya AI Saya** (semua peran): ciri gaya, jumlah data, peluang tiap varian, instruksi tambahan, teks petunjuk yang dikirim ke AI, nonaktifkan/hitung ulang/hapus data.
- **AI → Koreksi fakta** (admin/supervisor): bandingkan saran AI vs kiriman staf, terima → draf dokumen KB, atau abaikan.

## Keamanan & privasi
- RLS `FORCE` pada `agent_style_profiles`, `agent_style_examples`, `ai_feedback_events`; akses hanya via `withUserScope` (`SET LOCAL ROLE omni_app` + `app.user_id`).
- Contoh gaya disamarkan (angka → `#`, nomor/email/tautan diganti).
- Pembelajaran tidak memakai LLM; tidak ada data gaya yang meninggalkan server kecuali petunjuk ringkas di permintaan Co-Pilot milik staf itu sendiri.

## Uji
RLS: scope A hanya melihat barisnya, insert lintas user ditolak policy, update baris B dari scope A = 0 baris. Ekstraksi ciri pada contoh bahasa Indonesia (sapaan "Halo kak", nada santai, emoji 🙏😊, rasio 60%). Deteksi fakta: perubahan harga & stok terdeteksi; perbedaan format "Rp150.000." vs "Rp 150.000" tidak (bukan fakta). Penyamaran contoh. Halaman Gaya AI Saya dengan data nyata.
