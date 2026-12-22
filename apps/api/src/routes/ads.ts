/** Integrasi iklan (Meta CAPI, TikTok Events API), biaya iklan manual, dan ROAS (Fase 31, ADR-0039). Semua kredensial opsional. */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { adConversions, adSpend } from '@omni/db';
import { requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';
import { sendTestEvent, type MetaAdsCfg, type TiktokAdsCfg } from '../services/ad-conversions.ts';
import { loadIntegration, maskKey, removeIntegration, saveIntegration } from '../services/integrations-store.ts';

const PLATFORMS = ['meta', 'tiktok', 'google', 'other'] as const;
const PAID = sql.raw(`('paid','shipped','completed')`);
const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });

/** Murni: baris CSV "YYYY-MM-DD,platform,kampanye,jumlah" (kampanye boleh kosong). Mengembalikan baris sah + galat per baris. */
export function parseSpendCsv(text: string) {
  const rows: { day: string; platform: (typeof PLATFORMS)[number]; campaign: string; amount: number }[] = [];
  const errors: { line: number; error: string }[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || /^tanggal|^date/i.test(line)) return;
    const [day, platform, campaign = '', amt = ''] = line.split(/[,;\t]/).map((x) => x.trim());
    const amount = Number((amt || '').replace(/[^\d]/g, ''));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || Number.isNaN(Date.parse(day!))) return void errors.push({ line: i + 1, error: 'Tanggal harus YYYY-MM-DD' });
    if (!(PLATFORMS as readonly string[]).includes((platform ?? '').toLowerCase())) return void errors.push({ line: i + 1, error: 'Platform: meta, tiktok, google, other' });
    if (!amount || amount > 10_000_000_000) return void errors.push({ line: i + 1, error: 'Jumlah tidak valid' });
    rows.push({ day: day!, platform: platform!.toLowerCase() as (typeof PLATFORMS)[number], campaign: campaign.slice(0, 120), amount });
  });
  return { rows, errors };
}

