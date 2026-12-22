import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { automationRules, automationRuns, contacts, flows, serviceForms, serviceRecords } from '@omni/db';
import { loadAccessibleConversation, requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { startFormForConversation } from '../services/automation.ts';
import { assertContactAccess, contactScope } from '../services/scope.ts';

const keywordMatch = z.object({ mode: z.enum(['contains', 'exact', 'starts_with', 'regex']), keywords: z.array(z.string().min(1).max(200)).min(1).max(50) });
const attachment = z.object({ kind: z.enum(['image', 'video', 'audio', 'document', 'sticker']), key: z.string(), mime: z.string(), name: z.string().optional(), size: z.number().optional() });

const P = { pos: z.object({ x: z.number().min(-10000).max(10000), y: z.number().min(-10000).max(10000) }).optional() }; // posisi di kanvas (editor visual)
const nodeSchema = z.discriminatedUnion('type', [
  z.object({ ...P, id: z.string(), type: z.literal('message'), text: z.string().min(1).max(4096), next: z.string().optional() }),
  z.object({
    ...P,
    id: z.string(),
    type: z.literal('choice'),
    text: z.string().min(1).max(1024),
    buttonLabel: z.string().max(20).optional(),
    options: z.array(z.object({ id: z.string(), label: z.string().min(1).max(24), next: z.string().optional() })).min(1).max(10),
    invalidText: z.string().max(500).optional(),
  }),
  z.object({ ...P, id: z.string(), type: z.literal('collect'), prompt: z.string().min(1).max(1024), field: z.string().regex(/^(contact\.(name|email|phone|company)|var:[\w-]+)$/), validate: z.enum(['text', 'email', 'phone', 'number', 'date']), next: z.string().optional() }),
  z.object({ ...P, id: z.string(), type: z.literal('form'), formId: z.string(), next: z.string().optional() }),
  z.object({ ...P, id: z.string(), type: z.literal('tag'), tag: z.string().min(1).max(40), next: z.string().optional() }),
  z.object({ ...P, id: z.string(), type: z.literal('handover'), note: z.string().max(500).optional() }),
  z.object({ ...P, id: z.string(), type: z.literal('ai') }),
  z.object({ ...P, id: z.string(), type: z.literal('end'), text: z.string().max(4096).optional() }),
]);

const flowBody = z
  .object({
    name: z.string().min(1).max(80).refine((n) => !n.startsWith('__'), 'Nama tidak boleh diawali "__"'),
    trigger: z.union([z.object({ type: z.literal('keyword'), match: keywordMatch }), z.object({ type: z.literal('new_conversation') })]),
    channelIds: z.array(z.string()).default([]),
    nodes: z.array(nodeSchema).min(1).max(100),
    startNodeId: z.string(),
    active: z.boolean().default(true),
    timeoutMinutes: z.number().int().min(1).max(1440).default(30),
  })
  .superRefine((f, ctx) => {
    const ids = new Set(f.nodes.map((n) => n.id));
    if (ids.size !== f.nodes.length) ctx.addIssue({ code: 'custom', message: 'ID node harus unik' });
    if (!ids.has(f.startNodeId)) ctx.addIssue({ code: 'custom', message: 'Node awal tidak ditemukan' });
    for (const n of f.nodes) {
      const nexts = [('next' in n ? n.next : undefined), ...(n.type === 'choice' ? n.options.map((o) => o.next) : [])].filter(Boolean) as string[];
      for (const nx of nexts) if (!ids.has(nx)) ctx.addIssue({ code: 'custom', message: `Node "${n.id}" menunjuk ke node yang tidak ada: ${nx}` });
    }
  });

const formBody = z.object({
  name: z.string().min(1).max(80),
  kind: z.enum(['order', 'booking', 'registration', 'consultation', 'survey']),
  fields: z
    .array(z.object({ key: z.string().regex(/^[a-z][\w]*$/, 'Kunci field: huruf kecil/angka/_'), label: z.string().min(1).max(80), type: z.enum(['text', 'number', 'date', 'email', 'phone', 'select', 'product', 'region']), required: z.boolean(), options: z.array(z.string().max(60)).max(20).optional() }))
    .min(1)
    .max(30),
  confirmText: z.string().min(1).max(1000),
  doneText: z.string().min(1).max(1000),
  active: z.boolean().default(true),
});

export async function automationRoutes(app: FastifyInstance) {
  // ── Auto-reply kata kunci ─────────────────────────────────────────────────
  app.get('/automation/rules', async (req) => {
    const me = requirePerm(req, 'automation.view');
    return db.select().from(automationRules).where(eq(automationRules.workspaceId, me.workspaceId)).orderBy(asc(automationRules.priority));
  });
  const ruleBody = z.object({
    name: z.string().min(1).max(80),
    channelIds: z.array(z.string()).default([]),
    match: keywordMatch,
    replyText: z.string().min(1).max(4096),
    replyAttachments: z.array(attachment).max(5).default([]),
    onlyUnassigned: z.boolean().default(false),
    cooldownMinutes: z.number().int().min(0).max(10_080).default(60),
    priority: z.number().int().min(0).max(10_000).default(100),
    active: z.boolean().default(true),
  });
  app.post('/automation/rules', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db.insert(automationRules).values({ ...ruleBody.parse(req.body), workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.patch('/automation/rules/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db
      .update(automationRules)
      .set(ruleBody.partial().parse(req.body))
      .where(and(eq(automationRules.id, (req.params as { id: string }).id), eq(automationRules.workspaceId, me.workspaceId)))
      .returning();
    if (!row) throw new HttpError(404, 'Aturan tidak ditemukan');
    return row;
  });
  app.delete('/automation/rules/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    await db.delete(automationRules).where(and(eq(automationRules.id, (req.params as { id: string }).id), eq(automationRules.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  // ── Alur percakapan ───────────────────────────────────────────────────────
  app.get('/automation/flows', async (req) => {
    const me = requirePerm(req, 'automation.view');
    return db
      .select()
      .from(flows)
      .where(and(eq(flows.workspaceId, me.workspaceId), sql`${flows.name} not like '\\_\\_%'`))
      .orderBy(asc(flows.name));
  });
  app.post('/automation/flows', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db.insert(flows).values({ ...flowBody.parse(req.body), workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.put('/automation/flows/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db
      .update(flows)
      .set({ ...flowBody.parse(req.body), updatedAt: new Date() })
      .where(and(eq(flows.id, (req.params as { id: string }).id), eq(flows.workspaceId, me.workspaceId)))
      .returning();
    if (!row) throw new HttpError(404, 'Alur tidak ditemukan');
    return row;
  });
  app.delete('/automation/flows/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    await db.delete(flows).where(and(eq(flows.id, (req.params as { id: string }).id), eq(flows.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  // ── Formulir layanan / pesanan ────────────────────────────────────────────
  app.get('/automation/forms', async (req) => {
    const me = requirePerm(req, 'automation.view');
    return db.select().from(serviceForms).where(eq(serviceForms.workspaceId, me.workspaceId)).orderBy(asc(serviceForms.name));
  });
  app.post('/automation/forms', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db.insert(serviceForms).values({ ...formBody.parse(req.body), workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.put('/automation/forms/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    const [row] = await db
      .update(serviceForms)
      .set(formBody.parse(req.body))
      .where(and(eq(serviceForms.id, (req.params as { id: string }).id), eq(serviceForms.workspaceId, me.workspaceId)))
      .returning();
    if (!row) throw new HttpError(404, 'Formulir tidak ditemukan');
    return row;
  });
  app.delete('/automation/forms/:id', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    await db.delete(serviceForms).where(and(eq(serviceForms.id, (req.params as { id: string }).id), eq(serviceForms.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  /** Staf memulai formulir di percakapan (mis. "isi data booking"). */
  app.post('/conversations/:id/forms/:formId/start', async (req) => {
    const me = requirePerm(req, 'automation.records');
    const { id, formId } = req.params as { id: string; formId: string };
    const conv = await loadAccessibleConversation(me, id);
    const [f] = await db.select({ id: serviceForms.id }).from(serviceForms).where(and(eq(serviceForms.id, formId), eq(serviceForms.workspaceId, me.workspaceId)));
    if (!f) throw new HttpError(404, 'Formulir tidak ditemukan');
    await startFormForConversation(conv, f.id, 'user');
    return { ok: true };
  });

  // ── Data masuk (pesanan, booking, pendaftaran, …) ─────────────────────────
  app.get('/automation/records', async (req) => {
    const me = requirePerm(req, 'automation.view');
    const { status } = z.object({ status: z.string().optional() }).parse(req.query);
    return db
      .select({ r: serviceRecords, contactName: contacts.name, contactPhone: contacts.phone })
      .from(serviceRecords)
      .leftJoin(contacts, eq(contacts.id, serviceRecords.contactId))
      .where(and(eq(serviceRecords.workspaceId, me.workspaceId), status ? eq(serviceRecords.status, status) : undefined, await contactScope(me)))
      .orderBy(desc(serviceRecords.createdAt))
      .limit(300)
      .then((rows) => rows.map((x) => ({ ...x.r, contactName: x.contactName, contactPhone: x.contactPhone })));
  });
  app.patch('/automation/records/:id', async (req) => {
    const me = requirePerm(req, 'automation.records');
    const { status } = z.object({ status: z.enum(['confirmed', 'cancelled', 'done']) }).parse(req.body);
    const [found] = await db.select({ contactId: serviceRecords.contactId }).from(serviceRecords).where(and(eq(serviceRecords.id, (req.params as { id: string }).id), eq(serviceRecords.workspaceId, me.workspaceId)));
    if (found?.contactId) await assertContactAccess(me, found.contactId);
    const [row] = await db
      .update(serviceRecords)
      .set({ status, ...(status === 'confirmed' ? { confirmedAt: new Date() } : {}) })
      .where(and(eq(serviceRecords.id, (req.params as { id: string }).id), eq(serviceRecords.workspaceId, me.workspaceId)))
      .returning();
    if (!row) throw new HttpError(404, 'Data tidak ditemukan');
    return row;
  });

  app.get('/automation/runs', async (req) => {
    const me = requirePerm(req, 'automation.manage');
    return db.select().from(automationRuns).where(eq(automationRuns.workspaceId, me.workspaceId)).orderBy(desc(automationRuns.createdAt)).limit(200);
  });
}
