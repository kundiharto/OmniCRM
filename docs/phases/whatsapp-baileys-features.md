# Cakupan fitur WhatsApp (Baileys) vs baileys.wiki/features

- **Diperbarui:** 2026-12-07 · Baileys 7.2.4 · ADR-0016, ADR-0046
- Sumber daftar: halaman Messaging, Media, Message actions, Chat management, Groups, Privacy, Presence, Broadcasts & Stories di baileys.wiki.

| Area | Fitur | Status | Di mana |
|---|---|---|---|
| **Kirim pesan** | Teks, balas/kutip | ✅ | Inbox |
| | Mention (@) | ✅ grup | Ketik `@` di chat grup |
| | Teruskan | ✅ (ke channel apa pun; di WA bertanda "Diteruskan") | Menu pesan → Teruskan |
| | Lokasi | ✅ kirim & terima (tautan peta) | Composer `+` → Lokasi |
| | Kartu kontak (vCard) | ✅ kirim & terima | Composer `+` → Kartu kontak |
| | Reaksi | ✅ dua arah, semua emoji | Menu pesan → 😊 / + |
| | Sematkan pesan | ✅ (7 hari) | Menu pesan → 📌 |
| | Polling | ✅ kirim + hasil suara langsung | Composer `+` → Polling |
| | Pratinjau tautan | ❌ sengaja tidak | Butuh server mengambil URL dari teks staf (risiko SSRF, ADR-0010); WhatsApp penerima tetap menampilkan tautan |
| | Pesan sementara per chat | ✅ | Menu ⋮ chat |
| **Media** | Gambar, video, audio, dokumen, stiker | ✅ dua arah | Lampiran |
| | Voice note (PTT) | ✅ rekam di browser → OGG/Opus (ffmpeg) | Composer `+` → Rekam |
| | Sekali lihat (view once) | ✅ | Tombol 👁 saat ada foto/video |
| | GIF, album, PTV | ⏳ dikirim sebagai video/foto biasa | — |
| | Unduh media masuk, re-upload media lama | ✅ otomatis | Gateway |
| **Aksi pesan** | Edit (≤15 menit), hapus untuk semua, tanda dibaca, mengetik | ✅ dua arah | Menu pesan |
| | Edit/hapus **dari pelanggan** | ✅ (diperbaiki: Baileys 7 mengirim lewat `messages.update`) | Otomatis |
| **Kelola chat** (sinkron ke HP) | Arsip, bisukan, sematkan chat, tandai belum dibaca | ✅ | Menu ⋮ chat |
| | Bintangi pesan, hapus untuk saya | ✅ (riwayat CRM tetap) | Menu pesan |
| | Cek nomor terdaftar | ✅ | Percakapan baru, API |
| | Status/About, foto profil, profil bisnis kontak | ✅ (foto disimpan ke kontak) | Menu ⋮ → Info kontak |
| | Ubah nama, About, foto profil sendiri | ✅ | Pengaturan → WhatsApp → Profil |
| | Riwayat chat lama (history sync) | ⏳ sengaja hanya pesan baru | Menghindari impor massal tanpa persetujuan |
| **Grup** | Buat, tambah/keluarkan/promosikan/turunkan, ubah nama/deskripsi, pengaturan (hanya admin kirim/ubah info), keluar, link undangan (ambil/cabut), gabung via link + pratinjau, permintaan bergabung (terima/tolak), pesan sementara, mode tambah anggota, metadata | ✅ | Pengaturan → WhatsApp → Grup |
| | Grup di Inbox, mention, anti-spam | ✅ | Fase 8 + Gatekeeper (Fase 11) |
| **Privasi** | Blokir/buka blokir, daftar blokir, terakhir dilihat, online, foto profil, About, laporan dibaca, siapa bisa menambahkan ke grup, pesan sementara default | ✅ | Pengaturan → WhatsApp → Privasi; menu ⋮ chat → Blokir |
| **Kehadiran** | Langganan & tampilkan online / mengetik / merekam / terakhir dilihat pelanggan | ✅ | Header chat |
| | Kirim kehadiran sendiri (mengetik) | ✅ | Otomatis saat staf mengetik |
| **Broadcast & Status** | Status teks/foto/video, terjadwal | ✅ | Kampanye → Status WhatsApp |
| | Daftar broadcast (info & penerima) | ❌ | `getBroadcastListInfo` tidak ada di Baileys 7.2.4 |
| **Lainnya** | Callback WebSocket mentah, debug | — | Tidak relevan untuk pengguna CRM |

## Perbaikan Status/Story WhatsApp (2026-12-14)

**Gejala:** posting Status tidak pernah terkirim; baris riwayat menggantung di "posting" tanpa pesan galat.

**Akar masalah:** `publishStatus` (dan blast grup kampanye `crg:`) memakai `jobId: "sts:<uuid>"`. BullMQ 6 menolak jobId berisi `:` (kecuali tepat 3 bagian), sehingga `queue.add` melempar *"Custom Id cannot contain :"* setelah baris diubah ke `posting` — tidak ada yang menandainya gagal. Terbukti oleh `apps/api/test/status-unit.test.ts`.

**Perbaikan:**
- `queueJobId()` (`services/status-helpers.ts`) mengganti `:` → `-` untuk jobId; `messageId` tetap `sts:<id>` agar event gateway tetap terpetakan.
- Kegagalan `queue.add` kini menandai status `failed` dengan pesan jelas; status `posting` > 10 menit tanpa konfirmasi otomatis `failed`.
- `friendlyStatusError()` menerjemahkan galat teknis (timeout/macet, tidak terhubung, berkas hilang/terlalu besar, format) ke kalimat awam.
- API: channel tidak tersambung → 409 dengan petunjuk `channel.wa_disconnected` (ADR-0034, tombol "Hubungkan sekarang"); jenis berkas harus cocok dengan jenis status; maks. 64 MB.
- UI Riwayat: baris gagal menampilkan penjelasan + tautan aksi, bukan hanya tooltip.

**Belum terverifikasi tanpa akun WhatsApp nyata:** pengiriman `status@broadcast` sampai ke HP penonton, batas ukuran/kodek video sebenarnya, dan perilaku `@lid` di `statusJidList`. Uji manual: scan QR nomor uji → Kampanye → Status WhatsApp → posting teks pendek ke kontak uji, lalu hapus dari HP.
