import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { apiKeys, apiRequestLog, groupModerationActions, groupRules, waLinks, webhookDeliveries, webhooks } from '@omni/db';
import { decrypt, encrypt, newToken, sha256 } from '@omni/server';
import { visibleChannelIds, requirePerm, type AuthUser } from '../auth.ts';
import { mayRepresentUsers } from '../api-v1/acting-user.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';
import { reinvite, syncModeratedGroups } from '../services/groups.ts';
import { getChannel } from '../services/ingest.ts';
import { WEBHOOK_EVENTS, queueTestDelivery, webhookPolicy } from '../services/webhooks.ts';
import { HOOK_EVENTS, createHook, deleteHook, deliveryOut, hookOut, ownHook, pingHook, replayDelivery, rotateHookSecret, updateHook } from '../services/webhooks-v1.ts';
import { API_V1_SCOPE_KEYS, WEBHOOK_V1_EVENTS } from '@omni/shared';
import { evaluatePolicy } from '@omni/server';
import { normalizePhone } from './contacts.ts';

export const API_SCOPES = [
  'messages:send',
  'contacts:read',
  'contacts:write',
  'conversations:read',
  'broadcasts:write',
  'groups:read',
  'groups:write',
  'numbers:check',
  'otp:send',
  'deals:read',
  'tasks:read',
  'orders:read',
  'bookings:read',
  'tickets:read',
  'webhooks:manage',
] as const;
/** Satu kunci bisa dipakai di /api/v1 dan /public/v1 (lama); scope keduanya digabung. */
const ALL_SCOPES = [...new Set<string>([...API_V1_SCOPE_KEYS, ...API_SCOPES])] as [string, ...string[]];
const DEFAULT_RATE = Math.min(1200, Math.max(10, Number(process.env.API_RATE_LIMIT_DEFAULT) || 120));

