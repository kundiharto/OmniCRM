/**
 * Live Chat Website (Fase 30, ADR-0038): channel `web`. Widget <script> publik + API pengunjung ber-token.
 * Tanpa cookie & tanpa akun; pengunjung = identitas channel `visitorId` (uuid dari localStorage), token = HMAC(visitorId).
 * Pesan masuk memakai ingestInbound yang sama dengan channel lain (AI, routing, Jam Kerja AI, tiket, CSAT ikut otomatis).
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { channels, contactIdentities, contacts, conversations, messages, trackerEvents } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';
import { getChannel, ingestInbound } from '../services/ingest.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface LivechatCfg { title: string; greeting: string; color: string; position: 'left' | 'right'; requireName: boolean; allowedOrigins: string[]; offlineNote: string }
export const LIVECHAT_DEFAULTS: LivechatCfg = { title: 'Chat dengan kami', greeting: 'Halo! Ada yang bisa kami bantu?', color: '#4f46e5', position: 'right', requireName: false, allowedOrigins: [], offlineNote: '' };

function mac(visitorId: string) {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY belum diset');
  const key = createHmac('sha256', Buffer.from(raw, 'base64')).update('livechat-visitor').digest();
  return createHmac('sha256', key).update(visitorId).digest('base64url').slice(0, 32);
}
export const visitorToken = (channelId: string, visitorId: string) => `${visitorId}.${mac(`${channelId}.${visitorId}`)}`;
function readToken(channelId: string, token: string): string | null {
  const [vid, sig, extra] = String(token ?? '').split('.');
  if (extra !== undefined || !vid || !UUID.test(vid) || !sig) return null;
  const a = Buffer.from(mac(`${channelId}.${vid}`));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b) ? vid : null;
}

export const cfgOf = (settings: Record<string, any>): LivechatCfg => ({ ...LIVECHAT_DEFAULTS, ...(settings?.livechat ?? {}) });

async function limit(key: string, max: number, windowSec: number) {
  const k = `rate:lc:${key}:${Math.floor(Date.now() / (windowSec * 1000))}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, windowSec);
  if (n > max) throw new HttpError(429, 'Terlalu banyak pesan. Coba lagi sebentar.');
}

async function loadWebChannel(channelId: string) {
  if (!UUID.test(channelId)) throw new HttpError(404, 'Channel tidak ditemukan');
  const ch = await getChannel(channelId);
  if (!ch || ch.type !== 'web') throw new HttpError(404, 'Channel tidak ditemukan');
  return ch;
}

/** CORS: bila daftar origin kosong → semua origin; selain itu hanya yang terdaftar. */
function cors(req: FastifyRequest, reply: FastifyReply, cfg: LivechatCfg) {
  const origin = req.headers.origin;
  if (cfg.allowedOrigins.length && origin && !cfg.allowedOrigins.includes(origin)) throw new HttpError(403, 'Origin tidak diizinkan');
  reply.header('access-control-allow-origin', cfg.allowedOrigins.length && origin ? origin : '*').header('vary', 'origin').header('access-control-allow-headers', 'content-type').header('access-control-allow-methods', 'GET,POST,OPTIONS');
}

async function identityOf(channelId: string, visitorId: string) {
  const [i] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, channelId), eq(contactIdentities.identifier, visitorId)));
  return i;
}

const view = (m: typeof messages.$inferSelect) => ({ id: m.id, from: m.direction === 'in' ? 'visitor' : m.senderType === 'ai' ? 'ai' : 'staff', text: m.body ?? '', at: m.createdAt.toISOString() });

async function conversationMessages(channelId: string, visitorId: string, after?: Date, outOnly = false) {
  const idn = await identityOf(channelId, visitorId);
  if (!idn) return [];
  const rows = await db
    .select({ m: messages })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.identityId, idn.id), eq(messages.isPrivateNote, false), isNull(messages.deletedAt), isNull(messages.trashedAt), eq(messages.kind, 'text'), after ? sql`date_trunc('milliseconds', ${messages.createdAt}) > ${after.toISOString()}::timestamptz` : undefined, outOnly ? eq(messages.direction, 'out') : undefined))
    .orderBy(asc(messages.createdAt))
    .limit(100);
  return rows.map((r) => view(r.m)).filter((m) => m.text);
}

