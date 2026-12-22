import { eq } from 'drizzle-orm';
import { aiPolicies, type AiPolicyData } from '@omni/db';
import { infraDenyEntries, type EgressPolicy } from '@omni/server';
import { ai } from './context.ts';

/** Default instalasi baru (ADR-0009 §2, ADR-0010, phase-5-ai.md §4). */
export function defaultPolicy(): AiPolicyData {
  return {
    routingMode: 'workspace',
    allowedSourceTypes: ['byok', 'custom_endpoint'],
    networkMode: 'allowlist',
    allowedHosts: [],
    deniedHosts: infraDenyEntries(),
    allowPlainHttp: 'private_only',
    maxResponseBytes: 2 * 1024 * 1024,
    defaultTimeoutMs: 30_000,
    purposeDeadlinesMs: { copilot: 20_000, simulate: 30_000, autopilot: 45_000, classify: 10_000, summarize: 30_000, embed: 60_000, health_check: 30_000 },
    userDailyBudget: null,
    workspaceMonthlyBudget: null,
    logRetentionDays: 90,
    includeInternalNotes: true,
  };
}

const cache = new Map<string, { at: number; data: AiPolicyData }>();

export async function loadPolicy(workspaceId: string): Promise<AiPolicyData> {
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < 10_000) return hit.data;
  const { db } = ai();
  const [row] = await db.select().from(aiPolicies).where(eq(aiPolicies.workspaceId, workspaceId));
  let data: AiPolicyData;
  if (row) data = { ...defaultPolicy(), ...row.data };
  else {
    data = defaultPolicy();
    await db.insert(aiPolicies).values({ workspaceId, data }).onConflictDoNothing();
  }
  cache.set(workspaceId, { at: Date.now(), data });
  return data;
}

export async function savePolicy(workspaceId: string, patch: Partial<AiPolicyData>) {
  const current = await loadPolicy(workspaceId);
  const data = { ...current, ...patch };
  await ai()
    .db.insert(aiPolicies)
    .values({ workspaceId, data })
    .onConflictDoUpdate({ target: aiPolicies.workspaceId, set: { data, updatedAt: new Date() } });
  cache.delete(workspaceId);
  return data;
}

export function egressPolicyOf(p: AiPolicyData): EgressPolicy {
  return {
    mode: p.networkMode,
    allowedHosts: p.allowedHosts,
    deniedHosts: p.deniedHosts,
    allowPlainHttp: p.allowPlainHttp,
    maxResponseBytes: p.maxResponseBytes,
    defaultTimeoutMs: p.defaultTimeoutMs,
  };
}