const webhookBody = z.object({
  url: z.url().refine((u) => /^https?:\/\//.test(u), 'URL harus http(s)'),
  events: z.array(z.enum([...WEBHOOK_EVENTS, '*'])).min(1),
  active: z.boolean().optional(),
});

/** Validasi awal URL webhook terhadap kebijakan egress (pemeriksaan final tetap saat kirim, dengan DNS pinning). */
export function assertWebhookUrl(raw: string) {
  const u = new URL(raw);
  const literal = /^[\d.]+$|^\[?[0-9a-f:]+\]?$/i.test(u.hostname) ? [u.hostname.replace(/^\[|\]$/g, '')] : [];
  const d = evaluatePolicy(u, literal, webhookPolicy());
  if (!d.allow && literal.length) throw new HttpError(400, `URL webhook ditolak kebijakan jaringan: ${d.reason}`);
  if (u.protocol === 'http:' && webhookPolicy().mode === 'public_only') throw new HttpError(400, 'URL webhook harus HTTPS');
}

export async function createWebhook(workspaceId: string, body: z.infer<typeof webhookBody>) {
  assertWebhookUrl(body.url);
  const secret = `whsec_${newToken(24)}`;
  const [row] = await db.insert(webhooks).values({ workspaceId, url: body.url, events: body.events, secretEnc: encrypt(secret), active: body.active ?? true }).returning();
  return { ...publicWebhook(row!), secret };
}

export const publicWebhook = (w: typeof webhooks.$inferSelect) => {
  const { secretEnc: _s, ...rest } = w;
  return rest;
};

export { webhookBody };

const linkBody = z.object({
  label: z.string().min(1).max(80),
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/i, 'Kode: huruf/angka/-/_ (2–40)').transform((s) => s.toLowerCase()),
  channelId: z.string().nullable().optional(),
  phone: z.string().max(30),
  text: z.string().max(500).default(''),
  utm: z.object({ source: z.string().max(60).optional(), medium: z.string().max(60).optional(), campaign: z.string().max(80).optional(), content: z.string().max(80).optional(), term: z.string().max(80).optional() }).default({}),
  widget: z.object({ position: z.enum(['left', 'right']).default('right'), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#25D366'), greeting: z.string().max(140).optional() }).default({ position: 'right', color: '#25D366' }),
});

export function waLinkUrl(l: { phone: string; text: string; code: string }) {
  const text = `${l.text}${l.text ? ' ' : ''}#ref:${l.code}`;
  return `https://wa.me/${l.phone}?text=${encodeURIComponent(text)}`;
}

const ruleSet = z.object({
  links: z.object({ enabled: z.boolean(), allowDomains: z.array(z.string().max(100)).max(100).default([]) }).optional(),
  repeat: z.object({ enabled: z.boolean(), windowMinutes: z.number().int().min(1).max(1440).default(10), maxSame: z.number().int().min(1).max(20).default(2) }).optional(),
  flood: z.object({ enabled: z.boolean(), perMinute: z.number().int().min(3).max(120).default(8) }).optional(),
  forwarded: z.object({ enabled: z.boolean() }).optional(),
  keywords: z.object({ enabled: z.boolean(), words: z.array(z.string().max(60)).max(200).default([]) }).optional(),
  profanity: z.object({ enabled: z.boolean() }).optional(),
  newMember: z.object({ enabled: z.boolean(), hours: z.number().int().min(1).max(168).default(24) }).optional(),
});

const publicKey = ({ hash: _h, assertionSecretEnc: _s, ...k }: typeof apiKeys.$inferSelect) => k;
function newIntegration(me: AuthUser, clientId?: string | null) {
  if (!mayRepresentUsers(me)) throw new HttpError(403, 'Kunci integrasi bisa mewakili semua user, jadi hanya admin penuh yang boleh membuat atau menggantinya');
  const secret = `omni_sign_${newToken(32)}`;
  return { secret, cols: { actorMode: 'assertion' as const, clientId: clientId ?? randomUUID(), assertionSecretEnc: encrypt(secret) } };
}

export async function integrationRoutes(app: FastifyInstance) {
  // ── API key ──
  app.get('/api-keys', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const rows = await db.select().from(apiKeys).where(eq(apiKeys.workspaceId, me.workspaceId)).orderBy(desc(apiKeys.createdAt));
    return { scopes: ALL_SCOPES, defaultRateLimit: DEFAULT_RATE, keys: rows.map(publicKey) };
  });

  app.post('/api-keys', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const body = z
      .object({
        name: z.string().min(1).max(80),
        scopes: z.array(z.enum(ALL_SCOPES)).min(1),
        ipAllowlist: z.array(z.string().max(64)).max(50).default([]),
        rateLimitPerMinute: z.number().int().min(10).max(1200).default(DEFAULT_RATE),
        expiresInDays: z.number().int().min(1).max(3650).nullable().default(null),
        /** assertion = kunci integrasi: tiap permintaan membawa bukti user bertanda tangan (ADR-0050) */
        actorMode: z.enum(['creator', 'assertion']).default('creator'),
      })
      .parse(req.body);
    const integration = body.actorMode === 'assertion' ? newIntegration(me) : null;
    const key = `omni_live_${newToken(24)}`;
    const [row] = await db
      .insert(apiKeys)
      .values({
        workspaceId: me.workspaceId,
        name: body.name,
        prefix: key.slice(0, 16),
        hash: sha256(key),
        scopes: body.scopes,
        ipAllowlist: body.ipAllowlist,
        rateLimitPerMinute: body.rateLimitPerMinute,
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 86400_000) : null,
        createdBy: me.id,
        ...(integration?.cols ?? {}),
      })
      .returning();
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'api_key.create', 'api_key', row!.id, null, { name: body.name, scopes: body.scopes, actorMode: body.actorMode }, req.ip);
    return { ...publicKey(row!), key, ...(integration ? { assertionSecret: integration.secret } : {}) }; // ditampilkan sekali
  });

  /** Ganti kunci: kunci baru dengan pengaturan sama, kunci lama langsung dicabut */
  app.post('/api-keys/:id/rotate', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const id = z.uuid().parse((req.params as { id: string }).id);
    const key = `omni_live_${newToken(24)}`;
    let secret: string | undefined;
    const row = await db.transaction(async (tx) => {
      const [old] = await tx.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, id), eq(apiKeys.workspaceId, me.workspaceId), isNull(apiKeys.revokedAt))).returning();
      if (!old) throw new HttpError(404, 'API key tidak ditemukan atau sudah dicabut');
      // Rahasia bukti user ikut diganti, sedangkan client_id tetap agar deduplikasi & rekonsiliasi tidak terputus
      const integration = old.actorMode === 'assertion' ? newIntegration(me, old.clientId) : null;
      secret = integration?.secret;
      const [created] = await tx.insert(apiKeys).values({ workspaceId: me.workspaceId, name: old.name, prefix: key.slice(0, 16), hash: sha256(key), scopes: old.scopes, ipAllowlist: old.ipAllowlist, rateLimitPerMinute: old.rateLimitPerMinute, expiresAt: old.expiresAt, createdBy: me.id, ...(integration?.cols ?? {}) }).returning();
      return created!;
    });
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'api_key.rotate', 'api_key', row.id, null, { replaced: id }, req.ip);
    return { ...publicKey(row), key, ...(secret ? { assertionSecret: secret } : {}) };
  });

  app.delete('/api-keys/:id', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.id, (req.params as { id: string }).id), eq(apiKeys.workspaceId, me.workspaceId)));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'api_key.revoke', 'api_key', (req.params as { id: string }).id, null, {}, req.ip);
    return { ok: true };
  });

  app.get('/api-logs', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    return db.select().from(apiRequestLog).where(eq(apiRequestLog.workspaceId, me.workspaceId)).orderBy(desc(apiRequestLog.createdAt)).limit(200);
  });

  // ── Webhook ──
  app.get('/webhooks-out', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const rows = await db.select().from(webhooks).where(and(eq(webhooks.workspaceId, me.workspaceId), eq(webhooks.apiVersion, 'legacy'))).orderBy(desc(webhooks.createdAt));
    return { events: WEBHOOK_EVENTS, webhooks: rows.map(publicWebhook) };
  });
  app.post('/webhooks-out', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    return createWebhook(me.workspaceId, webhookBody.parse(req.body));
  });
  app.patch('/webhooks-out/:id', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const body = webhookBody.partial().parse(req.body);
    if (body.url) assertWebhookUrl(body.url);
    await db
      .update(webhooks)
      .set({ ...body, ...(body.active ? { consecutiveFailures: 0, disabledReason: null } : {}) })
      .where(and(eq(webhooks.id, (req.params as { id: string }).id), eq(webhooks.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.delete('/webhooks-out/:id', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await db.delete(webhooks).where(and(eq(webhooks.id, (req.params as { id: string }).id), eq(webhooks.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.get('/webhooks-out/:id/deliveries', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const [w] = await db.select().from(webhooks).where(and(eq(webhooks.id, (req.params as { id: string }).id), eq(webhooks.workspaceId, me.workspaceId)));
    if (!w) throw new HttpError(404, 'Webhook tidak ditemukan');
    return db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, w.id)).orderBy(desc(webhookDeliveries.createdAt)).limit(100);
  });
  app.post('/webhooks-out/:id/test', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const [w] = await db.select().from(webhooks).where(and(eq(webhooks.id, (req.params as { id: string }).id), eq(webhooks.workspaceId, me.workspaceId)));
    if (!w) throw new HttpError(404, 'Webhook tidak ditemukan');
    await queueTestDelivery(w.id);
    return { ok: true };
  });

  // ── Webhook v1 (ADR-0049): layar Developer; logika sama dengan /api/v1/webhooks ──
  const hookBody = z.strictObject({ url: z.url().max(2000), events: z.array(z.enum(HOOK_EVENTS)).min(1), description: z.string().trim().max(200).nullable().optional(), active: z.boolean().optional() });
  const idOf = (req: { params: unknown }) => {
    const r = z.uuid().safeParse((req.params as { id: string }).id);
    if (!r.success) throw new HttpError(404, 'Data tidak ditemukan');
    return r.data;
  };
  const who = (me: ReturnType<typeof requirePerm>) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });
  app.get('/webhooks-v1', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const rows = await db.select().from(webhooks).where(and(eq(webhooks.workspaceId, me.workspaceId), eq(webhooks.apiVersion, 'v1'))).orderBy(desc(webhooks.createdAt));
    return { events: WEBHOOK_V1_EVENTS, webhooks: rows.map(hookOut) };
  });
  app.post('/webhooks-v1', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const h = await createHook(me.workspaceId, hookBody.parse(req.body));
    await audit(who(me), 'webhook.create', 'webhook', h.id, null, { events: h.events }, req.ip);
    return h;
  });
  app.patch('/webhooks-v1/:id', async (req) => updateHook(requirePerm(req, 'developers.manage').workspaceId, idOf(req), hookBody.partial().parse(req.body)));
  app.delete('/webhooks-v1/:id', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    await deleteHook(me.workspaceId, idOf(req));
    await audit(who(me), 'webhook.delete', 'webhook', idOf(req), null, {}, req.ip);
    return { ok: true };
  });
  app.post('/webhooks-v1/:id/test', async (req) => pingHook(requirePerm(req, 'developers.manage').workspaceId, idOf(req)));
  app.post('/webhooks-v1/:id/rotate-secret', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const r = await rotateHookSecret(me.workspaceId, idOf(req));
    await audit(who(me), 'webhook.rotate_secret', 'webhook', idOf(req), null, {}, req.ip);
    return r;
  });
  app.get('/webhooks-v1/:id/secret', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const w = await ownHook(me.workspaceId, idOf(req));
    await audit(who(me), 'webhook.reveal_secret', 'webhook', w.id, null, {}, req.ip);
    return { secret: decrypt(w.secretEnc) };
  });
  app.get('/webhook-deliveries', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    const q = z.object({ status: z.enum(['pending', 'delivered', 'failed']).optional(), event: z.string().max(60).optional(), webhookId: z.uuid().optional(), page: z.coerce.number().int().min(1).max(1000).default(1) }).parse(req.query);
    const rows = await db.select({ d: webhookDeliveries, url: webhooks.url }).from(webhookDeliveries).innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(and(eq(webhooks.workspaceId, me.workspaceId), eq(webhooks.apiVersion, 'v1'), q.status ? eq(webhookDeliveries.status, q.status) : undefined, q.event ? eq(webhookDeliveries.event, q.event) : undefined, q.webhookId ? eq(webhookDeliveries.webhookId, q.webhookId) : undefined))
      .orderBy(desc(webhookDeliveries.createdAt)).limit(51).offset((q.page - 1) * 50);
    return { rows: rows.slice(0, 50).map((r) => ({ ...deliveryOut(r.d), url: r.url })), hasMore: rows.length > 50 };
  });
  app.post('/webhook-deliveries/:id/replay', async (req) => replayDelivery(requirePerm(req, 'developers.manage').workspaceId, idOf(req)));

  // ── Link & widget WhatsApp ──
  app.get('/wa-links', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const rows = await db.select().from(waLinks).where(eq(waLinks.workspaceId, me.workspaceId)).orderBy(desc(waLinks.createdAt));
    return rows.map((l) => ({ ...l, url: waLinkUrl(l) }));
  });
  app.post('/wa-links', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const body = linkBody.parse(req.body);
    const phone = normalizePhone(body.phone);
    if (!phone) throw new HttpError(400, 'Nomor WhatsApp tidak valid');
    try {
      const [row] = await db.insert(waLinks).values({ ...body, phone, channelId: body.channelId ?? null, workspaceId: me.workspaceId }).returning();
      return { ...row!, url: waLinkUrl(row!) };
    } catch (err) {
      if (String((err as { cause?: { code?: string } }).cause?.code) === '23505') throw new HttpError(409, 'Kode sumber sudah dipakai');
      throw err;
    }
  });
  app.delete('/wa-links/:id', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    await db.delete(waLinks).where(and(eq(waLinks.id, (req.params as { id: string }).id), eq(waLinks.workspaceId, me.workspaceId)));
    return { ok: true };
  });

  // ── Anti-Spam Grup ──
  app.get('/group-rules', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const ids = await visibleChannelIds(me);
    if (!ids.length) return [];
    return db.select().from(groupRules).where(and(eq(groupRules.workspaceId, me.workspaceId), inArray(groupRules.channelId, ids)));
  });
  app.put('/group-rules', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const body = z
      .object({
        channelId: z.string(),
        groupJid: z.string().regex(/@g\.us$/),
        groupName: z.string().max(120).optional(),
        mode: z.enum(['monitor', 'enforce']).default('monitor'),
        rules: ruleSet,
        actions: z.array(z.enum(['delete', 'warn', 'remove'])).default(['delete', 'warn']),
        whitelist: z.array(z.string().max(30)).max(500).default([]),
        warningText: z.string().min(1).max(300).default('Pesan Anda dihapus karena melanggar aturan grup.'),
        active: z.boolean().default(true),
      })
      .parse(req.body);
    if (!(await visibleChannelIds(me)).includes(body.channelId)) throw new HttpError(403, 'Akses ditolak');
    const ch = await getChannel(body.channelId);
    if (ch?.type !== 'wa_baileys') throw new HttpError(400, 'Anti-Spam Grup hanya untuk WhatsApp (scan QR)');
    const values = { ...body, whitelist: body.whitelist.map((w) => w.replace(/\D/g, '')).filter(Boolean), workspaceId: me.workspaceId };
    const [row] = await db
      .insert(groupRules)
      .values(values)
      .onConflictDoUpdate({ target: [groupRules.channelId, groupRules.groupJid], set: values })
      .returning();
    await syncModeratedGroups(body.channelId);
    return row;
  });
  app.delete('/group-rules/:id', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const [row] = await db.delete(groupRules).where(and(eq(groupRules.id, (req.params as { id: string }).id), eq(groupRules.workspaceId, me.workspaceId))).returning();
    if (row) await syncModeratedGroups(row.channelId);
    return { ok: true };
  });
  app.get('/group-moderation', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    const q = z.object({ channelId: z.string().optional(), groupJid: z.string().optional() }).parse(req.query);
    const ids = await visibleChannelIds(me);
    if (!ids.length) return [];
    return db
      .select()
      .from(groupModerationActions)
      .where(
        and(
          eq(groupModerationActions.workspaceId, me.workspaceId),
          inArray(groupModerationActions.channelId, q.channelId ? ids.filter((i) => i === q.channelId) : ids),
          q.groupJid ? eq(groupModerationActions.groupJid, q.groupJid) : undefined,
        ),
      )
      .orderBy(desc(groupModerationActions.createdAt))
      .limit(300);
  });
  app.post('/group-moderation/:id/reinvite', async (req) => {
    const me = requirePerm(req, 'marketing.manage');
    try {
      await reinvite((req.params as { id: string }).id, me.workspaceId, me.id);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    return { ok: true };
  });
}

