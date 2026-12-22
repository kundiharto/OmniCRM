/**
 * Tracker website (Fase 30, ADR-0038): satu <script>, sumber kunjungan, perjalanan visit → klik CTA → form → chat → pembeli,
 * event kustom (≤10 properti bertipe). Kunci tracker publik per workspace (bukan rahasia; hanya bisa MENULIS event).
 */
import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BUILTIN_EVENTS, EVENT_NAME_RE, classifyVisit, sanitizeProps } from '@omni/shared';
import { trackerEvents, workspaces } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';

const PAID = sql.raw(`('paid','shipped','completed')`);
const baseUrl = (req: { protocol: string; headers: { host?: string } }) => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.headers.host}`).replace(/\/$/, '');

async function trackerKey(workspaceId: string) {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const cur = (w?.settings as { trackerKey?: string } | undefined)?.trackerKey;
  if (cur) return cur;
  const key = randomBytes(15).toString('base64url');
  await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ trackerKey: key })}::jsonb` }).where(eq(workspaces.id, workspaceId));
  return key;
}
async function workspaceByKey(key: string) {
  if (!/^[A-Za-z0-9_-]{20}$/.test(key)) return null;
  const [w] = await db.select({ id: workspaces.id }).from(workspaces).where(sql`${workspaces.settings}->>'trackerKey' = ${key}`);
  return w?.id ?? null;
}

