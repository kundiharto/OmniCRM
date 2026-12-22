# ADR-0024: Orkestrasi multi-agen & kolaborasi tim

- **Status:** Accepted
- **Tanggal:** 2026-12-07
- **Memperluas:** round-robin Fase 1, collision detection Fase 1, handover AI Fase 6

## Keputusan
1. **Urutan routing** saat percakapan baru/terbuka tanpa assignee:
   1. **Sticky**: staf terakhir yang menangani kontak ini dalam N hari (default 30) bila online & di bawah kapasitas.
   2. **Skill/intent**: AI (purpose `classify`, opsional — dilewati bila AI tidak tersedia) memberi label niat dari pesan pembuka (*produk, grosir_b2b, komplain_teknis, konfirmasi_bayar, lainnya*); dipetakan ke **tim/keahlian** (`teams`, `user_skills`) → round-robin di dalam tim itu.
   3. Round-robin umum (perilaku lama).
   Kapasitas = `users.max_concurrent` (sudah ada) dihitung dari percakapan open.
2. **Auto-reassign**: bila staf tidak membalas dalam `first_response_minutes` (aturan SLA) atau offline, assignment dilepas & didistribusikan ulang; tercatat di `assignment_log` (reason `timeout`).
3. **Realtime**: Socket.IO + Redis presence (sudah ada) diperluas dengan event `mention`, `whisper`, `sla:tick` tidak diperlukan (SLA dihitung di klien dari `sla_due_at`).
4. **@mention** di catatan internal: `@nama` (user) atau `@tim`; notifikasi in-app + tautan lompat ke pesan.
5. **Warm handover**: saat transfer antar-staf atau eskalasi AI→manusia, AI menulis kartu ringkasan 3 poin (*Inti kebutuhan, Status/kesepakatan terakhir, Sentimen*) sebagai catatan internal. Tanpa AI → ringkasan deterministik (pesan terakhir pelanggan + tag + status).
6. **SLA dinamis**: `sla_rules` (target respons pertama & berikutnya per prioritas). Prioritas naik untuk tag *VIP* atau sentimen negatif. `conversations.sla_due_at` & `priority` dihitung saat pesan pelanggan masuk; daftar percakapan diurutkan prioritas lalu jatuh tempo, warna hijau→kuning→merah.
7. **Snooze**: `conversations.snoozed_until` + mode "sampai pelanggan membalas"; percakapan tertunda disembunyikan dari antrean dan kembali otomatis (job tiap menit / saat pesan masuk).
8. **Whisper**: supervisor/admin mengirim bisikan ke staf penangani — pesan `kind = whisper`, tidak pernah dikirim ke channel, hanya terlihat oleh staf ditarget & manajer.
9. **Approval gate**: kebijakan per workspace — balasan dari staf berlabel *junior* dan/atau berisi pola sensitif (mis. diskon > X%) ditahan sebagai `pending_approval`; supervisor menyetujui/menolak 1-klik; baru setelah disetujui masuk antrean kirim.
10. **Smart macro**: `macros` (kode `/nama`, teks dengan variabel `{{customer_name}} {{agent_name}} {{last_order_total}} …`, daftar aksi: tag, status prospek, tahap pipeline, tugas follow-up, assign, snooze, selesai). Menggantikan & kompatibel dengan template balasan lama.

## Terkait
ADR-0009, ADR-0013, ADR-0020, ADR-0023
