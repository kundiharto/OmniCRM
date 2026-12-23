/** /api/v1: agen AI, pengetahuan, uji coba, evaluasi, dan riwayat serah terima. */
import { and, asc, desc, eq, gte, ilike, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { aiAgents, aiReplyFeedback, assignmentLog, conversations, kbDocuments } from '@omni/db';
import { indexDocument } from '@omni/ai';
import { HANDOVER_REASON_CODES } from '@omni/shared';
import { visibleChannelIds } from '../auth.ts';
import { db, log } from '../context.ts';
import { FEEDBACK_REASONS } from '../routes/ai-feedback.ts';
import { handoverRecords } from '../services/handover.ts';
import { INTENTS } from '../services/orchestration.ts';
import { conversationScope } from '../services/scope.ts';
import { ApiError, notFound, offsetOf, pageQuery, paged, route, type Ctx } from './core.ts';
import { AiAgent, Handover, KbDocument, Ok, agentOut, handoverOut, int, kbOut, str, ts, uuid } from './entities.ts';
import { like } from './messaging.ts';

const total = sql<number>`count(*)::int`;
type C = Ctx<any, any, any>;

async function ownAgent(c: C) {
  const [a] = await db.select().from(aiAgents).where(and(eq(aiAgents.id, c.params.id), eq(aiAgents.workspaceId, c.ws)));
  if (!a) throw notFound('Agen AI');
  return a;
}
route({ method: 'GET', path: '/ai/agents', operationId: 'listAiAgents', tag: 'AI', scope: 'ai:read', summary: 'Daftar agen AI', description: 'Agen AI spesialis, urut prioritas.', query: z.strictObject(pageQuery), data: AiAgent, paginated: true, handler: async (c) => { c.need('ai.use'); const where = eq(aiAgents.workspaceId, c.ws); const [rows, [n]] = await Promise.all([db.select().from(aiAgents).where(where).orderBy(asc(aiAgents.priority), asc(aiAgents.createdAt)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(aiAgents).where(where)]); return paged(rows.map(agentOut), c.query, n!.n); } });
route({ method: 'GET', path: '/ai/agents/:id', operationId: 'getAiAgent', tag: 'AI', scope: 'ai:read', summary: 'Detail agen AI', description: 'Satu agen AI beserta instruksinya.', data: AiAgent, handler: async (c) => { c.need('ai.use'); return agentOut(await ownAgent(c)); } });
route({
  method: 'PATCH', path: '/ai/agents/:id', operationId: 'updateAiAgent', tag: 'AI', scope: 'ai:manage', summary: 'Ubah agen AI', description: 'Hanya field yang dikirim yang berubah. Berlaku pada balasan AI berikutnya.',
  body: z.strictObject({ name: z.string().trim().min(2).max(60).optional(), persona: z.string().max(2000).optional(), tone: z.string().max(60).optional(), reply_length: z.enum(['short', 'medium', 'long']).optional(), instructions: z.string().max(8000).optional(), forbidden_topics: z.string().max(2000).optional(), handover_rules: z.string().max(2000).optional(), intents: z.array(z.enum(INTENTS)).max(10).optional(), keywords: z.array(z.string().trim().min(2).max(40)).max(40).optional(), kb_document_ids: z.array(z.uuid()).max(200).optional(), channel_ids: z.array(z.uuid()).max(50).optional(), priority: z.number().int().min(1).max(1000).optional(), active: z.boolean().optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'),
  example: { instructions: 'Tawarkan gratis ongkir untuk pembelian di atas Rp500.000.', active: true }, data: AiAgent,
  handler: async (c) => { const a = await ownAgent(c); const b = c.body; await c.internal('PUT', `/ai/agents/${a.id}`, { name: b.name ?? a.name, role: a.role, persona: b.persona ?? a.persona, tone: b.tone ?? a.tone, replyLength: b.reply_length ?? a.replyLength, instructions: b.instructions ?? a.instructions, forbiddenTopics: b.forbidden_topics ?? a.forbiddenTopics, handoverRules: b.handover_rules ?? a.handoverRules, intents: b.intents ?? a.intents, keywords: b.keywords ?? a.keywords, kbDocumentIds: b.kb_document_ids ?? a.kbDocumentIds, channelIds: b.channel_ids ?? a.channelIds, priority: b.priority ?? a.priority, active: b.active ?? a.active }); return agentOut(await ownAgent(c)); },
});

async function ownDoc(c: C, id = c.params.id) {
  const [d] = await db.select().from(kbDocuments).where(and(eq(kbDocuments.id, id), eq(kbDocuments.workspaceId, c.ws)));
  if (!d) throw notFound('Dokumen');
  return d;
}
const KIND = z.enum(['faq', 'policy', 'guide', 'product_info', 'file', 'url']);
route({ method: 'GET', path: '/ai/kb', operationId: 'listKbDocuments', tag: 'AI', scope: 'ai:read', summary: 'Daftar pengetahuan AI', description: 'Dokumen yang menjadi rujukan jawaban AI.', query: z.strictObject({ ...pageQuery, status: z.enum(['draft', 'in_review', 'published', 'archived']).optional(), q: z.string().max(100).optional().describe('Cari judul') }), data: KbDocument, paginated: true, handler: async (c) => { c.need('ai.use'); const where = and(eq(kbDocuments.workspaceId, c.ws), c.query.status ? eq(kbDocuments.status, c.query.status) : undefined, c.query.q ? ilike(kbDocuments.title, like(c.query.q)) : undefined); const [rows, [n]] = await Promise.all([db.select().from(kbDocuments).where(where).orderBy(desc(kbDocuments.updatedAt)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(kbDocuments).where(where)]); return paged(rows.map(kbOut), c.query, n!.n); } });
route({ method: 'POST', path: '/ai/kb', operationId: 'createKbDocument', tag: 'AI', scope: 'ai:manage', status: 201, summary: 'Tambah pengetahuan', description: 'Tersimpan sebagai draft. Isi `publish: true` agar langsung dipakai AI.', body: z.strictObject({ kind: KIND.default('faq'), title: z.string().trim().min(1).max(200), body: z.string().min(1).max(200_000), source_ref: z.string().max(500).optional(), publish: z.boolean().default(false) }), example: { kind: 'faq', title: 'Jam operasional toko', body: 'Kami buka Senin–Sabtu pukul 08.00–17.00 WIB.', publish: true }, data: KbDocument, handler: async (c) => { const d = await c.internal<{ id: string }>('POST', '/ai/kb/documents', { kind: c.body.kind, title: c.body.title, body: c.body.body, sourceRef: c.body.source_ref }); if (c.body.publish) await c.internal('POST', `/ai/kb/documents/${d.id}/review`, { approve: true, note: 'Diterbitkan lewat API' }); return kbOut(await ownDoc(c, d.id)); } });
route({ method: 'PATCH', path: '/ai/kb/:id', operationId: 'updateKbDocument', tag: 'AI', scope: 'ai:manage', summary: 'Ubah pengetahuan', description: 'Perubahan isi kembali menjadi draft; versi terbit lama tetap dipakai AI sampai diterbitkan lagi (`publish: true`).', body: z.strictObject({ kind: KIND.optional(), title: z.string().trim().min(1).max(200).optional(), body: z.string().min(1).max(200_000).optional(), source_ref: z.string().max(500).optional(), publish: z.boolean().optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'), example: { body: 'Kami buka setiap hari pukul 08.00–20.00 WIB.', publish: true }, data: KbDocument, handler: async (c) => { await ownDoc(c); const { publish, source_ref, ...b } = c.body; if (Object.keys(b).length || source_ref !== undefined) await c.internal('PATCH', `/ai/kb/documents/${c.params.id}`, { ...b, ...(source_ref !== undefined ? { sourceRef: source_ref } : {}) }); if (publish) { const d = await ownDoc(c); if (d.status === 'archived') throw new ApiError(409, 'conflict', 'Dokumen diarsipkan; tidak bisa diterbitkan'); if (d.status !== 'published') await c.internal('POST', `/ai/kb/documents/${d.id}/review`, { approve: true, note: 'Diterbitkan lewat API' }); } return kbOut(await ownDoc(c)); } });
route({ method: 'DELETE', path: '/ai/kb/:id', operationId: 'deleteKbDocument', tag: 'AI', scope: 'ai:manage', summary: 'Hapus pengetahuan', description: 'Menghapus permanen dokumen dan indeksnya.', data: Ok, handler: async (c) => { await ownDoc(c); await c.internal('DELETE', `/ai/kb/documents/${c.params.id}`); return { ok: true }; } });
route({
  method: 'POST', path: '/ai/kb/reindex', operationId: 'reindexKb', tag: 'AI', scope: 'ai:manage', status: 202, ratePerMinute: 2, summary: 'Bangun ulang indeks pengetahuan', description: 'Berjalan di latar belakang. Kosongkan `document_ids` untuk semua dokumen terbit.', body: z.strictObject({ document_ids: z.array(z.uuid()).max(500).optional() }), example: {}, data: z.object({ queued: int(24, 'Jumlah dokumen yang diindeks ulang') }),
  handler: async (c) => {
    c.need('ai.knowledge');
    const rows = await db.select({ id: kbDocuments.id }).from(kbDocuments).where(and(eq(kbDocuments.workspaceId, c.ws), c.body.document_ids?.length ? inArray(kbDocuments.id, c.body.document_ids) : isNotNull(kbDocuments.publishedAt)));
    void (async () => { for (const r of rows) await indexDocument(r.id).catch((err) => log.warn({ err, doc: r.id }, 'indeks ulang gagal')); })();
    return { queued: rows.length };
  },
});
route({
  method: 'POST', path: '/ai/playground', operationId: 'runAiPlayground', tag: 'AI', scope: 'ai:manage', ratePerMinute: 20, summary: 'Uji jawaban AI', description: 'Satu-satunya endpoint yang memanggil model AI, dan memakai kuota sumber AI Anda. Tidak mengirim apa pun ke pelanggan. Pakai `simulation_id` untuk melanjutkan percakapan uji.', body: z.strictObject({ text: z.string().trim().min(1).max(4000), simulation_id: z.uuid().optional() }), example: { text: 'Kak, kirim ke Bandung berapa hari?' },
  data: z.object({ available: z.boolean().meta({ example: true, description: 'false bila tidak ada sumber AI yang siap; lihat message' }), message: z.string().nullable().meta({ example: null }), simulation_id: uuid().nullable(), reply: str('Pengiriman ke Bandung 2–3 hari kerja, Kak.').nullable(), would_handover: z.boolean().meta({ example: false }), handover_reason: z.string().nullable().meta({ example: null }), sources: z.array(z.object({ type: str('kb'), id: uuid(), title: str('Estimasi pengiriman') })) }),
  handler: async (c) => { const r = await c.internal<{ unavailable?: boolean; message?: string; simulationId?: string; text?: string; handover?: boolean; reason?: string | null; sources?: unknown[] }>('POST', '/ai/simulations/messages', { text: c.body.text, simulationId: c.body.simulation_id }); return { available: !r.unavailable, message: r.message ?? null, simulation_id: r.simulationId ?? null, reply: r.text ?? null, would_handover: !!r.handover, handover_reason: r.reason ?? null, sources: r.sources ?? [] }; },
});

const REASONS = Object.keys(FEEDBACK_REASONS) as [keyof typeof FEEDBACK_REASONS];
const Evaluation = z.object({ id: uuid(), message_id: uuid().nullable(), conversation_id: uuid().nullable(), rating: z.enum(['up', 'down']).meta({ example: 'down' }), reason: str('salah_fakta').nullable(), customer_text: str('Garansinya berapa lama?').nullable(), ai_text: str('Garansi 6 bulan.').nullable(), correction: str('Garansi resmi 12 bulan.').nullable(), status: z.enum(['open', 'applied', 'dismissed']).meta({ example: 'open' }), created_at: ts() });
const evalOut = (f: typeof aiReplyFeedback.$inferSelect) => ({ id: f.id, message_id: f.messageId, conversation_id: f.conversationId, rating: f.rating, reason: f.reason, customer_text: f.customerText, ai_text: f.aiText, correction: f.correction, status: f.status, created_at: f.createdAt });
route({ method: 'GET', path: '/ai/evaluations', operationId: 'listAiEvaluations', tag: 'AI', scope: 'ai:read', summary: 'Daftar evaluasi balasan AI', description: 'Penilaian staf atas balasan AI.', query: z.strictObject({ ...pageQuery, rating: z.enum(['up', 'down']).optional(), status: z.enum(['open', 'applied', 'dismissed']).optional() }), data: Evaluation, paginated: true, handler: async (c) => { c.need('ai.knowledge'); const where = and(eq(aiReplyFeedback.workspaceId, c.ws), c.query.rating ? eq(aiReplyFeedback.rating, c.query.rating) : undefined, c.query.status ? eq(aiReplyFeedback.status, c.query.status) : undefined); const [rows, [n]] = await Promise.all([db.select().from(aiReplyFeedback).where(where).orderBy(desc(aiReplyFeedback.createdAt)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(aiReplyFeedback).where(where)]); return paged(rows.map(evalOut), c.query, n!.n); } });
route({ method: 'POST', path: '/ai/evaluations', operationId: 'createAiEvaluation', tag: 'AI', scope: 'ai:manage', status: 201, summary: 'Nilai balasan AI', description: 'Menilai satu balasan AI. Menilai pesan yang sama lagi memperbarui penilaian sebelumnya.', body: z.strictObject({ message_id: z.uuid(), rating: z.enum(['up', 'down']), reason: z.enum(REASONS).optional(), correction: z.string().trim().max(2000).optional() }), example: { message_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', rating: 'down', reason: 'salah_fakta', correction: 'Garansi resmi 12 bulan.' }, data: Evaluation, handler: async (c) => evalOut(await c.internal('POST', `/messages/${c.body.message_id}/ai-feedback`, { rating: c.body.rating, reason: c.body.reason, correction: c.body.correction })) });

/** Batas akses serah terima = akses percakapannya. */
export async function handoverWhere(c: C) {
  const ids = await visibleChannelIds(c.actor);
  return and(eq(conversations.workspaceId, c.ws), inArray(conversations.channelId, ids.length ? ids : ['00000000-0000-0000-0000-000000000000']), await conversationScope(c.actor));
}
route({
  method: 'GET', path: '/ai/handovers', operationId: 'listAiHandovers', tag: 'AI', scope: 'ai:read', summary: 'Riwayat serah terima ke manusia', description: 'Alasan, kebutuhan, status terakhir, dan sentimen setiap serah terima.', query: z.strictObject({ ...pageQuery, conversation_id: z.uuid().optional(), reason_code: z.enum(HANDOVER_REASON_CODES).optional(), to_agent_id: z.uuid().optional(), active: z.enum(['true', 'false']).optional().describe('true = AI masih berhenti'), since: z.iso.datetime({ offset: true }).optional() }), data: Handover, paginated: true,
  handler: async (c) => {
    c.need('inbox.view'); const q = c.query;
    const where = and(await handoverWhere(c), q.conversation_id ? eq(assignmentLog.conversationId, q.conversation_id) : undefined, q.reason_code ? eq(assignmentLog.reasonCode, q.reason_code) : undefined, q.to_agent_id ? eq(assignmentLog.toUserId, q.to_agent_id) : undefined, q.active ? (q.active === 'true' ? isNull(assignmentLog.releasedAt) : isNotNull(assignmentLog.releasedAt)) : undefined, q.since ? gte(assignmentLog.createdAt, new Date(q.since)) : undefined);
    const [rows, [n]] = await Promise.all([handoverRecords(where, q.limit, offsetOf(q)), db.select({ n: total }).from(assignmentLog).innerJoin(conversations, eq(conversations.id, assignmentLog.conversationId)).where(and(eq(assignmentLog.reason, 'ai_handover'), where))]);
    return paged(rows.map(handoverOut), q, n!.n);
  },
});
