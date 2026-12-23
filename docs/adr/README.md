# Architecture Decision Records (ADR)

ADR mencatat **keputusan arsitektur yang disepakati**, beserta alasan dan konsekuensinya.

## Aturan

1. **Implementasi wajib mengikuti ADR berstatus *Accepted*.** Kode yang menyimpang dari ADR dianggap bug, bukan keputusan baru.
2. **Tidak ada perubahan diam-diam.** Mengubah keputusan = membuat ADR baru yang menyatakan `Supersedes: ADR-XXXX`, lalu ADR lama diberi status `Superseded by ADR-YYYY`. Isi ADR lama tidak dihapus.
3. **Siklus status:** `Proposed` → `Accepted` → (opsional) `Superseded` / `Deprecated`. Hanya pemilik produk yang mengubah `Proposed` menjadi `Accepted`.
4. **Format:** Konteks · Keputusan · Alternatif yang ditolak · Konsekuensi · Terkait.
5. Setiap PR yang menyentuh area ber-ADR menyebutkan nomor ADR-nya di deskripsi PR.

## Indeks

| # | Judul | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | Monolit modular TypeScript + gateway channel terpisah | Accepted |
| [0002](0002-postgres-redis.md) | PostgreSQL + Redis/BullMQ sebagai infrastruktur wajib | Accepted |
| [0003](0003-channel-adapter.md) | Channel Adapter & format `NormalizedInbound` | Accepted |
| [0004](0004-encrypted-credentials.md) | Kredensial terenkripsi AES-256-GCM di database | Accepted |
| [0005](0005-per-number-outbound-queue.md) | Satu antrian kirim per nomor WhatsApp | Accepted |
| [0006](0006-contact-unification.md) | Unifikasi kontak berdasarkan nomor telepon | Accepted |
| [0007](0007-ai-provider-abstraction.md) | Abstraksi provider AI yang vendor-neutral | Accepted |
| [0008](0008-ai-credential-sources.md) | Sumber kredensial AI: BYOK, endpoint kustom, Workspace Default | Accepted |
| [0009](0009-ai-routing-fallback.md) | Mode routing AI (Individual/Workspace/Hybrid) & smart fallback | Accepted |
| [0010](0010-egress-security-layer.md) | Egress Security Layer untuk koneksi keluar | Accepted |
| [0011](0011-ai-audit-usage-log.md) | Audit, usage, biaya & keandalan request AI | Accepted |
| [0012](0012-vendor-neutral-embeddings.md) | Embedding vendor-neutral | Accepted |
| [0013](0013-isolated-per-user-learning.md) | Isolated per-user learning | Accepted |
| [0014](0014-official-subscription-connections.md) | Official Subscription Connections | Accepted |
| [0015](0015-consent-bulk-messaging.md) | Consent & pesan massal | Accepted |
| [0016](0016-whatsapp-engine-capabilities.md) | Kemampuan per engine WhatsApp | Accepted |
| [0017](0017-public-api-integrations.md) | API publik, webhook, widget & link WhatsApp | Accepted |
| [0018](0018-groups-anti-spam.md) | Grup WhatsApp & anti-spam | Accepted |
| [0019](0019-anti-spam-gatekeeper.md) | Zero-AI Anti-Spam Gatekeeper | Accepted |
| [0020](0020-proactive-crm-data-model.md) | Model data CRM proaktif (field dinamis, relasi, pesanan, multi-pipeline) | Accepted |
| [0021](0021-ai-passive-extraction.md) | AI Passive Extraction dengan konfirmasi manusia | Accepted |
| [0022](0022-lifecycle-automation.md) | Kampanye berbasis peristiwa, segmen & AI composer | Accepted |
| [0023](0023-data-governance-audit.md) | Data governance, penghapusan aman & audit trail | Accepted |
| [0024](0024-team-collaboration-orchestration.md) | Orkestrasi multi-agen & kolaborasi tim | Accepted |
| [0025](0025-wa-connection-health.md) | Kesehatan koneksi WhatsApp, rakit ulang socket & tautan tanpa QR | Accepted |
| [0026](0026-auto-actions.md) | Aksi Otomatis (gaya Odoo) & penemuan modul otomatis | Accepted |
| [0027](0027-organization-access-control.md) | Struktur organisasi, peran kustom, cakupan data & keamanan akun | Accepted |
| [0028](0028-responsive-ui.md) | Tata letak responsif & percakapan yang fokus | Accepted |
| [0029](0029-indonesian-region-addresses.md) | Alamat berjenjang & referensi wilayah Indonesia | Accepted |
| [0030](0030-smart-notifications.md) | Notifikasi pintar: satu mesin, pusat notifikasi, Web Push & preferensi | Accepted |
| [0031](0031-smart-contact-task.md) | Smart Contact & Smart Task | Accepted |
| [0032](0032-smart-calendar-booking.md) | Smart Calendar & Booking: mesin ketersediaan, halaman booking & sinkronisasi kalender | Accepted |
| [0033](0033-modern-saas-design-system.md) | Standar desain "Modern SaaS Minimalism": token, komponen bersama & badge pastel | Accepted |
| [0034](0034-actionable-hints.md) | Petunjuk yang bisa diklik: katalog bersama, `hint` di API, deep link & izin | Accepted |
| [0035](0035-token-efficiency-cost-control.md) | Token Efficiency & Cost-Control Engine: debouncer, gate, semantic cache, Micro-RAG, gaya terkompresi, sliding window, batching & model tiering | Accepted |
| [0036](0036-centralized-configuration.md) | Konfigurasi Terpusat: registry parameter, nilai per workspace, API & UI generik, riwayat & kembalikan bawaan | Accepted |
| [0037](0037-gelombang-kemudahan.md) | Gelombang kemudahan: Mulai Cepat & paket industri, Jam Kerja AI, preset AI, Evaluasi AI, tahapan customer, CSAT, sumber & UTM | Accepted |
| [0038](0038-gelombang2-tiket-livechat-tracker-agen.md) | Gelombang 2: tiket & komplain, Live Chat Website, Tracker & funnel, agen AI spesialis, impor PDF/DOCX | Accepted |
| [0039](0039-gelombang3-commerce-ai-tools-ads.md) | Gelombang 3: ongkir & QRIS, Function Calling AI, CAPI/ROAS, TikTok DM, komentar IG, flow kanvas | Accepted |
| [0040](0040-kontak-relasi-calon-kontak-sinkron.md) | Relasi kontak dua arah, calon kontak dari chat (kartu keputusan), impor/ekspor vCard/CSV & sinkron Google/Apple | Accepted |
| [0041](0041-registry-fitur-izin-terpantau.md) | Registry fitur: izin, rute, menu, data & integrasi terpantau otomatis (tes guard, sinkron izin baru, panel kesehatan) | Accepted |
| [0042](0042-filter-kata-kasar.md) | Filter kata kasar bahasa Indonesia deterministik (paket MIT `indonesian-badwords`): tingkat, kata kustom/pengecualian per workspace, tindakan terkonfigurasi, grup, Aksi Otomatis & notifikasi, tanpa menyimpan isi pesan | Accepted |
| [0043](0043-ongkir-intent-mandiri.md) | Ongkir sebagai intent mandiri di Auto-Pilot: berat+tujuan tanpa produk, klarifikasi satu pertanyaan, handover beralasan jujur | Accepted |
| [0044](0044-pencarian-menu-global.md) | Pencarian menu global (Cmd/Ctrl+K): indeks pusat dari registry, pencarian toleran salah ketik & sinonim, deep link opsi Konfigurasi, tes anti-basi | Accepted |
| [0045](0045-hapus-odoo-approval-ringkasan.md) | Penghapusan integrasi Odoo, Ringkasan bisnis, Pusat Approval | Accepted |
| [0046](0046-upgrade-baileys-7-2-4.md) | Upgrade Baileys 7.1.1 → 7.2.4 (dikunci tepat): listIds auth state, getMessage fromMe, cadangan & rollback sesi | Accepted |
| [0047](0047-panggilan-whatsapp.md) | Panggilan WhatsApp: catat di thread, notifikasi, tolak & balas otomatis (bawaan mati); opsi menjawab lewat `baileys-voip` | Accepted |
| [0048](0048-whatsapp-business.md) | WhatsApp Business: peringatan pembatasan nomor, label ↔ tag, impor katalog, keranjang → pesanan draft | Accepted |
| [0049](0049-api-publik-v1-serah-terima.md) | API publik `/api/v1` dari satu deklarasi, webhook v1 lewat outbox, serah terima AI terstruktur, Channel Custom | Accepted |
| [0050](0050-kunci-integrasi-acl-inbox.md) | Kunci integrasi dengan bukti user bertanda tangan, ACL inbox, berhenti dua level, rekonsiliasi & webhook tanpa isi chat | Accepted |
| [0051](0051-panel-erp-stateless.md) | Panel ERP di layar chat: baca langsung dari ClickERP atas nama user, pemicu draf, tanpa menyimpan transaksi | Accepted |
