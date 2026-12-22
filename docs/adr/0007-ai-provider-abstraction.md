# ADR-0007: Abstraksi provider AI yang vendor-neutral

- **Status:** Accepted
- **Tanggal:** 2026-12-07

## Konteks
CRM harus bisa memakai berbagai sumber AI (vendor komersial, gateway internal, server inferensi self-hosted, langganan resmi) tanpa terkunci pada satu SDK. Menambah provider baru tidak boleh mengubah core CRM.

## Keputusan
Lapisan AI (`packages/ai`) dipisah menjadi **tiga lapis** dengan tanggung jawab berbeda:

| Lapis | Tanggung jawab | Contoh implementasi |
|---|---|---|
| **Connector** (autentikasi) | Cara memperoleh & merawat kredensial: simpan, refresh, cabut, cek entitlement. | `api_key`, `custom_endpoint`, `oauth_openai_siwc`, `oauth_github_copilot`, `oauth_anthropic_linked` |
| **Adapter** (protokol) | Cara berbicara dengan model: format request/response, streaming, error mapping, usage. | `openai_chat_completions`, `openai_responses`, `anthropic_messages`, `copilot_sdk`, `mock` |
| **Router** | Memilih sumber untuk tiap request berdasarkan mode, kebijakan, kemampuan, kesehatan. | `aiRouter.run(purpose, actor, request)` |

Kontrak inti:

```ts
interface LlmAdapter {
  kind: string;
  capabilities: { json?: boolean; tools?: boolean; streaming?: boolean; embeddings?: boolean; vision?: boolean };
  chat(req: ChatRequest, cred: ResolvedCredential, egress: EgressClient): Promise<ChatResult>;
  embed?(input: string[], cred: ResolvedCredential, egress: EgressClient): Promise<EmbedResult>;
  healthCheck(cred: ResolvedCredential, egress: EgressClient): Promise<HealthResult>;
}

interface CredentialConnector {
  kind: string;
  compliance: ComplianceManifest;        // lihat ADR-0014
  resolve(sourceId: string): Promise<ResolvedCredential>;   // dekripsi + refresh bila perlu
  connect?(userId: string): Promise<{ redirectUrl: string }>; // hanya connector OAuth resmi
  disconnect?(sourceId: string): Promise<void>;              // termasuk revoke di provider bila tersedia
}
```

Aturan:
- **Core CRM hanya memanggil Router.** Import SDK vendor hanya boleh di dalam adapter/connector.
- `ChatResult` selalu berisi `text`, `usage` (token input/output bila tersedia), `costUsd` (bila provider melaporkan), `model` yang benar-benar melayani, dan `servedBy` (id sumber).
- Error dari adapter dipetakan ke kelas baku: `transient`, `rate_limited`, `auth`, `config`, `quota_exhausted`, `blocked`, `invalid_response`, `refused` (dipakai ADR-0009).
- Adapter awal: `openai_chat_completions` (HTTP generik, **tanpa SDK vendor**, lewat Egress Layer — melayani OpenAI, DeepSeek, OpenRouter, Groq, Together, LiteLLM, vLLM, Ollama, LM Studio, gateway internal), `anthropic_messages` (SDK resmi Anthropic, agar prompt caching & structured output tersedia), `mock` (simulasi latensi, 429, 5xx, timeout untuk pengujian).
- Semua adapter & connector **wajib** memakai `EgressClient` (ADR-0010) untuk koneksi keluar, termasuk SDK vendor (lewat opsi *custom fetch*/HTTP agent). Bila sebuah SDK tidak mendukung injeksi HTTP client, adapter tersebut hanya boleh menuju host publik vendor yang tetap (tidak dapat diisi pengguna).

## Alternatif yang ditolak
- **Satu SDK (mis. OpenAI SDK) untuk semua:** mengunci pada satu vendor; fitur khusus vendor lain hilang.
- **Library agregator pihak ketiga sebagai fondasi:** menambah ketergantungan pada siklus rilis pihak ketiga; tetap boleh dipakai *di luar* CRM (mis. LiteLLM sebagai endpoint kustom).

## Konsekuensi
- Provider baru = satu file adapter dan/atau connector + registrasi.
- Pemisahan connector/adapter memungkinkan satu protokol dipakai beberapa cara autentikasi (mis. `openai_responses` dengan API key **atau** token Sign in with ChatGPT bila disetujui, ADR-0014).

## Terkait
ADR-0008, ADR-0009, ADR-0010, ADR-0011, ADR-0014
