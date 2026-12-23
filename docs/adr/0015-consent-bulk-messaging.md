# ADR-0015: Consent & pesan massal

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Fase 7 (Kampanye) menambahkan blast dengan variabel, jadwal, follow-up sequence, dan pesan ke grup; Fase 6 menambahkan otomasi; Fase 8 membuka API publik. Semua jalur ini dapat mengirim pesan yang **tidak diawali pelanggan**. Tanpa pengendalian persetujuan, nomor berisiko diblokir WhatsApp (terutama lewat Baileys yang tidak resmi), dan bisnis berisiko melanggar aturan perlindungan konsumen/data.

## Keputusan

### 1. Kategori pesan
| Kategori | Contoh | Syarat |
|---|---|---|
| `service` | Balasan staf/AI dalam percakapan yang diawali pelanggan; konfirmasi pesanan yang diminta pelanggan | Tidak perlu opt-in; tetap tunduk pada aturan engine (mis. jendela 24 jam Cloud API) |
| `marketing` | Blast, kampanye, follow-up sequence, promosi via API | **Wajib** status `opted_in` |
| `transactional` | OTP, notifikasi tagihan/pesanan via API | Tidak perlu opt-in marketing; tetap diblokir bila kontak berhenti dari semua pesan, kecuali OTP (ADR-0050) |

### 2. Status persetujuan
- Disimpan per **identitas channel** (`contact_identities`): `consent_status` (`unknown` · `opted_in` · `opted_out`), `consent_source` (form, import, keyword, manual, api), `consent_at`, `opted_out_at`, `opt_out_scope` (`marketing` · `all`).
- Impor CSV/Excel hanya dapat menandai `opted_in` bila kolom persetujuan disertakan **dan** pengimpor mencentang atestasi sumber persetujuan; selain itu `unknown`.
- `unknown` **tidak** boleh menerima pesan `marketing`.

### 3. STOP & suppression
- Kata kunci berhenti dapat diatur (default: `STOP`, `BERHENTI`, `UNSUBSCRIBE`, `STOP PROMO`); pemulihan: `MULAI`, `START`.
- Saat diterima: status → `opted_out`, semua sequence aktif & jadwal kirim untuk kontak itu **dibatalkan**, satu pesan konfirmasi dikirim, tercatat di audit.
- **Pemeriksaan suppression dilakukan saat pesan benar-benar akan dikirim** (di worker antrian), bukan hanya saat dijadwalkan.
- Follow-up sequence juga berhenti otomatis ketika pelanggan **membalas apa pun**.

### 4. Perlindungan nomor & frekuensi
- Antrian kampanye **terpisah dan berprioritas lebih rendah** dari balasan Inbox — blast tidak pernah menunda balasan staf.
- **Baileys:** batas harian per nomor (default konservatif, dapat dinaikkan admin dengan peringatan), jeda acak antarpesan dengan batas bawah yang tidak dapat dinolkan, *warm-up* bertahap untuk nomor baru, dan **penghentian otomatis kampanye** bila tingkat kegagalan/indikasi pembatasan naik atau sesi logout.
- **Cloud API:** pesan `marketing` di luar jendela 24 jam wajib memakai template yang disetujui Meta; mengikuti batas pesan (tier) dari Meta.
- **Batas frekuensi per kontak** (default: maksimal N pesan marketing per 7 hari) dan **jam tenang** (default 21.00–08.00 zona waktu workspace).
- Satu penerima tidak menerima pesan yang sama dua kali dalam satu kampanye (dedup).

### 5. Audit
Setiap kampanye menyimpan: pembuat, penyetuju (opsional, untuk role Agent), daftar penerima beserta alasan dilewati (opted_out, unknown, frequency cap, jam tenang), status per penerima, dan riwayat pengiriman.

## Alternatif yang ditolak
- **Blast tanpa status persetujuan:** risiko blokir nomor & pelanggaran hukum terlalu tinggi.
- **Pemeriksaan hanya saat penjadwalan:** opt-out yang masuk setelah jadwal dibuat akan terlewat.

## Konsekuensi
- Fitur blast/sequence/API marketing bergantung pada data persetujuan yang rapi; UI impor dan form harus mengumpulkannya.
- Risiko blokir pada Baileys **berkurang tetapi tidak hilang**; Cloud API tetap direkomendasikan untuk kampanye bervolume.

## Terkait
ADR-0003, ADR-0005, ADR-0016, ADR-0017
