# ADR-0038: Gelombang 2 — Tiket & komplain, Live Chat Website, Tracker & funnel, Agen AI spesialis, impor berkas pengetahuan

- **Status:** Accepted
- **Tanggal:** 2026-12-13
- **Dasar:** Gelombang 2; melanjutkan [ADR-0037](0037-gelombang-kemudahan.md).

## Keputusan
| # | Butir | Implementasi | Reuse |
|---|---|---|---|
| 1 | **Tiket & komplain** | tabel `tickets` + `ticket_events`; `services/tickets.ts`; deteksi deterministik `detectComplaint` (tanpa AI/biaya token) di `handleInbound`; `routes/tickets.ts`; halaman `/tickets`, tombol 🛟 di header chat; izin baru `tickets.view/manage`; notifikasi `ticket.assigned`/`ticket.new`; SLA via registry `ticket.sla*` | percakapan, notifikasi (ADR-0030), registry (ADR-0036), cakupan data (ADR-0027) |
| 2 | **Live Chat Website** | channel tipe `web` (enum DB + `CHANNEL_TYPES`); `routes/livechat.ts`: `widget.js` vanilla, `POST /livechat/:ch/session\|messages`, `GET …/messages` (polling), CORS per channel (`allowedOrigins`); pengunjung = identitas `visitorId` + token HMAC; `LiveChatSetup` di Pengaturan → Channel | `ingestInbound`, AI/Auto-Pilot, Jam Kerja AI, tiket, CSAT, routing — semua otomatis ikut |
| 3 | **Tracker + event kustom + funnel** | tabel `tracker_events`; `routes/tracker.ts` (skrip `/tracker/<key>.js`, penerima `POST /tracker/<key>/e`, `GET /analytics/funnel`); `classifyVisit` & `sanitizeProps` di `packages/shared/src/tracker.ts`; `FunnelReports` di Analitik | `visitorId` yang sama dengan widget → jejak anonim tertaut ke kontak saat chat pertama |
| 4 | **Agen AI spesialis + pengetahuan per agen** | tabel `ai_agents`; `packages/ai/src/agents.ts` (`pickAgent`); `retrieve(..., docIds)`; dipakai Auto-Pilot; halaman AI → Agen spesialis | profil asisten sebagai fallback, KB, INTENTS routing |
| 5 | **Impor PDF/DOCX/TXT/MD/CSV ke pengetahuan** | `services/doc-extract.ts` (`unpdf`, `mammoth`, deteksi dari isi berkas); `POST /ai/kb/import-file` → dokumen **draft** | alur tinjau & terbit KB |

### Keselamatan & privasi
- **Tiket tidak pernah mengirim apa pun ke pelanggan** (hanya catatan internal + notifikasi staf); pembuatan otomatis dapat dimatikan (`ticket.autoCreate`); grup dilewati.
- **Live chat publik:** tanpa cookie/akun; token = HMAC(channel, visitorId) dengan kunci turunan `APP_ENCRYPTION_KEY`; laju dibatasi (20 pesan/menit/pengunjung, 120/menit/IP); panjang pesan ≤2000; teks widget selalu lewat `textContent` (anti-XSS); catatan privat/dihapus/ber-sampah tidak pernah dikembalikan; `allowedOrigins` membatasi CORS bila diisi.
- **Tracker:** kunci publik per workspace hanya dapat **menulis** event; nama event `snake_case`, maks. 10 properti bertipe, string dipangkas 100 karakter, 240 event/menit/IP; tidak ada cookie pihak ketiga, hanya `localStorage` `omni_vid`. Kebijakan privasi/persetujuan situs tetap tanggung jawab pemilik situs.
- **Impor berkas:** tipe ditentukan dari **isi** (magic bytes), bukan Content-Type klien; batas 15 MB & 100.000 karakter; diproses lokal (tanpa layanan eksternal); hasil selalu **draft**.
- Agen spesialis tidak mengubah apa pun bila tidak ada yang dibuat (bawaan: kosong → profil utama seperti sebelumnya).

### Yang SENGAJA belum (Gelombang 3 / lanjutan)
Live chat memakai **polling 3 detik** (bukan WebSocket) agar widget tanpa dependensi dan tahan firewall; indikator mengetik, unggah berkas pengunjung, dan transkripsi pesan suara belum ada. Funnel berbasis event tracker (bukan impor biaya iklan). Dasbor dengan metrik yang bisa di-pin belum.

## Konsekuensi
- + Kemudahan inti lengkap: satu inbox kini termasuk website; komplain terlacak; sumber trafik terhubung ke omzet.
- + Rute publik baru di akar (`/livechat/*`, `/tracker/*`) — **proxy produksi wajib meneruskannya** (diperbarui di DEPLOYMENT.md & Vite dev).
- − Dua dependensi baru (`unpdf`, `mammoth`) di `apps/api`.
- − Polling menambah beban baca ringan per pengunjung aktif (dibatasi 60 permintaan/menit/pengunjung).