export async function adsRoutes(app: FastifyInstance) {
  app.get('/integrations/ads', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const [m, t] = await Promise.all([loadIntegration<MetaAdsCfg>(me.workspaceId, 'meta_ads'), loadIntegration<TiktokAdsCfg>(me.workspaceId, 'tiktok_ads')]);
    return {
      meta: { configured: !!m?.accessToken, accessToken: maskKey(m?.accessToken), datasetId: m?.datasetId ?? '', wabaId: m?.wabaId ?? '', apiVersion: m?.apiVersion ?? 'v21.0', testEventCode: m?.testEventCode ?? '', enabled: !!m?.enabled },
      tiktok: { configured: !!t?.accessToken, accessToken: maskKey(t?.accessToken), eventSourceId: t?.eventSourceId ?? '', testEventCode: t?.testEventCode ?? '', enabled: !!t?.enabled },
    };
  });
  app.put('/integrations/meta-ads', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const b = z.object({ accessToken: z.string().trim().max(600).optional(), datasetId: z.string().trim().regex(/^\d{5,30}$/, 'Dataset/Pixel ID berupa angka').optional(), wabaId: z.string().trim().regex(/^\d{5,30}$/).or(z.literal('')).optional(), apiVersion: z.string().regex(/^v\d{1,2}\.\d$/).optional(), testEventCode: z.string().max(40).optional(), enabled: z.boolean().optional(), baseUrl: z.string().max(100).optional() }).parse(req.body);
    await saveIntegration<Record<string, unknown>>(me.workspaceId, 'meta_ads', b, ['accessToken'], me.id);
    await audit(actor(me), 'integration.save', 'integration', null, null, { provider: 'meta_ads', tokenChanged: !!b.accessToken, enabled: b.enabled }, req.ip);
    return { ok: true };
  });
  app.put('/integrations/tiktok-ads', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const b = z.object({ accessToken: z.string().trim().max(600).optional(), eventSourceId: z.string().trim().max(60).optional(), testEventCode: z.string().max(40).optional(), enabled: z.boolean().optional(), baseUrl: z.string().max(100).optional() }).parse(req.body);
    await saveIntegration<Record<string, unknown>>(me.workspaceId, 'tiktok_ads', b, ['accessToken'], me.id);
    await audit(actor(me), 'integration.save', 'integration', null, null, { provider: 'tiktok_ads', tokenChanged: !!b.accessToken, enabled: b.enabled }, req.ip);
    return { ok: true };
  });
  app.delete('/integrations/:p(meta-ads|tiktok-ads)', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await removeIntegration(me.workspaceId, (req.params as { p: string }).p === 'meta-ads' ? 'meta_ads' : 'tiktok_ads');
    return { ok: true };
  });
  app.post('/integrations/ads/test', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const { platform } = z.object({ platform: z.enum(['meta', 'tiktok']) }).parse(req.body);
    return sendTestEvent(me.workspaceId, platform, randomUUID());
  });
  app.get('/ads/conversions', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    return db.select({ id: adConversions.id, platform: adConversions.platform, eventName: adConversions.eventName, status: adConversions.status, httpStatus: adConversions.httpStatus, error: adConversions.error, value: adConversions.value, createdAt: adConversions.createdAt }).from(adConversions).where(eq(adConversions.workspaceId, me.workspaceId)).orderBy(desc(adConversions.createdAt)).limit(30);
  });

  // ── Biaya iklan ─────────────────────────────────────────────────────────
  app.get('/ads/spend', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const from = new Date(Date.now() - q.days * 86400_000).toISOString().slice(0, 10);
    return db.select().from(adSpend).where(and(eq(adSpend.workspaceId, me.workspaceId), gte(adSpend.day, from))).orderBy(desc(adSpend.day), adSpend.platform).limit(500);
  });
  const one = z.object({ day: z.iso.date(), platform: z.enum(PLATFORMS), campaign: z.string().trim().max(120).default(''), amount: z.number().int().min(1).max(10_000_000_000), note: z.string().max(200).optional() });
  async function upsert(me: AuthUser, rows: z.infer<typeof one>[]) {
    for (const r of rows) await db.insert(adSpend).values({ workspaceId: me.workspaceId, ...r, createdBy: me.id }).onConflictDoUpdate({ target: [adSpend.workspaceId, adSpend.day, adSpend.platform, adSpend.campaign], set: { amount: r.amount, note: r.note ?? null } });
  }
  app.post('/ads/spend', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const b = one.parse(req.body);
    await upsert(me, [b]);
    return { ok: true };
  });
  /** Tempel CSV: tanggal,platform,kampanye,jumlah — baris salah dilaporkan, baris benar tetap disimpan */
  app.post('/ads/spend/import', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const { csv } = z.object({ csv: z.string().max(200_000) }).parse(req.body);
    const { rows, errors } = parseSpendCsv(csv);
    if (rows.length > 2000) throw new HttpError(400, 'Maksimum 2.000 baris sekali impor');
    await upsert(me, rows);
    return { imported: rows.length, errors: errors.slice(0, 20), errorCount: errors.length };
  });
  app.delete('/ads/spend/:id', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    await db.delete(adSpend).where(and(eq(adSpend.id, (req.params as { id: string }).id.replace(/[^0-9a-f-]/gi, '')), eq(adSpend.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  /** ROAS: biaya (input) vs omzet pesanan dibayar dari kontak yang sentuhan pertamanya dari platform itu */
  app.get('/analytics/roas', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const ws = me.workspaceId;
    const fromTs = new Date(Date.now() - q.days * 86400_000).toISOString();
    const fromDay = fromTs.slice(0, 10);
    const spend = await db.execute<{ platform: string; spend: number }>(sql`select platform, sum(amount)::bigint::float as spend from ad_spend where workspace_id=${ws} and day >= ${fromDay} group by platform`);
    const rev = await db.execute<{ platform: string; orders: number; buyers: number; revenue: number }>(sql`
      select case
          when c.first_touch->>'type' = 'ctwa' then 'meta'
          when lower(coalesce(c.first_touch->'utm'->>'source','')) ~ 'tiktok' then 'tiktok'
          when lower(coalesce(c.first_touch->'utm'->>'source','')) ~ '(facebook|instagram|^fb$|^ig$|meta)' then 'meta'
          when lower(coalesce(c.first_touch->'utm'->>'source','')) ~ 'google' then 'google'
          else 'lainnya' end as platform,
        count(*)::int as orders, count(distinct o.contact_id)::int as buyers, coalesce(sum(o.total),0)::bigint::float as revenue
      from orders o join contacts c on c.id = o.contact_id
      where o.workspace_id=${ws} and o.status in ${PAID} and o.paid_at >= ${fromTs} group by 1`);
    const camp = await db.execute<{ platform: string; campaign: string; spend: number }>(sql`select platform, campaign, sum(amount)::bigint::float as spend from ad_spend where workspace_id=${ws} and day >= ${fromDay} and campaign <> '' group by 1,2 order by spend desc limit 20`);
    const names = new Set([...spend.map((s) => s.platform), ...rev.map((r) => r.platform)]);
    const rows = [...names].map((p) => {
      const s = spend.find((x) => x.platform === p)?.spend ?? 0;
      const r = rev.find((x) => x.platform === p);
      return { platform: p, spend: s, revenue: r?.revenue ?? 0, orders: r?.orders ?? 0, buyers: r?.buyers ?? 0, roas: s > 0 ? Math.round(((r?.revenue ?? 0) / s) * 100) / 100 : null, cac: s > 0 && r?.buyers ? Math.round(s / r.buyers) : null };
    }).sort((a, b) => b.spend - a.spend);
    const totalSpend = rows.reduce((a, r) => a + r.spend, 0);
    const attributed = rows.filter((r) => r.platform !== 'lainnya').reduce((a, r) => a + r.revenue, 0);
    return { days: q.days, rows, campaigns: camp, totalSpend, attributedRevenue: attributed, roas: totalSpend > 0 ? Math.round((attributed / totalSpend) * 100) / 100 : null };
  });
}
