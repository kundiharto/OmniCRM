# Fase 29 — Gelombang "Kemudahan" (ADR-0037)

Status: ✅ dev.

## Yang bisa dilakukan sekarang
| Fitur | Di mana | Catatan |
|---|---|---|
| Mulai Cepat | AI → Mulai Cepat | Wizard 4 langkah: nama bisnis → paket industri (10) → SOP tempel → terapkan. Daftar kesiapan 5 butir. Aman diulang (tidak menggandakan). |
| Jam Kerja AI | Pengaturan → Konfigurasi → Jam Kerja AI | `jamai.mode` = `outside`: di luar jam/hari kerja tim, percakapan Co-Pilot diambil alih Auto-Pilot (catatan internal 🌙); saat jam kerja mulai, kembali ke tim (☀️) pada pesan masuk berikutnya. |
| Preset AI | Konfigurasi → AI | Gaya jawaban (Konsisten/Seimbang/Luwes), batas balasan AI berturut-turut, bahasa balasan, ingatan topik terkini saja. |
| Evaluasi AI | Inbox: 👍/👎 pada balasan AI → AI → Evaluasi | 👎 + alasan + jawaban benar → "Jadikan pengetahuan" membuat dokumen FAQ **draft**. Ringkasan 30 hari: 👎, 👍, serah-terima Auto-Pilot, jawaban tanpa dasar data. |
| Tahapan customer | Profil kontak; Analitik | Visitor/Lead/Buyer otomatis + "langkah berikut" + penanda "Perlu disapa" (lead >7 hari, buyer >45 hari diam). |
| CSAT | Konfigurasi → Survei kepuasan; Analitik | Aktifkan `csat.enabled`; saat Selesai, pelanggan diminta skor 1–5 (sekali per percakapan, tidak ke grup). Laporan: rata-rata, sebaran, per agen, AI vs staf, komentar. |
| Sumber kontak | Integrasi → Link & Widget; Analitik | Kolom UTM pada link, pembuat URL UTM, sentuhan pertama (iklan CTWA / tautan / organik) + omzet per sumber. Referral CTWA dibaca dari webhook Cloud API. |

## API baru
`GET /quickstart/packs|status`, `POST /quickstart/apply` · `POST /messages/:id/ai-feedback`, `GET /conversations/:id/ai-feedback`, `GET /ai/evaluations[/summary]`, `PATCH /ai/evaluations/:id`, `POST /ai/evaluations/:id/apply` · `GET /contacts/:id/stage`, `GET /analytics/stages|csat|sources` · `POST /wa-links` menerima `utm`.

## Skema (migrasi 0040)
`ai_reply_feedback`, `csat_responses`, `contacts.first_touch`, `wa_links.utm`.

## Tes
- `apps/api/test/growth-unit.test.ts` — jam kerja (zona waktu/hari/lewat tengah malam), tahapan, parser CSAT, integritas 10 paket & resep, registry, parsing referral CTWA.
- `apps/api/test/growth-api.test.ts` — alur penuh lewat HTTP + channel Simulator + AI mock: wizard idempoten, Jam Kerja AI, 👎→evaluasi→KB draft, tahapan, CSAT, UTM/sumber. Data uji dihapus di akhir; tidak ada pengiriman ke pelanggan nyata.
- Hasil terakhir: `npm test` 330/330 (API) + 7/7 (web), `npm run typecheck` bersih, `npm run build:web` sukses.

## Belum diuji
Webhook referral CTWA dengan akun Meta nyata (hanya parser, tanpa jaringan); pengiriman survei/Jam Kerja AI ke channel WhatsApp nyata; tampilan ponsel wizard/Evaluasi hanya diperiksa lewat kelas responsif (grid `sm:`), bukan perangkat nyata.
