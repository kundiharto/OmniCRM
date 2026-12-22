/** Agen AI spesialis (Fase 30, ADR-0038): pilih agen dari niat/kata kunci; tak cocok → profil utama. */
import { and, asc, eq } from 'drizzle-orm';
import { aiAgents } from '@omni/db';
import { ai } from './context.ts';

export type AgentRow = typeof aiAgents.$inferSelect;

/** Murni: pilih agen pertama (urut prioritas) yang channel-nya cocok dan niat/kata kuncinya terpenuhi. */
export function pickAgent(agents: AgentRow[], q: { channelId: string; intent: string | null; text: string }): AgentRow | null {
  const t = q.text.toLowerCase();
  for (const a of [...agents].sort((x, y) => x.priority - y.priority)) {
    if (!a.active) continue;
    if (a.channelIds.length && !a.channelIds.includes(q.channelId)) continue;
    const byIntent = !!q.intent && a.intents.includes(q.intent);
    const byWord = a.keywords.some((k) => k.trim() && t.includes(k.trim().toLowerCase()));
    if (byIntent || byWord) return a;
  }
  return null;
}

export async function selectAgent(workspaceId: string, q: { channelId: string; intent: string | null; text: string }): Promise<AgentRow | null> {
  const rows = await ai().db.select().from(aiAgents).where(and(eq(aiAgents.workspaceId, workspaceId), eq(aiAgents.active, true))).orderBy(asc(aiAgents.priority));
  return rows.length ? pickAgent(rows, q) : null;
}

export const agentProfile = (a: AgentRow) => ({ name: a.name, persona: a.persona, tone: a.tone, language: 'id', replyLength: a.replyLength as 'short' | 'medium' | 'long', instructions: a.instructions, forbiddenTopics: a.forbiddenTopics, handoverRules: a.handoverRules });
