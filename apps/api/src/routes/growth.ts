/** Tahapan customer, CSAT, dan laporan sumber (Fase 29, ADR-0037). Semua dihitung langsung dari data yang ada. */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DORMANT_DAYS, deriveStage } from '@omni/shared';
import { contacts, conversations, leadStatuses, messages, orders } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { assertContactAccess } from '../services/scope.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const PAID = sql.raw(`('paid','shipped','completed')`);

export async function growthRoutes(app: FastifyInstance) {
  app.get('/contacts/:id/stage', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const id = (req.params as { id: string }).id;
    if (!UUID.test(id)) throw new HttpError(404, 'Kontak tidak ditemukan');
    const [c] = await db.select({ id: contacts.id, leadStatusId: contacts.leadStatusId }).from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.deletedAt)));
    if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
    await assertContactAccess(me, c.id);
    const [isCust] = c.leadStatusId ? await db.select({ v: leadStatuses.isCustomer }).from(leadStatuses).where(eq(leadStatuses.id, c.leadStatusId)) : [];
    const [m] = await db
      .select({ hasInbound: sql<boolean>`bool_or(${messages.direction}='in')`, last: sql<Date | null>`max(${messages.createdAt})` })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(and(eq(conversations.contactId, c.id), eq(messages.isPrivateNote, false)));
    const ords = await db.select({ number: orders.number, status: orders.status }).from(orders).where(eq(orders.contactId, c.id));
    const unpaid = ords.find((o) => o.status === 'confirmed' || o.status === 'draft');
    return deriveStage({ hasInbound: !!m?.hasInbound, paidOrders: ords.filter((o) => ['paid', 'shipped', 'completed'].includes(o.status)).length, isCustomerStatus: !!isCust?.v, lastActivityAt: m?.last ? new Date(m.last) : null, unpaidOrderNumber: unpaid?.number ?? null });
  });

  /** Corong Visitor → Lead → Buyer + kontak yang perlu disapa ulang */
  app.get('/analytics/stages', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const ws = me.workspaceId;
    const rows = await db.execute<{ stage: string; n: number; dormant: number }>(sql`
      with f as (
        select c.id,
          (exists (select 1 from messages m join conversations v on v.id = m.conversation_id where v.contact_id = c.id and m.direction = 'in')) as has_in,
          (exists (select 1 from orders o where o.contact_id = c.id and o.status in ${PAID}) or coalesce(ls.is_customer, false)) as buyer,
          (select max(m.created_at) from messages m join conversations v on v.id = m.conversation_id where v.contact_id = c.id and m.is_private_note = false) as last_at
        from contacts c left join lead_statuses ls on ls.id = c.lead_status_id
        where c.workspace_id = ${ws} and c.deleted_at is null and c.merged_into_id is null and c.is_group = false
      ), s as (select *, case when buyer then 'buyer' when has_in then 'lead' else 'visitor' end as stage from f)
      select stage, count(*)::int as n,
        count(*) filter (where last_at is not null and last_at < now() - (case stage when 'buyer' then ${DORMANT_DAYS.buyer} when 'lead' then ${DORMANT_DAYS.lead} else ${DORMANT_DAYS.visitor} end || ' days')::interval)::int as dormant
      from s group by stage`);
    const by = Object.fromEntries(rows.map((r) => [r.stage, r]));
    const pick = (k: string) => ({ count: by[k]?.n ?? 0, dormant: by[k]?.dormant ?? 0 });
    return { visitor: pick('visitor'), lead: pick('lead'), buyer: pick('buyer') };
  });

  app.get('/analytics/csat', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const from = new Date(Date.now() - q.days * 86400_000).toISOString();
    const ws = me.workspaceId;
    const [t] = await db.execute<{ sent: number; answered: number; avg: number | null }>(sql`select count(*)::int sent, count(*) filter (where status='answered')::int answered, round(avg(score)::numeric, 2)::float avg from csat_responses where workspace_id=${ws} and sent_at >= ${from}`);
    const dist = await db.execute<{ score: number; n: number }>(sql`select score, count(*)::int n from csat_responses where workspace_id=${ws} and status='answered' and sent_at >= ${from} group by score`);
    const byAgent = await db.execute<{ id: string | null; name: string | null; answered: number; avg: number }>(sql`select u.id, u.name, count(*)::int answered, round(avg(c.score)::numeric,2)::float avg from csat_responses c left join users u on u.id = c.agent_id where c.workspace_id=${ws} and c.status='answered' and c.sent_at >= ${from} group by u.id, u.name order by avg desc`);
    const byHandler = await db.execute<{ handled_by: string | null; answered: number; avg: number }>(sql`select handled_by, count(*)::int answered, round(avg(score)::numeric,2)::float avg from csat_responses where workspace_id=${ws} and status='answered' and sent_at >= ${from} group by handled_by`);
    const recent = await db.execute<{ score: number; comment: string; at: string; conversation_id: string }>(sql`select score, comment, answered_at at, conversation_id from csat_responses where workspace_id=${ws} and status='answered' and comment is not null and sent_at >= ${from} order by answered_at desc limit 10`);
    return { days: q.days, sent: t?.sent ?? 0, answered: t?.answered ?? 0, avg: t?.avg ?? null, responseRate: t?.sent ? Math.round(((t.answered ?? 0) / t.sent) * 100) : null, distribution: [1, 2, 3, 4, 5].map((s) => ({ score: s, count: dist.find((d) => d.score === s)?.n ?? 0 })), byAgent, byHandler, recent };
  });

  /** Sumber kontak (iklan CTWA / tautan / organik) beserta omzet pesanan dibayar */
  app.get('/analytics/sources', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const from = new Date(Date.now() - q.days * 86400_000).toISOString();
    const ws = me.workspaceId;
    const rows = await db.execute<{ type: string; label: string; leads: number; buyers: number; revenue: number }>(sql`
      select coalesce(c.first_touch->>'type','tidak diketahui') as type,
        coalesce(c.first_touch->>'headline', c.first_touch->'utm'->>'campaign', c.first_touch->>'sourceId', '—') as label,
        count(distinct c.id)::int as leads,
        count(distinct o.contact_id)::int as buyers,
        coalesce(sum(o.total),0)::bigint::float as revenue
      from contacts c left join orders o on o.contact_id = c.id and o.status in ${PAID}
      where c.workspace_id = ${ws} and c.deleted_at is null and c.is_group = false and c.created_at >= ${from}
      group by 1, 2 order by leads desc limit 50`);
    return { days: q.days, rows };
  });
}
