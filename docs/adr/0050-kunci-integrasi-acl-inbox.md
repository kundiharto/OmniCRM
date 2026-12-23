# ADR-0050 — Kunci integrasi dengan bukti user, ACL inbox, dan berhenti dua level

- Status: Accepted. Diterapkan (2026-12-23) · diuji dengan simulator di salinan terisolasi, belum dengan nomor WhatsApp atau ClickERP nyata
- **Memperluas:** ADR-0049 (API publik v1), ADR-0015 (persetujuan promosi)
- **Tidak menghidupkan lagi:** integrasi Odoo yang dihapus di ADR-0045. Omni CRM tidak menyimpan transaksi ERP dan tidak punya pusat persetujuan ERP.

## Konteks
API key bertindak sebagai pembuatnya. Bila satu kunci admin dipakai ERP untuk banyak staf, staf mana pun bisa membaca dan mengirim dari semua inbox (*confused deputy*). STOP juga hanya satu level, status pesan tidak bisa dicocokkan massal, dan webhook pesan membawa isi chat.

## Keputusan
1. **Mode kunci `assertion`.** Tiap permintaan membawa JWT HS256 (`X-Omni-User-Assertion`, umur maks. 5 menit) yang ditandatangani rahasia khusus kunci itu. Setelah sah, user di `sub` menjadi pelaku untuk semua pemeriksaan: izin, inbox, cakupan data, penyamaran, persetujuan. ID user polos tidak pernah dipercaya.
2. **Tanpa bukti user** hanya `GET /me`, `GET /users`, `GET /inboxes`, dan `POST /messages/status`. Tidak satu pun memuat isi chat atau mengirim pesan.
3. **Hanya admin penuh** yang bisa membuat atau mengganti kunci integrasi, dan kunci mati bila pembuatnya tidak lagi berhak penuh. Alasannya: kunci ini bisa mewakili siapa pun.
4. **Inbox tak berhak = `403` dan masuk log audit.** Inbox workspace lain tetap `404`. Hak diperiksa sebelum hasil idempotensi lama dikembalikan.
5. **`/public/v1` menolak kunci integrasi**, karena API lama tidak mengenal user bertindak.
6. **Deduplikasi permanen** lewat indeks unik (workspace, klien, `idempotency_key`) di tabel pesan. Redis hanya jalur cepat 24 jam.
7. **Berhenti dua level.** `consent_status = 'opted_out'` = promosi; `transactional_opt_out` = semua pesan otomatis dan ERP. Trigger menjaga level kedua selalu mencakup yang pertama. Penegakannya di `sendMessage`, satu gerbang untuk semua jalur otomatis. Balasan langsung atas chat pelanggan dan balasan staf tetap boleh.
8. **STOP polos berarti berhenti total**, STOP PROMO hanya promosi. Menafsirkan STOP lebih sempit berisiko tetap mengirim ke orang yang sudah menolak.
9. **OTP dikecualikan dari berhenti total** (keputusan pengguna, 2026-12-23), karena pelanggan sendiri yang memintanya dan tanpa kode ia tidak bisa masuk. Pengecualiannya sempit:
   - hanya lewat `POST /api/v1/messages/otp` dan `POST /public/v1/otp`, dengan scope tersendiri `otp:send`;
   - hanya WhatsApp Cloud API dengan template kategori AUTHENTICATION dan satu kode 4–8 angka. Gerbang di `sendMessage` memeriksa ulang syarat ini, jadi label OTP saja tidak cukup;
   - hanya di inbox yang boleh diakses pelakunya, dengan batas per nomor per jam, dan setiap pemakaian masuk log audit (`message.otp_sent`);
   - kode tidak disimpan di pesan, metadata, atau audit.
10. **Status lewat trigger database**, sehingga gateway, worker, dan UI tercatat sama. Event `message_status.*`, `contact.opt_out_changed`, dan `conversation.handover_changed` hanya membawa ID, waktu, dan penanda.

## Konsekuensi
- Siapa pun yang memegang rahasia tanda tangan bisa mewakili semua user di workspace itu. Mitigasi: simpan di server ERP, isi daftar IP, beri scope seperlunya, dan ganti kunci bila bocor.
- Bukti yang tercuri bisa dipakai ulang sampai kedaluwarsa (maks. 5 menit), dan hanya bersama API key.
- Omni CRM tidak bisa membuktikan bahwa OTP memang diminta pelanggan. Itu tanggung jawab aplikasi pemanggil; log audit dan batas per jam membatasi dampaknya.
- Channel belum punya bagian/departemen, jadi `department_tag` selalu `null`.
