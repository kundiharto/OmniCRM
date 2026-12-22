import { and, asc, desc, eq, getTableColumns, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contacts, deals, orders, products, tasks, users } from '@omni/db';
import { TASK_PRIORITIES, TASK_TYPES, parseQuickTask, priorityScore, taskTabs, utcOffsetOf, type TaskPriority, type TaskType } from '@omni/shared';
import { preferredChannel, smartSettings } from '../services/smart-contact.ts';
import { spawnRecurrence } from '../services/smart-task.ts';
import { workspaceTz } from '../services/extraction.ts';
import { loadAccessibleConversation, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db, isUniqueViolation } from '../context.ts';
import { assertContactAccess, contactScope, taskScope } from '../services/scope.ts';
import { markActor, resolveGroup } from '../services/notifications.ts';

const attachmentSchema = z.object({
  kind: z.enum(['image', 'video', 'audio', 'document', 'sticker']),
  key: z.string(),
  mime: z.string(),
  name: z.string().optional(),
  size: z.number().optional(),
});

async function loadTask(me: AuthUser, id: string) {
  const [t] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.workspaceId, me.workspaceId)));
  if (!t) throw new HttpError(404, 'Tugas tidak ditemukan');
  if (t.assigneeId !== me.id && t.createdBy !== me.id) {
    const [visible] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, t.id), await taskScope(me)));
    if (!visible) throw new HttpError(403, 'Akses ditolak');
  }
  return t;
}

const recurrenceSchema = z.object({ mode: z.enum(['after_completion', 'schedule']), every: z.number().int().min(1).max(365), unit: z.enum(['day', 'week', 'month']) });
const taskFields = {
  type: z.enum(Object.keys(TASK_TYPES) as [TaskType, ...TaskType[]]).nullable().optional(),
  priority: z.enum(Object.keys(TASK_PRIORITIES) as [TaskPriority, ...TaskPriority[]]).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  blockedByTaskId: z.string().uuid().nullable().optional(),
  /** Jam pengerjaan spesifik (ADR-0032); menutup slot booking penanggung jawab */
  schedule: z
    .object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) })
    .refine((s) => Date.parse(s.end) > Date.parse(s.start) && Date.parse(s.end) - Date.parse(s.start) <= 7 * 86400_000, 'Jam selesai harus setelah jam mulai (maksimal 7 hari)')
    .nullable()
    .optional(),
};

const scheduleColumns = (s: { start: string; end: string } | null) => ({ scheduledStart: s ? new Date(s.start) : null, scheduledEnd: s ? new Date(s.end) : null });

/** Pendahulu harus terlihat dan tidak boleh membentuk lingkaran. */
async function checkBlocker(me: AuthUser, blockerId: string, taskId: string | null) {
  await loadTask(me, blockerId);
  let cursor: string | null = blockerId;
  for (let i = 0; cursor && i < 100; i++) {
    if (cursor === taskId) throw new HttpError(400, 'Urutan tugas tidak boleh melingkar');
    const [t]: { next: string | null }[] = await db.select({ next: tasks.blockedByTaskId }).from(tasks).where(eq(tasks.id, cursor));
    cursor = t?.next ?? null;
  }
}

interface ContactContext {
  id: string;
  email: string | null;
  region_code: string | null;
  company: string | null;
  decision_role: string | null;
  vip: boolean;
  pinned: string | null;
  kota: string | null;
  phone: string | null;
  wa_status: string | null;
  email_status: string | null;
}

/** Info kontak untuk kartu tugas — hanya kontak yang boleh dilihat pengguna ini. */
async function contactContext(me: AuthUser, ids: string[]) {
  const out = new Map<string, ContactContext>();
  if (!ids.length || !me.permissions.has('contacts.view')) return out;
  const s = await smartSettings(me.workspaceId);
  const rows = await db
    .select({
      id: contacts.id,
      email: contacts.email,
      phone: contacts.phone,
      wa_status: sql<string | null>`(select i.wa_status from contact_insights i where i.contact_id = contacts.id)`,
      email_status: sql<string | null>`(select i.email_status from contact_insights i where i.contact_id = contacts.id)`,
      region_code: contacts.regionCode,
      company: contacts.company,
      decision_role: contacts.decisionRole,
      kota: sql<string | null>`contacts.custom_attrs ->> 'kota'`,
      vip: sql<boolean>`contacts.is_vip ${s.vipMinSpend == null ? sql`` : sql`or (select coalesce(sum(o.total), 0) from orders o where o.contact_id = contacts.id and o.status in ('paid','shipped','completed')) >= ${s.vipMinSpend}`}`,
      pinned: sql<string | null>`(select n.body from contact_notes n where n.contact_id = contacts.id and n.is_pinned order by n.updated_at desc limit 1)`,
    })
    .from(contacts)
    .where(and(inArray(contacts.id, ids), await contactScope(me)));
  for (const r of rows) out.set(r.id, r);
  return out;
}