/** Bagian publik: skrip + penerima event (CORS terbuka, hanya-tulis, dibatasi laju). */
export async function trackerPublicRoutes(app: FastifyInstance) {
  app.addContentTypeParser('text/plain', { parseAs: 'string', bodyLimit: 10_000 }, (_r, body, done) => {
    try { done(null, JSON.parse(String(body))); } catch { done(null, {}); }
  });
  app.options('/tracker/*', async (req, reply) => reply.header('access-control-allow-origin', req.headers.origin ?? '*').header('access-control-allow-headers', 'content-type').header('access-control-allow-methods', 'POST,OPTIONS').code(204).send());

  app.get('/tracker/:file', async (req, reply) => {
    const file = (req.params as { file: string }).file;
    reply.header('content-type', 'application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('access-control-allow-origin', '*');
    const key = file.replace(/\.js$/, '');
    if (!file.endsWith('.js') || !(await workspaceByKey(key))) return '/* tracker tidak ditemukan */';
    return trackerScript(key, baseUrl(req));
  });

  app.post('/tracker/:key/e', { logLevel: 'warn' }, async (req, reply) => {
    reply.header('access-control-allow-origin', req.headers.origin ?? '*');
    const wsId = await workspaceByKey((req.params as { key: string }).key);
    if (!wsId) throw new HttpError(404, 'Tracker tidak ditemukan');
    const b = z.object({ vid: z.string().regex(/^[0-9a-f-]{36}$/i), event: z.string().regex(EVENT_NAME_RE), url: z.string().max(600).optional(), referrer: z.string().max(600).optional(), props: z.unknown().optional() }).parse(req.body);
    const k = `rate:trk:${req.ip}:${Math.floor(Date.now() / 60000)}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, 60);
    if (n > 240) throw new HttpError(429, 'Terlalu banyak event');
    const p = sanitizeProps(b.props);
    if (!p.ok) throw new HttpError(400, p.error);
    const host = (() => { try { return b.url ? new URL(b.url).hostname : undefined; } catch { return undefined; } })();
    const c = classifyVisit({ url: b.url, referrer: b.referrer, host });
    let path: string | null = null;
    try { path = b.url ? new URL(b.url).pathname.slice(0, 200) : null; } catch { /* abaikan */ }
    await db.insert(trackerEvents).values({ workspaceId: wsId, visitorId: b.vid.toLowerCase(), event: b.event, url: b.url?.split('#')[0]?.slice(0, 600), path, referrer: b.referrer?.slice(0, 600), source: c.source, utm: c.utm, props: p.props });
    return { ok: true };
  });
}

/** Bagian ber-login: konfigurasi snippet & laporan. */
export async function trackerAdminRoutes(app: FastifyInstance) {
  app.get('/tracker/config', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const key = await trackerKey(me.workspaceId);
    const src = `${baseUrl(req)}/tracker/${key}.js`;
    return { key, scriptUrl: src, snippet: `<script src="${src}" async></script>` };
  });

  app.get('/analytics/funnel', async (req) => {
    const me = requirePerm(req, 'analytics.view');
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    const from = new Date(Date.now() - q.days * 86400_000).toISOString();
    const ws = me.workspaceId;
    const [t] = await db.execute<{ visitors: number; engaged: number; chatted: number; buyers: number }>(sql`
      with v as (select visitor_id, bool_or(event in ('cta_click','form_submit')) engaged, max(contact_id::text)::uuid contact_id from tracker_events where workspace_id=${ws} and created_at >= ${from} group by visitor_id)
      select count(*)::int visitors, count(*) filter (where engaged)::int engaged, count(*) filter (where contact_id is not null)::int chatted,
        count(*) filter (where exists (select 1 from orders o where o.contact_id = v.contact_id and o.status in ${PAID}))::int buyers from v`);
    const bySource = await db.execute<{ source: string; visitors: number; chatted: number; buyers: number }>(sql`
      with v as (select visitor_id, (array_agg(source order by created_at))[1] source, max(contact_id::text)::uuid contact_id from tracker_events where workspace_id=${ws} and created_at >= ${from} group by visitor_id)
      select source, count(*)::int visitors, count(*) filter (where contact_id is not null)::int chatted,
        count(*) filter (where exists (select 1 from orders o where o.contact_id = v.contact_id and o.status in ${PAID}))::int buyers from v group by source order by visitors desc`);
    const topPages = await db.execute<{ path: string; views: number; visitors: number }>(sql`select coalesce(path,'/') path, count(*)::int views, count(distinct visitor_id)::int visitors from tracker_events where workspace_id=${ws} and event='pageview' and created_at >= ${from} group by 1 order by views desc limit 10`);
    const events = await db.execute<{ event: string; n: number; visitors: number }>(sql`select event, count(*)::int n, count(distinct visitor_id)::int visitors from tracker_events where workspace_id=${ws} and created_at >= ${from} group by event order by n desc limit 20`);
    const perDay = await db.execute<{ day: string; visitors: number; events: number }>(sql`select to_char(date_trunc('day', created_at), 'YYYY-MM-DD') as day, count(distinct visitor_id)::int visitors, count(*)::int events from tracker_events where workspace_id=${ws} and created_at >= ${from} group by 1 order by 1`);
    const steps = [
      { key: 'visitors', label: 'Kunjungan (pengunjung unik)', n: t?.visitors ?? 0 },
      { key: 'engaged', label: 'Klik CTA / kirim form', n: t?.engaged ?? 0 },
      { key: 'chatted', label: 'Memulai chat', n: t?.chatted ?? 0 },
      { key: 'buyers', label: 'Membeli (pesanan dibayar)', n: t?.buyers ?? 0 },
    ];
    return { days: q.days, steps, bySource, topPages, events, perDay, builtin: BUILTIN_EVENTS };
  });
}

function trackerScript(key: string, base: string) {
  return `(function(){if(window.omni&&window.omni.__t)return;var B=${JSON.stringify(base)},K=${JSON.stringify(key)},LS=window.localStorage,VK='omni_vid';
function uid(){if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();return'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return(c==='x'?r:r&3|8).toString(16)})}
var vid=null;try{vid=LS.getItem(VK)}catch(e){}if(!vid||!/^[0-9a-f-]{36}$/i.test(vid)){vid=uid();try{LS.setItem(VK,vid)}catch(e){}}
function send(ev,props){try{var body=JSON.stringify({vid:vid,event:ev,url:location.href,referrer:document.referrer||undefined,props:props});
fetch(B+'/tracker/'+K+'/e',{method:'POST',headers:{'content-type':'text/plain'},body:body,keepalive:true,mode:'cors'}).catch(function(){})}catch(e){}}
function track(name,props){if(!/^[a-z][a-z0-9_]{1,39}$/.test(name)){if(window.console)console.warn('omni.track: nama event harus snake_case');return}send(name,props)}
window.omni={__t:1,track:track,visitorId:vid};
var last=null;function pv(){if(last===location.href)return;last=location.href;send('pageview')}
pv();var ps=history.pushState;history.pushState=function(){var r=ps.apply(this,arguments);setTimeout(pv,0);return r};window.addEventListener('popstate',function(){setTimeout(pv,0)});
document.addEventListener('click',function(e){var t=e.target&&e.target.closest?e.target.closest('[data-omni-cta],a[href*="wa.me"],a[href*="api.whatsapp.com"]'):null;if(!t)return;
send('cta_click',{label:String(t.getAttribute('data-omni-cta')||t.textContent||'').trim().slice(0,80)})},true);
document.addEventListener('submit',function(e){var f=e.target;if(!f||!f.tagName)return;send('form_submit',{form:String(f.id||f.getAttribute('name')||'form').slice(0,80)})},true);
})();`;
}
