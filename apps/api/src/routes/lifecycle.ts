import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contacts, lifecycleRules, lifecycleRuns, segments } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';
import { deliveryHours, evaluateRule } from '../services/lifecycle.ts';
import { segmentContacts, segmentCount } from '../services/segments.ts';
import { REGION_CODE } from '../services/regions.ts';

const filters = z.object({
  tagIds: z.array(z.string().uuid()).max(50).optional(),
  leadStatusIds: z.array(z.string().uuid()).max(20).optional(),
  birthdayMonth: z.object({ fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), month: z.number().int().min(1).max(12) }).nullable().optional(),
  hasRelation: z.array(z.enum(['pasangan', 'anak', 'orang_tua', 'saudara', 'lainnya'])).optional(),
  relationBirthdayMonth: z.number().int().min(1).max(12).nullable().optional(),
  recencyDaysMin: z.number().int().min(0).nullable().optional(),
  recencyDaysMax: z.number().int().min(0).nullable().optional(),
  frequencyMin: z.number().int().min(0).nullable().optional(),
  monetaryMin: z.number().int().min(0).nullable().optional(),
  inactiveDaysMin: z.number().int().min(1).nullable().optional(),
  consent: z.enum(['opted_in', 'not_opted_out']).nullable().optional(),
  bookedWithinDays: z.number().int().min(1).max(3650).nullable().optional(),
  neverBooked: z.boolean().nullable().optional(),
  regionCodes: z.array(z.string().regex(REGION_CODE, 'Kode wilayah tidak valid')).max(50).optional(),
});

const ruleBody = z.object({
  name: z.string().trim().min(1).max(100),
  trigger: z.object({
    type: z.enum(['birthday_contact', 'birthday_relation', 'moment_relation', 'customer_anniversary', 'post_purchase', 'repeat_order', 'winback']),
    daysBefore: z.number().int().min(0).max(30).optional(),
    days: z.number().int().min(1).max(365).optional(),
    fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/).optional(),
    relations: z.array(z.enum(['pasangan', 'anak', 'orang_tua', 'saudara', 'lainnya'])).optional(),
  }),
  segmentId: z.string().uuid().nullable().optional(),
  channelId: z.string().uuid(),
  category: z.enum(['relationship', 'marketing']).default('relationship'),
  mode: z.enum(['approval', 'auto']).default('approval'),
  useAi: z.boolean().default(true),
  guidance: z.string().max(1000).nullable().optional(),
  template: z.string().min(5).max(2000),
  minDelaySec: z.number().int().min(10).max(600).default(20),
  maxDelaySec: z.number().int().min(10).max(1200).default(60),
  dailyCap: z.number().int().min(1).max(2000).default(100),
  active: z.boolean().default(true),
});

