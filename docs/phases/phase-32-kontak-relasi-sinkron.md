# Fase 32 — Relasi kontak dua arah, calon kontak dari chat, impor/ekspor & sinkron kontak (ADR-0040)

Status: ✅ dev. Adaptor Google/Apple **belum diuji dengan akun nyata** (diuji dengan server tiruan).

## Yang berubah untuk pengguna
| Fitur | Di mana |
|---|---|
| Relasi orang = kontak sungguhan (pilih yang ada / buat baru lengkap / hanya nama), dua arah, klik untuk membuka, "Jadikan kontak" | Panel kontak → tab **Profil** → *Keluarga & relasi* |
| Kartu keputusan untuk pengirim baru: **Tambah sebagai kontak baru** (nama profil hanya saran), **Gabungkan** (saran: nomor/email/nama mirip), **Abaikan/spam**, **Bukan pelanggan** | Inbox (di atas pesan), panel kontak, **Kontak → Perlu keputusan** |
| Mode kontak baru dari chat: *Tanya dulu* (bawaan) · *Otomatis, tandai perlu ditinjau* · *Otomatis (perilaku lama)* | Pengaturan → Konfigurasi → *Kontak baru dari chat* |
| Impor vCard/CSV dengan pratinjau + keputusan per field; ekspor vCard/CSV per tag atau per kontak | Kontak → **vCard / Sinkron**; panel kontak → *Ekspor sebagai vCard* |
| Sinkron Google Contacts / Apple iCloud (impor, kirim, dua arah) | Pengaturan → **Sinkron kontak** |

## Penyiapan Google (admin server)
1. Google Cloud Console → aktifkan **People API**.
2. Pakai kredensial OAuth yang sama dengan Kalender (`GOOGLE_CLIENT_ID/SECRET`); tambahkan URI pengalihan `https://<domain>/api/contact-sync/google/callback` (halaman Sinkron kontak menampilkannya).
3. Layar persetujuan OAuth perlu scope `https://www.googleapis.com/auth/contacts`.

## Penyiapan Apple
Buat **app-specific password** di appleid.apple.com → tempel di Pengaturan → Sinkron kontak. Server bawaan `https://contacts.icloud.com/` (boleh server CardDAV lain berprotokol https).

## Cara aman mencoba
1. Buat label kecil di Google (mis. "Uji CRM") berisi 2–3 kontak.
2. Hubungkan, pilih label itu, mode **Impor saja**, klik *Pratinjau sinkron* — tidak ada yang tertulis sebelum *Terapkan*.
3. Setelah yakin, pilih tag CRM dan mode dua arah.

## API baru
`GET /contacts/review[/count]` · `GET /contacts/:id/match-suggestions` · `POST /contacts/:id/decision` · `POST /contacts/:id/relationships` (+`newContact`/`relatedContactId`), `POST /relationships/:id/{promote,link}` · `POST /contacts/sync/{preview,apply}` · `POST /contacts/export-selected` · `/contact-sync/accounts…`, `/contact-sync/{google/start,google/callback,apple,simulator}` · `PATCH /settings/config` kunci `contacts.*`.

## Skema (migrasi 0043, hanya penambahan)
`contacts.verification_status` (bawaan `verified`), `channel_display_name`, `verification_decided_at/by`; `contact_relationships.inverse_of_id` + indeks unik parsial; tabel `contact_sync_accounts`, `contact_external_links`. Izin baru `contacts.sync`; notifikasi `contact.decision`.

## Tes
- `contacts-review.test.ts` (15, API): relasi dua arah (buat+kontak lengkap, cermin, ubah/hapus), cegah duplikat/diri sendiri/nomor ganda, "jadikan kontak"/tautkan, RBAC cakupan data, anonimisasi relasi balik; calon kontak di 3 mode, nama profil terpisah, notifikasi, saran kecocokan, gabung, abaikan/pulihkan, segmen, AI per konfigurasi.
- `contact-sync-unit.test.ts` (20): vCard/CSV, patch vCard, diff tiga arah & kebijakan, adaptor Google (HTTP tiruan) & CardDAV (server tiruan), kebalikan relasi.
- `contact-sync-api.test.ts` (10): pratinjau tanpa tulis, konflik tak menimpa, PDP, cakupan data, ekspor terpilih, akun Simulator dua arah (impor, kirim, dorong, konflik, etag, kebijakan field, putus akun).
- `apps/web/test/contact-sync-ui.test.tsx` (5): pratinjau & kartu keputusan.
- Manual 375 / 768 / 1280: Inbox, Kontak → Perlu keputusan, panel relasi, Sinkron kontak, pratinjau.

## Belum ada / batasan
Sinkron berkala otomatis; Google push; banyak nomor/email per kontak; foto kontak; grup iCloud. Adaptor vendor belum diuji dengan akun nyata.
