/** Tiket & komplain (Fase 30, ADR-0038): daftar, detail + riwayat, buat manual, ubah status/penanggung jawab, komentar. */
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_STATUSES, isTicketOpen, ticketNumber } from '@omni/shared';
import { contacts, conversations, ticketEvents, tickets, users } from '@omni/db';
import { loadAccessibleConversation, requirePerm, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { assertCanBulkExport, sendCsv } from '../services/csv-export.ts';
import { notifyLater } from '../services/notifications.ts';
import { conversationScope } from '../services/scope.ts';
import { createTicket, slaDueAt } from '../services/tickets.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const idOf = (req: { params: unknown }) => {
  const id = (req.params as { id: string }).id;
  if (!UUID.test(id)) throw new HttpError(404, 'Tiket tidak ditemukan');
  return id;
};

/** Tiket tanpa percakapan terlihat semua pemegang izin; yang berpercakapan mengikuti cakupan data & channel pengguna. */
async function visibility(me: AuthUser): Promise<SQL | undefined> {
  const chIds = await visibleChannelIds(me);
  const scope = await conversationScope(me);
  const convOk = and(inArray(conversations.channelId, chIds.length ? chIds : ['00000000-0000-0000-0000-000000000000']), scope);
  return or(isNull(tickets.conversationId), convOk);
}

const row = {
  id: tickets.id, seq: tickets.seq, title: tickets.title, description: tickets.description, category: tickets.category, priority: tickets.priority, status: tickets.status,
  assigneeId: tickets.assigneeId, conversationId: tickets.conversationId, contactId: tickets.contactId, dueAt: tickets.dueAt, resolvedAt: tickets.resolvedAt, source: tickets.source, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt,
  contactName: contacts.name, assigneeName: users.name,
};
const shape = (r: { seq: number; status: string; dueAt: Date | null } & Record<string, unknown>) => ({ ...r, number: ticketNumber(r.seq), overdue: isTicketOpen(r.status) && !!r.dueAt && r.dueAt.getTime() < Date.now() });

