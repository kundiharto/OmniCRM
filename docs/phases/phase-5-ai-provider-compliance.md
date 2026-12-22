# Evaluasi Kepatuhan Provider AI — Official Subscription Integration

- **Tanggal verifikasi:** 2026-12-07
- **Dipakai oleh:** [ADR-0014](../adr/0014-official-subscription-connections.md)
- **Wajib diverifikasi ulang** sebelum implementasi connector apa pun dan paling lambat setiap 180 hari. Ketentuan provider di area ini berubah cepat.

> Dokumen ini adalah ringkasan teknis untuk keputusan arsitektur, bukan nasihat hukum. Sebelum mengaktifkan integrasi untuk produksi, baca ketentuan resmi terbaru dari masing-masing provider.

## Ringkasan

| | OpenAI | GitHub Copilot | Anthropic | Google Gemini |
|---|---|---|---|---|
| Langganan konsumen boleh dipakai di aplikasi pihak ketiga? | **Ya**, lewat mekanisme resmi (Go/Plus/Pro/Business) | **Ya** (langganan Copilot user) | **Tidak** (Pro/Max/Ultra/Team/Enterprise tidak bisa di-link) | **Tidak** ada cara resmi |
| OAuth resmi tersedia? | Ya — Sign in with ChatGPT (PKCE) | Ya — GitHub OAuth App / GitHub App + Copilot SDK | Ya — Claude Platform OAuth / Linked billing (**untuk organisasi Console berbayar API**, beta) | OAuth Gemini API ada, tetapi untuk autentikasi/akses data, bukan kuota langganan |
| Boleh lewat backend CRM bersama (multi-user, ter-hosting)? | **Hanya dengan persetujuan OpenAI** (formulir minat); jalur terbuka hanya untuk aplikasi open-source/lokal | **Ya** — dokumentasi resmi menyebut multi-user apps, internal tools, SaaS | Ya, sesuai tujuannya (aplikasi SaaS menagih organisasi pelanggan) | — |
| Syarat runtime lokal / dikendalikan user? | Jalur open-source: dijalankan user (lokal/VM sendiri), satu registrasi per user | Butuh runtime Copilot SDK (native in-process / proses terpisah / server) | Tidak | — |
| Batasan komersial / internal | Aplikasi berbayar atau ter-hosting wajib disetujui; kriteria belum dipublikasikan | Ketentuan penggunaan untuk kasus non-pengembangan perangkat lunak **belum terverifikasi** | Developer & pelanggan harus ditagih langsung oleh Anthropic; HIPAA/FERPA/CMEK tidak boleh selama beta | Free tier: data dipakai untuk pelatihan & dilarang untuk data pribadi; API untuk penggunaan profesional/bisnis |
| Billing & batas | Kuota plan; batas mingguan per aplikasi (% dari kuota mingguan); berhenti saat batas tercapai kecuali kredit diizinkan | Setiap prompt mengurangi kuota Copilot user; rate limit per user | Ditagih ke organisasi pelanggan; batas belanja bulanan per aplikasi | Billing Cloud project (API key / Vertex AI) |
| **Status untuk CRM** | **Bersyarat — perlu persetujuan OpenAI** | **Kandidat pertama — setelah verifikasi ketentuan & sandbox runtime** | **Bukan langganan pribadi** — pakai BYOK; linked billing hanya untuk edisi SaaS | **Tidak tersedia** — pakai BYOK tier berbayar / Vertex AI |

---

## 1. OpenAI — Sign in with ChatGPT (SIWC) & ChatGPT plan usage

