# ADR-0035: Token Efficiency & Cost-Control Engine

- **Status:** Accepted
- **Tanggal:** 2026-12-12

## Konteks
Lapisan AI (ADR-0007…0013, 0021) sudah punya abstraksi provider, pencatatan biaya (`ai_requests`), Co-Pilot, RAG dengan pgvector, gaya per-user, dan ekstraksi pasif. Namun tiap pesan masuk memicu Co-Pilot dengan 20 pesan riwayat + 5 potongan KB + deskripsi produk panjang + 3 contoh gaya, dan ekstraksi pasif berjalan setelah setiap percakapan tenang. Biayanya tidak hemat dan penghematannya tidak terukur.

## Keputusan
Satu mesin penghematan di `packages/ai/src/efficiency/`, terpasang di jalur yang ada (bukan lapisan baru yang menduplikasi). Setiap bagian punya **feature flag** dan ambang yang dapat diubah **per workspace** (`ai_policies.data.efficiency`, jsonb parsial → tanpa migrasi untuk konfigurasi; nilai di luar rentang dijepit). Flag dimatikan = perilaku lama persis.

| # | Bagian | Perilaku (default) | Flag |
|---|---|---|---|
| 1 | **Message Debouncer** | Pesan beruntun pelanggan digabung dalam **2,5 dtk** (jendela menggeser tiap pesan, dibatasi 10 dtk sejak pesan pertama) sebelum Co-Pilot dipicu. Antrian Redis sorted-set; klaim `ZREM` atomik (aman multi-instance). Saran dibuat dari **semua** pesan pelanggan beruntun sebagai satu konteks. | `debouncer` |
| 2 | **Zero-Token Gate** | Basa-basi/acknowledgment ("halo", "oke", "terima kasih", emoji saja, stiker tanpa teks) → tidak ada panggilan AI; 3 saran statis dari tabel `ai_quick_replies` (disemai default Indonesia, dapat diubah admin). Pesan yang memuat pertanyaan/kata lain, lampiran non-stiker, atau tanda tanya **tidak** dilewati. "Buat ulang" menembus gate. | `zeroTokenGate` |
| 3 | **Semantic Cache FAQ** | Kemiripan ≥ **0,92** → pakai jawaban tersimpan tanpa LLM. Vektor pgvector (tabel dinamis `semcache_vec_*`, selaras model embedding workspace); tanpa embedding/pgvector memakai kemiripan kata (Dice). | `semanticCache` |
| 4 | **Micro-RAG** | KB: maks. **3** potongan (`LIMIT` di SQL + batas keras 10); produk maks. 3 dalam format key-value satu baris (`nama=… \| harga=… \| stok=… \| atribut=…`), tanpa deskripsi paragraf. Berlaku di Co-Pilot, simulasi, dan Auto-Pilot. | `microRag` |
| 5 | **Gaya terkompresi** | `agent_style_profiles.ai_style_summary` (≤ **60 token**, deterministik dari ciri gaya, 0 token LLM) diperbarui tiap **25** pesan terkirim + maks. **2** contoh balasan staf paling relevan (pgvector; cadangan kemiripan kata). | `styleCompression` |
| 6 | **Sliding window** | Maks. **5** pesan terakhir verbatim + ringkasan bergulir (`ai_conversation_summaries`, dibuat model ringan di batch latar; sebelum ada → ringkasan ekstraktif 0 token). | `slidingWindow` |
| 7 | **Keluaran ringkas** | Format `{"s":[{"v":"i","t":"…"}]}`, **≤ 30 kata** per opsi. Aturan format statis ditaruh di `system` (bagian prefix). Validasi: opsi terlalu panjang dipangkas (`repaired`); teks polos → satu opsi (`fallback`); kosong → 3 balasan cadangan. Format lama tetap diterima. | `compactOutput` |
| 8 | **Prompt caching** | Urutan prompt: `system` statis (persona + aturan + format) → konteks variabel → riwayat. Adapter Anthropic menandai `system` dengan `cache_control` (`cachePrefix`); adapter OpenAI-compatible mengandalkan caching prefiks otomatis penyedia. `cached_input_tokens` yang sudah dicatat dipakai mengukur hit rate. | `promptCaching` |
| 9 | **Batching ekstraksi pasif** | Tidak lagi per pesan: hanya saat percakapan **resolved** (menembus throttle 10 mnt; kuota harian tetap) atau tiap **kelipatan 6** pesan pelanggan. Menggantikan jadwal-tiap-pesan di ADR-0021 §1 bila `batchExtraction` aktif. Batch yang sama menyegarkan ringkasan bergulir. | `batchExtraction` |
| 10 | **Model tiering** | `ai_sources.tier` (`standard`\|`utility`). Tugas latar (`extract`, `classify`, ringkasan bergulir) memilih sumber `utility` lebih dulu, fallback ke standar. Diatur lewat sumber AI yang ada (tanpa konfigurasi model baru). `ai_requests.tier` mencatat tier yang melayani. | `modelTiering` |

