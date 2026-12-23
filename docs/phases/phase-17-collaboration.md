# Fase 17 — Orkestrasi multi-agen & kolaborasi tim

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0024
- **Kode:** `services/orchestration.ts`, `services/approval.ts`, `routes/collab.ts`, perubahan di `ingest.ts`, `outbound.ts`, `automation.ts`, `conversations.ts`; UI: daftar percakapan (SLA/prioritas/Ditunda), header chat (tunda), composer (Bisikan, @mention, macro), gelembung (persetujuan, handover, bisikan), Pengaturan → Tim & routing / Macro.

## Routing (urutan)
1. **Sticky** — staf terakhir yang menangani kontak ≤ N hari (default 30), bila online & di bawah kapasitas.
2. **Niat/keahlian** — AI (purpose `classify`) memberi niat (*produk, grosir_b2b, komplain_teknis, konfirmasi_bayar, lainnya*) & sentimen pada pesan pembuka → tim yang memegang niat itu → round-robin di dalam tim. Asinkron: tidak menahan antrean ingest. Tanpa AI → dilewati.
3. **Round-robin** umum (perilaku lama). Kapasitas = `max_concurrent_chats` per staf (diatur di Tim & routing).
- **Auto-reassign** (opsional): lewat tenggat SLA + N menit tanpa balasan → dialihkan ke staf online lain + kartu handover + notifikasi ke keduanya (`assignment_log.reason = timeout`).

## Kolaborasi
- **Collision detection** (Fase 1) tetap: siapa melihat/mengetik.
- **@mention** di catatan internal: `@nama` (nama depan/email) atau `@tim` → notifikasi in-app dengan tautan ke pesan.
- **Warm handover**: transfer manual, eskalasi AI→manusia, atau auto-reassign → catatan "🤝 Handover" berisi *Kebutuhan · Status · Sentimen* (AI `summarize`; tanpa AI → ringkasan dari pesan terakhir).
  - **Sejak ADR-0049**, eskalasi AI→manusia lewat `services/handover.ts`: aturan menentukan kode alasan → AI berhenti (`released_at` kosong) → staf ditentukan → pil `🤖→👤 Diserahkan ke manusia: …` dan kartu ringkasan → notifikasi staf → webhook `conversation.handover_to_human`. Memilih Auto-Pilot lagi melepas serah terima. Kode alasan ada di `packages/shared/src/handover.ts`, riwayatnya di `GET /api/v1/ai/handovers`.
- **Bisikan supervisor**: mode 🤫 di composer, hanya terlihat oleh staf tujuan & manajer (difilter di API & realtime), tidak pernah ke channel.

## SLA, prioritas, snooze
- Target respons pertama/berikutnya per prioritas (default Urgent 2/10, VIP 5/15, Normal 15/30 menit). Sentimen negatif → Urgent; tag VIP → tinggi. `sla_due_at` dimulai pada awal "giliran" pelanggan, selesai saat staf membalas.
- Daftar: pil hitung mundur ⏱ (hijau → kuning ≤ 2 mnt → merah lewat), badge Urgent/VIP, urut prioritas lalu tenggat terdekat.
- **Snooze**: 1 jam / 3 jam / besok 09.00 / 1 minggu / sampai pelanggan membalas → tab "⏰ Ditunda", kembali otomatis.

## Gerbang persetujuan
Untuk agent: semua balasan agent *junior* (opsional), diskon di atas X%, atau kata/regex sensitif → pesan tersimpan `approval_status = pending`, **tidak dikirim**; supervisor melihat notifikasi & tombol "Setujui & kirim / Tolak" di gelembung; keputusan tercatat di audit log.

## Smart macro
`/kode` di composer: teks dengan `{{customer_name}} {{agent_name}} {{last_order_total}} {{last_order_number}} {{company}} {{phone}}` + aksi berurutan (tag, status prospek, tahap pipeline, tugas H+N, alihkan, tunda, selesaikan). Pratinjau terisi di composer, dapat diedit sebelum dijalankan; tetap melewati gerbang persetujuan.

## Uji
Niat grosir → tim Grosir (`skill`), SLA terhenti saat dibalas, snooze sampai membalas → hilang dari antrean → kembali saat pelanggan membalas, macro (teks + tag + tugas), transfer → kartu handover, bisikan terlihat agent tujuan, diskon 25% (batas 10%) ditahan → disetujui → terkirim + audit, pesan biasa tidak tertahan.
**Bug ditemukan saat uji & diperbaiki:** filter snooze memakai `NOT (NULL > now() …)` sehingga Inbox "Semua" kosong — kini memakai `coalesce`.
