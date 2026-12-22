# Fase 28 — Konfigurasi Terpusat

Keputusan: [ADR-0036](../adr/0036-centralized-configuration.md). Menu **Pengaturan → Konfigurasi** (izin `config.view` / `config.manage`).

## Yang dibangun
- Registry parameter di `packages/shared/src/settings.ts` (33 parameter pada rilis ini, 11 grup) + tabel `app_settings` / `app_settings_history` (migrasi 0039).
- Layanan `createSettingsService` (`packages/db/src/app-settings.ts`) dipakai api & worker: cache 15 dtk, jepit, riwayat, fallback ke bawaan.
- API generik `GET|PATCH /settings/config`, `POST /settings/config/reset`, `GET /settings/config/history` + audit log.
- UI generik `ConfigSettings.tsx`: pencarian, grup, "Diubah dari bawaan", "hati-hati" + konfirmasi, pratinjau dampak, Kembalikan bawaan (parameter/grup), riwayat, tautan ke panel yang sudah ada, mobile-friendly.
- Tes: `settings-unit.test.ts` (registry, jepit, jam tenang), `settings-api.test.ts` (RBAC, validasi, riwayat, reset, efek nyata masa undangan, izin per-parameter).

## Cara menambah parameter
Tiga langkah di [ADR-0036 §Cara menambah parameter](../adr/0036-centralized-configuration.md): (1) satu entri `SETTINGS_REGISTRY`, (2) `await settings.get(ws, 'kunci')` di tempat pakai, (3) `npm test`. Tanpa menyentuh UI/API/migrasi.

## Inventaris hasil audit (apps/api, apps/web, apps/worker, apps/wa-gateway, packages/*)
Legenda status: ✅ sudah dapat diatur · ⏳ layak, belum dimigrasi · — sengaja tidak.

