# Fase 6 — Otomasi (+ fitur pesan WhatsApp & percakapan baru)

- **Status:** Selesai diimplementasikan (2026-12-07).
- **ADR:** 0009 (handover bila AI gagal), 0015 (STOP/MULAI), 0016 (tombol vs teks bernomor)

## Pipa per pesan masuk
Diproses lewat antrian `automation` **berurutan per percakapan** (kunci Redis) dengan **satu keputusan per pesan** (`automation_runs` unik per `trigger_message_id`):

1. **STOP / MULAI** — opt-out/opt-in kontak & identitas, batalkan sesi alur, panggil hook opt-out (dipakai Fase 7), kirim konfirmasi.
2. **Sesi alur aktif** — jawaban pelanggan memajukan alur (kedaluwarsa sesuai `timeoutMinutes`).
3. **Pemicu alur** — kata kunci, atau pesan pertama pelanggan baru.
4. **Auto-reply kata kunci** — prioritas, jeda (cooldown) per percakapan, opsi hanya-belum-di-assign.
5. **Auto-Pilot AI** (bila mode percakapan = Auto-Pilot).

## Alur percakapan
Node: kirim pesan · pilihan (tombol/list; otomatis teks bernomor pada engine tanpa tombol) · minta data (validasi teks/email/telepon/angka/tanggal, simpan ke kontak/variabel) · isi formulir · beri tag · serahkan ke staf · serahkan ke AI · selesai. Validasi server: ID unik, node awal & semua tujuan `next` harus ada.

## Formulir layanan & pesanan
Jenis: pesanan, booking, pendaftaran, konsultasi, survei. Field: teks, angka, tanggal, email, telepon, pilihan, **produk katalog + jumlah** (harga dari katalog, total dihitung). Setelah semua terisi → ringkasan + **konfirmasi pelanggan (YA/BATAL)** → baru berstatus *confirmed*. Dapat dimulai dari alur, oleh AI (`start_form`), atau oleh staf.

## Auto-Pilot AI
Keluaran JSON vendor-neutral: `reply`, `handover`, `reason`, `actions[]` (`add_tag`, `set_lead_status`, `set_pipeline_stage`, `create_task`, `start_form`). Guardrail deterministik **sebelum** model dipanggil: kata keluhan/minta manusia, ≥8 balasan AI beruntun, pertanyaan harga/stok tanpa data pendukung → handover. Semua sumber AI gagal → handover (percakapan tidak macet). Handover = mode Co-Pilot + catatan internal berisi alasan + round-robin bila belum ada assignee.

## Fitur pesan (semua channel sesuai kemampuannya — ADR-0016)
| Fitur | Baileys | Cloud API | Telegram | Messenger | Lainnya |
|---|---|---|---|---|---|
| Balas/kutip (dua arah) | ✅ | ✅ | ✅ | ✅ | email: thread |
| Reaksi emoji (dua arah) | ✅ | ✅ | kirim ✅ | — | — |
| Edit pesan (≤15 menit) | ✅ dua arah | — | ✅ | — | — |
| Hapus untuk semua (≤2 hari) | ✅ dua arah | — | ✅ | — | — |
| Tanda dibaca ke pelanggan | ✅ | ✅ | — | — | — |
| "Sedang mengetik" staf → pelanggan | ✅ | — | — | — | — |

Pesan yang dihapus/diedit pelanggan tetap terlihat oleh tim (isi asli disimpan untuk audit). Tanda dibaca & indikator mengetik dapat dimatikan per channel.

## Percakapan baru
Tombol ✉️+ di daftar percakapan dan "Hubungi lewat channel lain" di panel kontak:
- **WhatsApp (Baileys):** nomor dicek terdaftar di WhatsApp lebih dulu (RPC `wa-rpc` ke gateway).
- **WhatsApp Cloud API:** pesan pembuka wajib template resmi.
- **Email:** alamat + subjek.
- **Telegram, Instagram, Messenger:** hanya kontak yang pernah menghubungi lebih dulu (aturan platform).
- Kontak/identitas/percakapan yang sudah ada dipakai ulang (unifikasi nomor/email); kontak yang STOP butuh konfirmasi "tetap kirim" (pesan layanan).

## Uji
STOP/MULAI, auto-reply + cooldown, alur menu → booking (validasi tanggal, pilihan angka, konfirmasi), pesanan dari katalog (total Rp170.000, dibatalkan), alur → handover, Auto-Pilot (balasan AI + tag + status Hot), keluhan → handover, semua sumber AI mati → handover, idempotensi keputusan; percakapan baru (normalisasi nomor, reuse percakapan), balas/reaksi/edit/hapus, cek nomor WhatsApp nyata lewat gateway.
