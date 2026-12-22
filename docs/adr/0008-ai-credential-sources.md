# ADR-0008: Sumber kredensial AI — BYOK, endpoint kustom, langganan resmi, Workspace Default

- **Status:** Accepted
- **Tanggal:** 2026-12-07
- **Catatan:** Bagian "langganan resmi" dirinci di ADR-0014. Setiap connector langganan hanya boleh diimplementasikan setelah lolos gerbang kepatuhan ADR-0014 §2.

## Konteks
Tim tidak ingin bergantung pada satu tagihan terpusat dan ingin memakai infrastruktur AI perusahaan (gateway internal, server inferensi). Di sisi lain, integrasi tidak boleh melanggar ketentuan layanan penyedia AI.

## Keputusan
Sistem mengenal **tiga jenis sumber AI**, masing-masing bisa dimiliki **user** atau **workspace**:

| Jenis | Isi | Pemilik |
|---|---|---|
| **Personal API Key (BYOK)** | Adapter vendor (OpenAI, Anthropic, DeepSeek, Gemini, …) + API key + Model ID | user / workspace |
| **Custom OpenAI-Compatible Endpoint** | Base URL + API key (opsional) + Model ID (teks bebas) + Custom Headers (JSON) + timeout | user / workspace |
| **Official Subscription Connection** | Koneksi OAuth resmi provider ke langganan milik user (ADR-0014) | **hanya user** |

- **Workspace Default** = sumber-sumber milik workspace, dipakai sebagai fallback atau sumber utama sesuai mode routing (ADR-0009).
- Seorang user boleh memiliki **lebih dari satu** sumber (mis. utama & cadangan), diurutkan dengan `priority` dan dibatasi `purposes`.
- **Tidak diizinkan:** integrasi yang mengambil alih/memakai ulang token sesi aplikasi konsumen, *scraping* sesi web, atau proxy tidak resmi yang menyiasati ketentuan penyedia. CRM tidak memuat kode, dokumentasi, atau preset untuk hal tersebut.
- **Endpoint generik tetap didukung penuh** (LiteLLM, vLLM, Ollama, LM Studio, OpenRouter, Groq, Together, gateway internal, server inferensi, API gateway kustom). CRM memperlakukannya sebagai protokol; **kepatuhan endpoint yang dipasang menjadi tanggung jawab admin/pemilik endpoint**. UI menampilkan pengingat ini saat endpoint dibuat.
- Admin mengatur jenis sumber mana yang boleh dipakai user (`ai_policies.allowed_source_types`).
- Hak akses: hanya pemilik yang dapat membuat/mengubah/menguji sumber pribadinya. Admin dapat **menonaktifkan** sumber user dan melihat metadatanya (jenis, host, model, status), tetapi **tidak pernah** dapat membaca API key/token.

## Alternatif yang ditolak
- **Hanya satu API key terpusat:** tagihan terpusat, tidak fleksibel.
- **Memblokir endpoint kustom karena secara teknis bisa diarahkan ke mana saja:** menghilangkan kebutuhan sah (gateway internal, self-hosted). Risiko ditangani lewat Egress Layer (ADR-0010) dan kebijakan admin.

## Konsekuensi
- Rahasia semua jenis sumber disimpan sesuai ADR-0004.
- Router (ADR-0009) harus memahami kepemilikan sumber agar tidak terjadi *pooling* antar-user.

## Terkait
ADR-0004, ADR-0007, ADR-0009, ADR-0010, ADR-0014
