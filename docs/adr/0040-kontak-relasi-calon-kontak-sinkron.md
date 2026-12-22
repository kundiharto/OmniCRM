# ADR-0040 — Relasi kontak dua arah, calon kontak dari chat, dan sinkron kontak eksternal

- **Status:** Accepted
- **Tanggal:** 2026-12-13

## Konteks
Tiga masalah dilaporkan:
1. **Relasi orang hanya teks.** Menambah "anak/pasangan" di detail kontak hanya menyimpan nama (+ tanggal) di `contact_relationships`. Kolom `related_contact_id` ada sejak ADR-0020 tetapi tidak pernah dipakai UI/API; tidak ada data kontak, tidak bisa dibuka, tidak dua arah.
2. **Kontak langsung dibuat dari chat masuk.** `ingest.ts › resolveIdentity` membuat baris `contacts` untuk setiap pengirim baru dengan **nama profil channel** (push-name WhatsApp dll.) sebagai nama resmi, lalu otomasi/AI/kampanye memperlakukannya sebagai pelanggan.
3. **Tidak ada pertukaran dengan buku alamat** (Google/Apple/vCard/CSV umum). Hanya impor CSV mengisi-yang-kosong dan ekspor CSV seluruh kontak.

## Keputusan

### A. Relasi antarkontak (dua arah)
- `RELATION_TYPES` (12 jenis) + `inverseRelation` di `packages/shared/src/contact-relations.ts` (anak↔orang_tua, atasan↔bawahan, kakek_nenek↔cucu; lainnya simetris). Jenis lama tetap berlaku.
- Menambah relasi = **pilih kontak yang ada** (pencarian, dalam cakupan data), **buat kontak baru lengkap** (nama, nomor/email, perusahaan, alamat berjenjang ADR-0029, tag; tanggal lahir relasi disalin ke `dob_*` kontak baru), atau **hanya nama** (tetap diizinkan, ditandai "hanya nama").
- Baris **cermin** otomatis pada kontak tujuan (`inverse_of_id` saling menunjuk). Ubah jenis → cermin ikut; hapus → keduanya terhapus (kontak tidak ikut terhapus). `name` pada baris tertaut mengikuti nama kontak (ditimpa saat kontak diganti namanya) dan tampilan memakai nama langsung.
- Pencegahan: relasi ke diri sendiri (400), relasi ganda (409; indeks unik parsial `(contact_id, related_contact_id, relation)` + cek nama untuk baris nama-saja), kontak baru dengan nomor/email yang sudah dipakai kontak lain → **409 dengan `data.duplicateOf`** agar UI menawarkan "pilih kontak itu". Baris yang tidak jadi tertaut dibersihkan (tanpa yatim).
- Data lama berupa nama saja: `POST /relationships/:id/promote` ("Jadikan kontak" satu klik, detail opsional) dan `POST /relationships/:id/link` (tautkan ke kontak yang ada).
- RBAC (ADR-0027): izin `contacts.edit` (+ `contacts.create` untuk membuat kontak); kedua kontak harus dalam **cakupan data** pengguna (`assertContactAccess`). Kontak terkait di luar cakupan tampil sebagai nama saja (tanpa nomor/email, tidak bisa dibuka); nomor/email mengikuti penyamaran peran.
- Gabung kontak: relasi dipindah tanpa menabrak indeks unik/relasi ke diri sendiri; relasi yang menunjuk kontak sumber diarahkan ke kontak tujuan; seluruhnya dapat dibatalkan (`moved.relationships/relRelated`).
- Anonimisasi (ADR-0023): baris cermin di kontak lain dibersihkan (`Kontak dianonimkan`, tautan diputus); tautan sinkron dihapus.

