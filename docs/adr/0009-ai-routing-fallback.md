# ADR-0009: Mode routing AI & smart fallback

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Setiap request AI harus dilayani sumber yang tepat (milik siapa, untuk tujuan apa), tidak boleh macet karena satu endpoint bermasalah, tidak boleh mencampur kuota/akun antar-user, dan biayanya terkendali.

## Keputusan

### 1. Aktor & tujuan
- Setiap request membawa `purpose` (`copilot`, `simulate`, `autopilot`, `classify`, `summarize`, `embed`, `health_check`) dan `actor`:
  - `user:<id>` — **assignee terbaru** percakapan (untuk request terkait percakapan), atau user yang memicu aksi interaktif;
  - `system` — request tanpa pemilik (pesan awal yang belum di-assign, job latar).
- Saat percakapan berpindah dari User A ke User B, request **berikutnya** memakai rantai milik User B. Request yang sudah berjalan tidak dialihkan.

### 2. Mode routing (pengaturan workspace)
| Mode | Request milik user | Request `system` |
|---|---|---|
| **Individual** | Hanya sumber pribadi user. Bila semua gagal → AI tidak tersedia untuk request itu (tanpa fallback ke workspace). | Sumber workspace (bila ada), selain itu AI tidak dijalankan. |
| **Workspace** | Hanya sumber workspace. Sumber pribadi diabaikan (UI menyembunyikan konfigurasi pribadi). | Sumber workspace. |
| **Hybrid** | Sumber pribadi user (urut `priority`) → lalu sumber workspace. | Sumber workspace. |

- Default instalasi baru: **Workspace** (paling mudah diaudit); admin dapat mengubahnya.
- `embed` (indeks knowledge base global) **selalu** memakai sumber workspace (ADR-0012).

### 3. Kelayakan sumber (filter sebelum rantai dibentuk)
Sebuah sumber hanya masuk rantai bila: aktif; `purposes` mencakup tujuan request; adapter memiliki kemampuan yang dibutuhkan (mis. JSON/structured); diizinkan kebijakan workspace; tidak sedang *circuit-open*; budget pemilik belum habis; dan — untuk Official Subscription — tujuan termasuk yang diizinkan ADR-0014 (interaktif, dipicu user itu sendiri).

**Fallback hanya ke sumber yang diizinkan melayani request tersebut.** Tidak pernah: ke sumber pribadi user lain; dari workspace ke sumber pribadi mana pun.

### 4. Isolasi konteks
- **Seluruh konteks percakapan diambil dari database CRM** (pesan, catatan, data kontak, knowledge base).
- Request ke provider bersifat **stateless**: tidak memakai thread/conversation id/memori di sisi provider, tidak membaca riwayat percakapan pribadi dari akun AI eksternal staf, dan memakai opsi "jangan simpan" bila tersedia (mis. `store: false`).
- Konteks dari percakapan pelanggan tidak pernah dikirim ke sumber pribadi user lain selain assignee.

### 5. Batas waktu, percobaan, dan duplikasi
- **Deadline total per tujuan** (default: `copilot` 20 dtk, `autopilot` 45 dtk, `classify` 10 dtk); **timeout per percobaan** dari konfigurasi sumber, dipotong sisa deadline.
- **Maksimal 3 sumber** dicoba per request; per sumber **maksimal 1 retry** dan hanya untuk kelas `transient` yang gagal **sebelum** byte respons pertama.
- **Tidak ada retry** setelah output parsial untuk tujuan yang berefek ke pelanggan (`autopilot`).
- **Idempotensi:** kunci = hash(`purpose`, `conversationId`, `triggerMessageId`, `actor`). Kunci dikunci di Redis (`SET NX`, TTL = deadline) — request ganda (klik ganda, banyak tab, job retry) menunggu/memakai hasil yang sama. Untuk `autopilot`, satu pesan masuk menghasilkan **paling banyak satu** balasan AI (unik di DB).
- **Circuit breaker** per sumber di Redis: `rate_limited` → tutup sesuai `Retry-After` (maks 5 menit); 3 kegagalan `transient` beruntun → tutup 60 dtk; `auth`/`config` → tandai "perlu diperbaiki" dan beri tahu pemilik.

### 6. Bila semua sumber gagal
- `copilot`: UI menampilkan "AI tidak tersedia", kolom ketik tetap berfungsi.
- `autopilot`: percakapan diserahkan ke manusia (round-robin) disertai catatan internal berisi alasan.
- Tidak ada percakapan yang menunggu tanpa batas.

## Alternatif yang ditolak
- Fallback tanpa batas / retry tak terbatas: biaya dan latensi tidak terkendali.
- Memakai riwayat di akun AI staf sebagai konteks: kebocoran data & hasil tidak konsisten antar-staf.

## Konsekuensi
- Setiap percobaan (termasuk yang gagal) tercatat di `ai_requests` (ADR-0011).
- Perilaku dapat diuji deterministik dengan adapter `mock`.

## Terkait
ADR-0007, ADR-0008, ADR-0011, ADR-0012, ADR-0014