### Privasi & keamanan cache
- Cache **selalu** dibatasi `workspace_id` (query vektor & leksikal memfilter workspace; entri terhapus bersama workspace).
- Jawaban disimpan **netral**: nama kontak → `{{nama}}`, diisi nama kontak yang sedang dilayani saat dipakai. Tidak disimpan bila memuat email/nomor telepon/nilai profil kontak. Hanya pertanyaan mandiri (tanpa rujukan "yang tadi", pesanan, resi) dan hanya bila jawaban bersumber dari KB/katalog.
- Invalidasi: (a) `indexDocument` menghapus seluruh cache workspace; (b) setiap entri memuat **cap pengetahuan** (hash dokumen KB terbit, produk aktif — termasuk harga & stok —, versi profil asisten); cap berbeda → entri tidak pernah dipakai dan dibuang saat penyimpanan berikutnya.
- Contoh gaya tetap diakses lewat RLS per user (ADR-0013); tabel vektor contoh memfilter `user_id`, teks dibaca lewat `withUserScope`.
- **Tidak ada isi prompt/jawaban dicatat** (ADR-0011): `ai_efficiency_events` hanya menyimpan jenis, jumlah, skor kemiripan, dan estimasi token.

### Pengukuran
`ai_efficiency_events` (`gate_skip`, `cache_hit`, `cache_miss`, `debounce_merge`, `context_trim`, `batch_skip`, `format_repaired`, `format_fallback`). Token yang dihindari untuk satu panggilan penuh = rata-rata input+output `ai_requests` 30 hari terakhir purpose itu (default 1500+180 bila belum ada data); biaya = token × rata-rata biaya/token workspace (kosong bila belum ada harga di price book). Pemangkasan konteks dihitung dari karakter yang tidak dikirim (≈4 karakter/token). Penghematan tier utility = token tier utility × selisih biaya/token terhadap tier standar (bila keduanya punya data). `GET /ai/efficiency/stats` + panel di **AI → Pemakaian & audit**. Semua angka adalah **estimasi**.

## Konsekuensi
- **Co-Pilot on-demand (amandemen)**: flag `autoSuggest` default **mati** — saran tidak dibuat otomatis tiap pesan masuk, hanya saat staf menekan "Minta saran AI" (0 token otomatis). Bila `autoSuggest` dinyalakan, Co-Pilot tertunda ≥ 2,5 dtk setelah pesan terakhir (debouncer); matikan `debouncer` atau turunkan `debounceMs` bila tidak diinginkan.
- Ekstraksi pasif tidak lagi menangkap fakta di tengah percakapan pendek (<6 pesan) sampai resolved; tombol ekstraksi manual tetap ada.
- Migrasi 0038 non-breaking: kolom/tabel baru bernilai default, tidak ada yang dihapus. Dua tabel vektor dinamis (`semcache_vec_*`, `style_vec_*`) dibuat saat pertama dipakai, seperti `kb_vec_*` (ADR-0012).
- Aturan format keluaran Co-Pilot pindah dari pesan pengguna ke `system` bila `compactOutput` aktif.

## Terkait
ADR-0007, ADR-0009, ADR-0011, ADR-0012, ADR-0013, ADR-0021


## Amandemen: semua parameter dapat dikonfigurasi

Tidak ada ambang yang tertanam di kode. Selain 11 saklar fitur, panel **AI → Pemakaian & audit → Pengaturan efisiensi** (admin) mengatur: jendela & batas tunggu debounce, ambang kemiripan cache, maks. entri cache, min. kata dan maks. karakter pertanyaan yang di-cache, maks. kata basa-basi (gate), TOP potongan KB, contoh gaya, pesan verbatim, interval ringkasan gaya, token ringkasan gaya, panjang ringkasan bergulir, maks. kata per opsi, batas token keluaran, batas karakter pesan pelanggan, dan kelipatan ekstraksi batch. Teks balasan cepat statis (Zero-Token Gate) bisa diubah dan dinonaktifkan per baris di panel yang sama. Semua disimpan per workspace di `ai_policies.data.efficiency`, dijepit ke rentang aman, dan punya tombol **Kembalikan bawaan**. Menambah parameter baru = tambah satu kunci di `config.ts`, skema PATCH, dan daftar `NUMS` di UI.
