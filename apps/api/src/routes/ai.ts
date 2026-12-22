import { hint } from '@omni/shared';
import { and, asc, desc, eq, gte, isNull, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AiUnavailableError,
  DEFAULT_EFFICIENCY,
  ensureQuickReplies,
  loadEfficiency,
  resolveEfficiency,
  generateSuggestions,
  getLlmAdapter,
  indexDocument,
  latestSuggestions,
  llmAdapterList,
  loadPolicy,
  recordFeedback,
  resolveSource,
  savePolicy,
  simulate,
  testSource,
  egressPolicyOf,
} from '@omni/ai';
import { aiAssistantProfiles, aiEfficiencyEvents, aiPriceBook, aiQuickReplies, aiRequests, aiSimulations, aiSources, kbDocuments, users } from '@omni/db';
import { DocError, MAX_DOC_BYTES, MAX_DOC_CHARS, extractText } from '../services/doc-extract.ts';
import { egressRequest, encrypt, validateCustomHeaders } from '@omni/server';
import { loadAccessibleConversation, type AuthUser, requirePerm, can } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';

const PURPOSES = ['copilot', 'simulate', 'autopilot', 'classify', 'summarize', 'extract', 'compose', 'embed'] as const;

const sourceBody = z.object({
  scope: z.enum(['me', 'workspace']).default('me'),
  sourceType: z.enum(['byok', 'custom_endpoint']),
  adapterKind: z.string().refine((k) => !!getLlmAdapter(k), 'Adapter tidak dikenal'),
  name: z.string().min(1).max(60),
  baseUrl: z.string().max(500).nullable().optional(),
  apiKey: z.string().max(4000).optional(),
  modelId: z.string().min(1).max(200),
  customHeaders: z.record(z.string(), z.string()).nullable().optional(),
  timeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
  priority: z.number().int().min(0).max(10_000).default(100),
  purposes: z.array(z.enum(PURPOSES)).min(1).default(['copilot', 'simulate', 'autopilot', 'classify', 'summarize', 'extract', 'compose']),
  enabled: z.boolean().default(true),
  /** Tier model (ADR-0035): 'utility' = model ringan untuk tugas latar */
  tier: z.enum(['standard', 'utility']).default('standard'),
  attestations: z.record(z.string(), z.boolean()).default({}),
});