**Yang dinyatakan sumber resmi**
- Alur OAuth di browser dengan PKCE (klien publik, tanpa client secret). Scope identitas `openid profile email`; pemakaian plan menambahkan `offline_access resource.invoke chatgpt.tokens.use.direct` dengan `resource=https://api.openai.com/v1`. ID token saja **tidak** memberi akses plan; aplikasi wajib memeriksa scope `chatgpt.tokens.use.direct` benar-benar diberikan.
- Inferensi: Responses API dengan bearer token, `store: false`, `stream: true`.
- Akses: SIWC tersedia untuk *selected commercial partners* dalam *limited trial*; pemakaian plan tersedia untuk semua partner open-source dan klien privat terpilih. Dokumentasi menjelaskan pemakaian plan untuk **aplikasi open-source dan yang di-host secara lokal**; aplikasi **berbayar atau di-host jarak jauh** diarahkan ke formulir minat OpenAI.
- Setiap registrasi terikat pada satu user dan workspace; setiap host agen memerlukan ID sendiri.
- Plan yang memenuhi syarat (Help Center, terbaru): ChatGPT **Go, Plus, Pro, Business**. Rekap DevDay hanya menyebut Plus & Pro — Help Center dipakai sebagai acuan. Free dan Enterprise tidak tercantum. Pada Business, admin harus mengizinkan aplikasi di pengaturan tenant.
- Batas: limit mingguan per aplikasi berupa persentase dari kuota mingguan ChatGPT (bukan kuota terpisah). Saat batas tercapai aplikasi berhenti memakai plan; kredit tambahan nonaktif secara default.
- Pemakaian plan tidak memberi aplikasi akses ke percakapan/memori ChatGPT dan tidak membagikan API key.
- Pencabutan: ChatGPT → Settings → Security and login → Login connections → Disconnect. Keluar dari aplikasi tidak mencabut akses.

**Belum ditemukan / tidak dinyatakan**
- Kriteria persetujuan untuk aplikasi komersial ter-hosting.
- Ketentuan retensi/pelatihan untuk konten yang dikirim aplikasi pihak ketiga, serta batasan kasus penggunaan.
- Masa berlaku refresh token.

**Batasan implementasi untuk CRM**
- Omni CRM adalah **server bersama multi-user** → tidak sesuai jalur open-source/lokal yang terdokumentasi. **Wajib persetujuan OpenAI** sebelum connector diaktifkan (gerbang `requires_provider_approval`).
- Bila disetujui: connector `oauth_openai_siwc` + adapter `openai_responses`; token per user; tujuan hanya interaktif (ADR-0014 §3); tampilkan sisa batas mingguan bila tersedia.
- Sampai disetujui: staf memakai **BYOK OpenAI API key**.

