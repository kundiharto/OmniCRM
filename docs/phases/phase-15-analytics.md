# Fase 15 — Analitik & atribusi omzet

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0020 §6, 0022 §7
- **Kode:** `routes/analytics.ts` (`GET /api/analytics/overview?days=7|30|90`, admin/supervisor, hanya channel yang terlihat), UI `pages/Analytics.tsx` (menu 📊).

## Metrik
- **Ringkasan:** omzet (pesanan dibayar/dikirim/selesai), omzet teratribusi kampanye & otomasi (+ persentase), percakapan baru, pesan masuk, spam ditahan, tren harian pesan masuk vs omzet.
- **Atribusi kampanye (blast) & aturan siklus hidup:** terkirim → sampai → dibaca → dibalas (≤ 3 hari) → pesanan & omzet → deal menang. Atribusi last-touch ≤ 14 hari dicatat **saat pesanan/deal dibuat** (`attribution`), sehingga laporan stabil walau pesan baru datang kemudian.
- **Agen:** percakapan, pesan, FRT median (sejak pelanggan mulai bicara → balasan staf pertama, per "giliran"), jumlah & median waktu selesai (dari dibuka → diselesaikan), nilai deal menang, nilai pesanan yang dibuat.
- **Channel:** percakapan baru, pesan masuk, FRT, waktu selesai, omzet (pesanan dari percakapan channel tsb), spam ditahan.
- Percakapan karantina tidak dihitung di FRT/SLA.

## Pendukung
`conversations.opened_at`/`resolved_at` diisi trigger DB setiap status berubah (semua jalur tulis), dengan backfill data lama.

## Uji
Pesanan setelah pesan ulang tahun teratribusi ke aturan lifecycle (Rp100.000 = 22% omzet uji); FRT agen nyata (52 dtk & 150 dtk), waktu selesai 1.160 dtk; halaman tampil.