### B. Kontak baru dari chat masuk
- Kolom baru `contacts.verification_status` (`verified` **bawaan untuk semua data lama**, `pending`, `needs_review`, `ignored`, `not_customer`), `channel_display_name` (nama profil channel, **terpisah** dari `name` resmi), `verification_decided_at/by`.
- Parameter **Konfigurasi terpusat** (ADR-0036) `contacts.newFromChat`: `ask` (**bawaan**: calon kontak + kartu keputusan) · `auto_review` (kontak langsung dibuat bernama, bertanda perlu ditinjau) · `auto` (perilaku lama). Plus `contacts.pendingAllowAi` (AI/balasan otomatis tetap melayani calon kontak; bawaan aktif) dan `contacts.notifyDecision`.
- Berlaku untuk semua channel karena satu titik: `resolveIdentity`. Pengecualian: grup WhatsApp dan chat yang dimulai staf dari ponselnya (`fromMe`) tetap terverifikasi. Pesan **tidak pernah hilang**: percakapan, pesan, webhook, SLA, routing, Co-Pilot/Auto-Pilot berjalan seperti biasa.
- Pengirim lama (identitas sudah ada) tidak diubah namanya oleh nama profil; nama profil hanya memperbarui `channel_display_name`. Mode `auto` meniru perilaku lama (mengisi `name` bila kosong).
- Tampilan: `conversationView.contact.name` memakai **nama profil sebagai cadangan** agar Inbox/notifikasi tidak kosong; kartu keputusan di Inbox (di atas pesan), di panel kontak, dan antrean **Kontak → Perlu keputusan** (tab baru; juga Diabaikan / Bukan pelanggan dengan "Pulihkan").
- Keputusan (`POST /contacts/:id/decision`): `add` (lengkapi & verifikasi; 409 + `duplicateOf` bila nomor/email dipakai kontak lain), `merge` (memakai `mergeContactsInto` — refaktor dari rute gabung — dapat dibatalkan), `ignore` (karantina + selesai + AI mati, dapat dipulihkan), `not_customer` (AI mati), `approve` (untuk `needs_review`), `reopen`. Saran kecocokan: nomor sama, email sama, **nama mirip** (`pg_trgm similarity`), hanya kontak dalam cakupan, nomor/email disamarkan sesuai peran. Semua keputusan di audit log.
- Calon kontak/diabaikan/bukan pelanggan **tidak** muncul di daftar Kontak utama, segmen, kampanye (alasan lewati `belum_diverifikasi`), sequence marketing, dan aturan siklus hidup; `needs_review` tampil di daftar tetapi juga dikecualikan dari kampanye sampai disetujui. Pesan layanan (non-marketing) tetap boleh.
- Notifikasi (ADR-0030): jenis baru `contact.decision` ("Kontak baru butuh keputusan"), sekali saat calon kontak dibuat, ke pengguna ber-izin `contacts.edit`; tautan membuka percakapan.

