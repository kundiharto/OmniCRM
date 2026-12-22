# Fase 24 — Smart Contact & Smart Task (ADR-0031)

Status: **selesai** — database, backend, UI Smart Contact & Smart Task, integrasi lintas menu, dan tombol AI opsional.

## Migrasi
`0029` (kolom & tabel baru), `0030` (trigger interaksi terakhir & tanggal lahir + isi awal). `npm run db:migrate`.

## API baru
| Keperluan | Rute |
|---|---|
| Tab pintar | `GET /contacts?tab=follow_up\|occasion\|new\|duplicate`, `?sameAreaAs=<id>`, `GET /contacts/smart-counts` |
| Duplikat & tambah cepat | `GET /contacts/check-duplicate`, `POST /contacts/quick {line, force?, dryRun?}` |
| Profil pintar | `GET /contacts/:id` → `smart` (lencana, kelengkapan, usia, zona, saluran, catatan tersemat, perusahaan) |
| Catatan, alamat, saluran | `/contacts/:id/notes`, `/contact-notes/:id`, `/contacts/:id/addresses`, `/contact-addresses/:id`, `PATCH /contacts/:id/channel-status` |
| NIK | `GET\|PUT /contacts/:id/nik` (`contacts.sensitive`) |
| Aktivitas & jam responsif | `GET /contacts/:id/timeline`, `/best-time` |
| Perusahaan | `GET /companies/suggestions`, `POST /companies/link`, `GET\|PATCH /companies/:id` |
| Tugas | `GET /tasks?tab=focus\|waiting\|attention\|backlog&sort=smart`, `POST /tasks/quick`, `PATCH /tasks/:id {waiting, blockedByTaskId, recurrence, priority, type, tags}` |
| Saran & pengaturan | `GET /smart-crm/suggestions`, `POST /smart-crm/suggestions/:contactId`, `GET\|PUT /smart-crm/settings`, `POST /smart-crm/run` |

Variabel pesan baru: `{{sapaan}}`. Pesanan menerima `dueDate`.

## Uji
`npm test` — memerlukan API dev berjalan; memakai workspace sementara dengan channel Simulator.

## Pemakaian (menu Kontak)
- **Tab pintar** di atas daftar; tab *Potensi Duplikat* membuka tinjauan gabung dan saran perusahaan.
- **Tambah cepat:** `Nama - Perusahaan 0812… #tag` lalu Enter. Bila nomor/email sudah ada: *Buka*, *Gabungkan isian*, atau *Tetap buat*.
- **Tombol aksi per baris:** Ucapkan, Sapa ulang, Lengkapi data, Chat WA / Email / Telepon. Pesan hanya terkirim setelah ditekan kirim.
- **Detail kontak** (juga di Inbox & Pipeline): catatan tersemat, tab Ringkasan / Profil / Transaksi / Aktivitas.
- **Pengaturan Smart CRM** (ikon di kanan atas, izin *Atur status prospek*).

## Pemakaian (menu Tugas)
- **Input satu baris:** `Judul @Kontak #tag !tinggi besok 10:00` lalu Enter. `@` yang cocok lebih dari satu kontak harus dipilih.
- **Tab:** Fokus Hari Ini, Menunggu Balasan, Perlu Perhatian, Tanpa Jadwal/Backlog, Semua Aktif, Selesai.
- **Kelompokkan** menurut kontak/perusahaan, jenis aksi, atau kota.
- **Kartu:** Chat WA / Email / Telepon, catatan penting kontak, menu ⋯ (tunda, menunggu balasan, batalkan).
- **Form tugas:** jenis aksi, pengulangan, ketergantungan, rekomendasi jam sesuai zona kontak.
- **Buat tugas dari:** menu ⋯ header chat, detail kontak, baris pesanan (*+ Tugas*), baris deal (*+ Tugas*).
- Pesanan punya **jatuh tempo**; lewat tanggal itu tugas tagihan dibuat otomatis.

## Tombol AI (opsional)
Butuh izin `ai.use` dan sumber AI aktif (menu AI) untuk keperluan *extract*, *summarize*, *compose*.
Hanya berjalan saat ditekan; hasilnya pratinjau.

| Tombol | Letak | Disimpan setelah |
|---|---|---|
| Tempel teks / alamat bebas | Kontak baru, detail kontak → Profil | *Terapkan* / *Simpan* |
| Ringkas riwayat interaksi | Detail kontak → Aktivitas | *Simpan* |
| Variasi pesan AI | Modal sapa ulang / ucapan | dipilih, lalu dikirim manual |
| Deteksi rencana kerja | Tugas | *Buat N tugas* |
| Susun rencana hari ini | Tugas (≥ 2 tugas Fokus) | tidak mengubah data |
| Pecah jadi langkah kecil | Menu ⋯ kartu tugas | *Buat N langkah* |

Teks yang diproses dikirim ke penyedia AI sesuai kebijakan AI workspace (anggaran, egress, audit).
NIK tidak pernah disertakan. Uji memakai adapter `mock`.

## Belum
Deteksi bounce email otomatis.
