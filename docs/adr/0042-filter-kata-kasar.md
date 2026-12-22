# ADR-0042: Filter kata kasar bahasa Indonesia (deterministik, tanpa AI)

- **Status:** Accepted
- **Tanggal:** 2026-12-14

## Konteks
Pelanggan kadang melecehkan agen, agen/AI bisa tak sengaja menulis kata kasar (atau menyebut pesaing), dan grup WhatsApp
butuh moderasi bahasa. Sudah ada: anti-spam & moderasi grup (ADR-0018/0019, aturan `keywords` manual), Aksi Otomatis (ADR-0026),
notifikasi (ADR-0030), konfigurasi terpusat (ADR-0036), efisiensi token (ADR-0035: kerjakan deterministik dulu, AI terakhir).

## Riset repositori sumber
[`drizki/indonesian-badwords`](https://github.com/drizki/indonesian-badwords) (diperiksa 2026-12-14):

| Aspek | Temuan |
|---|---|
| Lisensi | **MIT** © 2022 Dwi Rizki Irawan (+ data karakter mirip dari Unicode confusables, **Unicode License V3**, tercantum di `THIRD_PARTY_NOTICES` paket). Boleh dipakai komersial dengan atribusi. |
| Pemeliharaan | Aktif: rilis 2.8.2 (npm, 2026-12-11), CI, tes ekstensif (±40 berkas), `SECURITY.md`, changelog, 35 bintang, tidak diarsipkan. |
| Format | Paket npm (ESM + CJS + TypeScript), **nol dependensi runtime**, Node ≥ 22 (sama dengan proyek ini). Daftar kata ada **di dalam paket** (tidak ada unduhan saat berjalan). |
| Data | 222 kata bawaan konservatif, 329 daftar diperluas, 172 "reviewed"; tiap kata punya **kategori** (hinaan, vulgar seksual/ekskresi, hinaan identitas, seruan kasar, penistaan), **tingkat 1–4**, dan **wilayah** (mis. Jawa, Sunda). |
| Fitur | Pencocokan **batas kata** (kata di dalam kata lain tidak cocok), normalisasi Unicode/lebar/huruf besar-kecil, leetspeak (`g0bl0k`), evasion opsional terbatas (pemisah, huruf berulang, karakter mirip), fuzzy opsional, pengecualian frasa, jaminan kerja terbatas (anti-DoS), offset tepat. |
| Filosofi | "False positive adalah bug": kata ber-arti sehari-hari (`anjing`, `babi`) **tidak** ada di daftar bawaan. Cocok dengan kebutuhan CRM. |

**Keputusan: dipakai** sebagai dependensi `indonesian-badwords@2.8.2` (versi dikunci tepat di `apps/api/package.json` + `package-lock.json`).
Alternatif ditolak: menyalin daftar kata ke repo (kehilangan perbaikan & tes upstream), memanggil AI (biaya token, ADR-0035),
mengunduh daftar saat berjalan (rantai pasok tak terkontrol).

## Keputusan desain
1. **Mesin murni** `apps/api/src/services/profanity-engine.ts` (tanpa DB/jaringan): membungkus pustaka; tingkat pustaka 1/2/3-4 → **ringan/sedang/berat**; kata kustom punya tingkat sendiri; kata pustaka tanpa tingkat dianggap *sedang* (tidak pernah dianggap bersih); teks dipotong 8000 karakter; cache pemeriksa per konfigurasi (maks. 200).
2. **Pencocokan** standar (huruf besar/kecil, leetspeak, lebar penuh, batas kata) atau **teliti** (opsional: pemisah `g-o-b-l-o-k`, huruf berulang, karakter mirip) — teliti memberi lebih banyak positif palsu, jadi bukan bawaan. Daftar diperluas (kata berkonteks ganda) juga opsional.
3. **Data per workspace** (tabel `profanity_terms`, migrasi 0044): `custom` (kata tambahan + tingkat + cakupan masuk/keluar/keduanya — mis. nama pesaing untuk melindungi merek pada pesan keluar) dan `allow` (pengecualian frasa: nama tempat/marga seperti "Bajingan Sidoarjo"). Maks. 500 entri, dikelola via `/api/profanity/terms`, diaudit.
4. **Data referensi global tidak disalin ke DB**: sumber kebenarannya paket yang dikunci versinya. **Cara pembaruan**: naikkan versi tepat di `apps/api/package.json` → `npm install` → jalankan `profanity-unit` + `profanity-api` (periksa kasus positif palsu) → catat di ADR/CHANGELOG. Tidak ada fetch saat berjalan.
5. **Tindakan dapat dikonfigurasi** (Pengaturan → Konfigurasi → "Filter kata kasar", ADR-0036; dapat diubah pemegang `profanity.manage`):
   `profanity.inboundAction` mati/tandai/tandai+beri tahu supervisor · `profanity.outboundAction` mati/peringatkan agen/blokir (konfirmasi agen) · `profanity.minLevel` · `profanity.matching` · `profanity.expandedList` · `profanity.groupAction` ikuti aksi aturan grup / hanya catat.
   Bawaan: masuk = tandai, keluar = peringatkan, grup = ikuti (hanya bila aturan grup mengaktifkannya).
6. **Titik integrasi**
   - *Pesan masuk pelanggan* (`ingest.ts`, non-grup, setelah pesan tersimpan, tidak menahan ingest): catat `profanity_events`, tandai `conversations.meta.profanity`, notifikasi `profanity.detected` bila mode "beri tahu". Penanda "· kata kasar" di header chat (24 jam) bagi pemegang `profanity.view`.
   - *Balasan keluar* (`outbound.ts` `sendMessage`): hanya teks bebas dari **agen** dan **AI** (bukan catatan internal/template/kampanye/sistem — variabel nama pelanggan bisa kebetulan cocok). Mode peringatkan → terkirim + toast; mode blokir → agen menerima 409 `profanity_confirm` dan harus menegaskan (`confirmProfanity`, butuh izin `profanity.override`, bawaan semua peran); **balasan AI tidak pernah terkirim otomatis**: ditahan ke antrean persetujuan supervisor yang sudah ada (ADR-0024 §9) + notifikasi.
   - *Grup WhatsApp* (`groups.ts`): aturan `profanity` baru di `GroupRuleSet` (JSON, tanpa migrasi), tampil di editor aturan grup; memakai mode pantau/tindak, daftar tindakan, whitelist, dan batas laju moderasi yang sudah ada.
   - *Aksi Otomatis* (ADR-0026): `profanity_events` otomatis menjadi model (pemicu "saat dibuat", kondisi pada `level`, `direction`, `source`, `match_count`, `custom`, …) dan ada dua resep bawaan; `profanity_terms` masuk `DENY_TABLES`.
   - *Uji teks / rancangan kampanye*: `POST /api/profanity/check` (teks tidak disimpan, tidak memicu apa pun).
7. **Privasi (UU PDP)**: `profanity_events` hanya menyimpan arah, sumber, tingkat, jumlah, kategori, apakah kata kustom, tindakan, dan id konteks — **tidak pernah isi pesan atau kata yang cocok**; log audit hanya jenis/tingkat/cakupan istilah (bukan istilahnya). Data ikut terhapus bersama workspace (FK cascade). Penerima notifikasi dibatasi izin `profanity.view` & aturan cakupan data notifikasi (ADR-0030/0027).
8. **Izin (ADR-0027/0041)**: modul `profanity` — `view` (supervisor+: log & uji teks), `manage` (supervisor+: kata kustom/pengecualian/pengaturan), `override` (semua: kirim setelah konfirmasi). Terdaftar di `features.ts` (fitur `profanity`) sehingga tes registri & peninjauan izin baru bekerja; peran kustom tidak otomatis mendapat izin baru.

## Tempat yang SENGAJA tidak dipasangi (positif palsu > manfaat)
- **Nama kontak/profil & alamat**: nama orang/tempat sah mengandung kata yang sama (marga, desa "Bajingan", "Asu…" Jawa). Tidak ditandai.
- **Template/kampanye/pesan sistem saat kirim**: variabel nama pelanggan bisa cocok; diperiksa **saat merancang** lewat Uji teks, bukan saat kirim.
- **Kotak keluar `fromMe` & catatan internal**: bukan komunikasi ke pelanggan.
- **Skor sentimen/AI**: filter ini mengukur kosakata, bukan niat; tidak dipakai untuk menurunkan prioritas/menolak pelanggan otomatis.
- **Form/widget publik & Live Chat**: pesan Live Chat sudah lewat `ingestInbound` (tercakup); form layanan publik belum diperiksa (belum ada kebutuhan; dapat ditambahkan lewat `/profanity/check`-style service bila perlu).

## Konsekuensi
- Biaya token 0; biaya CPU mikrodetik per pesan (cache pemeriksa per workspace).
- Pembaruan daftar adalah keputusan manusia (naikkan versi + tes), bukan otomatis.
- Bahasa daerah tercakup sebatas daftar pustaka (Jawa/Sunda); kata daerah lain → kata kustom.
- Positif palsu tak mungkin nol: gunakan pengecualian & ambang; mode "teliti" sebaiknya dipakai sadar.
