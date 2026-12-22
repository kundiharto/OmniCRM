import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { aiPriceBook, aiRequests, aiSources } from '@omni/db';
import { decrypt, type EgressAuditEntry } from '@omni/server';
import { anthropicAdapter } from './adapters/anthropic.ts';
import { mockAdapter } from './adapters/mock.ts';
import { openAiChatAdapter } from './adapters/openai-chat.ts';
import { buildChain, type CandidateSource } from './chain.ts';
import { ai } from './context.ts';
import { egressPolicyOf, loadPolicy } from './policy.ts';
import { loadEfficiency } from './efficiency/config.ts';
import { AiError, AiUnavailableError, type Actor, type ChatRequest, type ChatResult, type LlmAdapter, type Purpose } from './types.ts';

// ── Registry adapter (ADR-0007) ──────────────────────────────────────────────
const adapters: Record<string, LlmAdapter> = {
  [openAiChatAdapter.kind]: openAiChatAdapter,
  [anthropicAdapter.kind]: anthropicAdapter,
  [mockAdapter.kind]: mockAdapter,
};
export const getLlmAdapter = (kind: string) => adapters[kind];
export const llmAdapterList = () => Object.values(adapters).map((a) => ({ kind: a.kind, label: a.label, defaultBaseUrl: a.defaultBaseUrl ?? null, capabilities: a.capabilities }));

type SourceRow = typeof aiSources.$inferSelect;

export function resolveSource(row: SourceRow): CandidateSource {
  let headers: Record<string, string> = {};
  if (row.customHeadersEnc) headers = JSON.parse(decrypt(row.customHeadersEnc));
  return {
    id: row.id,
    name: row.name,
    workspaceId: row.workspaceId,
    ownerUserId: row.ownerUserId,
    sourceType: row.sourceType,
    adapterKind: row.adapterKind,
    baseUrl: row.baseUrl,
    apiKey: row.apiKeyEnc ? decrypt(row.apiKeyEnc) : null,
    modelId: row.modelId,
    headers,
    timeoutMs: row.timeoutMs,
    priority: row.priority,
    purposes: row.purposes,
    tier: row.tier,
    enabled: row.enabled,
    disabledByAdmin: row.disabledByAdmin,
  };
}

// ── Circuit breaker & budget (ADR-0009 §5, ADR-0011) ─────────────────────────
const cbKey = (id: string) => `ai:cb:${id}`;
const cbFailKey = (id: string) => `ai:cbfail:${id}`;

async function circuitOpen(id: string) {
  return (await ai().redis.exists(cbKey(id))) === 1;
}

async function recordFailure(src: CandidateSource, err: AiError) {
  const { redis, db, notify } = ai();
  if (err.cls === 'rate_limited' || err.cls === 'quota_exhausted') {
    const ms = Math.min(err.retryAfterMs ?? 60_000, 300_000);
    await redis.set(cbKey(src.id), err.cls, 'PX', ms);
    return;
  }
  if (err.cls === 'transient') {
    const n = await redis.incr(cbFailKey(src.id));
    await redis.pexpire(cbFailKey(src.id), 120_000);
    if (n >= 3) await redis.set(cbKey(src.id), 'transient', 'PX', 60_000);
    return;
  }
  if (err.cls === 'auth' || err.cls === 'config') {
    await db
      .update(aiSources)
      .set({ health: sql`${aiSources.health} || ${JSON.stringify({ needsAttention: true, errorClass: err.cls, error: err.message, checkedAt: new Date().toISOString() })}::jsonb` })
      .where(eq(aiSources.id, src.id));
    // Beri tahu pemilik sekali per jam
    if (src.ownerUserId && notify && (await redis.set(`ai:notified:${src.id}`, '1', 'EX', 3600, 'NX'))) {
      await notify({ userId: src.ownerUserId, type: 'ai_source', title: `Sumber AI "${src.name}" perlu diperbaiki`, body: err.message, link: '/ai/my-sources' });
    }
  }
}

async function recordSuccess(src: CandidateSource) {
  await ai().redis.del(cbFailKey(src.id));
}

async function budgetExceeded(workspaceId: string, ownerUserId: string | null, budget: { tokens?: number; usd?: number } | null) {
  if (!budget || (!budget.tokens && !budget.usd) || !ownerUserId) return false;
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  const [row] = await ai()
    .db.select({
      tokens: sql<number>`coalesce(sum(coalesce(${aiRequests.inputTokens},0) + coalesce(${aiRequests.outputTokens},0)),0)::int`,
      micro: sql<number>`coalesce(sum(${aiRequests.costMicroUsd}),0)::bigint`,
    })
    .from(aiRequests)
    .innerJoin(aiSources, eq(aiSources.id, aiRequests.sourceId))
    .where(and(eq(aiRequests.workspaceId, workspaceId), eq(aiSources.ownerUserId, ownerUserId), gte(aiRequests.createdAt, since)));
  if (budget.tokens && Number(row?.tokens ?? 0) >= budget.tokens) return true;
  if (budget.usd && Number(row?.micro ?? 0) >= budget.usd * 1_000_000) return true;
  return false;
}

