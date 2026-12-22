# ADR-0030 — Notifikasi pintar: satu mesin, pusat notifikasi, Web Push & preferensi

Status: diterima (2026-12-08)

## Konteks
Sebelumnya "notifikasi" hanya event Socket.IO sesaat dari berbagai tempat (mention, bisikan, SLA
dialihkan, aksi `notify`, pengingat tugas): tidak disimpan, tidak ada daftar, hilang bila aplikasi
tertutup, dan penerimanya tidak dicek terhadap cakupan data.

## Keputusan
1. **Satu pintu: `services/notifications.ts` → `notify()`.** Urutan penyaringan: pelaku sendiri →
   user aktif → izin & cakupan data (ADR-0027) → preferensi → pembisuan → percakapan sedang dilihat →
   penyamaran → dedup → jadwal → anti-banjir → kirim. Kode baru tidak boleh memancarkan
   `WS.notification` langsung.
2. **Katalog jenis di `packages/shared/src/notifications.ts`** (label, kelompok, prioritas, kanal
   bawaan, izin yang disyaratkan). Matriks preferensi, filter, dan pilihan jenis pada aksi `notify`
   dibangun dari katalog ini.
3. **Dua jalur peristiwa.**
   - Pemanggilan langsung bila konteksnya hanya ada di kode (pesan masuk, mention, bisikan, persetujuan).
   - **Outbox `notification_events`** yang diisi trigger database untuk penugasan, tugas, pesanan,
     tahap deal, status prospek, status kampanye, dan koneksi channel — semua jalur tulis (UI, API
     publik, Aksi Otomatis, gateway) tertangkap. Hanya id dan satu kolom yang disalin. Route menandai
     pelaku di Redis agar orang tidak diberi tahu tentang perbuatannya sendiri.
   - **Pemindai berkala** untuk hal yang bergantung waktu: SLA, tugas terlambat, channel putus
     lebih dari N menit, lonjakan biaya/kuota AI, eskalasi, tunda berakhir, push tertahan, email,
     ringkasan, dan retensi.
4. **Dedup:** unik `(user_id, group_key)` selama belum dibaca; kejadian berikutnya menaikkan
   `count`. Pesan beruntun dari satu percakapan menjadi satu baris.
5. **Tidak mengganggu:** tidak ada notifikasi untuk percakapan yang terbuka di tab yang *terlihat*;
   jam tenang/jadwal kerja/jeda menahan push dan suara (yang mendesak boleh tembus, bisa dimatikan);
   setelah 20 notifikasi per 10 menit (mendesak: 60) sisanya tetap tercatat tetapi senyap, dengan satu
   push ringkasan. Email tidak ikut dibatasi karena sudah digabung per user.
6. **Cakupan data dicek tiga kali:** saat dibuat, saat daftar dibaca, dan saat email dikirim. Teks
   disamarkan sesuai peran. Notifikasi ikut terhapus saat percakapan/kontak dihapus permanen atau
   kontak dianonimkan (trigger).
7. **Eskalasi** ke atasan langsung → kepala divisi → supervisor/admin bila jenis terpilih belum
   dibaca setelah X menit dan (untuk percakapan) belum dibalas. Eskalasi tidak dieskalasi lagi.
8. **Web Push tanpa dependensi:** enkripsi `aes128gcm` (RFC 8291) dan VAPID (RFC 8292) memakai
   `node:crypto`, diuji dengan vektor RFC. Endpoint berasal dari klien → hanya HTTPS host publik,
   dikirim lewat egress layer (ADR-0010). Kunci VAPID dari env atau dibuat per workspace dan disimpan
   terenkripsi (ikut `keys:rotate`). Langganan terikat pada sesi login, jadi hilang saat keluar atau
   dipaksa keluar.
9. **Service worker hanya untuk push** (tanpa cache offline, agar tidak menyajikan versi lama).
10. **Email hanya ke staf**, lewat SMTP channel Email yang dipilih admin (bawaan: mati). Penerima
    selalu diambil dari tabel `users`, tidak pernah dari kontak.
11. Tabel notifikasi **dikecualikan dari model Aksi Otomatis** (data pribadi staf, rawan loop).

## Konsekuensi
- Aturan lama dengan aksi `notify` tetap jalan tanpa diubah; bedanya penerima di luar cakupan data
  record kini dilewati (tercatat di log eksekusi) dan eksekusi berulang digabung.
- Mention ke orang yang tidak boleh melihat percakapan tidak lagi menghasilkan notifikasi.
- Satu proses API: status "sedang melihat" dibaca dari socket lokal dan pemindai tanpa kunci
  terdistribusi. Menambah instance API butuh adapter Socket.IO Redis dan kunci pemindai.
- Outbox dihapus saat diambil; bila proses mati di tengah pemrosesan, peristiwa itu hilang
  (diterima: notifikasi bukan data transaksi).
- Untuk peran bercakupan terbatas, hitungan belum dibaca disaring per permintaan (dibatasi 300 baris).
- Penerima "antrean belum ditugaskan" dihitung per pesan dari seluruh user aktif; perlu cache bila
  tim mencapai ratusan orang.