### C. Impor/ekspor & sinkron kontak eksternal
Prinsip: **pratinjau dulu, tidak ada penimpaan diam-diam, hanya yang dipilih, hormati UU PDP.**
- `packages/shared/src/contact-sync.ts` (murni): vCard 3.0/4.0/2.1 (parse tahan banting: lipat baris, grup `item1.`, quoted-printable, kartu kosong dilewati) + bangun vCard; CSV RFC4180 dengan pemetaan kolom otomatis (Google, Outlook, Indonesia, ekspor sendiri); `patchVcardText` (ubah hanya properti terpetakan — foto/grup/X-* aman); `diffFields` (diff tiga arah).
- **Field yang disinkronkan:** nama, nomor (utama), email (utama), perusahaan, tanggal lahir, alamat/kota/provinsi/kode pos. **Tidak pernah:** NIK, catatan, deal/pesanan, status persetujuan promosi. Nomor/email tambahan hanya dipakai mencocokkan duplikat (CRM menyimpan satu utama; ditampilkan di pratinjau).
- **Sumber kebenaran per field:** kosong di satu sisi → diisi; berbeda tanpa riwayat → **konflik (bawaan: lewati)**; dengan `base` (snapshot sinkron terakhir di `contact_external_links.base`): hanya satu sisi berubah → perubahan itu diusulkan, kedua sisi berubah → konflik. Kebijakan per field per akun: `ask` (bawaan) / `crm` / `remote` sebagai usulan awal; pengguna tetap melihat & mengubah tiap keputusan.
- **Duplikat & merge:** cocok lewat tautan lama → nomor → email (dalam workspace, **dalam cakupan data**); cocok ke >1 kontak → `ambiguous` (tidak ditautkan); di luar cakupan → tidak disentuh dan identitasnya tidak dibocorkan; duplikat di sumber ditandai. Impor tidak pernah menimpa nilai tak-kosong tanpa keputusan eksplisit.
- **Berkas:** `POST /contacts/sync/preview|apply` (vCard & CSV, `contacts.import`); `apply` mensyaratkan **pernyataan dasar hukum/persetujuan (UU PDP)** dan dicatat di audit; kontak baru `consent_status=unknown`, `verified`, sumber `import:vcard|csv`. `POST /contacts/export-selected` (vCard/CSV, `contacts.export`): **wajib memilih** id atau tag, hanya terverifikasi & dalam cakupan, peran dengan nomor/email tersamarkan ditolak, CSV aman dari injeksi formula, tercatat di audit.
- **Akun terhubung** (`contact_sync_accounts`, kredensial AES-GCM ADR-0004, tidak pernah dikirim ke browser; izin baru `contacts.sync`, bawaan supervisor ke atas): mode `import_only` (bawaan) / `export_only` / `two_way`; **cakupan baca = satu label/grup** (wajib dipilih untuk Google/Apple) dan **cakupan kirim = satu tag CRM** (wajib untuk mode kirim/dua arah). Tidak ada sinkron latar belakang diam-diam: setiap sinkron lewat pratinjau → konfirmasi; rencana dihitung ulang saat "terapkan" (tanpa keadaan di server) dan etag basi → "buat pratinjau ulang".
- **Google:** OAuth (scope `contacts`) + People API v1 — daftar, label (`contactGroups`), buat, ubah (hanya field terkirim; nomor/email kedua dipertahankan; etag), label "Omni CRM" dibuat bila perlu. Memakai `GOOGLE_CLIENT_ID/SECRET` yang sama dengan Kalender (tambahkan URI `…/api/contact-sync/google/callback`; aktifkan People API).
- **Apple:** CardDAV (iCloud `contacts.icloud.com` + app-specific password, atau server CardDAV lain): penemuan principal → addressbook-home → buku alamat, REPORT, PUT dengan `If-Match/If-None-Match`; kredensial tidak dikirim ke situs lain; kartu grup dilewati.
- **Simulator** (hanya dev/uji, Redis) agar alur dua arah dapat diuji tanpa vendor.
- Tabel `contact_sync_accounts` & `contact_external_links` masuk `DENY_TABLES` Aksi Otomatis.

## Yang BELUM diuji dengan layanan nyata (jujur)
Adaptor **Google People API** dan **CardDAV/iCloud** diuji dengan HTTP/server **tiruan** (`contact-sync-unit.test.ts`); belum dengan akun Google/Apple sungguhan karena butuh kredensial. Coba dulu dengan satu label berisi beberapa kontak. Format error/paginasi/rate limit Google dan keunikan iCloud (mis. 2FA, kartu grup) mungkin memerlukan penyesuaian.

## Konsekuensi
- **Mode bawaan baru = `ask`:** workspace yang sudah berjalan melihat calon kontak untuk pengirim baru sejak rilis ini (kontak lama tidak berubah). Untuk perilaku lama: Pengaturan → Konfigurasi → *Kontak baru dari chat masuk* = "Otomatis". Tes yang mengandalkan kontak otomatis (`notifications`, `wave2-api`) kini memilih `auto` secara eksplisit.
- Sinkron berkala otomatis (tanpa pratinjau) sengaja **tidak** ada. Webhook/push Google (People API tidak menyediakannya) belum ada; sinkron dipicu manual.
- Satu nomor & satu email utama per kontak; nomor tambahan dari buku alamat tidak diimpor.
- Peran kustom yang sudah ada tidak otomatis mendapat `contacts.sync` (admin dapat; beri lewat Peran).
- Sinkron hanya menyentuh kontak dalam cakupan data pembuat sinkron; akun sinkron berlaku per workspace.

## Terkait
ADR-0004, ADR-0015, ADR-0019, ADR-0020, ADR-0023, ADR-0027, ADR-0029, ADR-0030, ADR-0031, ADR-0032, ADR-0036
