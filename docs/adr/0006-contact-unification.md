# ADR-0006: Unifikasi kontak berdasarkan nomor telepon

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Pelanggan yang sama bisa menghubungi lewat beberapa channel. Profil CRM harus menyatu, tetapi penggabungan yang salah lebih merugikan daripada duplikat.

## Keputusan
- Model: satu `contacts` memiliki banyak `contact_identities` (unik per `channel_id + identifier`).
- **Otomatis:** identitas baru digabung ke kontak yang sudah ada **hanya** bila nomor telepon (E.164 tanpa `+`) sama persis di workspace yang sama.
- **Manual (Fase 4):** penggabungan lain (mis. akun IG ↔ nomor WA) dilakukan staf, dengan log dan kemampuan *undo*. Sistem boleh memberi *saran* merge, tidak boleh merge otomatis.
- WhatsApp LID: bila nomor tidak diketahui, identifier = LID, disimpan di `meta`.

## Konsekuensi
- Riwayat lintas channel tampil di panel kanan.
- Identitas LID yang kemudian muncul dengan nomor bisa menjadi dua identitas; diselesaikan lewat merge manual/saran (Fase 4).

## Terkait
ADR-0003