/** Widget tombol WhatsApp untuk website — skrip statis, tanpa cookie (ADR-0017). Didaftarkan tanpa prefix /api. */
export async function widgetRoutes(app: FastifyInstance) {
  app.get('/widget/:id.js', async (req, reply) => {
    const { id } = req.params as { id: string };
    const [l] = /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(waLinks).where(eq(waLinks.id, id)) : [];
    reply.header('content-type', 'application/javascript; charset=utf-8').header('cache-control', 'public, max-age=300').header('access-control-allow-origin', '*');
    if (!l) return '/* widget tidak ditemukan */';
    const cfg = { url: waLinkUrl(l), color: l.widget.color ?? '#25D366', side: l.widget.position ?? 'right', greeting: l.widget.greeting ?? '' };
    return `(function(){var c=${JSON.stringify(cfg)};if(document.getElementById('omni-wa-btn'))return;
var a=document.createElement('a');a.id='omni-wa-btn';a.href=c.url;a.target='_blank';a.rel='noopener';a.setAttribute('aria-label','Chat WhatsApp');
a.style.cssText='position:fixed;bottom:20px;'+c.side+':20px;z-index:2147483000;display:flex;align-items:center;gap:8px;background:'+c.color+';color:#fff;border-radius:999px;padding:12px 16px;font:600 14px system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.2);text-decoration:none';
a.innerHTML='<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.3 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.4z"/></svg>'+(c.greeting?'<span>'+c.greeting.replace(/[<>&]/g,'')+'</span>':'');
(document.body||document.documentElement).appendChild(a);})();`;
  });
}
