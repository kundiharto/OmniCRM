# Fase 21 — Percakapan yang fokus & UI responsif (ADR-0028)

Hanya `apps/web`; tanpa perubahan API atau database.

## Inbox
- Panel detail kontak tidak terbuka otomatis; dibuka lewat klik nama kontak, tombol info, atau menu "⋯".
- Baris aksi cepat: tahap pipeline, status prospek, penangan, tag, catatan internal.
- Header: Selesai, info, dan "⋯" selalu terlihat; mode AI dan Tunda pindah ke "⋯" bila sempit.
  Menu WhatsApp, spam, dan Sampah kini ada di "⋯".
- Ponsel: daftar ↔ percakapan satu kolom dengan tombol kembali; ketuk pesan untuk aksi pesan;
  di layar sentuh Enter membuat baris baru.

## Modul lain
- Ponsel: bilah navigasi bawah (4 modul pertama + "Lainnya"); menu modul menjadi tab geser.
- Kontak: kartu di ponsel, filter dilipat. Pipeline: pindah tahap lewat pilihan di layar sentuh.
- Formulir satu kolom, modal menjadi sheet, tabel lebar bisa digeser, `dvh` dan safe-area.

## Verifikasi
- `npm run typecheck` dan `npm run build:web` lolos.
- Browser pane 375, 768, 1280 (plus 1024 untuk Inbox): pemeriksaan otomatis overflow horizontal di
  seluruh rute modul, tumpang tindih di 375/768, dan screenshot tiap modul.
- Data uji lewat channel Simulator, dihapus sesudahnya; tidak ada pesan terkirim ke pelanggan.

## Belum diverifikasi
- Perangkat fisik / iOS Safari (keyboard layar, safe-area, gestur).
- Menu WhatsApp di "⋯" dan lampiran WA (tidak diuji pada nomor sungguhan).
- Sebagian besar modal editor belum dibuka satu per satu di ponsel.
- Tampilan peran dengan izin terbatas.