async function priceFor(workspaceId: string, sourceId: string, model: string) {
  const rows = await ai()
    .db.select()
    .from(aiPriceBook)
    .where(and(eq(aiPriceBook.workspaceId, workspaceId), eq(aiPriceBook.modelId, model), or(eq(aiPriceBook.sourceId, sourceId), isNull(aiPriceBook.sourceId))));
  return rows.find((r) => r.sourceId === sourceId) ?? rows[0];
}

// ── Eksekusi ─────────────────────────────────────────────────────────────────
export interface RunInput {
  workspaceId: string;
  purpose: Purpose;
  actor: Actor;
  request: ChatRequest;
  conversationId?: string;
  triggerMessageId?: string;
  /** Kunci tambahan (mis. nonce "regenerate") — default request tanpa pemicu memakai hash konten */
  idempotencySalt?: string;
  /** Pilih sumber ber-tier ini lebih dulu (fallback ke tier lain). Default: 'utility' untuk tugas latar bila model tiering aktif. */
  tier?: 'utility' | 'standard';
}

/** Tugas latar yang cukup dikerjakan model ringan (ADR-0035) */
const BACKGROUND_PURPOSES: Purpose[] = ['extract', 'classify'];

/** Urutkan stabil: sumber ber-tier pilihan lebih dulu; urutan prioritas di dalam tier tetap. Fungsi murni. */
export function preferTier<T extends { tier?: string }>(chain: T[], tier?: string): T[] {
  if (!tier) return chain;
  return [...chain.filter((s) => (s.tier ?? 'standard') === tier), ...chain.filter((s) => (s.tier ?? 'standard') !== tier)];
}

