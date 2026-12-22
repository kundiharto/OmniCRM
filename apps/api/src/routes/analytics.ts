import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { visibleChannelIds, requirePerm } from '../auth.ts';
import { db } from '../context.ts';
import { scopeUserIds } from '../services/scope.ts';

/**
 * Fase 15: Analitik & atribusi omzet (ADR-0020 §6, ADR-0022 §7).
 * Semua angka dihitung langsung dari data (tanpa tabel agregat) untuk rentang tanggal terpilih.
 */
const PAID = sql.raw(`('paid','shipped','completed')`);

export async function analyticsRoutes(app: FastifyInstance) {
  app.get('/analytics/overview', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const ws = me.workspaceId;
    const from = new Date(Date.now() - q.days * 86400_000).toISOString();
    const chIds = await visibleChannelIds(me);
    // Cakupan terbatas: kinerja staf & omzet hanya dari staf dalam cakupan; atribusi tingkat workspace disembunyikan
    const scoped = await scopeUserIds(me);
    const ids = scoped ? sql.join(scoped.map((i) => sql`${i}::uuid`), sql`, `) : null;
    const byCreator = ids ? sql`and o.created_by in (${ids})` : sql``;
    const byUser = ids ? sql`and u.id in (${ids})` : sql``;
    const chFilter = chIds.length ? sql`in ${chIds}` : sql`in ('00000000-0000-0000-0000-000000000000'::uuid)`;

    // ── Ringkasan ──
    const [kpi] = await db.execute<Record<string, number>>(sql`
      select
        (select count(*) from conversations v where v.workspace_id = ${ws} and v.channel_id ${chFilter} and v.created_at >= ${from} and not v.quarantined)::int as new_conversations,
        (select count(*) from messages m where m.workspace_id = ${ws} and m.channel_id ${chFilter} and m.created_at >= ${from} and m.direction = 'in')::int as inbound,
        (select count(*) from messages m where m.workspace_id = ${ws} and m.channel_id ${chFilter} and m.created_at >= ${from} and m.direction = 'out' and not m.is_private_note)::int as outbound,
        (select coalesce(sum(total),0) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.created_at >= ${from} ${byCreator})::bigint as revenue,
        (select count(*) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.created_at >= ${from} ${byCreator})::int as paid_orders,
        (select coalesce(sum(total),0) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.created_at >= ${from} and o.attribution is not null ${byCreator})::bigint as attributed_revenue,
        (select count(*) from spam_events e where e.workspace_id = ${ws} and e.created_at >= ${from})::int as spam_blocked`);

    // ── Atribusi per kampanye (blast) ──
    const campaignsRows = await db.execute<Record<string, unknown>>(sql`
      with sent as (
        select (m.meta->>'campaignId')::uuid as cid, m.conversation_id, m.created_at, m.delivery_status
        from messages m where m.workspace_id = ${ws} and m.meta ? 'campaignId' and m.created_at >= ${from}
      )
      select c.id, c.name, c.status,
        count(s.*)::int as sent,
        count(*) filter (where s.delivery_status in ('delivered','read'))::int as delivered,
        count(*) filter (where s.delivery_status = 'read')::int as read,
        count(*) filter (where exists (select 1 from messages r where r.conversation_id = s.conversation_id and r.direction = 'in' and r.created_at > s.created_at and r.created_at < s.created_at + interval '3 days'))::int as replied,
        (select count(*) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.attribution->>'type' = 'campaign' and o.attribution->>'id' = c.id::text)::int as orders,
        (select coalesce(sum(o.total),0) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.attribution->>'type' = 'campaign' and o.attribution->>'id' = c.id::text)::bigint as revenue,
        (select count(*) from deals d where d.workspace_id = ${ws} and d.status = 'won' and d.attribution->>'type' = 'campaign' and d.attribution->>'id' = c.id::text)::int as won_deals
      from campaigns c join sent s on s.cid = c.id
      where c.workspace_id = ${ws}
      group by c.id order by revenue desc, sent desc limit 50`);

    // ── Atribusi per aturan siklus hidup ──
    const lifecycleRows = await db.execute<Record<string, unknown>>(sql`
      with sent as (
        select (m.meta->>'lifecycleRuleId')::uuid as rid, m.conversation_id, m.created_at, m.delivery_status
        from messages m where m.workspace_id = ${ws} and m.meta ? 'lifecycleRuleId' and m.created_at >= ${from}
      )
      select l.id, l.name, l.mode,
        count(s.*)::int as sent,
        count(*) filter (where s.delivery_status in ('delivered','read'))::int as delivered,
        count(*) filter (where exists (select 1 from messages r where r.conversation_id = s.conversation_id and r.direction = 'in' and r.created_at > s.created_at and r.created_at < s.created_at + interval '3 days'))::int as replied,
        (select count(*) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.attribution->>'type' = 'lifecycle' and o.attribution->>'id' = l.id::text)::int as orders,
        (select coalesce(sum(o.total),0) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.attribution->>'type' = 'lifecycle' and o.attribution->>'id' = l.id::text)::bigint as revenue
      from lifecycle_rules l join sent s on s.rid = l.id
      where l.workspace_id = ${ws}
      group by l.id order by revenue desc, sent desc limit 50`);

    // ── Waktu respons pertama: pesan pelanggan yang membuka "giliran" → balasan staf pertama sesudahnya ──
    const frt = sql`
      with turns as (
        select m.id, m.conversation_id, m.channel_id, m.created_at,
               lag(m.direction) over (partition by m.conversation_id order by m.created_at) as prev_dir
        from messages m
        join conversations v on v.id = m.conversation_id
        where m.workspace_id = ${ws} and m.channel_id ${chFilter} and m.is_private_note = false and m.created_at >= ${from} and not v.quarantined
      ),
      starts as (select * from turns where prev_dir is distinct from 'in' and id in (select id from messages where direction = 'in')),
      replies as (
        select s.channel_id, s.conversation_id,
               r.sender_id,
               extract(epoch from (r.created_at - s.created_at)) as secs
        from starts s
        join lateral (
          select r.created_at, r.sender_id from messages r
          where r.conversation_id = s.conversation_id and r.direction = 'out' and r.sender_type = 'user' and r.created_at > s.created_at and r.is_private_note = false
          order by r.created_at limit 1
        ) r on true
      )`;
    const agents = await db.execute<Record<string, unknown>>(sql`
      ${frt}
      select u.id, u.name,
        (select count(*) from conversations v where v.assignee_id = u.id and v.channel_id ${chFilter} and v.last_message_at >= ${from})::int as conversations,
        (select count(*) from messages m where m.sender_id = u.id and m.created_at >= ${from} and m.direction = 'out' and not m.is_private_note)::int as messages,
        (select percentile_cont(0.5) within group (order by secs) from replies where sender_id = u.id)::int as frt_median_s,
        (select count(*) from replies where sender_id = u.id)::int as responses,
        (select percentile_cont(0.5) within group (order by extract(epoch from (v.resolved_at - v.opened_at))) from conversations v where v.assignee_id = u.id and v.resolved_at >= ${from} and v.resolved_at > v.opened_at)::int as resolution_median_s,
        (select count(*) from conversations v where v.assignee_id = u.id and v.resolved_at >= ${from})::int as resolved,
        (select coalesce(sum(d.value),0) from deals d where d.owner_id = u.id and d.status = 'won' and d.closed_at >= ${from})::bigint as won_value,
        (select coalesce(sum(o.total),0) from orders o where o.created_by = u.id and o.status in ${PAID} and o.created_at >= ${from})::bigint as order_value
      from users u where u.workspace_id = ${ws} and u.active ${byUser}
      order by 9 desc, 10 desc, 3 desc`);
    const channelsRows = await db.execute<Record<string, unknown>>(sql`
      ${frt}
      select c.id, c.name, c.type,
        (select count(*) from conversations v where v.channel_id = c.id and v.created_at >= ${from} and not v.quarantined)::int as new_conversations,
        (select count(*) from messages m where m.channel_id = c.id and m.created_at >= ${from} and m.direction = 'in')::int as inbound,
        (select percentile_cont(0.5) within group (order by secs) from replies where channel_id = c.id)::int as frt_median_s,
        (select percentile_cont(0.5) within group (order by extract(epoch from (v.resolved_at - v.opened_at))) from conversations v where v.channel_id = c.id and v.resolved_at >= ${from} and v.resolved_at > v.opened_at)::int as resolution_median_s,
        (select coalesce(sum(o.total),0) from orders o join conversations v on v.id = o.conversation_id where v.channel_id = c.id and o.status in ${PAID} and o.created_at >= ${from})::bigint as revenue,
        (select count(*) from spam_events e where e.channel_id = c.id and e.created_at >= ${from})::int as spam_blocked
      from channels c where c.workspace_id = ${ws} and c.id ${chFilter}
      order by new_conversations desc`);
    // Tren harian (pesan masuk & omzet)
    const trend = await db.execute<Record<string, unknown>>(sql`
      select d::date::text as day,
        (select count(*) from messages m where m.workspace_id = ${ws} and m.channel_id ${chFilter} and m.direction = 'in' and m.created_at >= d and m.created_at < d + interval '1 day')::int as inbound,
        (select coalesce(sum(total),0) from orders o where o.workspace_id = ${ws} and o.status in ${PAID} and o.created_at >= d and o.created_at < d + interval '1 day' ${byCreator})::bigint as revenue
      from generate_series(date_trunc('day', ${from}::timestamptz), date_trunc('day', now()), interval '1 day') d`);

    const num = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+$/.test(v) && k !== 'day' ? Number(v) : v])));
    return { days: q.days, kpi: num([kpi as Record<string, unknown>])[0], campaigns: scoped ? [] : num(campaignsRows), lifecycle: scoped ? [] : num(lifecycleRows), agents: num(agents), channels: num(channelsRows), trend: num(trend) };
  });
}
