# Fase 14 — Kampanye berbasis peristiwa

- **Status:** Selesai diimplementasikan (2026-12-07). **ADR:** 0022
- **Kode:** `services/segments.ts`, `services/lifecycle.ts`, `routes/lifecycle.ts`, UI `pages/Lifecycle.tsx` (Kampanye → Otomasi siklus hidup / Antrean persetujuan / Segmen).

## Segmen dinamis
Filter: tag, status prospek, bulan ulang tahun (field tanggal), punya relasi (anak/pasangan/orang tua/…), bulan ulang tahun keluarga, RFM (beli terakhir ≤/≥ N hari, jumlah beli, total belanja), pasif chat ≥ N hari, persetujuan. Dihitung ulang setiap dipakai (pratinjau jumlah & contoh langsung). Dapat menjadi audiens **Blast** (Fase 7).

## Pemicu harian (≥ 07.00 zona workspace, sekali per tanggal per aturan)
| Pemicu | Waktu |
|---|---|
| Ulang tahun pelanggan (field tanggal) | H-N … H-0 |
| Ulang tahun keluarga (filter hubungan) | H-N … H-0 |
| Momen penting keluarga | H-N … H-0 |
| Anniversary pelanggan (pembelian pertama) | H-N … H-0 |
| Setelah pesanan selesai | H+N |
| Pengingat order ulang (pesanan terakhir) | H+N |
| Pelanggan pasif | tepat N hari tanpa chat |
Opsional dibatasi segmen. Satu kejadian per kontak per aturan (`lifecycle_runs` unik) — evaluasi ulang tidak pernah menggandakan.

## Draf & eksekusi
- **AI composer** (purpose `compose`): pesan personal ≤ 3 kalimat dari profil, data peristiwa, panduan aturan, 6 pesan terakhir; tanpa mengarang harga/promo. Tanpa AI → template + variabel.
- **Antrean persetujuan** (default): edit, setujui (satu/massal), tolak. **Kirim otomatis**: langsung antre.
- **Safe delivery**: jam kirim workspace (default 08.00–20.00), jeda acak per aturan (default 20–60 dtk), kuota harian per channel, prioritas rendah di antrean nomor, consent (ucapan dilewati bila STOP; promosi wajib opt-in). Pesan diberi `meta.lifecycleRuleId` untuk atribusi.

## Uji
Segmen "punya anak & pernah beli" = 1; aturan ulang tahun anak H-13 → pratinjau Rara (20/12) → draf AI → evaluasi ulang 0 → disetujui → terkirim (simulator) dengan penanda lifecycle; UI tab tampil.
