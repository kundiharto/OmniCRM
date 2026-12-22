# Fase 11 — Zero-AI Anti-Spam Gatekeeper

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0019
- **Letak:** `apps/api/src/services/gatekeeper.ts` (mesin), `spam-normalize.ts`, `threat-feeds.ts`, `routes/spam.ts`; gateway Baileys (berkas berbahaya tidak diunduh, skor terusan, perlindungan grup, peringatan terhapus sendiri).

## Cara kerja
Setiap pesan masuk (semua channel) → bila Gatekeeper aktif di channel itu → `evaluate()` (Redis pipeline + regex di memori, tanpa AI) → skor 0–100:

| Sinyal | Poin |
|---|---|
| Blacklist pengirim / domain (bersama workspace) | 100 |
| Berkas berbahaya (.apk/.exe/.scr/.bat/.vbs/…) | 100 |
| Domain di threat feed | 100 |
| Banjir > 5 pesan / 3 dtk (sliding window per JID) | 60 |
| Pesan identik ke ≥ 2 nomor CRM dalam 10 menit | 50 |
| Terusan berkali-kali (skor ≥ 5) + tautan/nomor | 45 (tanpa tautan 15) |
| TLD berisiko · pemendek tautan dari pengirim asing · link undangan grup | 30 · 25 · 20 |
| Kata kunci / regex kustom (pada teks ternormalisasi) | bobot aturan |

Whitelist otomatis: pengirim yang pernah dibalas staf (cache 1 jam), whitelist manual, admin grup.

## Tindakan
- **Chat pribadi:** karantina (folder **🛡 Spam** di Inbox, status selesai, tanpa assign/otomasi/AI/webhook/SLA) + opsional blokir di WhatsApp.
- **Grup** (nomor kita admin): hapus, peringatan (terhapus otomatis), keluarkan untuk sinyal keras atau pelanggaran ke-2/24 jam; batas tindakan per menit.
- **Tandai spam** manual dari header chat → blacklist pengirim & domain tautannya untuk semua nomor; **Bukan spam / Pulihkan & whitelist** membatalkan.

## Threat feed
Sinkron tiap 6 jam (`THREAT_FEED_SYNC_HOURS`) lewat Egress Security Layer (public_only, HTTPS, ≤ 80 MB). Format: hosts, daftar domain, daftar URL, CSV.
- **URLhaus**: sejak 21 Okt 2026 abuse.ch mewajibkan **Auth-Key gratis** (auth.abuse.ch). Feed bawaan nonaktif sampai admin memasukkan key (disimpan terenkripsi, ikut rotasi kunci).
- **OpenPhish Community**: nonaktif default — cek lisensi sebelum mengaktifkan.
- Feed kustom (HTTPS) dapat ditambahkan.

## Uji (dev)
Normalisasi ("J.U.D.O.L", huruf fancy, fullwidth, leetspeak; harga "Rp150.000" tidak rusak) · skor < 6 ms · pesan normal lolos & di-assign · spam kata kunci tersamar (skor 80) & domain blacklist (100) masuk karantina tanpa assign · filter Spam di Inbox · pulihkan → pengirim di-whitelist, pesan berikutnya lolos · parser CSV/hosts/URL · UI Shield. **Belum diuji:** sinkron URLhaus sungguhan (butuh Auth-Key Anda), tindakan grup nyata (sengaja tidak dicoba di grup Anda).
