# ADR-0032 — Smart Calendar & Booking

- **Status:** Accepted
- **Tanggal:** 2026-12-08

## Konteks
Diminta alternatif Cal.com di dalam CRM, terhubung Smart Contact, Smart Task, dan Smart CS, dengan sinkronisasi dua arah
ke Google, Outlook, dan Apple. Prinsip: 90% aturan deterministik; AI hanya atas permintaan dengan pratinjau.
Rancangan yang disetujui: [spec](../superpowers/specs/2026-12-08-smart-calendar-booking-design.md).

## Keputusan
1. **Aturan murni di `packages/shared/src/calendar.ts`** (zona waktu, slot, jeda, area, routing, ICS). Slot dihitung
   saat diminta; tidak ada tabel slot.
2. **Sibuk = booking terkonfirmasi + tugas berjam (`tasks.scheduled_start/end`) + blok kalender eksternal.** Jeda dua
   acara berurutan tidak dijumlahkan (yang terbesar berlaku). Demo butuh staf **dan** satu unit (`booking_resources`).
3. **Anti booking ganda:** kunci transaksi Postgres per staf & unit, lalu cek ulang.
4. **Routing:** pemilik kontak yang melayani acara → hanya jadwalnya; selain itu utamakan area terdekat lalu
   round-robin. Halaman umum **tidak** memakai PIC lengket (identitas belum terbukti).
5. **Adapter kalender sendiri** (pola ADR-0003): Google, Microsoft Graph, CalDAV, dan Simulator. Tanpa dependensi npm
   baru; jaringan keluar lewat Egress Layer (ADR-0010); kredensial terenkripsi (ADR-0004).
6. **Privacy guard:** dari kalender eksternal hanya waktu & status yang disimpan. Judul diperiksa di memori untuk
   penanda "perjalanan". Booking ditulis ke **satu** kalender kerja.
7. **Perubahan dari HP:** digeser → CRM & tugas ikut, pelanggan menunggu keputusan staf. Dihapus → booking **tidak**
   dibatalkan otomatis.
8. **Tautan:** personal = token acak (hash disimpan, kedaluwarsa); kelola = HMAC + `token_version`; feed ICS = token
   hash, bisa diganti/dicabut. Rute bertoken tidak masuk log akses.
9. **Halaman umum** mati secara bawaan, dibatasi lajunya, tidak menampilkan data kontak tersimpan, dan pesan keluarnya
   tidak memuat nama/alamat ketikan pengunjung.
10. **Pesan ke pelanggan** (konfirmasi, perubahan, batal, H-24, H-1) lewat `sendMessage`: percakapan yang ada → template
    (di luar 24 jam) → email → tugas untuk PIC. Opt-out tidak dikirimi; chat WA baru tidak dibuat otomatis.
11. **Tidak hadir:** 30 menit setelah selesai tanpa ditandai → status `no_show` + tugas berisi draf (tidak dikirim).
12. **AI:** hanya "Pre-Meeting Briefing" dan "Sarankan slot kosong"; pencocokan slot tetap oleh mesin ketersediaan.

## Konsekuensi
- Google/Outlook membutuhkan OAuth app milik pemilik instalasi; push butuh URL HTTPS publik, selain itu polling 5 menit.
- CalDAV tidak punya push. ICS feed satu arah. Zoom API belum ada (pakai tautan tetap).
- Koordinat diisi manual (tanpa geocoding berbayar); tautan pendek Maps tidak terbaca.
- Sinkronisasi membaca rentang 1 hari ke belakang s.d. 90 hari ke depan.
- Nama pelanggan ikut tertulis di kalender kerja eksternal staf dan di ICS feed.
- Peran kustom lama tidak otomatis mendapat izin `calendar.*`.
- Anonimisasi mengosongkan data pribadi booking dan menghapus acara mendatang di kalender; acara yang sudah lewat di
  kalender eksternal tidak dihapus.

## Terkait
ADR-0003, ADR-0004, ADR-0007, ADR-0010, ADR-0023, ADR-0027, ADR-0029, ADR-0030, ADR-0031