export interface RunOutput {
  result: ChatResult;
  source: { id: string; name: string; ownerScope: 'user' | 'workspace' };
  fallbackUsed: boolean;
  attempts: number;
  deduplicated: boolean;
  requestKey: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function run(input: RunInput): Promise<RunOutput> {
  const { db, redis, log } = ai();
  const policy = await loadPolicy(input.workspaceId);
  const egress = egressPolicyOf(policy);
  const deadlineMs = policy.purposeDeadlinesMs[input.purpose] ?? 30_000;
  const deadline = Date.now() + deadlineMs;
  const actorKey = input.actor.type === 'user' ? `user:${input.actor.userId}` : 'system';
  const requestKey = createHash('sha256')
    .update(
      [
        input.purpose,
        input.conversationId ?? '',
        input.triggerMessageId ?? createHash('sha256').update(JSON.stringify(input.request)).digest('hex'),
        actorKey,
        input.idempotencySalt ?? '',
      ].join('|'),
    )
    .digest('hex');

  // ── Idempotensi: request ganda menunggu/memakai hasil yang sama (ADR-0009 §5) ──
  const lockKey = `ai:req:${requestKey}`;
  const resKey = `ai:res:${requestKey}`;
  const cached = await redis.get(resKey);
  if (cached) return { ...(JSON.parse(cached) as RunOutput), deduplicated: true };
  if (!(await redis.set(lockKey, '1', 'PX', deadlineMs + 2000, 'NX'))) {
    while (Date.now() < deadline + 2000) {
      await sleep(250);
      const r = await redis.get(resKey);
      if (r) return { ...(JSON.parse(r) as RunOutput), deduplicated: true };
      if (!(await redis.exists(lockKey))) break;
    }
    await db.insert(aiRequests).values({ workspaceId: input.workspaceId, requestKey, purpose: input.purpose, actorUserId: input.actor.type === 'user' ? input.actor.userId : null, conversationId: input.conversationId, status: 'deduplicated' });
    throw new AiUnavailableError('Permintaan yang sama sedang diproses', []);
  }

  try {
    const rows = await db.select().from(aiSources).where(eq(aiSources.workspaceId, input.workspaceId));
    const candidates = rows.map(resolveSource);
    const states = new Map<string, { circuitOpen: boolean; budgetExceeded: boolean; complianceOk: boolean }>();
    for (const c of candidates) {
      states.set(c.id, {
        circuitOpen: await circuitOpen(c.id),
        budgetExceeded: await budgetExceeded(input.workspaceId, c.ownerUserId, policy.userDailyBudget),
        complianceOk: false, // belum ada connector langganan resmi yang lolos gerbang ADR-0014
      });
    }
    const eff = await loadEfficiency(input.workspaceId);
    const wantTier = input.tier ?? (eff.features.modelTiering && BACKGROUND_PURPOSES.includes(input.purpose) ? 'utility' : undefined);
    const chain = preferTier(buildChain(candidates, policy, input.purpose, input.actor, (s) => states.get(s.id)!), wantTier).slice(0, 3);
    if (input.request.cachePrefix === undefined && !eff.features.promptCaching) input.request = { ...input.request, cachePrefix: false };
    if (!chain.length) {
      await db.insert(aiRequests).values({ workspaceId: input.workspaceId, requestKey, purpose: input.purpose, actorUserId: input.actor.type === 'user' ? input.actor.userId : null, conversationId: input.conversationId, status: 'unavailable', errorClass: 'no_source', errorMessage: 'Tidak ada sumber AI yang layak untuk permintaan ini' });
      throw new AiUnavailableError('Tidak ada sumber AI yang tersedia. Atur sumber AI di menu AI.', [], 'no_source');
    }

    const failures: { source: string; cls: string; message: string }[] = [];
    let attemptNo = 0;
    for (const [i, src] of chain.entries()) {
      const adapter = adapters[src.adapterKind];
      if (!adapter) {
        failures.push({ source: src.name, cls: 'config', message: `Adapter ${src.adapterKind} tidak dikenal` });
        continue;
      }
      for (let retry = 0; retry <= 1; retry++) {
        const remaining = deadline - Date.now();
        if (remaining < 500) break;
        attemptNo++;
        const timeoutMs = Math.min(src.timeoutMs, remaining);
        let audit: EgressAuditEntry | undefined;
        const started = Date.now();
        try {
          const result = await adapter.chat(input.request, src, { egress, timeoutMs, audit: (a) => (audit = a) });
          let cost = result.costMicroUsd;
          let costSource = cost != null ? 'provider' : 'unknown';
          if (cost == null) {
            const price = await priceFor(input.workspaceId, src.id, result.modelServed);
            if (price) {
              const cached = result.cachedInputTokens ?? 0;
              cost = Math.round(
                (((result.inputTokens ?? 0) - cached) * price.inputPerMtok + cached * price.cachedInputPerMtok + (result.outputTokens ?? 0) * price.outputPerMtok) / 1_000_000,
              );
              costSource = 'price_book';
            }
          }
          if (src.sourceType === 'official_subscription') costSource = 'plan';
          await db.insert(aiRequests).values({
            workspaceId: input.workspaceId,
            requestKey,
            attemptNo,
            purpose: input.purpose,
            actorUserId: input.actor.type === 'user' ? input.actor.userId : null,
            conversationId: input.conversationId,
            sourceId: src.id,
            sourceType: src.sourceType,
            ownerScope: src.ownerUserId ? 'user' : 'workspace',
            adapterKind: src.adapterKind,
            host: result.host ?? audit?.host,
            resolvedIp: result.ip ?? audit?.ips[0],
            egressPolicy: egress.mode,
            modelRequested: src.modelId,
            modelServed: result.modelServed,
            status: 'ok',
            latencyMs: result.latencyMs,
            ttfbMs: result.ttfbMs,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            cachedInputTokens: result.cachedInputTokens,
            costMicroUsd: cost,
            costSource,
            fallbackFromAttempt: attemptNo > 1 ? attemptNo - 1 : null,
            tier: src.tier ?? 'standard',
          });
          await recordSuccess(src);
          const out: RunOutput = {
            result,
            source: { id: src.id, name: src.name, ownerScope: src.ownerUserId ? 'user' : 'workspace' },
            fallbackUsed: i > 0,
            attempts: attemptNo,
            deduplicated: false,
            requestKey,
          };
          await redis.set(resKey, JSON.stringify(out), 'PX', 60_000);
          return out;
        } catch (raw) {
          const err = raw instanceof AiError ? raw : new AiError('transient', (raw as Error).message);
          await db.insert(aiRequests).values({
            workspaceId: input.workspaceId,
            requestKey,
            attemptNo,
            purpose: input.purpose,
            actorUserId: input.actor.type === 'user' ? input.actor.userId : null,
            conversationId: input.conversationId,
            sourceId: src.id,
            sourceType: src.sourceType,
            ownerScope: src.ownerUserId ? 'user' : 'workspace',
            adapterKind: src.adapterKind,
            host: audit?.host,
            resolvedIp: audit?.ips[0],
            egressPolicy: egress.mode,
            modelRequested: src.modelId,
            status: err.cls === 'blocked' ? 'blocked' : 'error',
            errorClass: err.cls,
            errorMessage: err.message.slice(0, 300),
            httpStatus: err.httpStatus,
            latencyMs: Date.now() - started,
            fallbackFromAttempt: attemptNo > 1 ? attemptNo - 1 : null,
          });
          log.warn({ source: src.name, cls: err.cls, msg: err.message }, 'percobaan AI gagal');
          // Retry 1× hanya untuk transient sebelum byte pertama, dan tidak untuk autopilot setelah output parsial
          const canRetry = err.cls === 'transient' && !err.afterFirstByte && retry === 0;
          if (canRetry) continue;
          await recordFailure(src, err);
          failures.push({ source: src.name, cls: err.cls, message: err.message });
          break;
        }
      }
    }
    throw new AiUnavailableError('Semua sumber AI gagal', failures);
  } finally {
    await redis.del(lockKey);
  }
}

/** Uji satu konfigurasi sumber secara langsung (Test Connection) — tanpa rantai & tanpa idempotensi. */
export async function testSource(workspaceId: string, src: CandidateSource) {
  const policy = await loadPolicy(workspaceId);
  const egress = egressPolicyOf(policy);
  const adapter = adapters[src.adapterKind];
  if (!adapter) return { ok: false, stages: [], error: 'Adapter tidak dikenal' };
  const stages: { name: string; ok: boolean; ms: number; detail?: string }[] = [];
  let audit: EgressAuditEntry | undefined;
  const ctx = { egress, timeoutMs: Math.min(src.timeoutMs, 30_000), audit: (a: EgressAuditEntry) => (audit = a) };
  let modelFound: boolean | null = null;
  if (adapter.listModels && src.adapterKind !== 'anthropic_messages') {
    const t = Date.now();
    try {
      const models = await adapter.listModels(src, ctx);
      modelFound = models.length ? models.includes(src.modelId) : null;
      stages.push({ name: 'daftar_model', ok: true, ms: Date.now() - t, detail: `${models.length} model${modelFound === false ? ' — Model ID tidak ada di daftar' : ''}` });
    } catch (e) {
      const err = e as AiError;
      stages.push({ name: 'daftar_model', ok: false, ms: Date.now() - t, detail: `${err.cls ?? 'error'}: ${err.message}` });
      if (err.cls === 'blocked') {
        await logTest(workspaceId, src, 'blocked', err, audit);
        return { ok: false, stages, error: err.message, errorClass: err.cls };
      }
    }
  }
  const t = Date.now();
  try {
    const r = await adapter.chat({ system: 'Balas hanya dengan kata: OK', messages: [{ role: 'user', content: 'ping' }], maxTokens: 16 }, src, ctx);
    stages.push({ name: 'chat', ok: true, ms: Date.now() - t, detail: `model ${r.modelServed}` });
    await logTest(workspaceId, src, 'ok', undefined, audit, r);
    return { ok: true, stages, latencyMs: r.latencyMs, ttfbMs: r.ttfbMs ?? null, modelFound, modelServed: r.modelServed, resolvedIp: audit?.ips[0] ?? null };
  } catch (e) {
    const err = e instanceof AiError ? e : new AiError('transient', (e as Error).message);
    stages.push({ name: 'chat', ok: false, ms: Date.now() - t, detail: `${err.cls}: ${err.message}` });
    await logTest(workspaceId, src, err.cls === 'blocked' ? 'blocked' : 'error', err, audit);
    return { ok: false, stages, error: err.message, errorClass: err.cls, modelFound };
  }
}

async function logTest(workspaceId: string, src: CandidateSource, status: string, err?: AiError, audit?: EgressAuditEntry, r?: ChatResult) {
  await ai()
    .db.insert(aiRequests)
    .values({
      workspaceId,
      requestKey: randomUUID(),
      purpose: 'health_check',
      actorUserId: src.ownerUserId,
      sourceId: src.id.startsWith('unsaved') ? null : src.id,
      sourceType: src.sourceType,
      ownerScope: src.ownerUserId ? 'user' : 'workspace',
      adapterKind: src.adapterKind,
      host: audit?.host ?? r?.host,
      resolvedIp: audit?.ips[0],
      modelRequested: src.modelId,
      modelServed: r?.modelServed,
      status,
      errorClass: err?.cls,
      errorMessage: err?.message.slice(0, 300),
      httpStatus: err?.httpStatus,
      latencyMs: r?.latencyMs,
      ttfbMs: r?.ttfbMs,
      inputTokens: r?.inputTokens,
      outputTokens: r?.outputTokens,
    });
}
