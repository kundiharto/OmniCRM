# ADR-0014: Official Subscription Connections

- **Status:** Accepted (disetujui pemilik produk 2026-12-07). Setiap connector tetap wajib lolos gerbang kepatuhan §2 sebelum diimplementasikan.
- **Tanggal:** 2026-12-07
- **Evaluasi pendukung:** [phases/phase-5-ai-provider-compliance.md](../phases/phase-5-ai-provider-compliance.md)

## Konteks
Staf ingin memakai langganan AI pribadinya bila **penyedia secara resmi** mengizinkannya untuk aplikasi pihak ketiga. Per Desember 2026 beberapa penyedia memiliki mekanisme resmi, tetapi syaratnya berbeda-beda dan **tidak ada yang otomatis mencakup skenario CRM kita** (backend server bersama yang melayani banyak staf). Tidak semua penyedia mendukung paket konsumen lewat OAuth.

## Keputusan

### 1. Connector per provider dengan *compliance manifest*
Setiap integrasi resmi adalah `CredentialConnector` (ADR-0007) tersendiri yang mendeklarasikan:

```ts
interface ComplianceManifest {
  provider: string;
  mechanism: string;                    // nama mekanisme resmi
  officialDocs: string[];               // URL sumber
  verifiedAt: string;                   // tanggal verifikasi terakhir
  subscriptionScope: 'per_user' | 'per_organization';
  serverSideMultiUser: 'allowed' | 'requires_provider_approval' | 'not_allowed';
  runtimeRequirement: 'none' | 'provider_runtime' | 'user_local_only';
  allowedPurposes: Purpose[];           // lihat §3
  requiresAdminAttestation: boolean;    // admin menyatakan syarat provider dipenuhi
}
```

### 2. Gerbang kepatuhan (*compliance gate*)
Connector hanya bisa diaktifkan bila **semua** terpenuhi:
1. `serverSideMultiUser !== 'not_allowed'`;
2. bila `requires_provider_approval`: kredensial klien hasil persetujuan provider dikonfigurasi di server (environment), dan admin mencentang **atestasi** bahwa persetujuan/ketentuan berlaku untuk instalasi ini;
3. jenis sumber `official_subscription` diizinkan di `ai_policies`;
4. `verifiedAt` tidak lebih tua dari 180 hari (ketentuan provider berubah cepat; lewat batas → connector otomatis nonaktif sampai dievaluasi ulang).

Provider yang tidak lolos **tidak dipaksakan**: staf memakai BYOK atau Workspace Default.

### 3. Isolasi langganan individual
- Setiap user menghubungkan **akunnya sendiri**; koneksi selalu berpemilik `user`, tidak pernah `workspace`.
- Koneksi hanya melayani request dengan `actor = user` pemiliknya **dan** tujuan **interaktif yang dipicu user itu sendiri**: `copilot` (kartu saran), ringkasan/penulisan ulang yang ia minta. **Tidak** untuk `autopilot`, `classify`, `embed`, maupun job latar — agar pemakaian selalu atas tindakan pemilik entitlement.
- **Tanpa pooling/transfer kuota:** router tidak pernah memakai koneksi user lain; bila kuota pemilik habis (`quota_exhausted`) sumber menjadi tidak layak, dan fallback hanya mengikuti mode routing (ADR-0009) ke sumber yang diizinkan.
- Batas pemakaian **mengikuti provider** (mis. batas mingguan per aplikasi); CRM tidak mencoba menyiasatinya dan menampilkan status kuota bila provider menyediakannya.

### 4. Pengelolaan token
- Access/refresh token terenkripsi (ADR-0004), refresh token rotasi disimpan atomik bersama access token, scope yang diberikan diverifikasi saat callback (mis. scope pemakaian plan harus benar-benar ada).
- Alur OAuth memakai PKCE + `state`, redirect URI tetap yang terdaftar.
- **Disconnect** di CRM: hapus token + panggil endpoint *revoke* provider bila tersedia; bila tidak tersedia, UI menampilkan langkah mencabut akses di akun provider.
- Token tidak pernah dikirim ke browser; tidak pernah dipakai untuk membaca data akun di luar yang dibutuhkan inferensi.

### 5. Status awal per provider (hasil evaluasi 2026-12-07)
| Provider | Mekanisme resmi | Status untuk CRM |
|---|---|---|
| OpenAI | Sign in with ChatGPT + ChatGPT plan usage | **Bersyarat** — CRM ter-hosting & multi-user memerlukan persetujuan OpenAI (formulir minat). Tanpa persetujuan: tidak diaktifkan. |
| GitHub | Copilot SDK + GitHub OAuth/GitHub App | **Layak secara teknis, perlu verifikasi ketentuan** — mendukung multi-user resmi; perlu konfirmasi ketentuan Copilot untuk penggunaan non-pengembangan perangkat lunak (layanan pelanggan) dan runtime agen harus dikunci (tanpa tools, sandbox). |
| Anthropic | Claude Platform OAuth / Linked billing (beta) | **Bukan langganan pribadi** — menghubungkan organisasi Console (API berbayar), bukan paket Pro/Max. Relevan hanya bila CRM didistribusikan sebagai SaaS ke banyak perusahaan. Untuk staf: BYOK dari organisasi Console miliknya. |
| Google | — | **Tidak tersedia** — tidak ada cara resmi memakai Google AI Pro/Ultra di aplikasi pihak ketiga. Gunakan BYOK (Gemini API tier berbayar / Vertex AI). |

## Alternatif yang ditolak
- **Menganggap semua provider mendukung OAuth paket konsumen:** tidak benar; berisiko pelanggaran ketentuan dan pemblokiran akun.
- **Proxy tidak resmi / memakai ulang token sesi konsumen:** dilarang (ADR-0008).
- **Mengizinkan koneksi pribadi untuk Auto-Pilot/job latar:** pemakaian entitlement tanpa tindakan pemiliknya, mendekati pooling.

## Konsekuensi
- Implementasi connector dilakukan **satu per satu** setelah status provider "lolos gerbang", masing-masing dengan pembaruan dokumen kepatuhan.
- BYOK, endpoint kustom, dan Workspace Default tetap menjadi jalur utama yang selalu tersedia.

## Terkait
ADR-0004, ADR-0007, ADR-0008, ADR-0009, ADR-0011
