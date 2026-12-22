import type { EgressAuditEntry, EgressPolicy } from '@omni/server';

export type Purpose = 'copilot' | 'simulate' | 'autopilot' | 'classify' | 'summarize' | 'extract' | 'compose' | 'embed' | 'health_check';
export const INTERACTIVE_PURPOSES: Purpose[] = ['copilot', 'simulate', 'summarize'];

export type Actor = { type: 'user'; userId: string } | { type: 'system' };

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  /** Bagian stabil (persona, aturan, fakta) — diletakkan paling depan agar ramah prompt caching */
  system: string;
  /** Konteks yang berubah per request (fakta KB, katalog) — setelah bagian stabil */
  context?: string;
  messages: ChatMessage[];
  maxTokens?: number;
  /** Suhu sampling 0–1 (preset Gaya jawaban, Fase 29); tidak semua model menerimanya */
  temperature?: number;
  /** Minta keluaran JSON (adapter boleh memakai fitur native atau instruksi prompt) */
  json?: boolean;
  /** Tandai `system` sebagai prefix statis untuk prompt caching penyedia (default true; ADR-0035) */
  cachePrefix?: boolean;
}

export interface ChatResult {
  text: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  costMicroUsd?: number;
  modelServed: string;
  latencyMs: number;
  ttfbMs?: number;
  host?: string;
  ip?: string;
}

export interface ResolvedSource {
  id: string;
  name: string;
  workspaceId: string;
  ownerUserId: string | null;
  sourceType: 'byok' | 'custom_endpoint' | 'official_subscription';
  adapterKind: string;
  baseUrl: string | null;
  apiKey: string | null;
  modelId: string;
  headers: Record<string, string>;
  timeoutMs: number;
  priority: number;
  purposes: string[];
  /** 'utility' = model ringan/murah untuk tugas latar (ADR-0035) */
  tier?: string;
}

export interface AdapterContext {
  egress: EgressPolicy;
  timeoutMs: number;
  audit: (e: EgressAuditEntry) => void;
}

export interface LlmAdapter {
  kind: string;
  label: string;
  defaultBaseUrl?: string;
  capabilities: { json: boolean; embeddings: boolean };
  chat(req: ChatRequest, src: ResolvedSource, ctx: AdapterContext): Promise<ChatResult>;
  embed?(input: string[], src: ResolvedSource, ctx: AdapterContext): Promise<{ vectors: number[][]; inputTokens?: number }>;
  /** Info model (opsional) — dipakai Test Connection */
  listModels?(src: ResolvedSource, ctx: AdapterContext): Promise<string[]>;
}

export type AiErrorClass = 'transient' | 'rate_limited' | 'auth' | 'config' | 'quota_exhausted' | 'blocked' | 'invalid_response' | 'refused';

export class AiError extends Error {
  constructor(
    public readonly cls: AiErrorClass,
    message: string,
    public readonly httpStatus?: number,
    public readonly retryAfterMs?: number,
    /** Gagal setelah byte pertama diterima — tidak boleh di-retry untuk tujuan berefek ke pelanggan */
    public readonly afterFirstByte = false,
  ) {
    super(message);
  }
}

export class AiUnavailableError extends Error {
  constructor(
    message: string,
    public readonly attempts: { source: string; cls: string; message: string }[],
    /** 'no_source' → web menawarkan tautan tambah sumber AI (ADR-0034). */
    public readonly code?: 'no_source',
  ) {
    super(message);
  }
}
