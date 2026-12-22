# ADR-0019: Zero-AI Anti-Spam Gatekeeper

- **Status:** Accepted
- **Tanggal:** 2026-12-07
- **Melengkapi:** ADR-0018 (Anti-Spam Grup per grup tetap berlaku sebagai aturan tambahan)

## Konteks
Pesan spam (judi online, phishing, APK berbahaya, banjir pesan) masuk lewat chat pribadi maupun grup. Menyaring dengan AI mahal, lambat, dan tidak deterministik. Inbox CS harus bersih dan statistik waktu respons tidak boleh rusak oleh spam.

## Keputusan
1. **Posisi**: middleware di jalur ingest API, setelah worker channel (Baileys/Cloud API) dan **sebelum** kontak/percakapan/otomasi/AI. Gateway Baileys meneruskan pesan grup bila perlindungan grup Gatekeeper aktif.
2. **100% deterministik, nol token AI.** Semua pemeriksaan memakai Redis (Set, Sorted Set, counter) dan regex terkompilasi di memori; target < 5 ms per pesan.
3. **Pipeline berurutan**, setiap lapisan menambah skor; sinyal "keras" langsung 100:
   1. Whitelist (kontak yang pernah kita hubungi/bertransaksi, atau daftar manual) → lolos.
   2. Blacklist bersama workspace (pengirim & domain) → 100.
   3. Normalisasi anti-obfuscation: Unicode NFKD + huruf matematis/fullwidth → ASCII, leetspeak (`4→a, 0→o, 1→i, 3→e, 5→s, 7→t, @→a, $→s`), hapus pemisah antar-huruf tunggal (`J.U.D.O.L → judol`).
   4. Berkas berbahaya (`.apk .exe .scr .bat .vbs .cmd .msi .jar .com .pif .ps1 .lnk`) dari metadata → 100 (tidak diunduh).
   5. Pesan terusan berkali-kali (`forwardingScore ≥ 5`) **dan** mengandung tautan/nomor pihak ketiga → skor.
   6. Tautan: domain di **threat feed** → 100; TLD berisiko (`.xyz .top .icu .buzz .click .monster .rest .cfd .sbs …`) dan pemendek tautan dari pengirim asing → skor.
   7. Banjir: sliding window per JID (> 5 pesan / 3 dtk), dan pesan identik ke ≥ 2 nomor CRM dalam 10 menit → skor.
   8. Kata kunci & regex kustom admin (pada teks ternormalisasi) → skor sesuai bobot aturan.
4. **Threat intelligence**: job terjadwal (default tiap 6 jam, kunci Redis) mengunduh daftar domain lewat **Egress Security Layer** (public_only, batas ukuran) ke Redis Set. Sumber bawaan: **URLhaus** (abuse.ch, CC0, aktif). **OpenPhish Community** tersedia tetapi **nonaktif default** (lisensi community feed membatasi penggunaan komersial — admin wajib memastikan haknya). Admin dapat menambah URL daftar blokir publik lain (format hosts/teks per baris).
5. **Tindakan otomatis** (ambang skor per channel, default 70):
   - **Chat pribadi**: karantina — percakapan ditandai `quarantine`, status `resolved`, tidak masuk antrean staf, tidak memicu otomasi/AI/round-robin, tidak dihitung di SLA. Opsional (per channel): blokir pengirim via `updateBlockStatus` (Baileys).
   - **Grup** (hanya bila nomor kita admin — dicek dari metadata): hapus pesan untuk semua; opsional peringatan yang terhapus sendiri setelah N detik; keluarkan anggota bila mengirim berkas berbahaya/phishing terkonfirmasi atau pelanggaran ke-2. Admin grup tidak pernah ditindak. Batas tindakan per menit per nomor (ADR-0018).
   - Cloud API & channel lain: karantina saja.
6. **Blacklist bersama**: saat staf menandai "Spam", nomor pengirim dan domain tautannya masuk blacklist workspace di Redis — semua nomor WhatsApp workspace langsung terlindungi. **Restore & Whitelist** membatalkannya.
7. **Konfigurasi tanpa restart**: aturan kata kunci/regex disimpan di DB, versi di Redis; worker memuat ulang saat versi berubah. Regex divalidasi (panjang & waktu kompilasi) untuk mencegah ReDoS.
8. **Log**: setiap pesan yang ditahan dicatat di `spam_events` (skor, sinyal, tindakan) — dapat ditinjau & dipulihkan.

## Konsekuensi
- Pesan karantina tetap tersimpan (audit) dan dapat dipulihkan ke Inbox.
- False positive dimitigasi oleh whitelist otomatis kontak yang punya riwayat dengan kita.

## Terkait
ADR-0010, ADR-0015, ADR-0016, ADR-0018
