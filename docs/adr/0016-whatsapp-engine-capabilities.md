# ADR-0016: Kemampuan per engine WhatsApp

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Dua engine WhatsApp (Baileys & Cloud API) berbeda kemampuan. Fitur seperti tombol interaktif, template, Status/Story, dan grup tidak tersedia merata. Staf tidak boleh dibingungkan, dan fitur tidak boleh "gagal diam-diam".

## Keputusan
- Setiap channel adapter mendeklarasikan **`ChannelCapabilities`** (ADR-0003) — satu sumber kebenaran yang dibaca UI dan semua mesin fitur (flow builder, kampanye, API publik).
- Matriks awal (diverifikasi ulang saat implementasi tiap fase):

| Kemampuan | Baileys | Cloud API |
|---|---|---|
| Teks & media | ✅ | ✅ |
| Tombol / list interaktif | ❌ → **otomatis diganti pilihan teks bernomor** | ✅ |
| Template pesan resmi | — | ✅ (wajib di luar jendela 24 jam) |
| Jendela layanan 24 jam | — | ✅ ditegakkan |
| Status / Story | ✅ | ❌ |
| Kirim ke grup, kelola grup, anti-spam | ✅ (bila nomor anggota/admin) | ⏳ perlu verifikasi dukungan Meta |
| Indikator mengetik | ✅ | ⏳ perlu verifikasi |
| Cek nomor terdaftar di WhatsApp | ✅ (dibatasi, ADR-0017) | ⏳ perlu verifikasi |

- **Degradasi selalu terlihat:** bila fitur tidak didukung engine nomor yang dipilih, UI menampilkan penanda dan alternatifnya (mis. "tombol akan tampil sebagai pilihan bernomor"); fitur yang tidak punya alternatif dinonaktifkan untuk nomor tersebut, bukan disembunyikan tanpa penjelasan.
- Flow builder menyimpan definisi alur secara **engine-agnostik** (node pilihan); renderer per engine yang menentukan tampilan (tombol vs teks bernomor) dan pengenalan jawaban (klik tombol vs angka/teks).

## Konsekuensi
- Fitur baru wajib menyatakan kemampuan yang dibutuhkannya; validasi dilakukan saat konfigurasi dan saat kirim.
- Penambahan engine/channel baru cukup mendeklarasikan kemampuannya.

## Terkait
ADR-0003, ADR-0015, ADR-0017, ADR-0018
