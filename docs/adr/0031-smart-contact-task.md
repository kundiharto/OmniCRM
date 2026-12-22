# ADR-0031 — Smart Contact & Smart Task

- **Status:** Accepted
- **Tanggal:** 2026-12-08

## Konteks
Kontak dan Tugas berdiri sendiri: interaksi tidak tercatat di profil, tugas tidak punya prioritas, dan tidak ada
pemicu dua arah. Diminta "kecerdasan bertahap": hampir semuanya aturan deterministik; AI hanya atas permintaan.

## Keputusan
1. **Logika murni di `packages/shared/src/smart.ts`** (nomor, NPWP, tautan sosmed, tanggal tahunan, zona WIB/WITA/WIT
   dari kode provinsi, parser satu baris, skor prioritas, tab, pengulangan) agar server dan web identik.
2. **Skema hanya ditambah** (nullable / ber-default): kolom di `contacts`, `tasks`, `orders.due_date`; tabel
   `companies`, `contact_addresses`, `contact_notes`, `contact_insights`.
3. **`contact_insights` terpisah** dari `contacts`: interaksi terakhir berubah tiap pesan dan tidak boleh memicu
   Aksi Otomatis "kontak diubah". Diisi trigger DB dari pesan masuk / balasan manusia (bukan blast atau otomasi)
   dan dari tugas komunikasi yang selesai, sehingga semua jalur tulis tercakup.
4. **Menunggu pihak lain bukan status baru.** Status tetap `open` + `waiting_since/waiting_until`; pengingat,
   overdue, dan ringkasan melewati tugas yang sedang menunggu atau terhalang (`blocked_by_task_id`).
5. **Rollover tidak mengubah `due_at`.** "Fokus Hari Ini" dihitung saat dibaca. `snooze_count` naik hanya saat
   tenggat dimundurkan; `original_due_at` menyimpan tenggat pertama.
6. **Tanggal lahir parsial** di `contacts.dob_*`, disinkronkan dua arah dengan `custom_attrs.tanggal_lahir`
   (trigger) agar segmen dan lifecycle lama tetap jalan.
7. **VIP** = penanda manual atau total belanja ≥ ambang; **Loyal** = ≥ 3 pesanan lunas. **Prospek/Aktif** = semua
   status prospek kecuali Cold. Ambang diatur di `workspaces.settings.smartCrm`.
8. **Otomatisasi** (tiap 10 menit): grup perusahaan dari domain email non-publik yang sama (nama mirip hanya
   disarankan); tugas apresiasi VIP H-7; tagihan lewat `due_date`; deal pada tahap "Penawaran/Quotation/Proposal"
   yang diam. Tugas transaksi diarahkan ke kontak Finance satu perusahaan. `dedupe_key` mencegah ganda; menghapus
   tugas otomatis berarti membatalkannya. Follow-up berkala hanya **saran** yang dibuat saat pengguna menyetujui.
   Otomatisasi **tidak pernah mengirim pesan** ke pelanggan.
9. **NIK** terenkripsi (`nik_enc`), izin `contacts.sensitive`, akses tercatat di audit, tidak ikut ekspor maupun
   Aksi Otomatis, terhapus saat anonimisasi.
10. **Aksi Otomatis:** `contact_insights`, `contact_addresses`, `companies` masuk `DENY_TABLES`.
11. **Perbaikan terkait:** gabung kontak kini memindahkan pesanan, deal, relasi, formulir layanan, kartu ekstraksi,
    catatan, dan alamat (dapat dibatalkan); ubah kontak menormalkan nomor; nomor tidak valid ditolak.

## Konsekuensi
- `POST /api/contacts` kini mewajibkan nomor HP **atau** email.
- API publik `PATCH /contacts/:id` menolak nomor tidak valid (dulu mengosongkan nomor tersimpan).
- Penawaran/Invoice belum ada sebagai modul; dipakai Deal dan Pesanan.
- Status bounce email belum terdeteksi otomatis (diisi manual); status WA terisi saat nomor dicek.
- Kandidat duplikat hanya mencakup kontak dalam cakupan data pengguna.
- Nomor lama tidak dinormalkan massal.

## Terkait
ADR-0006, ADR-0020, ADR-0026, ADR-0027, ADR-0029, ADR-0030