function validateBaseUrl(u: string | null | undefined) {
  if (!u) return null;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new HttpError(400, 'Base URL tidak valid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError(400, 'Base URL harus http:// atau https://');
  if (url.username || url.password) throw new HttpError(400, 'Jangan cantumkan kredensial di URL — gunakan API key / header');
  return u.replace(/\/+$/, '');
}

/** Gemini free tier memakai data untuk pelatihan → wajib atestasi tier berbayar (phase-5-ai-provider-compliance §4). */
function checkAttestations(baseUrl: string | null, att: Record<string, boolean>) {
  if (baseUrl && /generativelanguage\.googleapis\.com/i.test(baseUrl) && !att.geminiPaidTier) {
    throw new HttpError(400, 'Gemini: centang pernyataan bahwa API key berasal dari project dengan billing aktif (tier berbayar).');
  }
}

function headersEnc(h: Record<string, string> | null | undefined) {
  if (!h || !Object.keys(h).length) return null;
  try {
    return encrypt(JSON.stringify(validateCustomHeaders(h)));
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

function publicSource(row: typeof aiSources.$inferSelect) {
  const { apiKeyEnc, customHeadersEnc, ...rest } = row;
  let headerNames: string[] = [];
  try {
    headerNames = customHeadersEnc ? Object.keys(resolveSource(row).headers) : [];
  } catch {
    /* abaikan */
  }
  return { ...rest, hasApiKey: !!apiKeyEnc, apiKeyHint: apiKeyEnc ? `••••${resolveSource(row).apiKey!.slice(-4)}` : null, headerNames };
}

async function loadOwnSource(me: AuthUser, id: string, forWrite = true) {
  const [row] = await db.select().from(aiSources).where(and(eq(aiSources.id, id), eq(aiSources.workspaceId, me.workspaceId)));
  if (!row) throw new HttpError(404, 'Sumber AI tidak ditemukan');
  const own = row.ownerUserId === me.id;
  const wsAdmin = row.ownerUserId === null && can(me, 'ai.admin');
  if (forWrite && !own && !wsAdmin) throw new HttpError(403, 'Hanya pemilik yang dapat mengubah sumber ini');
  if (!forWrite && !own && !can(me, 'ai.knowledge')) throw new HttpError(403, 'Akses ditolak');
  return row;
}

async function testRateLimit(userId: string) {
  const key = `ai:testrl:${userId}`;
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 60);
  if (n > 10) throw new HttpError(429, 'Terlalu banyak uji koneksi. Coba lagi dalam 1 menit.');
}

const hostEntry = z.string().trim().min(1).max(200).regex(/^[\w.*:\-/[\]]+$/, 'Format host tidak valid');

export async function aiRoutes(app: FastifyInstance) {
  app.get('/ai/meta', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const policy = await loadPolicy(me.workspaceId);
    return {
      adapters: llmAdapterList(),
      routingMode: policy.routingMode,
      allowedSourceTypes: policy.allowedSourceTypes,
      personalAllowed: policy.routingMode !== 'workspace',
      presets: [
        { label: 'OpenAI', adapterKind: 'openai_chat_completions', baseUrl: 'https://api.openai.com/v1' },
        { label: 'Anthropic Claude', adapterKind: 'anthropic_messages', baseUrl: null },
        { label: 'DeepSeek', adapterKind: 'openai_chat_completions', baseUrl: 'https://api.deepseek.com/v1' },
        { label: 'OpenRouter', adapterKind: 'openai_chat_completions', baseUrl: 'https://openrouter.ai/api/v1' },
        { label: 'Groq', adapterKind: 'openai_chat_completions', baseUrl: 'https://api.groq.com/openai/v1' },
        { label: 'Together AI', adapterKind: 'openai_chat_completions', baseUrl: 'https://api.together.xyz/v1' },
        { label: 'Google Gemini (OpenAI-compatible)', adapterKind: 'openai_chat_completions', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
        { label: 'Ollama (lokal)', adapterKind: 'openai_chat_completions', baseUrl: 'http://localhost:11434/v1' },
        { label: 'LM Studio (lokal)', adapterKind: 'openai_chat_completions', baseUrl: 'http://localhost:1234/v1' },
        { label: 'LiteLLM', adapterKind: 'openai_chat_completions', baseUrl: 'http://litellm:4000/v1' },
        { label: 'vLLM', adapterKind: 'openai_chat_completions', baseUrl: 'http://vllm:8000/v1' },
        { label: 'Mock (uji coba)', adapterKind: 'mock', baseUrl: null },
        { label: 'Custom', adapterKind: 'openai_chat_completions', baseUrl: '' },
      ],
    };
  });

  // ── Sumber AI ─────────────────────────────────────────────────────────────
  app.get('/ai/sources', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const { scope } = z.object({ scope: z.enum(['me', 'workspace', 'all']).default('me') }).parse(req.query);
    const conds: (SQL | undefined)[] = [eq(aiSources.workspaceId, me.workspaceId)];
    if (scope === 'me') conds.push(eq(aiSources.ownerUserId, me.id));
    else if (scope === 'workspace') conds.push(isNull(aiSources.ownerUserId));
    else if (!can(me, 'ai.admin')) throw new HttpError(403, 'Akses ditolak');
    const rows = await db.select().from(aiSources).where(and(...conds)).orderBy(asc(aiSources.priority), asc(aiSources.createdAt));
    const since = new Date(Date.now() - 86400_000);
    const stats = await db
      .select({
        sourceId: aiRequests.sourceId,
        n: sql<number>`count(*)::int`,
        errors: sql<number>`count(*) filter (where ${aiRequests.status} <> 'ok')::int`,
        p50: sql<number>`percentile_disc(0.5) within group (order by ${aiRequests.latencyMs})`,
        p95: sql<number>`percentile_disc(0.95) within group (order by ${aiRequests.latencyMs})`,
      })
      .from(aiRequests)
      .where(and(eq(aiRequests.workspaceId, me.workspaceId), gte(aiRequests.createdAt, since)))
      .groupBy(aiRequests.sourceId);
    const owners = await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, me.workspaceId));
    return rows.map((r) => ({
      ...publicSource(r),
      ownerName: owners.find((o) => o.id === r.ownerUserId)?.name ?? null,
      stats24h: stats.find((s) => s.sourceId === r.id) ?? { n: 0, errors: 0, p50: null, p95: null },
    }));
  });

  app.post('/ai/sources', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    const body = sourceBody.parse(req.body);
    if (body.scope === 'workspace' && !can(me, 'ai.admin')) throw new HttpError(403, 'Hanya admin yang dapat menambah sumber workspace');
    const policy = await loadPolicy(me.workspaceId);
    if (body.scope === 'me' && !policy.allowedSourceTypes.includes(body.sourceType)) throw new HttpError(403, 'Jenis sumber ini tidak diizinkan kebijakan workspace');
    const baseUrl = validateBaseUrl(body.baseUrl);
    if (body.sourceType === 'custom_endpoint' && !baseUrl) throw new HttpError(400, 'Endpoint kustom wajib memiliki Base URL');
    checkAttestations(baseUrl, body.attestations);
    const [row] = await db
      .insert(aiSources)
      .values({
        workspaceId: me.workspaceId,
        ownerUserId: body.scope === 'me' ? me.id : null,
        sourceType: body.sourceType,
        adapterKind: body.adapterKind,
        connectorKind: body.sourceType === 'custom_endpoint' ? 'custom_endpoint' : 'api_key',
        name: body.name,
        baseUrl,
        apiKeyEnc: body.apiKey ? encrypt(body.apiKey) : null,
        modelId: body.modelId.trim(),
        customHeadersEnc: headersEnc(body.customHeaders),
        timeoutMs: body.timeoutMs,
        priority: body.priority,
        purposes: body.purposes,
        enabled: body.enabled,
        tier: body.tier,
        attestations: body.attestations,
      })
      .returning();
    return publicSource(row!);
  });

  app.patch('/ai/sources/:id', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    const { id } = req.params as { id: string };
    const [existing] = await db.select().from(aiSources).where(and(eq(aiSources.id, id), eq(aiSources.workspaceId, me.workspaceId)));
    if (!existing) throw new HttpError(404, 'Sumber AI tidak ditemukan');
    // Admin boleh menonaktifkan sumber pribadi user, tetapi tidak dapat membaca/mengubah kredensialnya (ADR-0008)
    if (existing.ownerUserId && existing.ownerUserId !== me.id) {
      if (!can(me, 'ai.admin')) throw new HttpError(403, 'Akses ditolak');
      const { disabledByAdmin } = z.object({ disabledByAdmin: z.boolean() }).parse(req.body);
      const [row] = await db.update(aiSources).set({ disabledByAdmin, updatedAt: new Date() }).where(eq(aiSources.id, id)).returning();
      return publicSource(row!);
    }
    await loadOwnSource(me, id);
    const body = sourceBody.omit({ scope: true }).partial().extend({ disabledByAdmin: z.boolean().optional() }).parse(req.body);
    const baseUrl = body.baseUrl !== undefined ? validateBaseUrl(body.baseUrl) : existing.baseUrl;
    checkAttestations(baseUrl, { ...existing.attestations, ...(body.attestations ?? {}) });
    const [row] = await db
      .update(aiSources)
      .set({
        ...(body.name ? { name: body.name } : {}),
        ...(body.sourceType ? { sourceType: body.sourceType, connectorKind: body.sourceType === 'custom_endpoint' ? 'custom_endpoint' : 'api_key' } : {}),
        ...(body.adapterKind ? { adapterKind: body.adapterKind } : {}),
        baseUrl,
        ...(body.apiKey ? { apiKeyEnc: encrypt(body.apiKey) } : {}),
        ...(body.modelId ? { modelId: body.modelId.trim() } : {}),
        ...(body.customHeaders !== undefined ? { customHeadersEnc: headersEnc(body.customHeaders) } : {}),
        ...(body.timeoutMs ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(body.purposes ? { purposes: body.purposes } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.tier ? { tier: body.tier } : {}),
        ...(body.attestations ? { attestations: { ...existing.attestations, ...body.attestations } } : {}),
        ...(can(me, 'ai.admin') && existing.ownerUserId === null && body.disabledByAdmin !== undefined ? { disabledByAdmin: body.disabledByAdmin } : {}),
        health: {},
        updatedAt: new Date(),
      })
      .where(eq(aiSources.id, id))
      .returning();
    await redis.del(`ai:cb:${id}`, `ai:cbfail:${id}`);
    return publicSource(row!);
  });

  app.delete('/ai/sources/:id', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    const row = await loadOwnSource(me, (req.params as { id: string }).id);
    await db.delete(aiSources).where(eq(aiSources.id, row.id));
    return { ok: true };
  });

  /** Uji konfigurasi yang BELUM disimpan (key tidak disimpan). */
  app.post('/ai/sources/test', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    await testRateLimit(me.id);
    const body = sourceBody.parse(req.body);
    const baseUrl = validateBaseUrl(body.baseUrl);
    let headers: Record<string, string> = {};
    try {
      headers = body.customHeaders ? validateCustomHeaders(body.customHeaders) : {};
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    return testSource(me.workspaceId, {
      id: `unsaved-${me.id}`,
      name: body.name,
      workspaceId: me.workspaceId,
      ownerUserId: body.scope === 'me' ? me.id : null,
      sourceType: body.sourceType,
      adapterKind: body.adapterKind,
      baseUrl,
      apiKey: body.apiKey ?? null,
      modelId: body.modelId,
      headers,
      timeoutMs: body.timeoutMs,
      priority: 0,
      purposes: body.purposes,
      enabled: true,
      disabledByAdmin: false,
    });
  });

  app.post('/ai/sources/:id/test', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    await testRateLimit(me.id);
    const row = await loadOwnSource(me, (req.params as { id: string }).id, false);
    const result = await testSource(me.workspaceId, resolveSource(row));
    await db
      .update(aiSources)
      .set({ health: { ok: result.ok, latencyMs: result.latencyMs ?? null, ttfbMs: result.ttfbMs ?? null, errorClass: result.errorClass ?? null, error: result.error ?? null, checkedAt: new Date().toISOString(), needsAttention: !result.ok && ['auth', 'config'].includes(result.errorClass ?? '') } })
      .where(eq(aiSources.id, row.id));
    if (result.ok) await redis.del(`ai:cb:${row.id}`, `ai:cbfail:${row.id}`);
    return result;
  });

  // ── Kebijakan workspace ───────────────────────────────────────────────────
  app.get('/ai/policy', async (req) => {
    const me = requirePerm(req, 'ai.use');
    return loadPolicy(me.workspaceId);
  });

  app.patch('/ai/policy', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const body = z
      .object({
        routingMode: z.enum(['individual', 'workspace', 'hybrid']),
        allowedSourceTypes: z.array(z.enum(['byok', 'custom_endpoint', 'official_subscription'])),
        networkMode: z.enum(['allowlist', 'open', 'public_only']),
        allowedHosts: z.array(hostEntry).max(200),
        deniedHosts: z.array(hostEntry).max(200),
        allowPlainHttp: z.enum(['always', 'private_only', 'never']),
        maxResponseBytes: z.number().int().min(64 * 1024).max(20 * 1024 * 1024),
        defaultTimeoutMs: z.number().int().min(1000).max(120_000),
        purposeDeadlinesMs: z.record(z.string(), z.number().int().min(2000).max(180_000)),
        userDailyBudget: z.object({ tokens: z.number().int().positive().optional(), usd: z.number().positive().optional() }).nullable(),
        workspaceMonthlyBudget: z.object({ tokens: z.number().int().positive().optional(), usd: z.number().positive().optional() }).nullable(),
        logRetentionDays: z.number().int().min(7).max(3650),
        includeInternalNotes: z.boolean(),
      })
      .partial()
      .parse(req.body);
    return savePolicy(me.workspaceId, body);
  });

  // ── Token Efficiency & Cost-Control Engine (ADR-0035) ─────────────────────
  app.get('/ai/efficiency/config', async (req) => {
    const me = requirePerm(req, 'ai.use');
    return { config: await loadEfficiency(me.workspaceId), defaults: DEFAULT_EFFICIENCY };
  });

  app.patch('/ai/efficiency/config', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const num = (min: number, max: number) => z.number().min(min).max(max);
    const body = z
      .object({
        features: z.object(Object.fromEntries(Object.keys(DEFAULT_EFFICIENCY.features).map((k) => [k, z.boolean().optional()]))).partial(),
        debounceMs: num(0, 30_000),
        debounceMaxWaitMs: num(1000, 120_000),
        cacheSimilarity: num(0.5, 1),
        kbTopK: num(1, 10),
        styleExamples: num(0, 5),
        windowMessages: num(1, 20),
        styleSummaryEvery: num(1, 1000),
        styleSummaryMaxTokens: num(20, 200),
        maxWordsPerOption: num(5, 120),
        extractEveryN: num(1, 100),
        cacheMaxEntries: num(20, 5000),
        cacheMinWords: num(1, 10),
        cacheMaxChars: num(50, 1000),
        gateMaxWords: num(1, 12),
        summaryMaxWords: num(20, 150),
        outputMaxTokens: num(100, 4096),
        customerTextMaxChars: num(100, 4000),
      })
      .partial()
      .strict()
      .parse(req.body);
    const current = await loadEfficiency(me.workspaceId);
    const merged = resolveEfficiency({ ...current, ...body, features: { ...current.features, ...(body.features ?? {}) } });
    await savePolicy(me.workspaceId, { efficiency: merged as unknown as Record<string, unknown> });
    return { config: merged };
  });

  /** Penghematan token/biaya, cache hit rate, gate skip, dan tier model — dihitung dari ai_efficiency_events & ai_requests. */
  app.get('/ai/efficiency/stats', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
    const since = new Date(Date.now() - days * 86400_000);
    const events = await db
      .select({ kind: aiEfficiencyEvents.kind, count: sql<number>`count(*)::int`, tokens: sql<number>`coalesce(sum(${aiEfficiencyEvents.tokensAvoided}),0)::bigint`, cost: sql<number>`coalesce(sum(${aiEfficiencyEvents.costAvoidedMicroUsd}),0)::bigint` })
      .from(aiEfficiencyEvents)
      .where(and(eq(aiEfficiencyEvents.workspaceId, me.workspaceId), gte(aiEfficiencyEvents.createdAt, since)))
      .groupBy(aiEfficiencyEvents.kind);
    const byKind = Object.fromEntries(events.map((e) => [e.kind, { count: e.count, tokens: Number(e.tokens), costMicroUsd: Number(e.cost) }]));
    const n = (k: string) => byKind[k]?.count ?? 0;
    const tiers = await db
      .select({ tier: sql<string>`coalesce(${aiRequests.tier}, 'standard')`, requests: sql<number>`count(*)::int`, tokens: sql<number>`coalesce(sum(coalesce(${aiRequests.inputTokens},0) + coalesce(${aiRequests.outputTokens},0)),0)::bigint`, costMicroUsd: sql<number>`coalesce(sum(${aiRequests.costMicroUsd}),0)::bigint`, costTokens: sql<number>`coalesce(sum(coalesce(${aiRequests.inputTokens},0) + coalesce(${aiRequests.outputTokens},0)) filter (where ${aiRequests.costMicroUsd} is not null),0)::bigint` })
      .from(aiRequests)
      .where(and(eq(aiRequests.workspaceId, me.workspaceId), eq(aiRequests.status, 'ok'), gte(aiRequests.createdAt, since)))
      .groupBy(sql`coalesce(${aiRequests.tier}, 'standard')`);
    const [pc] = await db
      .select({ input: sql<number>`coalesce(sum(${aiRequests.inputTokens}),0)::bigint`, cached: sql<number>`coalesce(sum(${aiRequests.cachedInputTokens}),0)::bigint`, calls: sql<number>`count(*) filter (where ${aiRequests.purpose} = 'copilot')::int` })
      .from(aiRequests)
      .where(and(eq(aiRequests.workspaceId, me.workspaceId), eq(aiRequests.status, 'ok'), gte(aiRequests.createdAt, since)));
    const per = (t: { tokens: number; costMicroUsd: number; costTokens: number }) => (Number(t.costTokens) > 0 ? Number(t.costMicroUsd) / Number(t.costTokens) : 0);
    const std = tiers.find((t) => t.tier === 'standard');
    const util = tiers.find((t) => t.tier === 'utility');
    // Estimasi: token tier utility × selisih harga per token terhadap tier standar (bila keduanya punya data biaya)
    const tierSavedMicro = std && util && per(std) > per(util) && per(util) > 0 ? Math.round(Number(util.tokens) * (per(std) - per(util))) : null;
    const avoidedKinds = ['gate_skip', 'cache_hit', 'debounce_merge', 'context_trim'];
    const hits = n('cache_hit');
    const misses = n('cache_miss');
    const callsAvoided = n('gate_skip') + hits + n('debounce_merge');
    return {
      days,
      totals: {
        tokensAvoided: avoidedKinds.reduce((a, k) => a + (byKind[k]?.tokens ?? 0), 0),
        costAvoidedMicroUsd: avoidedKinds.reduce((a, k) => a + (byKind[k]?.costMicroUsd ?? 0), 0) + (tierSavedMicro ?? 0),
        callsAvoided,
        copilotCalls: pc?.calls ?? 0,
      },
      cache: { hits, misses, hitRate: hits + misses ? hits / (hits + misses) : null },
      gate: { skipped: n('gate_skip') },
      debounce: { merged: n('debounce_merge') },
      batch: { extractionSkipped: n('batch_skip') },
      format: { repaired: n('format_repaired'), fallback: n('format_fallback') },
      contextTrim: byKind.context_trim ?? { count: 0, tokens: 0, costMicroUsd: 0 },
      promptCache: { inputTokens: Number(pc?.input ?? 0), cachedTokens: Number(pc?.cached ?? 0), rate: Number(pc?.input ?? 0) ? Number(pc?.cached ?? 0) / Number(pc?.input ?? 0) : null },
      tiers: tiers.map((t) => ({ tier: t.tier, requests: t.requests, tokens: Number(t.tokens), costMicroUsd: Number(t.costMicroUsd) })),
      tierSavedMicroUsd: tierSavedMicro,
      byKind,
    };
  });

  /** Balasan cepat statis (Zero-Token Gate) — daftar & ubah teks per jenis. */
  app.get('/ai/quick-replies', async (req) => {
    const me = requirePerm(req, 'ai.use');
    await ensureQuickReplies(me.workspaceId);
    return db.select().from(aiQuickReplies).where(eq(aiQuickReplies.workspaceId, me.workspaceId)).orderBy(asc(aiQuickReplies.kind), asc(aiQuickReplies.variant));
  });
  app.patch('/ai/quick-replies/:id', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const { id } = req.params as { id: string };
    const body = z.object({ text: z.string().min(2).max(300).optional(), active: z.boolean().optional() }).refine((b) => b.text !== undefined || b.active !== undefined).parse(req.body);
    const [row] = await db.update(aiQuickReplies).set(body).where(and(eq(aiQuickReplies.id, id), eq(aiQuickReplies.workspaceId, me.workspaceId))).returning();
    if (!row) throw new HttpError(404, 'Balasan cepat tidak ditemukan');
    return row;
  });

  // ── Pemakaian, biaya & audit ──────────────────────────────────────────────
  app.get('/ai/usage', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }).parse(req.query);
    const since = new Date(Date.now() - days * 86400_000);
    const conds = [eq(aiRequests.workspaceId, me.workspaceId), gte(aiRequests.createdAt, since)];
    if (!can(me, 'ai.admin')) conds.push(eq(aiRequests.actorUserId, me.id));
    const agg = (by: SQL, label: string) =>
      db
        .select({
          key: by,
          label: sql<string>`${sql.raw(label)}`,
          requests: sql<number>`count(*)::int`,
          ok: sql<number>`count(*) filter (where ${aiRequests.status} = 'ok')::int`,
          errors: sql<number>`count(*) filter (where ${aiRequests.status} in ('error','blocked'))::int`,
          inputTokens: sql<number>`coalesce(sum(${aiRequests.inputTokens}),0)::int`,
          outputTokens: sql<number>`coalesce(sum(${aiRequests.outputTokens}),0)::int`,
          costMicroUsd: sql<number>`coalesce(sum(${aiRequests.costMicroUsd}),0)::bigint`,
          p50: sql<number>`percentile_disc(0.5) within group (order by ${aiRequests.latencyMs})`,
          p95: sql<number>`percentile_disc(0.95) within group (order by ${aiRequests.latencyMs})`,
        })
        .from(aiRequests)
        .leftJoin(users, eq(users.id, aiRequests.actorUserId))
        .leftJoin(aiSources, eq(aiSources.id, aiRequests.sourceId))
        .where(and(...conds))
        .groupBy(by, sql.raw(label));
    const [byUser, bySource, byPurpose, byErrorClass] = await Promise.all([
      agg(sql`${aiRequests.actorUserId}`, `coalesce(max(users.name), 'Sistem')`.replace('max(users.name)', '"users"."name"')),
      agg(sql`${aiRequests.sourceId}`, `coalesce("ai_sources"."name", '(tanpa sumber)')`),
      agg(sql`${aiRequests.purpose}`, `"ai_requests"."purpose"`),
      agg(sql`${aiRequests.errorClass}`, `coalesce("ai_requests"."error_class", 'ok')`),
    ]);
    return { days, byUser, bySource, byPurpose, byErrorClass };
  });

  app.get('/ai/requests', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const q = z.object({ status: z.string().optional(), sourceId: z.string().optional(), userId: z.string().optional(), purpose: z.string().optional() }).parse(req.query);
    const conds: (SQL | undefined)[] = [eq(aiRequests.workspaceId, me.workspaceId)];
    if (q.status) conds.push(eq(aiRequests.status, q.status));
    if (q.sourceId) conds.push(eq(aiRequests.sourceId, q.sourceId));
    if (q.userId) conds.push(eq(aiRequests.actorUserId, q.userId));
    if (q.purpose) conds.push(eq(aiRequests.purpose, q.purpose));
    return db
      .select({ r: aiRequests, sourceName: aiSources.name, userName: users.name })
      .from(aiRequests)
      .leftJoin(aiSources, eq(aiSources.id, aiRequests.sourceId))
      .leftJoin(users, eq(users.id, aiRequests.actorUserId))
      .where(and(...conds))
      .orderBy(desc(aiRequests.createdAt))
      .limit(200)
      .then((rows) => rows.map((x) => ({ ...x.r, sourceName: x.sourceName, userName: x.userName })));
  });

  app.get('/ai/price-book', async (req) => {
    const me = requirePerm(req, 'ai.use');
    return db.select().from(aiPriceBook).where(eq(aiPriceBook.workspaceId, me.workspaceId));
  });

  app.put('/ai/price-book', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const rows = z
      .array(z.object({ sourceId: z.string().nullable().optional(), modelId: z.string().min(1), inputPerMtokUsd: z.number().min(0), outputPerMtokUsd: z.number().min(0), cachedInputPerMtokUsd: z.number().min(0).default(0) }))
      .max(200)
      .parse(req.body);
    await db.transaction(async (tx) => {
      await tx.delete(aiPriceBook).where(eq(aiPriceBook.workspaceId, me.workspaceId));
      if (rows.length) {
        await tx.insert(aiPriceBook).values(
          rows.map((r) => ({
            workspaceId: me.workspaceId,
            sourceId: r.sourceId ?? null,
            modelId: r.modelId,
            inputPerMtok: Math.round(r.inputPerMtokUsd * 1_000_000),
            outputPerMtok: Math.round(r.outputPerMtokUsd * 1_000_000),
            cachedInputPerMtok: Math.round(r.cachedInputPerMtokUsd * 1_000_000),
          })),
        );
      }
    });
    return { ok: true };
  });

  // ── Profil asisten (draft → terbit, berversi) ─────────────────────────────
  const profileBody = z.object({
    name: z.string().min(1).max(60),
    persona: z.string().max(2000),
    tone: z.string().max(60),
    language: z.string().max(20),
    replyLength: z.enum(['short', 'medium', 'long']),
    instructions: z.string().max(8000),
    forbiddenTopics: z.string().max(2000),
    handoverRules: z.string().max(2000),
  });

  app.get('/ai/assistant-profile', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const rows = await db.select().from(aiAssistantProfiles).where(eq(aiAssistantProfiles.workspaceId, me.workspaceId)).orderBy(desc(aiAssistantProfiles.version));
    return { published: rows.find((r) => r.status === 'published') ?? null, draft: rows.find((r) => r.status === 'draft') ?? null, versions: rows.filter((r) => r.status !== 'draft').map((r) => ({ id: r.id, version: r.version, status: r.status, publishedAt: r.publishedAt })) };
  });

  app.put('/ai/assistant-profile/draft', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const body = profileBody.parse(req.body);
    const [draft] = await db.select().from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, me.workspaceId), eq(aiAssistantProfiles.status, 'draft')));
    if (draft) {
      const [row] = await db.update(aiAssistantProfiles).set(body).where(eq(aiAssistantProfiles.id, draft.id)).returning();
      return row;
    }
    const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${aiAssistantProfiles.version}),0)::int` }).from(aiAssistantProfiles).where(eq(aiAssistantProfiles.workspaceId, me.workspaceId));
    const [row] = await db.insert(aiAssistantProfiles).values({ ...body, workspaceId: me.workspaceId, version: max + 1, status: 'draft' }).returning();
    return row;
  });

  app.post('/ai/assistant-profile/publish', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const [draft] = await db.select().from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, me.workspaceId), eq(aiAssistantProfiles.status, 'draft')));
    if (!draft) throw new HttpError(400, 'Tidak ada draft untuk diterbitkan');
    await db.transaction(async (tx) => {
      await tx.update(aiAssistantProfiles).set({ status: 'archived' }).where(and(eq(aiAssistantProfiles.workspaceId, me.workspaceId), eq(aiAssistantProfiles.status, 'published')));
      await tx.update(aiAssistantProfiles).set({ status: 'published', publishedBy: me.id, publishedAt: new Date() }).where(eq(aiAssistantProfiles.id, draft.id));
    });
    return { ok: true, version: draft.version };
  });

  app.post('/ai/assistant-profile/rollback', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const { version } = z.object({ version: z.number().int() }).parse(req.body);
    const [target] = await db.select().from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, me.workspaceId), eq(aiAssistantProfiles.version, version)));
    if (!target || target.status === 'draft') throw new HttpError(404, 'Versi tidak ditemukan');
    await db.transaction(async (tx) => {
      await tx.update(aiAssistantProfiles).set({ status: 'archived' }).where(and(eq(aiAssistantProfiles.workspaceId, me.workspaceId), eq(aiAssistantProfiles.status, 'published')));
      await tx.update(aiAssistantProfiles).set({ status: 'published', publishedBy: me.id, publishedAt: new Date() }).where(eq(aiAssistantProfiles.id, target.id));
    });
    return { ok: true };
  });

  // ── Knowledge base dengan alur tinjau ─────────────────────────────────────
  app.get('/ai/kb/documents', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const { status } = z.object({ status: z.string().optional() }).parse(req.query);
    const rows = await db
      .select({ d: kbDocuments, author: users.name })
      .from(kbDocuments)
      .leftJoin(users, eq(users.id, kbDocuments.authorId))
      .where(and(eq(kbDocuments.workspaceId, me.workspaceId), status ? eq(kbDocuments.status, status) : undefined))
      .orderBy(desc(kbDocuments.updatedAt));
    return rows.map((r) => ({ ...r.d, authorName: r.author }));
  });

  const docBody = z.object({ kind: z.enum(['faq', 'policy', 'guide', 'product_info', 'file', 'url']).default('faq'), title: z.string().min(1).max(200), body: z.string().min(1).max(200_000), sourceRef: z.string().max(500).optional() });

  async function loadDoc(me: AuthUser, id: string) {
    const [d] = await db.select().from(kbDocuments).where(and(eq(kbDocuments.id, id), eq(kbDocuments.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(404, 'Dokumen tidak ditemukan');
    return d;
  }

  app.post('/ai/kb/documents', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const body = docBody.parse(req.body);
    const [row] = await db.insert(kbDocuments).values({ ...body, workspaceId: me.workspaceId, authorId: me.id, status: 'draft' }).returning();
    await indexDocument(row!.id);
    return row;
  });

  app.patch('/ai/kb/documents/:id', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const d = await loadDoc(me, (req.params as { id: string }).id);
    const body = docBody.partial().parse(req.body);
    // Mengubah dokumen terbit membuat draft baru; versi terbit tetap dipakai AI sampai draft disetujui.
    const [row] = await db
      .update(kbDocuments)
      .set({ ...body, status: d.status === 'archived' ? 'archived' : 'draft', authorId: me.id, updatedAt: new Date() })
      .where(eq(kbDocuments.id, d.id))
      .returning();
    await indexDocument(d.id);
    return row;
  });

  app.post('/ai/kb/documents/:id/submit', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const d = await loadDoc(me, (req.params as { id: string }).id);
    if (d.status !== 'draft') throw new HttpError(400, 'Hanya draft yang dapat diajukan');
    await db.update(kbDocuments).set({ status: 'in_review', updatedAt: new Date() }).where(eq(kbDocuments.id, d.id));
    return { ok: true };
  });

  app.post('/ai/kb/documents/:id/review', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const d = await loadDoc(me, (req.params as { id: string }).id);
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().max(1000).optional() }).parse(req.body);
    if (d.status !== 'in_review' && d.status !== 'draft') throw new HttpError(400, 'Dokumen tidak sedang ditinjau');
    if (approve) {
      await db
        .update(kbDocuments)
        .set({ status: 'published', publishedBody: d.body, publishedAt: new Date(), version: d.publishedAt ? d.version + 1 : d.version, reviewerId: me.id, reviewedAt: new Date(), reviewNote: note ?? null, updatedAt: new Date() })
        .where(eq(kbDocuments.id, d.id));
    } else {
      await db.update(kbDocuments).set({ status: 'draft', reviewerId: me.id, reviewedAt: new Date(), reviewNote: note ?? 'Ditolak', updatedAt: new Date() }).where(eq(kbDocuments.id, d.id));
    }
    await indexDocument(d.id);
    return { ok: true };
  });

  app.post('/ai/kb/documents/:id/archive', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const d = await loadDoc(me, (req.params as { id: string }).id);
    await db.update(kbDocuments).set({ status: 'archived', updatedAt: new Date() }).where(eq(kbDocuments.id, d.id));
    await indexDocument(d.id);
    return { ok: true };
  });

  app.delete('/ai/kb/documents/:id', async (req) => {
    const me = requirePerm(req, 'ai.knowledge_delete');
    const d = await loadDoc(me, (req.params as { id: string }).id);
    await db.delete(kbDocuments).where(eq(kbDocuments.id, d.id));
    return { ok: true };
  });

  /** Impor halaman web sebagai DRAFT (wajib ditinjau) — lewat Egress Security Layer. */
  /** Impor berkas (PDF/DOCX/TXT/MD/CSV) → dokumen pengetahuan draft (Fase 30, ADR-0038) */
  app.post('/ai/kb/import-file', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const file = await req.file({ limits: { fileSize: MAX_DOC_BYTES } });
    if (!file) throw new HttpError(400, 'Berkas tidak ada');
    const data = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, `Berkas terlalu besar (maks ${MAX_DOC_BYTES / 1024 / 1024} MB)`);
    const out = await extractText(file.filename, data).catch((e) => { throw e instanceof DocError ? new HttpError(e.status, e.message) : e; });
    if (out.text.length < 20) throw new HttpError(400, 'Dokumen tidak berisi teks yang dapat dibaca (mungkin hasil pindai/gambar)');
    const title = file.filename.replace(/\.[a-z0-9]+$/i, '').slice(0, 200) || 'Dokumen';
    const [row] = await db.insert(kbDocuments).values({ workspaceId: me.workspaceId, kind: 'file', title, body: out.text, sourceRef: `file:${file.filename}`.slice(0, 300), authorId: me.id, status: 'draft' }).returning();
    await indexDocument(row!.id);
    return { ...row, chars: out.text.length, pages: out.pages ?? null, truncated: out.text.length >= MAX_DOC_CHARS };
  });

  app.post('/ai/kb/import-url', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const { url } = z.object({ url: z.url() }).parse(req.body);
    const policy = egressPolicyOf(await loadPolicy(me.workspaceId));
    let html: string;
    try {
      const res = await egressRequest(url, { policy, timeoutMs: 20_000, headers: { accept: 'text/html,text/plain' } });
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
      html = res.body.toString('utf8');
    } catch (err) {
      throw new HttpError(400, `Gagal mengambil URL: ${(err as Error).message}`);
    }
    const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? url).trim().slice(0, 200);
    const text = html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n\n')
      .trim()
      .slice(0, 100_000);
    if (!text) throw new HttpError(400, 'Halaman tidak berisi teks');
    const [row] = await db.insert(kbDocuments).values({ workspaceId: me.workspaceId, kind: 'url', title, body: text, sourceRef: url, authorId: me.id, status: 'draft' }).returning();
    await indexDocument(row!.id);
    return row;
  });

  // ── Co-Pilot ──────────────────────────────────────────────────────────────
  app.get('/conversations/:id/ai/suggestions', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    return (await latestSuggestions(conv.id)) ?? null;
  });

  app.post('/conversations/:id/ai/suggestions', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const { regenerate } = z.object({ regenerate: z.boolean().default(false) }).parse(req.body ?? {});
    try {
      return await generateSuggestions({ conversationId: conv.id, requestedBy: me.id, regenerate });
    } catch (err) {
      if (err instanceof AiUnavailableError) return { unavailable: true, message: err.message, attempts: err.attempts, ...(err.code === 'no_source' ? { hint: hint('ai.no_source') } : {}) };
      throw new HttpError(400, (err as Error).message);
    }
  });

  app.post('/ai/suggestions/:id/feedback', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const body = z.object({ action: z.enum(['picked', 'edited', 'ignored', 'typed_own']), finalText: z.string().max(8000).optional() }).parse(req.body);
    try {
      return await recordFeedback({ workspaceId: me.workspaceId, userId: me.id, suggestionId: (req.params as { id: string }).id, ...body });
    } catch (err) {
      throw new HttpError(404, (err as Error).message);
    }
  });

  // ── Simulasi percakapan (tidak mengirim apa pun ke channel) ──────────────
  app.post('/ai/simulations/messages', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const body = z
      .object({ simulationId: z.string().optional(), text: z.string().min(1).max(4000), profileMode: z.enum(['published', 'draft']).default('published'), kbScope: z.enum(['published', 'published_and_draft']).default('published') })
      .parse(req.body);
    if ((body.profileMode === 'draft' || body.kbScope !== 'published') && !can(me, 'ai.knowledge')) throw new HttpError(403, 'Hanya admin/supervisor yang dapat menguji draft');
    try {
      return await simulate({ workspaceId: me.workspaceId, userId: me.id, ...body });
    } catch (err) {
      if (err instanceof AiUnavailableError) return { unavailable: true, message: err.message, attempts: err.attempts, ...(err.code === 'no_source' ? { hint: hint('ai.no_source') } : {}) };
      throw err;
    }
  });

  app.get('/ai/simulations', async (req) => {
    const me = requirePerm(req, 'ai.use');
    return db.select().from(aiSimulations).where(eq(aiSimulations.userId, me.id)).orderBy(desc(aiSimulations.createdAt)).limit(10);
  });
}
