# ADR-0034 — Petunjuk yang bisa diklik

Status: diterima (2026-12-08)

## Konteks
Banyak empty state, peringatan, dan error hanya menyebut langkah dalam teks ("Buat di Kalender →
Jenis acara", "Hubungkan dulu di Pengaturan → Channel"). Pengguna harus mencari menunya sendiri,
kehilangan konteks (mis. dialog booking di tengah chat), dan kadang baru tahu tidak berizin setelah sampai.

## Keputusan
1. **Satu katalog** `packages/shared/src/hints.ts`: `hint(code, params) → { code, message, actions[] }`.
   Aksi berisi `to` (tautan di dalam aplikasi) **atau** `run` (nama aksi satu-klik + id), plus `perm`.
2. **API** mengirim `{ error, hint? }` lewat `hintError()` / `HttpError(…, hint)`. Server hanya mengirim
   data; request aksi `run` disusun web (`lib/hintRuns.ts`) dan izinnya tetap ditegakkan API.
   `hint` hanya dikirim kepada pengguna yang login — halaman booking publik tidak menerima menu internal.
3. **Web**: `ActionHint`, `HintActions`, `ErrorHint`, `LinkedText`, `Empty actions`, dan tombol di toast
   (`toastError` otomatis meneruskan `hint`). Jalur menu dalam teks bebas dirender sebagai tautan.
4. **Deep link** `?do=<intent>&k=v` (`deepLink` / `useDeepLink`) hanya **membuka** form dengan nilai awal.
   Tautan tidak pernah menyimpan atau menjalankan apa pun; perubahan selalu butuh klik pengguna.
5. **Izin**: aksi tanpa izin disembunyikan; bila tidak ada yang tersisa tampil "Minta admin/supervisor
   untuk: …" (berdasarkan bawaan peran; peran kustom bisa berbeda).
6. **Di tempat lebih baik daripada pindah halaman**: dialog yang sedang dikerjakan membuka form
   pendukung di atasnya (jenis acara, segmen, field tanggal).
7. **Satu-klik hanya untuk yang aman & mudah dibalik**: ambil percakapan, jadi anggota acara, aktifkan
   jenis acara, hubungkan WhatsApp, sinkron template, aktifkan push. Logout sesi, batalkan kampanye,
   hapus, dan kirim pesan tidak pernah dijadikan aksi petunjuk.

## Konsekuensi
- Pesan petunjuk baru wajib membawa aksi; teks status murni ("Belum ada kejadian") tidak perlu.
- Aksi baru dari server butuh entri di katalog; `run` baru butuh implementasi di `hintRuns.ts`.
- Pesan yang tersimpan di database (alasan jeda, detail koneksi) tetap teks; web menautkan jalur
  menunya dan menambah tombol berdasarkan keadaan saat ini.
