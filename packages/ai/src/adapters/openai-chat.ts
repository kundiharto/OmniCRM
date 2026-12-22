import { EgressBlockedError, EgressNetworkError, egressRequest } from '@omni/server';
import { AiError, type AdapterContext, type ChatRequest, type ChatResult, type LlmAdapter, type ResolvedSource } from '../types.ts';

/**
 * Adapter HTTP generik untuk API kompatibel OpenAI (/chat/completions, /embeddings, /models).
 * Tanpa SDK vendor; seluruh koneksi lewat Egress Security Layer (ADR-0007, ADR-0010).
 * Melayani: OpenAI, DeepSeek, OpenRouter, Groq, Together, LiteLLM, vLLM, Ollama, LM Studio, gateway internal.
 */
function endpoint(src: ResolvedSource, path: string) {
  const base = (src.baseUrl ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  return `${base}/${path}`;
}

function headers(src: ResolvedSource): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json',
    ...(src.apiKey ? { authorization: `Bearer ${src.apiKey}` } : {}),
    ...src.headers,
  };
}

/** Pesan error vendor yang aman ditampilkan (format standar OpenAI); isi mentah tidak diteruskan. */
function safeMessage(body: Buffer): string | undefined {
  try {
    const j = JSON.parse(body.toString('utf8'));
    const m = j?.error?.message ?? (typeof j?.error === 'string' ? j.error : undefined) ?? j?.message;
    return typeof m === 'string' ? m.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

export function mapHttpError(status: number, body: Buffer, headers: Headers): AiError {
  const msg = safeMessage(body) ?? `HTTP ${status}`;
  if (status === 429) {
    const ra = Number(headers.get('retry-after'));
    const quota = /quota|insufficient|billing|credit/i.test(msg);
    return new AiError(quota ? 'quota_exhausted' : 'rate_limited', msg, status, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
  }
  if (status === 401 || status === 403) return new AiError('auth', msg, status);
  if (status === 402) return new AiError('quota_exhausted', msg, status);
  if (status === 404 || status === 400 || status === 422) return new AiError('config', msg, status);
  if (status === 408 || status >= 500) return new AiError('transient', msg, status);
  return new AiError('config', msg, status);
}

export function mapNetworkError(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof EgressBlockedError) return new AiError('blocked', err.message);
  if (err instanceof EgressNetworkError) {
    if (err.kind === 'too_large' || err.kind === 'redirect') return new AiError('invalid_response', err.message);
    return new AiError('transient', err.message);
  }
  return new AiError('transient', (err as Error).message);
}

async function call(src: ResolvedSource, ctx: AdapterContext, path: string, method: string, body?: unknown) {
  try {
    const res = await egressRequest(endpoint(src, path), {
      method,
      headers: headers(src),
      body: body ? JSON.stringify(body) : undefined,
      timeoutMs: ctx.timeoutMs,
      policy: ctx.egress,
      audit: ctx.audit,
    });
    if (res.status >= 400) throw mapHttpError(res.status, res.body, res.headers);
    let json: any;
    try {
      json = JSON.parse(res.body.toString('utf8'));
    } catch {
      throw new AiError('invalid_response', 'Respons bukan JSON', res.status, undefined, true);
    }
    return { json, res };
  } catch (err) {
    throw mapNetworkError(err);
  }
}

export const openAiChatAdapter: LlmAdapter = {
  kind: 'openai_chat_completions',
  label: 'OpenAI-compatible',
  defaultBaseUrl: 'https://api.openai.com/v1',
  capabilities: { json: true, embeddings: true },

  async chat(req: ChatRequest, src, ctx): Promise<ChatResult> {
    const { json, res } = await call(src, ctx, 'chat/completions', 'POST', {
      model: src.modelId,
      messages: [{ role: 'system', content: req.context ? `${req.system}\n\n${req.context}` : req.system }, ...req.messages],
      max_tokens: req.maxTokens ?? 1024,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      stream: false,
    });
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new AiError('invalid_response', 'Respons tanpa choices[0].message.content', res.status, undefined, true);
    const usage = json.usage ?? {};
    const cost = typeof usage.cost === 'number' ? Math.round(usage.cost * 1_000_000) : undefined; // OpenRouter melaporkan biaya
    return {
      text,
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
      cachedInputTokens: usage.prompt_tokens_details?.cached_tokens,
      costMicroUsd: cost,
      modelServed: json.model ?? src.modelId,
      latencyMs: res.latencyMs,
      ttfbMs: res.ttfbMs,
      host: new URL(endpoint(src, '')).hostname,
      ip: res.ip,
    };
  },

  async embed(input, src, ctx) {
    const { json } = await call(src, ctx, 'embeddings', 'POST', { model: src.modelId, input });
    const vectors = (json?.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding as number[]);
    if (vectors.length !== input.length) throw new AiError('invalid_response', 'Jumlah embedding tidak sesuai');
    return { vectors, inputTokens: json?.usage?.prompt_tokens };
  },

  async listModels(src, ctx) {
    const { json } = await call(src, ctx, 'models', 'GET');
    return (json?.data ?? []).map((m: any) => String(m.id)).slice(0, 500);
  },
};
