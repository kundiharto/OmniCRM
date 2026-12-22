# ADR-0037: Gelombang "Kemudahan" (Mulai Cepat, Jam Kerja AI, Evaluasi AI, CSAT, Tahapan Customer, Sumber & UTM)

- **Status:** Accepted
- **Tanggal:** 2026-12-13

## Konteks
Pemilik usaha membutuhkan **kemudahan**: AI aktif dalam hitungan menit, template per industri, AI yang jaga di luar jam kerja, koreksi AI dari chat, tahapan customer otomatis, survei kepuasan, dan pelacakan sumber lead. Omni CRM sudah kuat di fondasi (inbox, CRM, AI multi-provider, Aksi Otomatis, konfigurasi terpusat) tetapi mengharuskan pengguna merakit sendiri. Tujuh butir berikut menutup celah itu **tanpa modul duplikat dan tanpa vendor eksternal**.

## Keputusan
| # | Butir | Implementasi | Reuse |
|---|---|---|---|
| 1 | **Mulai Cepat + Paket Industri** | `routes/quickstart.ts` (`/quickstart/packs|status|apply`), UI `pages/Quickstart.tsx` (AI → Mulai Cepat). 10 paket sebagai **data murni** di `packages/shared/src/industry-packs.ts` | profil asisten, KB (+`indexDocument`), balasan cepat, tag, resep Aksi Otomatis (ADR-0026), audit |
| 2 | **Jam Kerja AI** | `services/ai-hours.ts` + `packages/shared/src/ai-hours.ts`; dievaluasi di `handleInbound`; parameter `jamai.*` | registry (ADR-0036), `aiMode`, catatan internal, zona waktu workspace |
| 3 | **Pengaturan AI berpreset** | `ai.temperaturePreset`, `ai.maxAutoReplies`, `ai.replyLanguage`, `ai.memoryCurrentTopic`; `packages/ai/src/runtime-settings.ts`; `temperature` ditambahkan ke `ChatRequest` & adapter | registry, Auto-Pilot/Co-Pilot |
| 4 | **👎/👍 + Evaluasi AI** | tabel `ai_reply_feedback`; `routes/ai-feedback.ts`; tombol di bubble AI (`AiFeedback.tsx`); AI → Evaluasi (koreksi → dokumen KB **draft**) + ringkasan pemantau | KB & tinjauan terbit, audit |
| 5 | **Tahapan customer** | diturunkan (bukan disimpan): `packages/shared/src/customer-stage.ts` + `routes/growth.ts`; lencana + "langkah berikut" di profil kontak; corong di Analitik | pesan, pesanan, `lead_statuses.isCustomer` |
| 6 | **CSAT** | tabel `csat_responses`; `services/csat.ts` (kirim saat Selesai, tangkap balasan 1–5); laporan di Analitik; parameter `csat.*` | `sendMessage`, registry |
| 7 | **Sumber & UTM + referral CTWA** | `contacts.first_touch`, `wa_links.utm`; parser `referral` webhook Cloud API; `/analytics/sources`; pembuat URL UTM di Integrasi | `wa_links` & `#ref:` (ADR-0017), analitik |

### Prinsip keselamatan (sengaja)
- **Semua yang mengirim ke pelanggan sungguhan mati secara bawaan:** `jamai.mode=off`, `csat.enabled=false`; wizard tidak mengubah mode AI channel kecuali dipilih eksplisit; resep dibuat **nonaktif**; dokumen paket berstatus **draft** kecuali "Terbitkan sekarang".
- **Paket industri hanya kerangka** berisi `[placeholder]`; tidak mengandung harga/kebijakan nyata (peringatan di UI).
- **Jawaban survei tidak membuka kembali percakapan** dan tidak diproses AI; parser menolak "5 botol".
- Jam Kerja AI menghormati `aiMode=off` (dimatikan sengaja/grup) dan hanya mengembalikan percakapan yang **dialihkan oleh jadwal** (penanda Redis), bukan yang diambil alih manual.
- Izin memakai yang ada: `ai.knowledge` (wizard, evaluasi), `analytics.view`, `config.manage`; resep butuh `automation.auto_manage`, mode channel butuh `channels.configure`.

### Yang ditunda (Gelombang 2–3)
Tiket/komplain, live chat web, funnel event & tracker JS, agent spesialis, function calling + ongkir + pembayaran QR, CAPI/ROAS, Embedded Signup, TikTok/komentar IG, flow kanvas.

## Konsekuensi
- + Onboarding dari "rakit sendiri" menjadi beberapa klik; koreksi AI menjadi siklus tertutup di dalam produk.
- + 12 parameter baru otomatis muncul di Pengaturan → Konfigurasi (tanpa kode UI).
- − Jam Kerja AI memakai penanda Redis: bila Redis dikosongkan, percakapan yang diambil alih AI tidak otomatis kembali ke tim sampai staf mengambilnya manual.
- − "Visitor" saat ini berarti kontak yang belum pernah membalas; arti "Visitor web" penuh menunggu live chat/tracker (Gelombang 2).
