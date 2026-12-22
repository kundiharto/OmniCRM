import { and, eq, gte, sql } from 'drizzle-orm';
import { aiEfficiencyEvents, aiRequests } from '@omni/db';
import { ai } from '../context.ts';

export type EfficiencyKind =
  | 'gate_skip'
  | 'cache_hit'
  | 'cache_miss'
  | 'batch_skip'
  | 'context_trim'
  | 'format_repaired'
  | 'format_fallback'
  | 'debounce_merge'
  | 'tier_utility';

/** Dasar perkiraan biaya satu panggilan (rata-rata 30 hari dari ai_requests; default bila belum ada data). */
const FALLBACK_BASE: Record<string, { input: number; output: number }> = {
  copilot: { input: 1500, output: 180 },
  extract: { input: 900, output: 150 },
  summarize: { input: 800, output: 120 },
};
const baseCache = new Map<string, { at: number; v: { input: number; output: number; microPerToken: number } }>();

export async function baselineFor(workspaceId: string, purpose: string) {
  const key = `${workspaceId}:${purpose}`;
  const hit = baseCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v;
  const since = new Date(Date.now() - 30 * 86400_000);
  const [r] = await ai()
    .db.select({
      n: sql<number>`count(*)::int`,
      input: sql<number>`coalesce(avg(${aiRequests.inputTokens}),0)::float`,
      output: sql<number>`coalesce(avg(${aiRequests.outputTokens}),0)::float`,
      tokens: sql<number>`coalesce(sum(coalesce(${aiRequests.inputTokens},0) + coalesce(${aiRequests.outputTokens},0)) filter (where ${aiRequests.costMicroUsd} is not null),0)::float`,
      cost: sql<number>`coalesce(sum(${aiRequests.costMicroUsd}),0)::float`,
    })
    .from(aiRequests)
    .where(and(eq(aiRequests.workspaceId, workspaceId), eq(aiRequests.purpose, purpose), eq(aiRequests.status, 'ok'), gte(aiRequests.createdAt, since)));
  const f = FALLBACK_BASE[purpose] ?? FALLBACK_BASE.copilot!;
  const v = {
    input: r && r.n >= 3 && r.input > 0 ? Math.round(r.input) : f.input,
    output: r && r.n >= 3 && r.output > 0 ? Math.round(r.output) : f.output,
    microPerToken: r && r.tokens > 0 ? r.cost / r.tokens : await blendedMicroPerToken(workspaceId),
  };
  baseCache.set(key, { at: Date.now(), v });
  return v;
}

/** Harga rata-rata per token dari semua request ber-biaya workspace (bila purpose ini belum punya data). */
async function blendedMicroPerToken(workspaceId: string) {
  const [r] = await ai()
    .db.select({
      tokens: sql<number>`coalesce(sum(coalesce(${aiRequests.inputTokens},0) + coalesce(${aiRequests.outputTokens},0)) filter (where ${aiRequests.costMicroUsd} is not null),0)::float`,
      cost: sql<number>`coalesce(sum(${aiRequests.costMicroUsd}),0)::float`,
    })
    .from(aiRequests)
    .where(and(eq(aiRequests.workspaceId, workspaceId), eq(aiRequests.status, 'ok'), gte(aiRequests.createdAt, new Date(Date.now() - 30 * 86400_000))));
  return r && r.tokens > 0 ? r.cost / r.tokens : 0;
}

export interface EfficiencyEventInput {
  workspaceId: string;
  kind: EfficiencyKind;
  purpose?: string;
  conversationId?: string;
  tokensAvoided?: number;
  /** Bila tidak diisi, diperkirakan dari tokensAvoided × harga rata-rata per token workspace */
  costAvoidedMicroUsd?: number;
  /** Metadata non-konten (jenis, jumlah, skor) — tidak pernah isi prompt/pesan (ADR-0011) */
  meta?: Record<string, unknown>;
}

export async function recordEfficiency(e: EfficiencyEventInput) {
  try {
    const tokens = Math.max(0, Math.round(e.tokensAvoided ?? 0));
    let cost = e.costAvoidedMicroUsd;
    if (cost == null) cost = tokens > 0 ? Math.round(tokens * (await baselineFor(e.workspaceId, e.purpose ?? 'copilot')).microPerToken) : 0;
    await ai().db.insert(aiEfficiencyEvents).values({ workspaceId: e.workspaceId, kind: e.kind, purpose: e.purpose ?? 'copilot', conversationId: e.conversationId ?? null, tokensAvoided: tokens, costAvoidedMicroUsd: cost, meta: e.meta ?? {} });
  } catch (err) {
    ai().log.warn({ err: (err as Error).message }, 'gagal mencatat peristiwa efisiensi'); // metrik tidak boleh merusak alur utama
  }
}

/** Satu panggilan LLM penuh yang dihindari (gate / cache / debounce): token = rata-rata input+output. */
export async function recordAvoidedCall(workspaceId: string, kind: EfficiencyKind, opts: { purpose?: string; conversationId?: string; meta?: Record<string, unknown> } = {}) {
  const b = await baselineFor(workspaceId, opts.purpose ?? 'copilot');
  await recordEfficiency({ workspaceId, kind, purpose: opts.purpose, conversationId: opts.conversationId, tokensAvoided: b.input + b.output, meta: opts.meta });
}
