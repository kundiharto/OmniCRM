# Fase 7 — Kampanye, Follow-up Otomatis & Status WhatsApp

- **Status:** Selesai diimplementasikan (2026-12-07).
- **ADR:** 0015 (persetujuan & STOP), 0016 (kemampuan engine), 0017 (blast & risiko Baileys)

## Blast pesan
- **Audiens:** kontak CRM (filter tag & status prospek), baris CSV/Excel/tabel tempel (kolom nomor/email + kolom nama, semua kolom jadi variabel `{{nama_kolom}}`), atau **grup WhatsApp** (Baileys).
- **Isi:** teks dengan variabel (`{{nama}}`, `{{telepon}}`, …), lampiran, template balasan yang sama dengan Inbox; Cloud API wajib template resmi (parameter boleh berisi variabel). Pratinjau 3 penerima pertama sebelum kirim.
- **Penjadwalan:** kirim sekarang atau terjadwal; kalender bulanan menampilkan blast & status terjadwal.
- **Pengaman pengiriman (dicek saat kirim, bukan saat dibuat):**
  - Promosi hanya ke kontak `opted_in` (atau baris yang diatestasi pengirim); kontak STOP selalu dilewati.
  - Batas frekuensi 3 promosi / 7 hari per kontak; jam tenang 21.00–08.00 zona waktu workspace.
  - Jeda acak antar-penerima (min–maks detik), satu penerima per tick, batas harian per nomor.
  - Pesan kampanye berprioritas rendah di antrian per nomor → balasan Inbox selalu didahulukan.
  - Jeda otomatis bila tingkat gagal tinggi atau WhatsApp terputus; dapat dilanjutkan manual.
- **Laporan:** terkirim / sampai / dibaca / dilewati (dengan alasan) / gagal per penerima, diperbarui dari status pengiriman channel.

## Follow-up sequence
Langkah bertahap (jeda dalam jam), berhenti otomatis saat pelanggan membalas atau mengetik STOP. Kontak didaftarkan per tag (UI) atau per kontak (API). Kategori promosi menghormati persetujuan.

## Status WhatsApp
Teks/tautan (warna latar), foto, video — sekarang atau terjadwal, dengan pratinjau & riwayat (jumlah kontak penerima). Hanya Baileys; terlihat oleh kontak yang menyimpan nomor bisnis.

## Template dipakai bersama
Template Balasan (Pengaturan) kini bisa membawa lampiran (≤5) dan dipakai di Inbox (`/kode`) maupun di blast.

## Batasan
- Telegram, Instagram, Messenger tidak dapat dipakai untuk blast (platform melarang memulai percakapan).
- Baileys adalah klien tidak resmi: risiko pembatasan nomor tetap ada walau ada pengaman; untuk volume besar gunakan Cloud API.

## Uji
Audiens baris dengan atestasi, lewati opted_out & no_consent, batas frekuensi, variabel ter-render, status selesai, penghitungan duplikat, sequence berhenti saat dibalas, status ditolak di channel non-Baileys, kalender; UI Blast/Kalender/Sequence/Status diperiksa di browser.
