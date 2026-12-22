import Anthropic from '@anthropic-ai/sdk';
import { egressFetch } from '@omni/server';
import { AiError, type AdapterContext, type ChatRequest, type ChatResult, type LlmAdapter, type ResolvedSource } from '../types.ts';
import { mapNetworkError } from './openai-chat.ts';

/**
 * Adapter Claude memakai SDK resmi Anthropic (agar prompt caching & fitur khusus tersedia).
 * HTTP SDK disuntik dengan fetch milik Egress Security Layer (ADR-0007/0010).
 */

/** Model generasi baru yang mendukung `output_config.effort` (Model ID diisi bebas oleh pengguna). */
const EFFORT_MODELS = /^claude-(opus|sonnet|haiku|fable|mythos)-(5|4-[6-9])/;
/** Model yang mendukung server-side fallback saat permintaan ditolak (refusal). */
const FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;

function client(src: ResolvedSource, ctx: AdapterContext) {
  return new Anthropic({
    apiKey: src.apiKey ?? undefined,
    baseURL: src.baseUrl ?? undefined,
    defaultHeaders: src.headers,
    fetch: egressFetch(ctx.egress, ctx.audit, ctx.timeoutMs) as unknown as typeof fetch,
    timeout: ctx.timeoutMs,
    // Retry & fallback diatur Router (ADR-0009) — SDK tidak me-retry sendiri agar batas percobaan tetap terkendali.
    maxRetries: 0,
  });
}

function mapSdkError(err: unknown): AiError {
  if (err instanceof Anthropic.RateLimitError) {
    const ra = Number(err.headers?.get?.('retry-after'));
    return new AiError('rate_limited', err.message.slice(0, 200), 429, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new AiError('auth', err.message.slice(0, 200), err.status);
  }
  if (err instanceof Anthropic.NotFoundError || err instanceof Anthropic.BadRequestError) {
    return new AiError('config', err.message.slice(0, 200), err.status);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return mapNetworkError((err as { cause?: unknown }).cause ?? err);
  }
  if (err instanceof Anthropic.APIError) {
    const s = err.status ?? 0;
    return new AiError(s === 402 ? 'quota_exhausted' : s >= 500 || s === 408 || s === 529 ? 'transient' : 'config', err.message.slice(0, 200), s);
  }
  return mapNetworkError(err);
}

export const anthropicAdapter: LlmAdapter = {
  kind: 'anthropic_messages',
  label: 'Anthropic Claude',
  defaultBaseUrl: 'https://api.anthropic.com',
  capabilities: { json: true, embeddings: false },

  async chat(req: ChatRequest, src, ctx): Promise<ChatResult> {
    const started = Date.now();
    const params = {
      model: src.modelId,
      max_tokens: req.maxTokens ?? 4096,
      system: [
        req.cachePrefix === false ? { type: 'text' as const, text: req.system } : { type: 'text' as const, text: req.system, cache_control: { type: 'ephemeral' as const } },
        ...(req.context ? [{ type: 'text' as const, text: req.context }] : []),
      ],
      messages: req.messages,
      ...(EFFORT_MODELS.test(src.modelId) ? { output_config: { effort: 'low' as const } } : req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };
    let msg: Anthropic.Message | Anthropic.Beta.BetaMessage;
    try {
      msg = FALLBACK_MODELS.test(src.modelId)
        ? await client(src, ctx).beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
        : await client(src, ctx).messages.create(params);
    } catch (err) {
      throw mapSdkError(err);
    }
    if (msg.stop_reason === 'refusal') throw new AiError('refused', 'Permintaan ditolak oleh model', 200, undefined, true);
    const text = msg.content
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
    if (!text) throw new AiError('invalid_response', 'Respons tanpa teks', 200, undefined, true);
    return {
      text,
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
      cachedInputTokens: msg.usage.cache_read_input_tokens ?? undefined,
      modelServed: msg.model,
      latencyMs: Date.now() - started,
      host: new URL(src.baseUrl ?? 'https://api.anthropic.com').hostname,
    };
  },
};
