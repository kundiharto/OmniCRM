# ADR-0047 — Panggilan WhatsApp: catat, tolak, balas

- Status: Accepted. Gelombang 1 diterapkan (2026-12-22) · belum diuji dengan panggilan WhatsApp nyata
- **Terkait:** ADR-0016, ADR-0025, ADR-0030, ADR-0036, ADR-0037, ADR-0041, ADR-0046

## Konteks
Sebelum ini gateway tidak menangani event `call`: panggilan ke nomor WhatsApp hanya berdering di HP dan tidak berbekas di CRM.

## Fakta teknis (diperiksa 2026-12-22)
| Jalur | Deteksi | Tolak | Jawab suara/video |
|---|---|---|---|
| `baileys` 7.2.4 (dipakai) | ✅ event `call` | ✅ `rejectCall` | ❌ |
| `baileys-voip` 0.1.3 (tidak dipasang) | ✅ | ✅ | ✅ menurut dokumentasinya |
| WhatsApp Business Calling API (Cloud API resmi) | opsi, belum diteliti rinci | | |

`baileys-voip` adalah paket pendamping dari repositori Baileys (MIT, rilis pertama 8 Des 2026). Butuh `node-datachannel` (biner native) dan FFmpeg untuk audio selain PCM.
Dokumentasinya sendiri menyebut paket ini baru dan masih kasar. Audio keluar-masuk berupa PCM 16 kHz mono; jembatan audio ke browser staf tidak disediakan dan harus dibuat sendiri.

## Keputusan
1. **Gateway hanya meneruskan** (`apps/wa-gateway/src/calls.ts`): `offer/accept/reject/timeout/terminate` → `call.event`. Sinyal teknis dan panggilan dari nomor sendiri diabaikan. Tiap `offer` juga menjadwalkan `timeout` 120 detik, supaya panggilan tidak menggantung "berdering" bila koneksi putus.
2. **Keputusan di API** (`services/calls.ts`, aturan murni `decideCall` di `packages/shared/src/calls.ts`). Tanpa AI.
3. **Bawaan aman:** hanya mencatat & memberi tahu. Tolak dan balas otomatis mati sampai diaktifkan di Konfigurasi → Panggilan WhatsApp.
4. **Pengaman balasan:** jeda per nomor (bawaan 60 menit), tidak ke pelanggan STOP, grup, karantina, nomor pengecualian, atau panggilan > 30 menit lalu. Lewat antrean kirim yang sama (batas anti-blokir tetap berlaku). Panggilan > 45 detik lalu tidak ditolak.
5. **Jam kerja** memakai `jamai.*` (Jam Kerja AI), berlaku walau mode Jam Kerja AI mati.
6. **Data:** tabel `call_events` (migrasi 0047), satu baris per panggilan. Baris thread memakai `messages.kind = 'event'` tanpa `external_id`, karena kolom itu dipakai untuk tanda dibaca dan sinkron chat WhatsApp.
7. **Urutan event:** kunci Redis per panggilan; hasil akhir tidak ditimpa event susulan. Hasil "ditolak otomatis" ditulis sebelum RPC dan dikembalikan ke "tak terjawab" bila RPC gagal.
8. **Izin:** `calls.view` (semua), `calls.manage` (supervisor+). Riwayat difilter akses channel & cakupan peran. Notifikasi `call.missed`. `call_events` terdeteksi otomatis sebagai model Aksi Otomatis.

## Batas & yang belum terverifikasi
- Panggilan grup hanya masuk riwayat.
- Alasan `accepted_elsewhere` / `rejected_elsewhere` (dijawab/ditolak di HP) **tidak tercantum di dokumentasi Baileys**; dibaca dari stanza mentah berdasarkan pengetahuan protokol. Bila WhatsApp memakai nilai lain, panggilan yang dijawab di HP akan tercatat "Berakhir tanpa dijawab". Harus dicek dengan panggilan uji.
- Apakah `rejectCall` menghentikan dering di HP tidak dijelaskan dokumentasi Baileys.

## Opsi berikutnya: menjawab panggilan dari CRM
Belum dikerjakan, menunggu persetujuan pemilik. Pekerjaan: pasang `baileys-voip` + `node-datachannel` di gateway, jembatan audio WebRTC/WebSocket ke browser staf, layar dering & serah-terima antar staf, izin mikrofon, dan aturan privasi rekaman. Risiko: paket sangat muda, dampak terhadap pemblokiran nomor tidak didokumentasikan, dan biner native di proses yang memegang sesi. Uji dulu dengan nomor cadangan, bukan nomor bisnis.

## Alternatif ditolak
- Keputusan tolak di gateway: menggandakan pembacaan konfigurasi, konsen, dan jam kerja.
- Menolak secara bawaan: mengubah perilaku nomor pelanggan tanpa persetujuan pemilik.