export async function taskProductRoutes(app: FastifyInstance) {
  // ── Tugas & pengingat tindak lanjut ───────────────────────────────────────
  app.get('/tasks', async (req) => {
    const me = requirePerm(req, 'tasks.view');
    const q = z
      .object({
        scope: z.enum(['mine', 'all', 'team', 'department']).default('mine'),
        status: z.enum(['open', 'done', 'cancelled']).default('open'),
        contactId: z.string().optional(),
        /** Tab pintar (ADR-0031) */
        tab: z.enum(['focus', 'waiting', 'attention', 'backlog']).optional(),
        sort: z.enum(['due', 'smart']).default('due'),
      })
      .parse(req.query);
    const conds: (SQL | undefined)[] = [eq(tasks.workspaceId, me.workspaceId), eq(tasks.status, q.status)];
    if (q.contactId) conds.push(eq(tasks.contactId, q.contactId));
    if (q.scope === 'team' || q.scope === 'department') {
      requirePerm(req, q.scope === 'team' ? 'tasks.view_team' : 'tasks.view_department');
      // Tim = saya + seluruh bawahan (rantai atasan); Departemen = divisi saya (tugas berdepartemen atau milik anggota divisi)
      if (q.scope === 'team') {
        const ids = (await db.execute<{ id: string }>(sql`with recursive r(id) as (select ${me.id}::uuid union select u.id from users u join r on u.manager_id = r.id) select id from r`)).map((x) => x.id);
        conds.push(inArray(tasks.assigneeId, ids));
      } else {
        if (!me.divisionId) return [];
        conds.push(or(eq(tasks.departmentId, me.divisionId), sql`${tasks.assigneeId} in (select id from users where division_id = ${me.divisionId})`));
      }
    } else conds.push(q.scope === 'mine' ? or(eq(tasks.assigneeId, me.id), eq(tasks.createdBy, me.id)) : await taskScope(me));
    const rows = await db
      .select({
        id: tasks.id,
        title: tasks.title,
        notes: tasks.notes,
        dueAt: tasks.dueAt,
        scheduledStart: tasks.scheduledStart,
        scheduledEnd: tasks.scheduledEnd,
        status: tasks.status,
        contactId: tasks.contactId,
        conversationId: tasks.conversationId,
        assigneeId: tasks.assigneeId,
        assigneeName: users.name,
        contactName: contacts.name,
        contactPhone: contacts.phone,
        doneAt: tasks.doneAt,
        createdAt: tasks.createdAt,
        type: tasks.type,
        priority: tasks.priority,
        tags: tasks.tags,
        snoozeCount: tasks.snoozeCount,
        originalDueAt: tasks.originalDueAt,
        waitingSince: tasks.waitingSince,
        waitingOnContactId: tasks.waitingOnContactId,
        waitingOnLabel: tasks.waitingOnLabel,
        waitingUntil: tasks.waitingUntil,
        blockedByTaskId: tasks.blockedByTaskId,
        blockedByTitle: sql<string | null>`(select b.title from tasks b where b.id = tasks.blocked_by_task_id and b.status = 'open')`,
        recurrence: tasks.recurrence,
        sourceKind: tasks.sourceKind,
        sourceId: tasks.sourceId,
        sourceSystem: tasks.sourceSystem,
        sourceModel: tasks.sourceModel,
        sourceRef: tasks.sourceRef,
        sourceUrl: tasks.sourceUrl,
        departmentId: tasks.departmentId,
        workflowStatus: tasks.workflowStatus,
        slaDueAt: tasks.slaDueAt,
      })
      .from(tasks)
      .leftJoin(users, eq(users.id, tasks.assigneeId))
      .leftJoin(contacts, eq(contacts.id, tasks.contactId))
      .where(and(...conds))
      .orderBy(q.status === 'open' ? sql`${tasks.dueAt} asc nulls last` : desc(tasks.doneAt))
      .limit(q.tab || q.sort === 'smart' ? 1000 : 300);

    const info = await contactContext(me, [...new Set(rows.map((r) => r.contactId).filter((x): x is string => !!x))]);
    const now = new Date();
    const utcOffsetMinutes = utcOffsetOf(await workspaceTz(me.workspaceId), now);
    const items = rows.map((r) => {
      const c = r.contactId ? info.get(r.contactId) : undefined;
      const blocked = !!r.blockedByTitle;
      return {
        ...r,
        blocked,
        tabs: taskTabs({ status: r.status, dueAt: r.dueAt, waiting: !!r.waitingSince, waitingUntil: r.waitingUntil, blocked, snoozeCount: r.snoozeCount, priority: r.priority }, { now, utcOffsetMinutes }),
        score: priorityScore({ priority: r.priority, dueAt: r.dueAt, now, vip: c?.vip, decisionMaker: c?.decision_role === 'decision_maker' }),
        lateDays: r.status === 'open' && (r.originalDueAt ?? r.dueAt) ? Math.max(0, Math.floor((now.getTime() - (r.originalDueAt ?? r.dueAt)!.getTime()) / 86400_000)) : 0,
        contactEmail: c?.email ?? null,
        contactPreferredChannel: c ? preferredChannel(c, { waStatus: c.wa_status, emailStatus: c.email_status }) : null,
        contactRegionCode: c?.region_code ?? null,
        contactCity: c?.kota ?? null,
        companyName: c?.company ?? null,
        contactVip: c?.vip ?? false,
        contactRole: c?.decision_role ?? null,
        pinnedNote: c?.pinned ?? null,
      };
    });
    const filtered = q.tab ? items.filter((t) => t.tabs.includes(q.tab!)) : items;
    if (q.tab || q.sort === 'smart') filtered.sort((a, b) => b.score - a.score || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
    return filtered.slice(0, 300);
  });

  async function createTask(me: AuthUser, body: z.infer<typeof createSchema>) {
    // Menautkan tugas tidak boleh menjadi jalan melihat data di luar cakupan
    if (body.contactId) await assertContactAccess(me, body.contactId);
    let contactId = body.contactId ?? null;
    let conversationId = body.conversationId ?? null;
    // Isi otomatis dari konteks: percakapan, pesanan, atau deal
    if (conversationId) {
      const conv = await loadAccessibleConversation(me, conversationId);
      contactId ??= conv.contactId;
    }
    if (body.sourceKind && body.sourceId) {
      const table = body.sourceKind === 'order' ? orders : deals;
      const [src] = await db.select({ contactId: table.contactId }).from(table).where(and(eq(table.id, body.sourceId), eq(table.workspaceId, me.workspaceId)));
      if (!src) throw new HttpError(400, 'Sumber tugas tidak ditemukan');
      await assertContactAccess(me, src.contactId);
      contactId ??= src.contactId;
    }
    if (body.blockedByTaskId) await checkBlocker(me, body.blockedByTaskId, null);
    const [row] = await db
      .insert(tasks)
      .values({
        workspaceId: me.workspaceId,
        title: body.title,
        notes: body.notes ?? null,
        dueAt: body.dueAt ? new Date(body.dueAt) : null,
        contactId,
        conversationId,
        assigneeId: body.assigneeId ?? me.id,
        createdBy: me.id,
        type: body.type ?? null,
        priority: body.priority ?? 'normal',
        tags: body.tags ?? [],
        recurrence: body.recurrence ?? null,
        blockedByTaskId: body.blockedByTaskId ?? null,
        ...scheduleColumns(body.schedule ?? null),
        sourceKind: body.sourceKind && body.sourceId ? body.sourceKind : null,
        sourceId: body.sourceKind && body.sourceId ? body.sourceId : null,
      })
      .returning();
    return row!;
  }

  const createSchema = z.object({
    title: z.string().min(1).max(200),
    notes: z.string().max(4000).optional(),
    dueAt: z.iso.datetime({ offset: true }).optional(),
    contactId: z.string().uuid().optional(),
    conversationId: z.string().uuid().optional(),
    assigneeId: z.string().uuid().optional(),
    sourceKind: z.enum(['order', 'deal']).optional(),
    sourceId: z.string().uuid().optional(),
    ...taskFields,
  });

  app.post('/tasks', async (req) => {
    const me = requirePerm(req, 'tasks.create');
    return createTask(me, createSchema.parse(req.body));
  });

  /** "Kirim revisi @Andi #sales !tinggi besok 10:00" — tanpa AI. */
  app.post('/tasks/quick', async (req) => {
    const me = requirePerm(req, 'tasks.create');
    const b = z
      .object({ line: z.string().min(1).max(400), utcOffsetMinutes: z.number().int().min(-720).max(840).optional(), contactId: z.string().uuid().optional(), conversationId: z.string().uuid().optional(), assigneeId: z.string().uuid().optional(), dryRun: z.boolean().default(false) })
      .parse(req.body);
    const parsed = parseQuickTask(b.line, { now: new Date(), utcOffsetMinutes: b.utcOffsetMinutes ?? utcOffsetOf(await workspaceTz(me.workspaceId), new Date()) });
    let contactId = b.contactId;
    let candidates: { id: string; name: string | null }[] = [];
    if (!contactId && parsed.mention && me.permissions.has('contacts.view')) {
      const pattern = `%${parsed.mention.replace(/[%_\\]/g, '\\$&')}%`;
      candidates = await db
        .select({ id: contacts.id, name: contacts.name })
        .from(contacts)
        .where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), ilike(contacts.name, pattern), await contactScope(me)))
        .limit(8);
      const exact = candidates.filter((c) => c.name?.toLowerCase() === parsed.mention!.toLowerCase());
      // Hanya ditautkan bila tidak ambigu; sisanya dipilih pengguna
      contactId = (exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined)?.id;
    }
    if (b.dryRun) return { parsed, contactId: contactId ?? null, candidates, task: null };
    if (!parsed.title) throw new HttpError(400, 'Tulis judul tugas');
    const task = await createTask(me, {
      title: parsed.title.slice(0, 200),
      dueAt: parsed.dueAt ?? undefined,
      contactId,
      conversationId: b.conversationId,
      assigneeId: b.assigneeId,
      priority: parsed.priority,
      tags: parsed.tags.slice(0, 10),
      type: parsed.type,
    });
    return { parsed, contactId: task.contactId, candidates, task };
  });

  app.patch('/tasks/:id', async (req) => {
    const me = requirePerm(req, 'tasks.edit');
    const t = await loadTask(me, (req.params as { id: string }).id);
    const body = z
      .object({
        title: z.string().min(1).max(200).optional(),
        notes: z.string().max(4000).nullable().optional(),
        dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
        assigneeId: z.string().uuid().nullable().optional(),
        status: z.enum(['open', 'done', 'cancelled']).optional(),
        /** Papan kerja; selesai tetap lewat `status` */
        workflowStatus: z.enum(['todo', 'doing', 'blocked', 'review']).nullable().optional(),
        departmentId: z.string().uuid().nullable().optional(),
        contactId: z.string().uuid().nullable().optional(),
        /** Menunggu pihak lain; null = lanjut dikerjakan */
        waiting: z.object({ contactId: z.string().uuid().optional(), label: z.string().max(120).optional(), until: z.iso.datetime({ offset: true }) }).nullable().optional(),
        ...taskFields,
      })
      .parse(req.body);
    if (body.contactId) await assertContactAccess(me, body.contactId);
    if (body.blockedByTaskId) await checkBlocker(me, body.blockedByTaskId, t.id);
    if (body.waiting?.contactId) await assertContactAccess(me, body.waiting.contactId);
    await markActor('tasks', t.id, me.id);
    // Selesai, dijadwalkan ulang, atau mulai menunggu → pengingat lama tidak relevan
    if ((body.status && body.status !== 'open') || body.dueAt !== undefined || body.waiting !== undefined) await resolveGroup(`task%:${t.id}`);
    const dueAt = body.dueAt === undefined ? undefined : body.dueAt ? new Date(body.dueAt) : null;
    // Snooze = tenggat dimundurkan
    const snoozed = !!(dueAt && t.dueAt && dueAt > t.dueAt);
    const closing = body.status && body.status !== 'open';
    const waiting = closing || body.waiting === null
      ? { waitingSince: null, waitingOnContactId: null, waitingOnLabel: null, waitingUntil: null }
      : body.waiting
        ? { waitingSince: t.waitingSince ?? new Date(), waitingOnContactId: body.waiting.contactId ?? null, waitingOnLabel: body.waiting.label ?? null, waitingUntil: new Date(body.waiting.until), remindedAt: null }
        : {};
    const [row] = await db
      .update(tasks)
      .set({
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.assigneeId !== undefined ? { assigneeId: body.assigneeId } : {}),
        ...(body.contactId !== undefined ? { contactId: body.contactId } : {}),
        ...(body.workflowStatus !== undefined ? { workflowStatus: body.workflowStatus } : {}),
        ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.recurrence !== undefined ? { recurrence: body.recurrence } : {}),
        ...(body.blockedByTaskId !== undefined ? { blockedByTaskId: body.blockedByTaskId } : {}),
        ...(body.schedule !== undefined ? scheduleColumns(body.schedule) : {}),
        ...(dueAt !== undefined ? { dueAt, remindedAt: null } : {}),
        ...(snoozed ? { snoozeCount: t.snoozeCount + 1, originalDueAt: t.originalDueAt ?? t.dueAt } : {}),
        ...(body.status ? { status: body.status, doneAt: body.status === 'done' ? new Date() : null } : {}),
        ...waiting,
      })
      .where(eq(tasks.id, t.id))
      .returning();
    if (body.status === 'done' && t.status !== 'done') await spawnRecurrence(t.id);
    return row;
  });

  app.delete('/tasks/:id', async (req) => {
    const me = requirePerm(req, 'tasks.delete');
    const t = await loadTask(me, (req.params as { id: string }).id);
    await resolveGroup(`task%:${t.id}`);
    // Tugas dari pemicu otomatis dibatalkan (bukan dihapus) agar tidak dibuat ulang
    if (t.dedupeKey) await db.update(tasks).set({ status: 'cancelled' }).where(eq(tasks.id, t.id));
    else await db.delete(tasks).where(eq(tasks.id, t.id));
    return { ok: true };
  });

  // ── Katalog produk ────────────────────────────────────────────────────────
  const productBody = z.object({
    name: z.string().min(1).max(200),
    sku: z.string().max(60).nullable().optional(),
    type: z.enum(['physical', 'digital', 'service']).default('physical'),
    price: z.number().int().min(0).max(1_000_000_000_000),
    currency: z.string().length(3).default('IDR'),
    description: z.string().max(5000).nullable().optional(),
    images: z.array(attachmentSchema).max(8).default([]),
    stock: z.number().int().min(0).nullable().optional(),
    weightGrams: z.number().int().min(1).max(1_000_000).nullable().optional(),
    attributes: z.record(z.string(), z.string().max(200)).default({}),
    category: z.string().trim().max(80).nullable().optional(),
    brand: z.string().trim().max(80).nullable().optional(),
    keywords: z.string().trim().max(500).nullable().optional(),
    unit: z.string().trim().max(30).nullable().optional(),
    active: z.boolean().default(true),
  });
  /** Kolom yang dikirim ke klien (search_text hanya untuk indeks, besar & tak berguna di UI) */
  const { searchText: _omit, ...productCols } = getTableColumns(products);

  app.get('/products/categories', async (req) => {
    const me = requirePerm(req, 'catalog.view');
    const rows = await db.select({ name: products.category, n: sql<number>`count(*)::int` }).from(products).where(and(eq(products.workspaceId, me.workspaceId), isNotNull(products.category))).groupBy(products.category).orderBy(asc(products.category));
    return rows.filter((r) => r.name);
  });

  app.get('/products', async (req) => {
    const me = requirePerm(req, 'catalog.view');
    const q = z.object({ q: z.string().max(100).optional(), category: z.string().max(80).optional(), active: z.enum(['true', 'false', 'all']).default('all') }).parse(req.query);
    const conds: (SQL | undefined)[] = [eq(products.workspaceId, me.workspaceId)];
    if (q.active !== 'all') conds.push(eq(products.active, q.active === 'true'));
    if (q.q?.trim()) {
      const t = `%${q.q.trim().replace(/[%_]/g, '\\$&')}%`;
      conds.push(ilike(products.searchText, t));
    }
    if (q.category) conds.push(q.category === '__none' ? isNull(products.category) : eq(products.category, q.category));
    return db.select(productCols).from(products).where(and(...conds)).orderBy(asc(products.name)).limit(500);
  });

  app.post('/products', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const body = productBody.parse(req.body);
    try {
      const [row] = await db.insert(products).values({ ...body, sku: body.sku || null, workspaceId: me.workspaceId }).returning();
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'SKU sudah dipakai');
      throw err;
    }
  });

  app.patch('/products/:id', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const { id } = req.params as { id: string };
    const body = productBody.partial().parse(req.body);
    const [row] = await db
      .update(products)
      .set({ ...body, ...(body.sku !== undefined ? { sku: body.sku || null } : {}), updatedAt: new Date() })
      .where(and(eq(products.id, id), eq(products.workspaceId, me.workspaceId)))
      .returning();
    if (!row) throw new HttpError(404, 'Produk tidak ditemukan');
    return row;
  });

  app.delete('/products/:id', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const { id } = req.params as { id: string };
    await db.delete(products).where(and(eq(products.id, id), eq(products.workspaceId, me.workspaceId)));
    return { ok: true };
  });
}