/** Fase 14 (ADR-0022): segmen dinamis, aturan siklus hidup, antrean persetujuan. */
export async function lifecycleRoutes(app: FastifyInstance) {
  // ── Segmen ──
  app.get('/segments', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const rows = await db.select().from(segments).where(eq(segments.workspaceId, me.workspaceId)).orderBy(desc(segments.createdAt));
    return Promise.all(rows.map(async (s) => ({ ...s, count: await segmentCount(me.workspaceId, s.filters) })));
  });
  app.post('/segments/preview', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const f = filters.parse(req.body);
    const sample = await segmentContacts(me.workspaceId, f, 8);
    return { count: await segmentCount(me.workspaceId, f), sample: sample.map((c) => ({ id: c.id, name: c.name, phone: c.phone })) };
  });
  app.post('/segments', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const b = z.object({ name: z.string().trim().min(1).max(80), filters }).parse(req.body);
    const [s] = await db.insert(segments).values({ ...b, workspaceId: me.workspaceId, createdBy: me.id }).returning();
    return s;
  });
  app.put('/segments/:id', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const b = z.object({ name: z.string().trim().min(1).max(80), filters }).parse(req.body);
    await db.update(segments).set(b).where(and(eq(segments.id, (req.params as { id: string }).id), eq(segments.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.delete('/segments/:id', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    await db.delete(segments).where(and(eq(segments.id, (req.params as { id: string }).id), eq(segments.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  // ── Aturan siklus hidup ──
  app.get('/lifecycle/rules', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const rules = await db.select().from(lifecycleRules).where(eq(lifecycleRules.workspaceId, me.workspaceId)).orderBy(desc(lifecycleRules.createdAt));
    const stats = rules.length
      ? await db.select({ ruleId: lifecycleRuns.ruleId, status: lifecycleRuns.status, n: sql<number>`count(*)::int` }).from(lifecycleRuns).where(inArray(lifecycleRuns.ruleId, rules.map((r) => r.id))).groupBy(lifecycleRuns.ruleId, lifecycleRuns.status)
      : [];
    return { rules: rules.map((r) => ({ ...r, stats: Object.fromEntries(stats.filter((s) => s.ruleId === r.id).map((s) => [s.status, s.n])) })), deliveryHours: await deliveryHours(me.workspaceId) };
  });
  app.post('/lifecycle/rules', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const b = ruleBody.parse(req.body);
    if (b.maxDelaySec < b.minDelaySec) throw new HttpError(400, 'Jeda maksimum harus ≥ minimum');
    const [r] = await db.insert(lifecycleRules).values({ ...b, workspaceId: me.workspaceId, createdBy: me.id }).returning();
    return r;
  });
  app.put('/lifecycle/rules/:id', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const b = ruleBody.parse(req.body);
    await db.update(lifecycleRules).set(b).where(and(eq(lifecycleRules.id, (req.params as { id: string }).id), eq(lifecycleRules.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.delete('/lifecycle/rules/:id', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    await db.delete(lifecycleRules).where(and(eq(lifecycleRules.id, (req.params as { id: string }).id), eq(lifecycleRules.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  /** Pratinjau siapa yang terpicu hari ini (dryRun) atau buat draf sekarang. */
  app.post('/lifecycle/rules/:id/evaluate', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const { dryRun } = z.object({ dryRun: z.boolean().default(true) }).parse(req.body ?? {});
    const [r] = await db.select().from(lifecycleRules).where(and(eq(lifecycleRules.id, (req.params as { id: string }).id), eq(lifecycleRules.workspaceId, me.workspaceId)));
    if (!r) throw new HttpError(404, 'Aturan tidak ditemukan');
    const res = await evaluateRule(r, { dryRun });
    const names = res.preview.length ? await db.select({ id: contacts.id, name: contacts.name }).from(contacts).where(inArray(contacts.id, res.preview.map((p) => p.contactId))) : [];
    return { ...res, preview: res.preview.map((p) => ({ ...p, name: names.find((n) => n.id === p.contactId)?.name ?? null })) };
  });

  // ── Antrean persetujuan & riwayat ──
  app.get('/lifecycle/runs', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const q = z.object({ status: z.string().optional(), ruleId: z.string().uuid().optional() }).parse(req.query);
    return db
      .select({ r: lifecycleRuns, contactName: contacts.name, contactPhone: contacts.phone, ruleName: lifecycleRules.name, mode: lifecycleRules.mode })
      .from(lifecycleRuns)
      .innerJoin(contacts, eq(contacts.id, lifecycleRuns.contactId))
      .innerJoin(lifecycleRules, eq(lifecycleRules.id, lifecycleRuns.ruleId))
      .where(and(eq(lifecycleRuns.workspaceId, me.workspaceId), q.status ? eq(lifecycleRuns.status, q.status) : undefined, q.ruleId ? eq(lifecycleRuns.ruleId, q.ruleId) : undefined))
      .orderBy(desc(lifecycleRuns.createdAt))
      .limit(300)
      .then((rows) => rows.map((x) => ({ ...x.r, contactName: x.contactName, contactPhone: x.contactPhone, ruleName: x.ruleName })));
  });
  app.post('/lifecycle/runs/decide', async (req) => {
    const me = requirePerm(req, 'lifecycle.manage');
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(200), action: z.enum(['approve', 'reject']), draft: z.string().min(1).max(2000).optional() }).parse(req.body);
    if (b.draft && b.ids.length !== 1) throw new HttpError(400, 'Edit teks hanya untuk satu draf');
    const rows = await db
      .update(lifecycleRuns)
      .set({ status: b.action === 'approve' ? 'queued' : 'rejected', approvedBy: me.id, ...(b.draft ? { draft: b.draft } : {}) })
      .where(and(inArray(lifecycleRuns.id, b.ids), eq(lifecycleRuns.workspaceId, me.workspaceId), eq(lifecycleRuns.status, 'pending_approval')))
      .returning({ id: lifecycleRuns.id });
    if (b.action === 'approve') await audit(me, 'lifecycle.approve', 'lifecycle_run', b.ids.join(','), null, { count: rows.length, edited: !!b.draft });
    return { updated: rows.length };
  });

  // ── Jam kirim aman (workspace) ──
  app.put('/lifecycle/delivery-hours', async (req) => {
    const me = requirePerm(req, 'lifecycle.settings');
    const b = z.object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) }).refine((x) => x.end > x.start, 'Jam selesai harus setelah jam mulai').parse(req.body);
    const { workspaces } = await import('@omni/db');
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ deliveryHours: b })}::jsonb` }).where(eq(workspaces.id, me.workspaceId));
    return { ok: true };
  });
}
