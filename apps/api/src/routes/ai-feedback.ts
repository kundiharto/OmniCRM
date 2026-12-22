/** Umpan balik 👎/👍 pada balasan AI + antrean Evaluasi (Fase 29, ADR-0037). Memakai KB & audit yang ada. */
import { and, count, desc, eq, gte, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { indexDocument } from '@omni/ai';
import { aiReplyFeedback, automationRuns, kbDocuments, messages, users } from '@omni/db';
import { loadAccessibleConversation, requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';

const UUID = /^[0-9a-f-]{36}$/i;
export const FEEDBACK_REASONS = { salah_fakta: 'Fakta salah', tidak_relevan: 'Tidak nyambung', nada: 'Nada kurang pas', terlalu_panjang: 'Terlalu panjang', lainnya: 'Lainnya' } as const;

export async function aiFeedbackRoutes(app: FastifyInstance) {
  app.post('/messages/:id/ai-feedback', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) throw new HttpError(404, 'Pesan tidak ditemukan');
    const body = z.object({ rating: z.enum(['down', 'up']), reason: z.enum(Object.keys(FEEDBACK_REASONS) as [keyof typeof FEEDBACK_REASONS]).optional(), correction: z.string().trim().max(2000).optional() }).parse(req.body);
    const [m] = await db.select().from(messages).where(eq(messages.id, id));
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
    await loadAccessibleConversation(me, m.conversationId);
    if (m.senderType !== 'ai' || m.direction !== 'out' || m.isPrivateNote) throw new HttpError(400, 'Umpan balik hanya untuk balasan AI');
    // Pertanyaan pelanggan yang dijawab: pesan masuk terakhir sebelum balasan AI
    const [q] = await db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.conversationId, m.conversationId), eq(messages.direction, 'in'), lte(messages.createdAt, m.createdAt), sql`${messages.body} is not null`))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const values = { workspaceId: me.workspaceId, messageId: m.id, conversationId: m.conversationId, userId: me.id, rating: body.rating, reason: body.rating === 'down' ? (body.reason ?? 'lainnya') : null, correction: body.correction || null, aiText: m.body, customerText: q?.body ?? null, status: body.rating === 'down' ? 'open' : 'dismissed' };
    const [row] = await db
      .insert(aiReplyFeedback)
      .values(values)
      .onConflictDoUpdate({ target: [aiReplyFeedback.messageId, aiReplyFeedback.userId], set: { rating: values.rating, reason: values.reason, correction: values.correction, status: values.status, resolvedAt: null, kbDocumentId: null } })
      .returning();
    return row;
  });

  /** Umpan balik milik saya untuk percakapan (agar tombol tahu mana yang sudah dinilai) */
  app.get('/conversations/:id/ai-feedback', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const id = (req.params as { id: string }).id;
    await loadAccessibleConversation(me, id);
    return db.select({ messageId: aiReplyFeedback.messageId, rating: aiReplyFeedback.rating }).from(aiReplyFeedback).where(and(eq(aiReplyFeedback.conversationId, id), eq(aiReplyFeedback.userId, me.id)));
  });

  app.get('/ai/evaluations', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const q = z.object({ status: z.enum(['open', 'applied', 'dismissed', 'all']).default('open') }).parse(req.query);
    const rows = await db
      .select({ f: aiReplyFeedback, userName: users.name })
      .from(aiReplyFeedback)
      .leftJoin(users, eq(users.id, aiReplyFeedback.userId))
      .where(and(eq(aiReplyFeedback.workspaceId, me.workspaceId), eq(aiReplyFeedback.rating, 'down'), q.status === 'all' ? undefined : eq(aiReplyFeedback.status, q.status)))
      .orderBy(desc(aiReplyFeedback.createdAt))
      .limit(200);
    return rows.map((r) => ({ ...r.f, userName: r.userName, reasonLabel: r.f.reason ? FEEDBACK_REASONS[r.f.reason as keyof typeof FEEDBACK_REASONS] ?? r.f.reason : null }));
  });

  /** Pemantau kualitas: ringkasan 30 hari terakhir */
  app.get('/ai/evaluations/summary', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const since = new Date(Date.now() - 30 * 86400_000);
    const [fb] = await db
      .select({ down: sql<number>`count(*) filter (where ${aiReplyFeedback.rating}='down')::int`, up: sql<number>`count(*) filter (where ${aiReplyFeedback.rating}='up')::int`, open: sql<number>`count(*) filter (where ${aiReplyFeedback.rating}='down' and ${aiReplyFeedback.status}='open')::int` })
      .from(aiReplyFeedback)
      .where(and(eq(aiReplyFeedback.workspaceId, me.workspaceId), gte(aiReplyFeedback.createdAt, since)));
    const [ap] = await db
      .select({
        total: count(),
        handovers: sql<number>`count(*) filter (where ${automationRuns.outcome}='handover')::int`,
        ungrounded: sql<number>`count(*) filter (where (${automationRuns.detail}->>'grounded')='false')::int`,
      })
      .from(automationRuns)
      .where(and(eq(automationRuns.workspaceId, me.workspaceId), eq(automationRuns.handler, 'autopilot'), gte(automationRuns.createdAt, since)));
    return { days: 30, down: fb?.down ?? 0, up: fb?.up ?? 0, open: fb?.open ?? 0, autopilotTotal: Number(ap?.total ?? 0), handovers: ap?.handovers ?? 0, ungrounded: ap?.ungrounded ?? 0 };
  });

  const load = async (workspaceId: string, id: string) => {
    if (!UUID.test(id)) throw new HttpError(404, 'Evaluasi tidak ditemukan');
    const [f] = await db.select().from(aiReplyFeedback).where(and(eq(aiReplyFeedback.id, id), eq(aiReplyFeedback.workspaceId, workspaceId)));
    if (!f) throw new HttpError(404, 'Evaluasi tidak ditemukan');
    return f;
  };

  app.patch('/ai/evaluations/:id', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const f = await load(me.workspaceId, (req.params as { id: string }).id);
    const b = z.object({ status: z.enum(['open', 'dismissed']).optional(), correction: z.string().trim().max(2000).optional() }).parse(req.body);
    const [row] = await db.update(aiReplyFeedback).set({ ...(b.status ? { status: b.status, resolvedAt: b.status === 'open' ? null : new Date() } : {}), ...(b.correction !== undefined ? { correction: b.correction || null } : {}) }).where(eq(aiReplyFeedback.id, f.id)).returning();
    return row;
  });

  /** Jadikan koreksi sebagai dokumen pengetahuan (draft, perlu terbit lewat tinjauan KB) */
  app.post('/ai/evaluations/:id/apply', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const f = await load(me.workspaceId, (req.params as { id: string }).id);
    if (!f.correction?.trim()) throw new HttpError(400, 'Tulis jawaban yang benar terlebih dulu');
    const title = `Koreksi: ${(f.customerText ?? 'pertanyaan pelanggan').slice(0, 80)}`;
    const text = `Pertanyaan pelanggan: ${f.customerText ?? '(tidak tercatat)'}\nJawaban yang benar: ${f.correction.trim()}`;
    const [doc] = await db.insert(kbDocuments).values({ workspaceId: me.workspaceId, kind: 'faq', title, body: text, sourceRef: `evaluasi:${f.id}`, authorId: me.id, status: 'draft' }).returning({ id: kbDocuments.id });
    await indexDocument(doc!.id);
    await db.update(aiReplyFeedback).set({ status: 'applied', kbDocumentId: doc!.id, resolvedAt: new Date() }).where(eq(aiReplyFeedback.id, f.id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'ai.evaluation.apply', 'ai_reply_feedback', f.id, null, { kbDocumentId: doc!.id }, req.ip);
    return { ok: true, kbDocumentId: doc!.id };
  });
}
