/** Agen AI spesialis (Fase 30, ADR-0038): CRUD + uji pencocokan tanpa memanggil model. */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pickAgent } from '@omni/ai';
import { aiAgents, channels, kbDocuments } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { INTENTS } from '../services/orchestration.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const body = z.object({
  name: z.string().trim().min(2).max(60),
  role: z.enum(['sales', 'support', 'billing', 'custom']).default('custom'),
  persona: z.string().max(2000).default(''),
  tone: z.string().max(60).default('ramah, sopan, ringkas'),
  replyLength: z.enum(['short', 'medium', 'long']).default('short'),
  instructions: z.string().max(8000).default(''),
  forbiddenTopics: z.string().max(2000).default(''),
  handoverRules: z.string().max(2000).default(''),
  intents: z.array(z.enum(INTENTS)).max(10).default([]),
  keywords: z.array(z.string().trim().min(2).max(40)).max(40).default([]),
  kbDocumentIds: z.array(z.string().regex(UUID)).max(200).default([]),
  channelIds: z.array(z.string().regex(UUID)).max(50).default([]),
  priority: z.number().int().min(1).max(1000).default(100),
  active: z.boolean().default(true),
});

export async function aiAgentRoutes(app: FastifyInstance) {
  async function checkRefs(workspaceId: string, b: z.infer<typeof body>) {
    if (!b.intents.length && !b.keywords.length) throw new HttpError(400, 'Isi minimal satu pemicu: niat atau kata kunci');
    if (b.kbDocumentIds.length) {
      const ok = await db.select({ id: kbDocuments.id }).from(kbDocuments).where(and(eq(kbDocuments.workspaceId, workspaceId), inArray(kbDocuments.id, b.kbDocumentIds)));
      if (ok.length !== new Set(b.kbDocumentIds).size) throw new HttpError(400, 'Ada dokumen pengetahuan yang tidak ditemukan');
    }
    if (b.channelIds.length) {
      const ok = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, workspaceId), inArray(channels.id, b.channelIds)));
      if (ok.length !== new Set(b.channelIds).size) throw new HttpError(400, 'Ada channel yang tidak ditemukan');
    }
  }
  const idOf = (req: { params: unknown }) => {
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) throw new HttpError(404, 'Agen tidak ditemukan');
    return id;
  };

  app.get('/ai/agents', async (req) => {
    const me = requirePerm(req, 'ai.use');
    return db.select().from(aiAgents).where(eq(aiAgents.workspaceId, me.workspaceId)).orderBy(asc(aiAgents.priority), asc(aiAgents.createdAt));
  });
  app.get('/ai/agents/meta', async (req) => {
    requirePerm(req, 'ai.use');
    return { intents: INTENTS };
  });
  app.post('/ai/agents', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const b = body.parse(req.body);
    await checkRefs(me.workspaceId, b);
    const [row] = await db.insert(aiAgents).values({ ...b, workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.put('/ai/agents/:id', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const b = body.parse(req.body);
    await checkRefs(me.workspaceId, b);
    const [row] = await db.update(aiAgents).set({ ...b, updatedAt: new Date() }).where(and(eq(aiAgents.id, idOf(req)), eq(aiAgents.workspaceId, me.workspaceId))).returning();
    if (!row) throw new HttpError(404, 'Agen tidak ditemukan');
    return row;
  });
  app.delete('/ai/agents/:id', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    await db.delete(aiAgents).where(and(eq(aiAgents.id, idOf(req)), eq(aiAgents.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  /** Uji: agen mana yang akan menjawab pesan ini? (tanpa memanggil model) */
  app.post('/ai/agents/match', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const q = z.object({ text: z.string().max(1000), intent: z.string().nullable().optional(), channelId: z.string().regex(UUID).optional() }).parse(req.body);
    const rows = await db.select().from(aiAgents).where(eq(aiAgents.workspaceId, me.workspaceId));
    const a = pickAgent(rows, { channelId: q.channelId ?? '', intent: q.intent ?? null, text: q.text });
    return { agent: a ? { id: a.id, name: a.name, role: a.role } : null, fallback: !a };
  });
}