export async function livechatRoutes(app: FastifyInstance) {
  app.options('/livechat/*', async (req, reply) => reply.header('access-control-allow-origin', req.headers.origin ?? '*').header('access-control-allow-headers', 'content-type').header('access-control-allow-methods', 'GET,POST,OPTIONS').header('access-control-max-age', '600').code(204).send());

  app.post('/livechat/:channelId/session', { logLevel: 'warn' }, async (req, reply) => {
    const ch = await loadWebChannel((req.params as { channelId: string }).channelId);
    const cfg = cfgOf(ch.settings as Record<string, any>);
    cors(req, reply, cfg);
    await limit(`s:${req.ip}`, 60, 60);
    const b = z.object({ visitorId: z.string().regex(UUID).optional() }).parse(req.body ?? {});
    const visitorId = b.visitorId ?? randomUUID();
    return { visitorId, token: visitorToken(ch.id, visitorId), config: { title: cfg.title, greeting: cfg.greeting, color: cfg.color, position: cfg.position, requireName: cfg.requireName }, messages: await conversationMessages(ch.id, visitorId) };
  });

  app.post('/livechat/:channelId/messages', { logLevel: 'warn', bodyLimit: 20_000 }, async (req, reply) => {
    const ch = await loadWebChannel((req.params as { channelId: string }).channelId);
    const cfg = cfgOf(ch.settings as Record<string, any>);
    cors(req, reply, cfg);
    const b = z.object({ token: z.string().max(200), text: z.string().trim().min(1).max(2000), name: z.string().trim().max(80).optional(), email: z.string().trim().email().max(120).optional().or(z.literal('')), phone: z.string().trim().regex(/^\+?\d{6,16}$/).optional().or(z.literal('')), pageUrl: z.string().max(500).optional(), referrer: z.string().max(500).optional() }).parse(req.body);
    const visitorId = readToken(ch.id, b.token);
    if (!visitorId) throw new HttpError(401, 'Sesi tidak valid');
    await Promise.all([limit(`v:${visitorId}`, 20, 60), limit(`ip:${req.ip}`, 120, 60)]);
    const id = randomUUID();
    await ingestInbound({
      channelId: ch.id,
      externalId: `web-${id}`,
      identifier: visitorId,
      replyAddress: visitorId,
      displayName: b.name || `Pengunjung ${visitorId.slice(0, 4)}`,
      fromMe: false,
      text: b.text,
      timestamp: Date.now(),
      ...(b.email ? { email: b.email } : {}),
      ...(b.phone ? { phone: b.phone.replace(/^\+/, '') } : {}),
      meta: { pageUrl: b.pageUrl, referrer: b.referrer },
    });
    // Tautkan jejak tracker anonim pengunjung ini ke kontaknya
    const idn = await identityOf(ch.id, visitorId);
    if (idn) await db.update(trackerEvents).set({ contactId: idn.contactId }).where(and(eq(trackerEvents.workspaceId, ch.workspaceId), eq(trackerEvents.visitorId, visitorId), isNull(trackerEvents.contactId)));
    return { ok: true, id };
  });

  app.get('/livechat/:channelId/messages', { logLevel: 'warn' }, async (req, reply) => {
    const ch = await loadWebChannel((req.params as { channelId: string }).channelId);
    cors(req, reply, cfgOf(ch.settings as Record<string, any>));
    const q = z.object({ token: z.string().max(200), after: z.string().datetime().optional() }).parse(req.query);
    const visitorId = readToken(ch.id, q.token);
    if (!visitorId) throw new HttpError(401, 'Sesi tidak valid');
    await limit(`p:${visitorId}`, 60, 60);
    return { messages: await conversationMessages(ch.id, visitorId, q.after ? new Date(q.after) : undefined, true) };
  });

  app.get('/livechat/:channelId/widget.js', async (req, reply) => {
    const { channelId } = req.params as { channelId: string };
    reply.header('content-type', 'application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('access-control-allow-origin', '*');
    if (!UUID.test(channelId)) return '/* channel tidak ditemukan */';
    const ch = await getChannel(channelId);
    if (!ch || ch.type !== 'web') return '/* channel tidak ditemukan */';
    return widgetScript(ch.id, `${(process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.headers.host}`).replace(/\/$/, '')}`);
  });
}

/** Widget vanilla JS (tanpa dependensi). Teks pesan selalu lewat textContent (anti-XSS). Konfigurasi diambil saat sesi dibuka. */
function widgetScript(channelId: string, base: string) {
  return `(function(){if(window.__omniChat)return;window.__omniChat=1;
var B=${JSON.stringify(base)},C=${JSON.stringify(channelId)},LS=window.localStorage,VK='omni_vid',TK='omni_tok_'+C,S={open:false,msgs:{},last:null,cfg:null,tok:null,vid:null,unread:0};
function el(t,s,x){var e=document.createElement(t);if(s)e.style.cssText=s;if(x)e.textContent=x;return e}
function api(p,o){o=o||{};return fetch(B+'/livechat/'+C+p,{method:o.method||'GET',headers:o.body?{'content-type':'application/json'}:undefined,body:o.body?JSON.stringify(o.body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Gagal');return j})})}
function vid(){var v=null;try{v=LS.getItem(VK)}catch(e){}return v&&/^[0-9a-f-]{36}$/i.test(v)?v:null}
var root=el('div','position:fixed;bottom:20px;z-index:2147483000;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif');root.id='omni-livechat';
var btn=el('button','border:0;cursor:pointer;color:#fff;border-radius:999px;padding:12px 18px;font:600 14px system-ui;box-shadow:0 6px 20px rgba(0,0,0,.2)','Chat');btn.setAttribute('aria-label','Buka live chat');
var badge=el('span','display:none;margin-left:8px;background:#ef4444;color:#fff;border-radius:999px;padding:0 6px;font-size:11px');btn.appendChild(badge);
var panel=el('div','display:none;flex-direction:column;width:min(360px,calc(100vw - 24px));height:min(520px,calc(100vh - 100px));background:#fff;border:1px solid #e2e8f0;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.22);overflow:hidden;margin-bottom:10px');
var head=el('div','color:#fff;padding:12px 14px;font-weight:600;display:flex;justify-content:space-between;align-items:center');var title=el('span');var x=el('button','background:none;border:0;color:#fff;font-size:20px;cursor:pointer;line-height:1','\\u00d7');x.setAttribute('aria-label','Tutup');head.appendChild(title);head.appendChild(x);
var list=el('div','flex:1;overflow-y:auto;padding:12px;background:#f8fafc');
var pre=el('div','display:none;padding:10px 12px;border-top:1px solid #e2e8f0;background:#fff');var nm=el('input','width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:8px;margin-bottom:6px');nm.placeholder='Nama Anda';var em=el('input','width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:8px');em.placeholder='Email atau nomor WhatsApp (opsional)';pre.appendChild(nm);pre.appendChild(em);
var form=el('form','display:flex;gap:8px;padding:10px;border-top:1px solid #e2e8f0;background:#fff');var inp=el('input','flex:1;border:1px solid #cbd5e1;border-radius:8px;padding:9px;font:inherit');inp.placeholder='Tulis pesan\\u2026';inp.maxLength=2000;var send=el('button','border:0;color:#fff;border-radius:8px;padding:0 14px;font-weight:600;cursor:pointer','Kirim');send.type='submit';form.appendChild(inp);form.appendChild(send);
panel.appendChild(head);panel.appendChild(list);panel.appendChild(pre);panel.appendChild(form);root.appendChild(panel);root.appendChild(btn);
function add(m){if(S.msgs[m.id])return;S.msgs[m.id]=1;var me=m.from==='visitor';var b=el('div','max-width:82%;margin:4px 0;padding:8px 11px;border-radius:12px;white-space:pre-wrap;word-break:break-word;'+(me?'margin-left:auto;color:#fff;background:'+S.cfg.color:'background:#fff;border:1px solid #e2e8f0;color:#0f172a'),m.text);list.appendChild(b);list.scrollTop=list.scrollHeight;if(m.at&&(!S.last||m.at>S.last))S.last=m.at;if(!me&&!S.open&&m.id!=='greet'){S.unread++;badge.textContent=S.unread;badge.style.display='inline-block'}}
function poll(){if(!S.tok)return;api('/messages?token='+encodeURIComponent(S.tok)+(S.last?'&after='+encodeURIComponent(S.last):'')).then(function(j){j.messages.forEach(add)}).catch(function(){})}
function init(){api('/session',{method:'POST',body:vid()?{visitorId:vid()}:{}}).then(function(j){S.cfg=j.config;S.tok=j.token;S.vid=j.visitorId;try{LS.setItem(VK,j.visitorId);LS.setItem(TK,j.token)}catch(e){}
root.style[S.cfg.position==='left'?'left':'right']='20px';root.style.textAlign=S.cfg.position==='left'?'left':'right';btn.style.background=S.cfg.color;head.style.background=S.cfg.color;send.style.background=S.cfg.color;title.textContent=S.cfg.title;
if(!j.messages.length)add({id:'greet',from:'staff',text:S.cfg.greeting});j.messages.forEach(add);if(S.cfg.requireName&&!j.messages.length)pre.style.display='block';
document.body.appendChild(root);setInterval(function(){if(S.open||document.visibilityState==='visible')poll()},S.open?3000:3000)}).catch(function(){})}
function toggle(o){S.open=o;panel.style.display=o?'flex':'none';btn.style.display=o?'none':'inline-block';if(o){S.unread=0;badge.style.display='none';inp.focus();list.scrollTop=list.scrollHeight}}
btn.onclick=function(){toggle(true)};x.onclick=function(){toggle(false)};
form.onsubmit=function(e){e.preventDefault();var t=inp.value.trim();if(!t)return;if(S.cfg.requireName&&pre.style.display!=='none'&&!nm.value.trim()){nm.focus();return}
var body={token:S.tok,text:t,pageUrl:location.href,referrer:document.referrer||undefined};if(nm.value.trim())body.name=nm.value.trim();var c=em.value.trim();if(c){if(/@/.test(c))body.email=c;else if(/^\\+?\\d{6,16}$/.test(c.replace(/[\\s-]/g,'')))body.phone=c.replace(/[\\s-]/g,'')}
inp.value='';add({id:'l'+Date.now(),from:'visitor',text:t});pre.style.display='none';api('/messages',{method:'POST',body:body}).catch(function(err){add({id:'e'+Date.now(),from:'staff',text:'Pesan belum terkirim: '+err.message})})};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();})();`;
}

/** Pengaturan widget untuk admin (ber-login): konfigurasi efektif + snippet pemasangan. */
export async function livechatAdminRoutes(app: FastifyInstance) {
  app.get('/channels/:id/livechat', async (req) => {
    const me = requirePerm(req, 'channels.configure');
    const id = (req.params as { id: string }).id;
    const [ch] = UUID.test(id) ? await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.workspaceId, me.workspaceId))) : [];
    if (!ch || ch.type !== 'web') throw new HttpError(404, 'Channel tidak ditemukan');
    const base = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.headers.host}`).replace(/\/$/, '');
    const src = `${base}/livechat/${ch.id}/widget.js`;
    return { config: cfgOf(ch.settings as Record<string, any>), scriptUrl: src, snippet: `<script src="${src}" async></script>` };
  });
}
