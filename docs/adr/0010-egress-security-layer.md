# ADR-0010: Egress Security Layer untuk koneksi keluar

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
Endpoint AI dapat diisi pengguna, termasuk `localhost`, IP privat, dan hostname internal Docker — kebutuhan sah untuk instalasi self-hosted. Tanpa pengaman, fitur ini membuka celah **SSRF** (server dipakai untuk menjangkau metadata cloud, database, atau layanan internal).

## Keputusan
Semua koneksi keluar ke URL yang bisa dipengaruhi pengguna (endpoint AI, kelak webhook) **wajib** lewat satu klien: `packages/server/egress` (`EgressClient`). Kemampuan jaringan privat **dipertahankan**; risikonya ditangani lapisan ini.

**Kebijakan jaringan (per workspace, diatur admin):**
| Mode | Perilaku |
|---|---|
| `allowlist` *(default instalasi baru)* | Host publik diizinkan; host privat/lokal/Docker hanya bila cocok `allowed_hosts` (hostname, IP, CIDR, opsional port). |
| `open` | Host publik & privat diizinkan (fleksibilitas penuh self-hosted), tetap tunduk pada blokir permanen & `denied_hosts`. |
| `public_only` | Hanya IP publik. |

**Pengaman yang selalu aktif:**
1. Skema hanya `http`/`https`; URL berisi kredensial (`user:pass@`) ditolak. `http://` dapat dibatasi admin hanya untuk host privat.
2. **Validasi IP hasil resolusi DNS:** resolusi dilakukan oleh EgressClient; **setiap** IP hasil diperiksa terhadap kebijakan.
3. **Anti DNS-rebinding:** koneksi TCP dibuat ke IP yang sudah divalidasi (*IP pinning*), bukan resolusi ulang; SNI/Host tetap memakai hostname asli.
4. **Blokir permanen (tidak dapat diubah):** link-local `169.254.0.0/16`, `fe80::/10` (termasuk metadata cloud `169.254.169.254`, `fd00:ec2::254`), `0.0.0.0/8`, `::`, multicast, broadcast, serta hostname metadata (`metadata.google.internal`, dsb.).
5. **Deny default (dapat diubah admin):** host:port infrastruktur CRM sendiri (Postgres & Redis dari environment).
6. **Redirect dinonaktifkan** secara default.
7. **Timeout:** koneksi 5 dtk; request default 30 dtk (maks 120 dtk).
8. **Batas ukuran respons:** default 2 MB (dipotong saat streaming).
9. **Header kustom:** header terlarang ditolak (`Host`, `Content-Length`, `Connection`, `Transfer-Encoding`, `Upgrade`, `Proxy-*`), ukuran total dibatasi (8 KB), nilai disimpan terenkripsi.
10. **Sanitasi error:** UI hanya menerima kelas error, status HTTP, dan pesan error berformat standar OpenAI/vendor yang dikenali; isi respons mentah **tidak pernah** diteruskan.
11. **Rate limit fitur uji koneksi:** 10 kali/menit per user (mencegah pemindaian port).
12. **Audit:** setiap koneksi — diizinkan maupun diblokir — dicatat (ADR-0011): host, IP tujuan, kebijakan yang berlaku, hasil.

## Alternatif yang ditolak
- **Melarang jaringan privat:** menghilangkan kebutuhan self-hosted yang disengaja.
- **Hanya validasi string URL:** tidak tahan DNS rebinding dan hostname yang mengarah ke IP privat.

## Konsekuensi
- Admin instalasi self-hosted perlu menambahkan host gateway internalnya ke `allowed_hosts` (atau memilih mode `open`).
- Semua adapter/connector (ADR-0007) dilarang membuka koneksi sendiri di luar EgressClient.

## Terkait
ADR-0004, ADR-0007, ADR-0008, ADR-0011