| Parameter | Lokasi | Bawaan | Kategori | Layak dikonfigurasi? | Status |
|---|---|---|---|---|---|
| Maks. promo / pelanggan / minggu | services/campaigns.ts | 3 | Kampanye | Ya (kepatuhan, risiko blokir) | ✅ `campaign.freqCapPerWeek` |
| Jam tenang mulai / selesai | services/campaigns.ts | 21 / 08 | Kampanye | Ya | ✅ `campaign.quietStartHour/EndHour` |
| Prioritas antrean kampanye | campaigns.ts `CAMPAIGN_PRIORITY` | 10 | Kampanye | Tidak — detail internal antrean | — |
| Batas harian per nomor, jeda antar pesan | kolom `campaigns.dailyCap` / pengaturan kampanye | per kampanye | Kampanye | Sudah dapat diatur per kampanye | ✅ sudah ada (UI Kampanye) |
| Anti-banjir notifikasi (batas biasa/mendesak, jendela) | services/notifications.ts | 20 / 60 / 600 dtk | Notifikasi | Ya | ✅ `notif.floodLimit/floodLimitUrgent/floodWindowSec` |
| Jeda email notifikasi | env `NOTIF_EMAIL_DELAY_SEC` | 300 dtk | Notifikasi | Ya | ✅ `notif.emailDelaySec` |
| Jam hening, eskalasi, ringkasan, retensi notifikasi, SLA warn | `notification_settings` (ADR-0030) | — | Notifikasi | Ya | ✅ sudah ada → ditautkan |
| Interval pemindai notifikasi | env `NOTIF_SCAN_MS` | 20 dtk | Infrastruktur | Tidak — beban sistem | — |
| Dianggap tidak hadir setelah | shared `NO_SHOW_AFTER_MIN` | 30 mnt | Booking | Ya | ✅ `booking.noShowAfterMin` |
| Maks. jadwal mendatang per kontak (publik) | routes/booking-public.ts | 3 | Booking | Ya | ✅ `booking.maxUpcomingPerContact` |
| Kalimat konfirmasi/ubah/batal/H-24/H-1 | services/booking-messages.ts | teks | Template sistem | Ya | ✅ `booking.msgConfirm/…/msgH1` |
| Durasi, buffer, jeda slot, min. pemberitahuan, horizon, pengingat, jam kerja, zona | tipe acara (`event_types`) + `DEFAULT_BOOKING_HOURS` | 30/15/… | Booking | Ya | ✅ sudah per tipe acara (Kalender) → ditautkan |
| Rate-limit baca/tulis halaman booking publik per IP | routes/booking-public.ts, env `BOOKING_WRITE_LIMIT` | 240/mnt · 10/10 mnt | Keamanan | Tidak — anti-abuse per IP | tetap env |
| Jendela sinkron kalender (90 hari), poll 5 mnt | services/calendar-sync.ts | 90 hr / 5 mnt | Infrastruktur | Tidak | — |
| Balasan setelah opt-in promo | services/automation.ts | teks (wajib STOP) | Template sistem | Ya | ✅ `msg.optInThanks` |
| Balasan setelah STOP / kata kunci STOP-MULAI | services/automation.ts `STOP_WORDS` | teks / daftar | Template sistem | Sebagian — teks STOP bersifat kepatuhan | ⏳ belum (lihat daftar) |
| Masa berlaku undangan pengguna | routes/users.ts | 72 jam | Tim & akun | Ya | ✅ `team.inviteHours` |
| Kuota cek nomor WA / jam | routes/public-api.ts | 60 | API | Ya | ✅ `api.numberCheckPerHour` |
| Maks. OTP / nomor / jam | routes/public-api.ts | 5 | API (keamanan) | Ya, rentang sempit (1–20) | ✅ `api.otpPerRecipientPerHour` |
| Maks. tindakan moderasi / menit | services/groups.ts | 10 | Grup WA | Ya (perlindungan nomor) | ✅ `group.actionsPerMinute` |
| Keluarkan setelah N pelanggaran / 24 jam | services/groups.ts | 3 | Grup WA | Ya | ✅ `group.removeAfterViolations` |
| Kedalaman rantai aturan otomasi | services/auto-engine.ts | 3 | Otomasi | Ya, rentang sempit (1–5) | ✅ `auto.maxChainDepth` |
| Hening/jeda/kuota ekstraksi AI | services/extraction.ts, env `EXTRACTION_DAILY_QUOTA` | 2 mnt / 10 mnt / 300 | AI | Ya | ✅ `ai.extractQuietMin/ThrottleMin/DailyQuota` |
| Contoh balasan minimum profil gaya | services/style.ts | 5 | AI | Ya | ✅ `ai.styleMinSamples` |
| Seluruh efisiensi AI (debounce, cache, Micro-RAG, jendela, flag) | `ai_policies.data.efficiency` (ADR-0035) | — | AI | Ya | ✅ sudah ada → ditautkan |
| Retensi: log AI, API, webhook, automasi, moderasi, simulasi | services/ops.ts, env `RETENTION_*` | 180/90/30/90/180/30 hr | Retensi | Ya | ✅ `retention.*` (kini per workspace) |
| Retensi notifikasi | `notification_settings.retentionDays` | 90 hr | Retensi | Ya | ✅ sudah ada → ditautkan |
| Kebijakan sesi/2FA/sandi (panjang, kedaluwarsa, idle, maks sesi) | `workspaces.settings.security` | lihat kode | Keamanan | Ya, sudah punya panel | ✅ sudah ada → ditautkan |
| SLA per prioritas, round-robin, persetujuan balasan, intent routing | `orchestration_settings` | 15/30 · 5/15 · 2/10 | Routing | Ya | ✅ sudah ada (Tim & routing) → ditautkan |
| Pipeline & tahap, status prospek, field kontak | tabel masing-masing | — | CRM | Ya | ✅ sudah ada → ditautkan |
| Ambang CRM pintar (hari follow-up, VIP, loyal) | shared `SMART_CRM_DEFAULTS` (+ pengaturan workspace) | 14 hr / 3 | CRM | Ya | ⏳ punya penyimpanan, belum ditautkan di Konfigurasi |
| Aturan anti-spam bawaan, gatekeeper channel | `DEFAULT_RULES`, `DEFAULT_GATEKEEPER` | — | Anti-spam | Ya | ✅ sudah ada (Anti-Spam / channel) |
| Balasan cepat sistem (gate AI) | `ai_quick_replies` | teks | Template | Ya | ✅ sudah ada (AI) |
| Daftar kata sapaan/kategori/label (SALUTATIONS, ADDRESS_LABELS, TASK_TYPES, DECISION_ROLES) | shared/smart.ts | daftar | Daftar | Ya, tapi butuh tipe daftar | ⏳ belum — butuh tipe `list` |
| Batas unggah file (64 MB), body 2 MB, webhook 5 MB | main.ts, routes/webhooks.ts | 64/2/5 MB | Berkas | Sebagian — parser dipasang saat boot | ⏳ belum — butuh `live:false` + penegakan per workspace |
| Maks. QR WA dipindai, lock TTL gateway | wa-gateway/session.ts, health.ts | 5 / 45 dtk | Infrastruktur | Tidak | — |
| Mata uang, pajak, pembulatan, penomoran dokumen | packages/money (desimal murni, tanpa kebijakan bisnis tertanam) | — | Keuangan | Belum ada kebijakan tertanam yang ditemukan | — |
| Rahasia/kunci enkripsi, VAPID, token metrik, egress/SSRF, URL/port infrastruktur | env | — | Keamanan/infra | **Tidak** — sengaja tetap di env | — |

## Belum dimigrasi (urutan saran)
1. **Daftar** (sapaan, label alamat, jenis tugas, peran keputusan, kata STOP/MULAI): butuh tipe `list` di registry (`SettingType`) + kontrol tag di UI. Catatan kepatuhan: kata STOP tidak boleh dikosongkan.
2. **Ambang CRM pintar** (`SMART_CRM_DEFAULTS`): sudah punya penyimpanan — tinggal ditautkan atau didaftarkan sebagai parameter bernilai sama.
3. **Batas unggah/ukuran body**: perlu penegakan per workspace di route unggah (parser multipart dipasang saat boot, jadi batas global tetap sebagai langit-langit).
4. **Teks balasan STOP/opt-out** (`services/automation.ts`) dan template sistem lain (mis. pesan kampanye lifecycle bawaan) — tambahkan sebagai `text` dengan `requireText`.
5. **Batas QR WA** dan parameter gateway bila kelak diperlukan (`apps/wa-gateway` tidak punya konteks workspace per sesi — perlu kunci channel→workspace).

## Verifikasi
`npm run typecheck`, `npm run build:web`, `npm test` (lihat ADR). UI diperiksa di browser pada 1280px & 375px (edit → klamp → konfirmasi → simpan → kembalikan bawaan → cari).

> Catatan 2026-12-16 (ADR-0045): parameter sinkron Odoo dan alur Pusat Approval dihapus bersama modulnya.
