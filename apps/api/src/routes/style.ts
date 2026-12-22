import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { agentStyleExamples, agentStyleProfiles, aiFactCorrections, aiFeedbackEvents, kbDocuments, users } from '@omni/db';
import { withUserScope } from '@omni/ai';
import { requirePerm } from '../auth.ts';
import { HttpError, db, settings } from '../context.ts';
import { invalidateStyleHint, loadOwnStyle, recomputeStyle, styleHintText } from '../services/style.ts';

/** "Gaya AI Saya" — hanya pemilik yang dapat melihat/mengubah profil gayanya (ADR-0013). */
export async function styleRoutes(app: FastifyInstance) {
  app.get('/ai/my-style', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    const s = await loadOwnStyle(me.id);
    const minSamples = await settings.get(me.workspaceId, 'ai.styleMinSamples');
    const pendingFacts = await db.select({ id: aiFactCorrections.id }).from(aiFactCorrections).where(and(eq(aiFactCorrections.userId, me.id), eq(aiFactCorrections.status, 'pending')));
    return { ...s, hint: s.profile ? styleHintText(s.profile, s.examples, minSamples) : '', pendingFactCorrections: pendingFacts.length, minSamples };
  });

  app.put('/ai/my-style', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    const body = z.object({ enabled: z.boolean().optional(), manualNotes: z.string().max(1000).nullable().optional() }).parse(req.body);
    await withUserScope(me.id, async (tx) => {
      const [p] = await tx.select({ id: agentStyleProfiles.userId }).from(agentStyleProfiles).where(eq(agentStyleProfiles.userId, me.id));
      if (p) await tx.update(agentStyleProfiles).set({ ...body, updatedAt: new Date() }).where(eq(agentStyleProfiles.userId, me.id));
      else await tx.insert(agentStyleProfiles).values({ userId: me.id, workspaceId: me.workspaceId, enabled: body.enabled ?? true, manualNotes: body.manualNotes ?? null });
    });
    invalidateStyleHint(me.id);
    return { ok: true };
  });

  app.post('/ai/my-style/recompute', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    await recomputeStyle(me.id);
    return { ok: true };
  });

  /** Hapus semua data pembelajaran gaya milik saya (profil, contoh, umpan balik). */
  app.delete('/ai/my-style', async (req) => {
    const me = requirePerm(req, 'ai.sources');
    await withUserScope(me.id, async (tx) => {
      await tx.delete(agentStyleExamples).where(eq(agentStyleExamples.userId, me.id));
      await tx.delete(aiFeedbackEvents).where(eq(aiFeedbackEvents.userId, me.id));
      await tx.delete(agentStyleProfiles).where(eq(agentStyleProfiles.userId, me.id));
    });
    invalidateStyleHint(me.id);
    return { ok: true };
  });

  // ── Koreksi fakta (admin/supervisor) → draf KB yang tetap melewati tinjauan ──
  app.get('/ai/fact-corrections', async (req) => {
    const me = requirePerm(req, 'ai.review_style');
    const { status } = z.object({ status: z.enum(['pending', 'accepted', 'dismissed']).default('pending') }).parse(req.query);
    return db
      .select({ c: aiFactCorrections, userName: users.name })
      .from(aiFactCorrections)
      .leftJoin(users, eq(users.id, aiFactCorrections.userId))
      .where(and(eq(aiFactCorrections.workspaceId, me.workspaceId), eq(aiFactCorrections.status, status)))
      .orderBy(desc(aiFactCorrections.createdAt))
      .limit(200)
      .then((rows) => rows.map((r) => ({ ...r.c, userName: r.userName })));
  });

  app.post('/ai/fact-corrections/:id/:action', async (req) => {
    const me = requirePerm(req, 'ai.review_style');
    const { id, action } = req.params as { id: string; action: string };
    if (action !== 'accept' && action !== 'dismiss') throw new HttpError(404, 'Aksi tidak dikenal');
    const [c] = await db.select().from(aiFactCorrections).where(and(eq(aiFactCorrections.id, id), eq(aiFactCorrections.workspaceId, me.workspaceId)));
    if (!c) throw new HttpError(404, 'Koreksi tidak ditemukan');
    if (c.status !== 'pending') throw new HttpError(400, 'Sudah ditinjau');
    let kbDocumentId: string | null = null;
    if (action === 'accept') {
      const body = z.object({ title: z.string().min(1).max(200), body: z.string().min(1).max(20_000) }).parse(req.body);
      const [doc] = await db.insert(kbDocuments).values({ workspaceId: me.workspaceId, kind: 'faq', title: body.title, body: body.body, sourceRef: `fact-correction:${c.id}`, status: 'draft', authorId: me.id }).returning({ id: kbDocuments.id });
      kbDocumentId = doc!.id;
    }
    await db.update(aiFactCorrections).set({ status: action === 'accept' ? 'accepted' : 'dismissed', reviewedBy: me.id, reviewedAt: new Date(), kbDocumentId }).where(eq(aiFactCorrections.id, c.id));
    return { ok: true, kbDocumentId };
  });
}
