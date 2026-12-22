# Cakupan fitur WhatsApp (Baileys) vs baileys.wiki/features

- **Diperbarui:** 2026-12-22 · Baileys 7.2.4 · ADR-0016, ADR-0046, ADR-0047, ADR-0048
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
| **Panggilan** | Deteksi, riwayat, notifikasi tak terjawab | ✅ | Pengaturan → Panggilan; thread chat |
| | Tolak otomatis & balasan "silakan chat" | ✅ (bawaan mati) | Konfigurasi → Panggilan WhatsApp |
| | Menjawab suara/video | ❌ butuh paket `baileys-voip` | Opsi di ADR-0047 |
| **WhatsApp Business** | Peringatan pembatasan nomor & kuota chat baru, jeda kampanye | ✅ | Pengaturan → Channel |
| | Label chat ↔ tag kontak | ✅ (bawaan mati) | Pengaturan → WhatsApp → Label |
| | Impor katalog ke Produk | ✅ | Katalog → Impor dari WhatsApp |
| | Keranjang & pesan produk dari pelanggan | ✅ terbaca; keranjang → pesanan draft | Thread chat → Buat pesanan |
| **Lainnya** | Callback WebSocket mentah, debug | — | Tidak relevan untuk pengguna CRM |

## Fitur Baileys yang belum dipakai (audit 2026-12-22)

Dibandingkan dengan metode & event di paket 7.2.4 dan catatan rilis 7.2.0–7.2.4. Usaha: S = kecil, M = sedang, L = besar.

| Fitur | Status | Manfaat CRM | Usaha | Usulan |
|---|---|---|---|---|
| Kirim produk CRM ke katalog WhatsApp (`productCreate`/`productUpdate`) | Belum | Sedang; mengubah etalase publik | M | Gelombang 3 |
| Tombol/daftar interaktif (bisa dikirim lagi sejak 7.2.0) | Belum: dirender pilihan bernomor | Sedang; tampilan di HP pelanggan perlu diuji | M | Gelombang 3 |
| Penugasan chat WA Business (`assignChat`) | Belum | Sedang: penugasan terlihat di HP | S | Gelombang 3 |
| Username (`resolveUsername`, `contacts.update`) | Belum | Sedang: penting bila pelanggan menyembunyikan nomor | M | Gelombang 3 |
| Album, undangan acara | Belum | Rendah–sedang | S | Gelombang 3 |
| Privasi panggilan (`updateCallPrivacy`), tautan panggilan (`createCallLink`) | Belum | Rendah–sedang | S | Gelombang 3 |
| Menjawab panggilan (`baileys-voip`) | Belum | Tinggi, risiko tinggi | L | Menunggu keputusan |
| Channel/newsletter, komunitas | Belum | Rendah untuk layanan pelanggan | M | Tidak diusulkan |
| Pesan terjadwal di WhatsApp | Tidak perlu | CRM sudah punya penjadwalan sendiri | — | — |
| Riwayat sinkron | Sengaja tidak | Impor massal tanpa persetujuan | — | — |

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