export async function ticketRoutes(app: FastifyInstance) {
  const base = () => db.select(row).from(tickets).leftJoin(conversations, eq(conversations.id, tickets.conversationId)).leftJoin(contacts, eq(contacts.id, tickets.contactId)).leftJoin(users, eq(users.id, tickets.assigneeId));

  app.get('/tickets/export', async (req, reply) => {
    const me = requirePerm(req, 'tickets.export');
    assertCanBulkExport(me);
    const rows = await db
      .select({ nomor: tickets.seq, judul: tickets.title, kategori: tickets.category, prioritas: tickets.priority, status: tickets.status, kontak: contacts.name, telepon: contacts.phone, penanggung_jawab: users.name, tenggat: tickets.dueAt, selesai: tickets.resolvedAt, dibuat: tickets.createdAt })
      .from(tickets)
      .leftJoin(contacts, eq(contacts.id, tickets.contactId))
      .leftJoin(users, eq(users.id, tickets.assigneeId))
      .where(eq(tickets.workspaceId, me.workspaceId))
      .orderBy(desc(tickets.createdAt))
      .limit(50_000);
    return sendCsv(req, reply, me, 'tiket', 'ticket', ['nomor', 'judul', 'kategori', 'prioritas', 'status', 'kontak', 'telepon', 'penanggung_jawab', 'tenggat', 'selesai', 'dibuat'], rows);
  });

  app.get('/tickets', async (req) => {
    const me = requirePerm(req, 'tickets.view');
    const q = z.object({ status: z.string().optional(), mine: z.coerce.boolean().optional(), priority: z.enum(TICKET_PRIORITIES).optional(), q: z.string().max(80).optional() }).parse(req.query);
    const conds: (SQL | undefined)[] = [eq(tickets.workspaceId, me.workspaceId), await visibility(me)];
    if (q.status === 'active') conds.push(inArray(tickets.status, ['open', 'in_progress', 'waiting']));
    else if (q.status && (TICKET_STATUSES as readonly string[]).includes(q.status)) conds.push(eq(tickets.status, q.status));
    if (q.mine) conds.push(eq(tickets.assigneeId, me.id));
    if (q.priority) conds.push(eq(tickets.priority, q.priority));
    if (q.q) conds.push(or(ilike(tickets.title, `%${q.q}%`), ilike(contacts.name, `%${q.q}%`), sql`('TKT-' || lpad(${tickets.seq}::text, 4, '0')) ilike ${`%${q.q}%`}`));
    const rows = await base().where(and(...conds)).orderBy(sql`case ${tickets.priority} when 'urgent' then 0 when 'high' then 1 else 2 end`, desc(tickets.createdAt)).limit(200);
    return rows.map(shape);
  });

  app.get('/tickets/summary', async (req) => {
    const me = requirePerm(req, 'tickets.view');
    const rows = await db.select({ status: tickets.status, assigneeId: tickets.assigneeId, dueAt: tickets.dueAt }).from(tickets).leftJoin(conversations, eq(conversations.id, tickets.conversationId)).where(and(eq(tickets.workspaceId, me.workspaceId), await visibility(me)));
    const active = rows.filter((r) => isTicketOpen(r.status));
    return { active: active.length, overdue: active.filter((r) => r.dueAt && r.dueAt.getTime() < Date.now()).length, mine: active.filter((r) => r.assigneeId === me.id).length, unassigned: active.filter((r) => !r.assigneeId).length, resolved: rows.length - active.length };
  });

  app.get('/conversations/:id/tickets', async (req) => {
    const me = requirePerm(req, 'tickets.view');
    const id = (req.params as { id: string }).id;
    await loadAccessibleConversation(me, id);
    return (await base().where(and(eq(tickets.workspaceId, me.workspaceId), eq(tickets.conversationId, id))).orderBy(desc(tickets.createdAt))).map(shape);
  });

  app.get('/tickets/:id', async (req) => {
    const me = requirePerm(req, 'tickets.view');
    const [t] = await base().where(and(eq(tickets.id, idOf(req)), eq(tickets.workspaceId, me.workspaceId), await visibility(me)));
    if (!t) throw new HttpError(404, 'Tiket tidak ditemukan');
    const events = await db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id)).orderBy(desc(ticketEvents.createdAt)).limit(100);
    return { ...shape(t), events };
  });

  app.post('/tickets', async (req) => {
    const me = requirePerm(req, 'tickets.manage');
    const b = z.object({ conversationId: z.string().regex(UUID).optional(), title: z.string().trim().min(3).max(200), description: z.string().max(2000).optional(), category: z.enum(TICKET_CATEGORIES).default('lainnya'), priority: z.enum(TICKET_PRIORITIES).default('normal'), assigneeId: z.string().regex(UUID).nullable().optional() }).parse(req.body);
    let contactId: string | null = null;
    if (b.conversationId) contactId = (await loadAccessibleConversation(me, b.conversationId)).contactId;
    if (b.assigneeId) {
      const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, b.assigneeId), eq(users.workspaceId, me.workspaceId)));
      if (!u) throw new HttpError(400, 'Penanggung jawab tidak ditemukan');
    }
    const t = await createTicket({ workspaceId: me.workspaceId, conversationId: b.conversationId, contactId, title: b.title, description: b.description, category: b.category, priority: b.priority, assigneeId: b.assigneeId ?? me.id, source: 'manual', actor: { id: me.id, name: me.name } });
    return { ...t, number: ticketNumber(t.seq) };
  });

  app.patch('/tickets/:id', async (req) => {
    const me = requirePerm(req, 'tickets.manage');
    const id = idOf(req);
    const b = z.object({ status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(TICKET_PRIORITIES).optional(), category: z.enum(TICKET_CATEGORIES).optional(), assigneeId: z.string().regex(UUID).nullable().optional(), title: z.string().trim().min(3).max(200).optional() }).parse(req.body);
    const [cur] = await db.select().from(tickets).where(and(eq(tickets.id, id), eq(tickets.workspaceId, me.workspaceId)));
    if (!cur) throw new HttpError(404, 'Tiket tidak ditemukan');
    if (cur.conversationId) await loadAccessibleConversation(me, cur.conversationId);
    const set: Partial<typeof tickets.$inferInsert> = { updatedAt: new Date() };
    const ev: { type: string; data: Record<string, unknown> }[] = [];
    if (b.status && b.status !== cur.status) {
      set.status = b.status;
      set.resolvedAt = isTicketOpen(b.status) ? null : (cur.resolvedAt ?? new Date());
      ev.push({ type: 'status', data: { from: cur.status, to: b.status } });
    }
    if (b.priority && b.priority !== cur.priority) {
      set.priority = b.priority;
      set.dueAt = await slaDueAt(me.workspaceId, b.priority, cur.createdAt);
      ev.push({ type: 'priority', data: { from: cur.priority, to: b.priority } });
    }
    if (b.category) set.category = b.category;
    if (b.title) set.title = b.title;
    if (b.assigneeId !== undefined && b.assigneeId !== cur.assigneeId) {
      if (b.assigneeId) {
        const [u] = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.id, b.assigneeId), eq(users.workspaceId, me.workspaceId)));
        if (!u) throw new HttpError(400, 'Penanggung jawab tidak ditemukan');
        ev.push({ type: 'assign', data: { to: u.name } });
        if (b.assigneeId !== me.id) notifyLater({ workspaceId: me.workspaceId, type: 'ticket.assigned', userIds: [b.assigneeId], actorId: me.id, title: `Tiket ${ticketNumber(cur.seq)}: ${cur.title}`, body: `Ditugaskan oleh ${me.name}`, link: '/tickets', conversationId: cur.conversationId });
      } else ev.push({ type: 'assign', data: { to: null } });
      set.assigneeId = b.assigneeId;
    }
    if (ev.length === 0 && Object.keys(set).length === 1) throw new HttpError(400, 'Tidak ada perubahan');
    const [t] = await db.update(tickets).set(set).where(eq(tickets.id, id)).returning();
    for (const e of ev) await db.insert(ticketEvents).values({ ticketId: id, actorId: me.id, actorName: me.name, type: e.type, data: e.data });
    return { ...t!, number: ticketNumber(t!.seq) };
  });

  app.post('/tickets/:id/comments', async (req) => {
    const me = requirePerm(req, 'tickets.manage');
    const id = idOf(req);
    const { text } = z.object({ text: z.string().trim().min(1).max(2000) }).parse(req.body);
    const [cur] = await db.select().from(tickets).where(and(eq(tickets.id, id), eq(tickets.workspaceId, me.workspaceId)));
    if (!cur) throw new HttpError(404, 'Tiket tidak ditemukan');
    if (cur.conversationId) await loadAccessibleConversation(me, cur.conversationId);
    const [e] = await db.insert(ticketEvents).values({ ticketId: id, actorId: me.id, actorName: me.name, type: 'comment', data: { text } }).returning();
    await db.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, id));
    return e;
  });
}