**Sumber:** [DevDay 2026 recap](https://openai.com/index/devday-2026-recap/) · [Help Center: Using your ChatGPT plan in other apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites) · [Dev docs: token sharing (open source)](https://developers.openai.com/siwc/token-sharing-open-source) · [Dev docs: sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [Quickstart](https://developers.openai.com/siwc/quickstart) · [Formulir minat](https://openai.com/form/sign-in-with-chatgpt-interest/)

## 2. GitHub — Copilot SDK dengan GitHub OAuth

**Yang dinyatakan sumber resmi**
- Pola resmi untuk *"multi-user apps, internal tools with org access control, SaaS products"*: buat GitHub OAuth App atau GitHub App (direkomendasikan), lakukan pertukaran kode OAuth, lalu buat klien/sesi SDK per user dengan token user. Request Copilot dibuat atas nama user dan *"Copilot usage is billed to each user's subscription."*
- Token yang didukung: `gho_` (OAuth), `ghu_` (GitHub App), `github_pat_` (fine-grained). `ghp_` (classic) tidak didukung. `useLoggedInUser: false` agar kredensial CLI di server tidak terpakai. Rotasi token per sesi lewat `tokenProvider` (sisa masa berlaku harus > 3600 dtk).
- Issue #182 (user-delegated billing) ditutup *completed* pada 2026-10-26: token user per sesi lewat `gitHubToken`; `session.sendAndWait(prompt)` untuk panggilan sederhana.
- SDK berstatus *generally available*, lisensi MIT, sedang berganti nama menjadi **Microsoft Copilot SDK** (`@microsoft/copilot-sdk`).
- Runtime: tidak perlu instalasi Copilot CLI terpisah, tetapi butuh runtime SDK (default: runtime native in-process; alternatif: proses anak atau `copilot-runtime --server`). SDK adalah **runtime agen**; secara default mengekspos tools bawaan CLI (setara `--allow-all`), dibatasi lewat *permission handler*.
- Setiap prompt dihitung terhadap kuota pemakaian user; rate limit per user; setiap user perlu langganan Copilot aktif.

**Belum terverifikasi**
- Ketentuan penggunaan Copilot (GitHub Terms / Copilot product terms) untuk kasus **di luar pengembangan perangkat lunak**, seperti menyusun balasan layanan pelanggan.
- Detail perhitungan *premium requests* per model.

**Batasan implementasi untuk CRM**
- **Keamanan:** runtime agen tidak boleh punya akses shell/file/jaringan. Wajib: semua tools dinonaktifkan/ditolak lewat permission handler, dijalankan dalam proses/container terisolasi, tanpa akses ke rahasia CRM.
- Perilaku agen (bukan chat completion murni) → latensi & kuota lebih sulit diprediksi; adapter `copilot_sdk` harus memaksa mode prompt-respons sederhana.
- Untuk seat Copilot dari organisasi, kebijakan org (model yang diizinkan, akses pihak ketiga) mengikuti admin org GitHub.
- **Sebelum implementasi:** konfirmasi ketentuan penggunaan untuk kasus CRM. Bila tidak diizinkan → tidak dipaksakan.

**Sumber:** [GitHub Docs: Copilot SDK GitHub OAuth setup](https://docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth) · [copilot-sdk: authenticate.md](https://github.com/github/copilot-sdk/blob/main/docs/auth/authenticate.md) · [copilot-sdk README](https://github.com/github/copilot-sdk) · [Issue #182](https://github.com/github/copilot-sdk/issues/182)

## 3. Anthropic — Claude Platform OAuth / Linked billing

**Yang dinyatakan sumber resmi**
- *Linked billing* (beta, Beta Service): pelanggan membayar pemakaian Claude di aplikasi pihak ketiga lewat **organisasi Claude (Console) miliknya**, tanpa berbagi API key. Request ditagih ke organisasi pelanggan dengan tarifnya sendiri.
- Developer mendaftarkan OAuth app di Console; organisasi developer harus membayar Anthropic secara langsung (prepaid/invoice) dan menyetujui *Linked Billing Beta Terms*. Developer hanya boleh menagihkan pemakaian yang diarahkan pelanggan.
- Persetujuan di sisi pelanggan oleh anggota ber-role **Admin atau Billing**; organisasi pelanggan harus ditagih langsung oleh Anthropic (bukan lewat AWS/Google Cloud/Azure marketplace). Organisasi yang hanya punya langganan Claude tanpa akses API tidak bisa di-link.
- **Paket langganan Claude (Pro, Max, Ultra, Team, Enterprise) tidak bisa di-link.** Kredit promosi (termasuk kredit API dari paket Max/Ultra/Team) tidak dapat membayar request linked billing.
- Link milik **organisasi** (tetap aktif bila approver keluar); satu link per aplikasi per organisasi. Pelanggan menetapkan batas belanja bulanan per aplikasi ($0 = tolak semua); aplikasi tahap uji maks $50. Kurang dana/batas → HTTP 402.
- Request berjalan di organisasi developer: retensi data, ZDR, BAA, CMEK, IP allowlist milik organisasi pelanggan **tidak berlaku**; jangan tawarkan untuk kebutuhan HIPAA/FERPA/CMEK selama beta. Endpoint yang didukung: Messages dan chat completions.
- Terpisah dari linked billing: paket **Max ($100), Ultra ($200), dan Team** menyertakan kredit API bulanan yang dapat di-*claim* ke **satu** organisasi Console (Free, Pro, Enterprise tidak). Kredit tidak bergulir.

**Batasan implementasi untuk CRM**
- Linked billing **bukan** integrasi langganan pribadi; skopnya organisasi. Untuk CRM self-hosted milik satu perusahaan, perusahaan cukup memakai API key-nya sendiri (Workspace BYOK) — linked billing tidak menambah nilai.
- Linked billing relevan bila kelak Omni CRM ditawarkan sebagai **SaaS** ke banyak perusahaan: setiap perusahaan pelanggan me-link organisasinya **di tingkat workspace**. Ini akan menjadi connector `oauth_anthropic_linked` berpemilik workspace dan memerlukan ADR tersendiri (edisi SaaS).
- Staf yang ingin memakai nilai langganan Max/Ultra/Team-nya: claim kredit API ke organisasi Console miliknya, lalu pakai **BYOK** API key dari organisasi itu di profil CRM. Ini jalur resmi yang sudah didukung arsitektur.

**Sumber:** [Linked billing (Claude Platform Docs)](https://platform.claude.com/docs/en/manage-claude/oauth-apps/organization-billing-connections) · [Support: Use your Claude Platform account in a third-party app](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app) · [API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)

## 4. Google — Gemini

**Temuan**
- Tidak ditemukan cara resmi bagi aplikasi pihak ketiga untuk memakai kuota langganan **Google AI Pro/Ultra** pengguna. Sumber: jawaban di forum resmi Google AI Developers (status penjawab sebagai staf Google tidak terkonfirmasi) — manfaat langganan untuk developer hanya berlaku di antarmuka Google AI Studio.
- Login pribadi Gemini CLI untuk tier personal dilaporkan dihentikan per 2026-06-18, dan pemakaian ulang OAuth Gemini CLI oleh alat pihak ketiga disebut melanggar ketentuan — **sumber sekunder**, belum diverifikasi dari halaman Google secara langsung.
- OAuth Gemini API resmi ada, tetapi untuk autentikasi user/akses data dengan header `x-goog-user-project`; dokumentasinya tidak menyatakan siapa yang ditagih untuk aplikasi pihak ketiga. Skenario "setiap user mengotorisasi CRM untuk memakai Vertex AI ditagih ke project Google Cloud miliknya" **belum dievaluasi** dan memerlukan kajian terpisah.
- Ketentuan Gemini API: layanan **tidak berbayar** memakai konten untuk pengembangan produk & dapat dibaca peninjau manusia — *jangan kirim informasi sensitif, rahasia, atau pribadi*. Layanan **berbayar** (Cloud project dengan billing aktif) tidak memakai prompt untuk peningkatan produk. Gemini API ditujukan untuk penggunaan profesional/bisnis.

**Batasan implementasi untuk CRM**
- Tidak ada connector langganan Google.
- BYOK Gemini **wajib tier berbayar** karena CRM mengirim data pelanggan. UI meminta atestasi "key dari project dengan billing aktif" sebelum sumber Gemini dapat dipakai untuk tujuan yang membawa data pelanggan.
- Alternatif: Vertex AI lewat BYOK/service account workspace.

**Sumber:** [Gemini API OAuth quickstart](https://ai.google.dev/gemini-api/docs/oauth) · [Gemini API terms](https://ai.google.dev/gemini-api/terms) · [Forum: official way to use Google AI Pro/Ultra in third-party app](https://discuss.ai.google.dev/t/question-official-way-for-a-third-party-desktop-app-to-use-a-users-google-ai-pro-ultra-subscription-with-gemini/199349) · [Replicas: Gemini CLI API key vs Google Sign-In (sekunder)](https://replicas.dev/resources/gemini-cli-api-key)

## 5. Prioritas yang diusulkan

1. **Tetap jalur utama:** BYOK, endpoint OpenAI-compatible, Workspace Default (ADR-0008) — tidak bergantung pada evaluasi ini.
2. **GitHub Copilot SDK** — kandidat pertama bila ketentuan penggunaan untuk kasus CRM terkonfirmasi dan sandbox runtime disetujui.
3. **OpenAI SIWC** — ajukan formulir minat ke OpenAI; implementasi menunggu persetujuan tertulis.
4. **Anthropic linked billing** — hanya untuk edisi SaaS (ADR terpisah).
5. **Google** — tidak ada; evaluasi ulang pada verifikasi berikutnya, termasuk opsi Vertex AI per-user project.
