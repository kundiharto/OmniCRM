import { BlockList, isIP } from 'node:net';
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { apiKeys, apiRequestLog, bookings, campaignRecipients, campaigns, channels, deals, orders, tasks, tickets, contactIdentities, contacts, conversations, messages, messageTemplates, users, webhooks } from '@omni/db';
import { CHANNEL_CAPABILITIES } from '@omni/shared';
import { sha256 } from '@omni/server';
import type { AuthUser } from '../auth.ts';
import { HttpError, db, log, redis, settings } from '../context.ts';
import { effectiveConsent } from '../services/campaigns.ts';
import { checkWhatsApp, ensureConversation, waRpc } from '../services/conversation-start.ts';
import { getChannel } from '../services/ingest.ts';
import { sendMessage } from '../services/outbound.ts';
import { emitWebhook } from '../services/webhooks.ts';
import { campaignBody, createCampaign } from './campaigns.ts';
import { addressSchema, writeAttrs } from '../services/address.ts';
import { normalizePhone } from './contacts.ts';
import { API_SCOPES, createWebhook, publicWebhook, webhookBody } from './integrations.ts';

/**
 * API publik (ADR-0017). Semua jalur memakai aturan yang sama dengan UI:
 * consent & kategori (ADR-0015), kemampuan engine (ADR-0016), antrian per nomor (ADR-0005).
 */

type Scope = (typeof API_SCOPES)[number];
interface ApiCtx {
  keyId: string;
  workspaceId: string;
  scopes: string[];
  createdBy: string;
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKey?: ApiCtx;
    apiStarted?: number;
  }
}

// Kuota: menu Konfigurasi (api.numberCheckPerHour / api.otpPerRecipientPerHour)

function ipAllowed(ip: string, list: string[]) {
  if (!list.length) return true;
  const bl = new BlockList();
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const fam = isIP(addr!) === 6 ? 'ipv6' : 'ipv4';
    if (!isIP(addr!)) continue;
    if (bits) bl.addSubnet(addr!, Number(bits), fam);
    else bl.addAddress(addr!, fam);
  }
  const clean = ip.replace(/^::ffff:/, '');
  return bl.check(clean, isIP(clean) === 6 ? 'ipv6' : 'ipv4');
}

async function authenticate(req: FastifyRequest) {
  const raw = (req.headers.authorization?.replace(/^Bearer\s+/i, '') ?? (req.headers['x-api-key'] as string | undefined) ?? '').trim();
  if (!raw.startsWith('omni_')) throw new HttpError(401, 'API key tidak ada atau tidak valid');
  const [k] = await db.select().from(apiKeys).where(eq(apiKeys.hash, sha256(raw)));
  if (!k || k.revokedAt) throw new HttpError(401, 'API key tidak valid atau sudah dicabut');
  if (k.expiresAt && k.expiresAt < new Date()) throw new HttpError(401, 'API key kedaluwarsa');
  if (!ipAllowed(req.ip, k.ipAllowlist)) throw new HttpError(403, `IP ${req.ip} tidak diizinkan untuk key ini`);
  const [creator] = await db.select({ active: users.active }).from(users).where(eq(users.id, k.createdBy));
  if (!creator?.active) throw new HttpError(401, 'Pembuat API key sudah dinonaktifkan');

  const bucket = `api:rl:${k.id}:${Math.floor(Date.now() / 60_000)}`;
  const n = await redis.incr(bucket);
  if (n === 1) await redis.expire(bucket, 120);
  if (n > k.rateLimitPerMinute) throw new HttpError(429, `Batas ${k.rateLimitPerMinute} request/menit terlampaui`);

  void db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id)).catch(() => undefined);
  req.apiKey = { keyId: k.id, workspaceId: k.workspaceId, scopes: k.scopes, createdBy: k.createdBy, name: k.name };
}

function need(req: FastifyRequest, scope: Scope): ApiCtx {
  const k = req.apiKey!;
  if (!k.scopes.includes(scope)) throw new HttpError(403, `API key tidak punya scope "${scope}"`);
  return k;
}

/** Idempotency-Key wajib untuk endpoint yang mengirim pesan; respons disimpan 24 jam. */
async function idempotent<T>(req: FastifyRequest, reply: FastifyReply, run: () => Promise<T>): Promise<T | unknown> {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[\w.:-]{8,100}$/.test(key)) throw new HttpError(400, 'Header Idempotency-Key wajib (8–100 karakter)');
  const rk = `api:idem:${req.apiKey!.keyId}:${sha256(`${req.routeOptions.url}:${key}`)}`;
  const claimed = await redis.set(rk, 'processing', 'EX', 86400, 'NX');
  if (!claimed) {
    const v = await redis.get(rk);
    if (v === 'processing') throw new HttpError(409, 'Request dengan Idempotency-Key ini sedang diproses');
    const saved = JSON.parse(v!) as { status: number; body: unknown };
    reply.header('idempotent-replay', 'true').code(saved.status);
    return saved.body;
  }
  try {
    const body = await run();
    await redis.set(rk, JSON.stringify({ status: 200, body }), 'EX', 86400);
    return body;
  } catch (err) {
    const status = (err as HttpError).statusCode ?? 500;
    // Error validasi bisa diulang dengan isi yang diperbaiki; error lain dikunci agar tidak terkirim ganda
    if (status >= 400 && status < 500) await redis.del(rk);
    else await redis.set(rk, JSON.stringify({ status, body: { error: 'Terjadi kesalahan server' } }), 'EX', 86400);
    throw err;
  }
}

async function loadChannel(ws: string, channelId: string) {
  const ch = await getChannel(channelId);
  if (!ch || ch.workspaceId !== ws) throw new HttpError(404, 'Channel tidak ditemukan');
  return ch;
}

const apiActor = (k: ApiCtx) => ({ type: 'system' as const, user: { id: k.createdBy } as AuthUser });

// ── Skema (dipakai validasi & OpenAPI) ──
const S = {
  sendMessage: z.object({
    channelId: z.string(),
    to: z.string().max(200).optional().describe('Nomor telepon (0812…/62812…) atau email'),
    contactId: z.string().optional(),
    conversationId: z.string().optional(),
    text: z.string().max(4096).optional(),
    template: z.object({ id: z.string().optional(), name: z.string().optional(), language: z.string().optional(), params: z.array(z.string().max(1024)).max(20).default([]) }).optional(),
    category: z.enum(['transactional', 'marketing']).default('transactional'),
    name: z.string().max(120).optional(),
  }),
  contactCreate: z.object({
    name: z.string().max(120).optional(),
    phone: z.string().max(30).optional(),
    email: z.email().optional(),
    company: z.string().max(120).optional(),
    source: z.string().max(60).optional(),
    consent: z.enum(['opted_in', 'opted_out']).optional().describe('Hanya isi bila Anda punya bukti persetujuan'),
    customAttrs: z.record(z.string(), z.unknown()).optional(),
    address: addressSchema.optional().describe('Alamat terstruktur (kode wilayah Kemendagri / kode pos). Nama wilayah di customAttrs juga divalidasi.'),
  }),
  otp: z.object({ channelId: z.string(), to: z.string().max(30), code: z.string().regex(/^[0-9A-Za-z]{4,10}$/), templateId: z.string().optional(), templateName: z.string().optional() }),
  numbersCheck: z.object({ channelId: z.string(), phones: z.array(z.string().max(30)).min(1).max(10) }),
  groupMessage: z.object({ channelId: z.string(), jid: z.string().regex(/@g\.us$/), text: z.string().min(1).max(4096) }),
  broadcast: campaignBody.extend({ scheduledAt: z.iso.datetime({ offset: true }).nullable().optional() }),
};

async function resolveTemplate(channelId: string, t: { id?: string; name?: string; language?: string }) {
  const conds: SQL[] = [eq(messageTemplates.channelId, channelId)];
  if (t.id) conds.push(eq(messageTemplates.id, t.id));
  else if (t.name) {
    conds.push(eq(messageTemplates.name, t.name));
    if (t.language) conds.push(eq(messageTemplates.language, t.language));
  } else throw new HttpError(400, 'template.id atau template.name wajib');
  const [tpl] = await db.select().from(messageTemplates).where(and(...conds)).limit(1);
  if (!tpl) throw new HttpError(404, 'Template tidak ditemukan');
  return tpl;
}

export async function publicApiRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (req) => {
    req.apiStarted = Date.now();
    if (req.routeOptions.url?.endsWith('/openapi.json')) return;
    await authenticate(req);
  });
  app.addHook('onResponse', async (req, reply) => {
    if (!req.apiKey) return;
    void db
      .insert(apiRequestLog)
      .values({ workspaceId: req.apiKey.workspaceId, keyId: req.apiKey.keyId, method: req.method, path: req.routeOptions.url ?? req.url.split('?')[0]!, status: reply.statusCode, latencyMs: Date.now() - (req.apiStarted ?? Date.now()), ip: req.ip })
      .catch((err) => log.error({ err }, 'log API gagal'));
  });

  app.get('/me', async (req) => {
    const k = req.apiKey!;
    return { workspaceId: k.workspaceId, key: k.name, scopes: k.scopes };
  });

  app.get('/channels', async (req) => {
    const k = req.apiKey!;
    const rows = await db.select().from(channels).where(eq(channels.workspaceId, k.workspaceId));
    return rows.map((c) => ({ id: c.id, type: c.type, name: c.name, status: c.connStatus, identifier: c.displayIdentifier, capabilities: CHANNEL_CAPABILITIES[c.type] }));
  });

  // ── Pesan ──
  app.post('/messages', async (req, reply) => {
    const k = need(req, 'messages:send');
    const body = S.sendMessage.parse(req.body);
    return idempotent(req, reply, async () => {
      const ch = await loadChannel(k.workspaceId, body.channelId);
      let conv;
      if (body.conversationId) {
        [conv] = await db.select().from(conversations).where(and(eq(conversations.id, body.conversationId), eq(conversations.workspaceId, k.workspaceId), eq(conversations.channelId, ch.id)));
        if (!conv) throw new HttpError(404, 'Percakapan tidak ditemukan di channel ini');
      } else {
        const to = body.to?.trim();
        if (!to && !body.contactId) throw new HttpError(400, 'Isi "to", "contactId", atau "conversationId"');
        if (body.category === 'marketing') {
          // Tolak sebelum membuat kontak/percakapan baru: promosi butuh persetujuan yang sudah tercatat
          const phone = to && !to.includes('@') ? normalizePhone(to) : null;
          const [known] = await db
            .select({ id: contacts.id })
            .from(contacts)
            .where(and(eq(contacts.workspaceId, k.workspaceId), isNull(contacts.mergedIntoId), body.contactId ? eq(contacts.id, body.contactId) : phone ? eq(contacts.phone, phone) : sql`lower(${contacts.email}) = lower(${to ?? ''})`))
            .limit(1);
          if (!known || (await effectiveConsent(known.id)) !== 'opted_in') throw new HttpError(422, 'Pesan promosi hanya untuk kontak yang setuju (opt-in)');
        }
        const r = await ensureConversation(k.workspaceId, ch, { contactId: body.contactId, ...(to?.includes('@') ? { email: to } : { phone: to }), name: body.name }, { source: 'api' });
        conv = r.conv;
      }
      const consent = await effectiveConsent(conv.contactId, conv.identityId);
      if (body.category === 'marketing' && consent !== 'opted_in') throw new HttpError(422, consent === 'opted_out' ? 'Kontak berhenti berlangganan (STOP)' : 'Pesan promosi hanya untuk kontak yang setuju (opt-in)');
      let template;
      if (body.template) {
        const tpl = await resolveTemplate(ch.id, body.template);
        template = { id: tpl.id, params: body.template.params };
      }
      if (!template && !body.text?.trim()) throw new HttpError(400, 'Isi "text" atau "template"');
      const msg = await sendMessage(apiActor(k), conv, template ? { template } : { body: body.text }, { meta: { via: 'api', apiKey: k.name, category: body.category } });
      return { messageId: msg.id, conversationId: conv.id, contactId: conv.contactId, status: msg.deliveryStatus };
    });
  });

  app.get('/messages/:id', async (req) => {
    const k = need(req, 'conversations:read');
    const [m] = await db.select().from(messages).where(and(eq(messages.id, (req.params as { id: string }).id), eq(messages.workspaceId, k.workspaceId), eq(messages.isPrivateNote, false)));
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
    return { id: m.id, conversationId: m.conversationId, direction: m.direction, text: m.body, status: m.deliveryStatus, error: m.error, createdAt: m.createdAt };
  });

  // ── Kontak ──
  const contactOut = (c: typeof contacts.$inferSelect) => ({ id: c.id, name: c.name, phone: c.phone, email: c.email, company: c.company, source: c.source, consent: c.consentStatus, customAttrs: c.customAttrs, address: { country: c.countryCode, regionCode: c.regionCode, postalCode: c.postalCode }, createdAt: c.createdAt });

  app.get('/contacts', async (req) => {
    const k = need(req, 'contacts:read');
    const q = z.object({ q: z.string().max(100).optional(), phone: z.string().optional(), email: z.string().optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const conds: (SQL | undefined)[] = [eq(contacts.workspaceId, k.workspaceId), isNull(contacts.mergedIntoId), eq(contacts.isGroup, false)];
    if (q.phone) conds.push(eq(contacts.phone, normalizePhone(q.phone) ?? '-'));
    if (q.email) conds.push(sql`lower(${contacts.email}) = lower(${q.email})`);
    if (q.q) {
      const t = `%${q.q.replace(/[%_]/g, '\\$&')}%`;
      conds.push(or(ilike(contacts.name, t), ilike(contacts.phone, t), ilike(contacts.email, t)));
    }
    const rows = await db.select().from(contacts).where(and(...conds)).orderBy(desc(contacts.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows.map(contactOut) };
  });

  app.get('/contacts/:id', async (req) => {
    const k = need(req, 'contacts:read');
    const [c] = await db.select().from(contacts).where(and(eq(contacts.id, (req.params as { id: string }).id), eq(contacts.workspaceId, k.workspaceId)));
    if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
    return contactOut(c);
  });

  // ── Data bisnis (baca-saja, ADR-0041): hanya kolom aman; tanpa catatan internal, alamat, atau kredensial ──
  const page = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50), status: z.string().max(30).optional(), contactId: z.string().uuid().optional() });
  app.get('/deals', async (req) => {
    const k = need(req, 'deals:read');
    const q = page.parse(req.query);
    const rows = await db.select({ id: deals.id, title: deals.title, value: deals.value, status: deals.status, pipelineId: deals.pipelineId, stageId: deals.stageId, contactId: deals.contactId, closedAt: deals.closedAt, createdAt: deals.createdAt }).from(deals)
      .where(and(eq(deals.workspaceId, k.workspaceId), q.status ? eq(deals.status, q.status as never) : undefined, q.contactId ? eq(deals.contactId, q.contactId) : undefined)).orderBy(desc(deals.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows };
  });
  app.get('/tasks', async (req) => {
    const k = need(req, 'tasks:read');
    const q = page.parse(req.query);
    const rows = await db.select({ id: tasks.id, title: tasks.title, status: tasks.status, priority: tasks.priority, type: tasks.type, dueAt: tasks.dueAt, doneAt: tasks.doneAt, contactId: tasks.contactId, assigneeId: tasks.assigneeId, createdAt: tasks.createdAt }).from(tasks)
      .where(and(eq(tasks.workspaceId, k.workspaceId), q.status ? eq(tasks.status, q.status as never) : undefined, q.contactId ? eq(tasks.contactId, q.contactId) : undefined)).orderBy(desc(tasks.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows };
  });
  app.get('/orders', async (req) => {
    const k = need(req, 'orders:read');
    const q = page.parse(req.query);
    const rows = await db.select({ id: orders.id, number: orders.number, status: orders.status, currency: orders.currency, subtotal: orders.subtotal, discount: orders.discount, shipping: orders.shipping, total: orders.total, contactId: orders.contactId, paidAt: orders.paidAt, completedAt: orders.completedAt, createdAt: orders.createdAt }).from(orders)
      .where(and(eq(orders.workspaceId, k.workspaceId), q.status ? eq(orders.status, q.status as never) : undefined, q.contactId ? eq(orders.contactId, q.contactId) : undefined)).orderBy(desc(orders.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows };
  });
  app.get('/bookings', async (req) => {
    const k = need(req, 'bookings:read');
    const q = page.parse(req.query);
    const rows = await db.select({ id: bookings.id, title: bookings.title, kind: bookings.kind, status: bookings.status, startsAt: bookings.startsAt, endsAt: bookings.endsAt, timezone: bookings.timezone, contactId: bookings.contactId, hostUserId: bookings.hostUserId, createdAt: bookings.createdAt }).from(bookings)
      .where(and(eq(bookings.workspaceId, k.workspaceId), q.status ? eq(bookings.status, q.status) : undefined, q.contactId ? eq(bookings.contactId, q.contactId) : undefined)).orderBy(desc(bookings.startsAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows };
  });
  app.get('/tickets', async (req) => {
    const k = need(req, 'tickets:read');
    const q = page.parse(req.query);
    const rows = await db.select({ id: tickets.id, seq: tickets.seq, title: tickets.title, category: tickets.category, priority: tickets.priority, status: tickets.status, contactId: tickets.contactId, dueAt: tickets.dueAt, resolvedAt: tickets.resolvedAt, createdAt: tickets.createdAt }).from(tickets)
      .where(and(eq(tickets.workspaceId, k.workspaceId), q.status ? eq(tickets.status, q.status) : undefined, q.contactId ? eq(tickets.contactId, q.contactId) : undefined)).orderBy(desc(tickets.createdAt)).limit(q.limit).offset((q.page - 1) * q.limit);
    return { page: q.page, items: rows };
  });

  /** Buat atau perbarui (berdasarkan nomor/email). Field kosong pada kontak lama diisi; consent opt-out tidak pernah ditimpa opt-in dari API tanpa field eksplisit. */
  app.post('/contacts', async (req) => {
    const k = need(req, 'contacts:write');
    const b = S.contactCreate.parse(req.body);
    const phone = b.phone ? normalizePhone(b.phone) : null;
    if (b.phone && !phone) throw new HttpError(400, 'Nomor telepon tidak valid');
    if (!phone && !b.email) throw new HttpError(400, 'Isi phone atau email');
    const [existing] = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.workspaceId, k.workspaceId), isNull(contacts.mergedIntoId), phone ? eq(contacts.phone, phone) : sql`lower(${contacts.email}) = lower(${b.email!})`))
      .limit(1);
    const consent = b.consent ? { consentStatus: b.consent, consentSource: 'api', consentAt: new Date(), ...(b.consent === 'opted_out' ? { optedOutAt: new Date() } : {}) } : {};
    const attrs = await writeAttrs(existing ?? { customAttrs: {}, countryCode: null, regionCode: null, postalCode: null }, b.customAttrs, b.address);
    let row;
    if (existing) {
      [row] = await db
        .update(contacts)
        .set({
          name: existing.name ?? b.name ?? null,
          email: existing.email ?? b.email ?? null,
          phone: existing.phone ?? phone,
          company: existing.company ?? b.company ?? null,
          ...attrs,
          ...consent,
        })
        .where(eq(contacts.id, existing.id))
        .returning();
    } else {
      [row] = await db.insert(contacts).values({ workspaceId: k.workspaceId, name: b.name ?? null, phone, email: b.email ?? null, company: b.company ?? null, source: b.source ?? 'api', ...attrs, ...consent }).returning();
    }
    await emitWebhook(k.workspaceId, 'contact.updated', { contact: contactOut(row!), created: !existing });
    return { created: !existing, contact: contactOut(row!) };
  });

  app.patch('/contacts/:id', async (req) => {
    const k = need(req, 'contacts:write');
    const b = S.contactCreate.partial().parse(req.body);
    const [c] = await db.select().from(contacts).where(and(eq(contacts.id, (req.params as { id: string }).id), eq(contacts.workspaceId, k.workspaceId)));
    if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
    const phone = b.phone !== undefined ? normalizePhone(b.phone) : undefined;
    // Nomor salah tidak boleh diam-diam mengosongkan nomor yang tersimpan
    if (b.phone && !phone) throw new HttpError(400, 'Nomor telepon tidak valid');
    const [row] = await db
      .update(contacts)
      .set({
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(phone !== undefined ? { phone } : {}),
        ...(b.email !== undefined ? { email: b.email } : {}),
        ...(b.company !== undefined ? { company: b.company } : {}),
        ...(b.source !== undefined ? { source: b.source } : {}),
        ...(b.customAttrs || b.address ? await writeAttrs(c, b.customAttrs, b.address) : {}),
        ...(b.consent ? { consentStatus: b.consent, consentSource: 'api', consentAt: new Date(), ...(b.consent === 'opted_out' ? { optedOutAt: new Date() } : {}) } : {}),
      })
      .where(eq(contacts.id, c.id))
      .returning();
    await emitWebhook(k.workspaceId, 'contact.updated', { contact: contactOut(row!), created: false });
    return contactOut(row!);
  });

  // ── Percakapan ──
  app.get('/conversations', async (req) => {
    const k = need(req, 'conversations:read');
    const q = z.object({ status: z.enum(['open', 'pending', 'resolved']).optional(), channelId: z.string().optional(), contactId: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const rows = await db
      .select({ c: conversations, name: contacts.name, phone: contacts.phone })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(and(eq(conversations.workspaceId, k.workspaceId), q.status ? eq(conversations.status, q.status) : undefined, q.channelId ? eq(conversations.channelId, q.channelId) : undefined, q.contactId ? eq(conversations.contactId, q.contactId) : undefined))
      .orderBy(desc(conversations.lastMessageAt))
      .limit(q.limit);
    return rows.map(({ c, name, phone }) => ({ id: c.id, channelId: c.channelId, contact: { id: c.contactId, name, phone }, status: c.status, assigneeId: c.assigneeId, lastMessageAt: c.lastMessageAt, lastMessagePreview: c.lastMessagePreview, isGroup: !!c.meta.isGroup }));
  });

  app.get('/conversations/:id/messages', async (req) => {
    const k = need(req, 'conversations:read');
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.iso.datetime({ offset: true }).optional() }).parse(req.query);
    const [c] = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.id, (req.params as { id: string }).id), eq(conversations.workspaceId, k.workspaceId)));
    if (!c) throw new HttpError(404, 'Percakapan tidak ditemukan');
    const rows = await db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, c.id), eq(messages.isPrivateNote, false), q.before ? sql`${messages.createdAt} < ${new Date(q.before)}` : undefined))
      .orderBy(desc(messages.createdAt))
      .limit(q.limit);
    return rows.map((m) => ({ id: m.id, direction: m.direction, senderType: m.senderType, text: m.body, attachments: m.attachments.map((a) => ({ kind: a.kind, mime: a.mime, name: a.name })), status: m.deliveryStatus, sender: (m.meta as { sender?: unknown }).sender ?? null, createdAt: m.createdAt }));
  });

  // ── Broadcast (kampanye) ──
  app.post('/broadcasts', async (req, reply) => {
    const k = need(req, 'broadcasts:write');
    const body = S.broadcast.parse(req.body);
    return idempotent(req, reply, async () => {
      await loadChannel(k.workspaceId, body.channelId);
      const { scheduledAt, ...rest } = body;
      const c = await createCampaign(k.workspaceId, k.createdBy, rest);
      await db.update(campaigns).set({ status: 'scheduled', scheduledAt: scheduledAt ? new Date(scheduledAt) : null, approvedBy: k.createdBy }).where(eq(campaigns.id, c.id));
      return { broadcastId: c.id, recipients: c.recipients, status: 'scheduled' };
    });
  });

  app.get('/broadcasts/:id', async (req) => {
    const k = need(req, 'broadcasts:write');
    const [c] = await db.select().from(campaigns).where(and(eq(campaigns.id, (req.params as { id: string }).id), eq(campaigns.workspaceId, k.workspaceId)));
    if (!c) throw new HttpError(404, 'Broadcast tidak ditemukan');
    const stats = await db.select({ status: campaignRecipients.status, n: sql<number>`count(*)::int` }).from(campaignRecipients).where(eq(campaignRecipients.campaignId, c.id)).groupBy(campaignRecipients.status);
    return { id: c.id, name: c.name, status: c.status, statusReason: c.statusReason, scheduledAt: c.scheduledAt, completedAt: c.completedAt, recipients: Object.fromEntries(stats.map((s) => [s.status, s.n])) };
  });

  // ── OTP (hanya Cloud API + template autentikasi) ──
  app.post('/otp', async (req, reply) => {
    const k = need(req, 'otp:send');
    const b = S.otp.parse(req.body);
    return idempotent(req, reply, async () => {
      const ch = await loadChannel(k.workspaceId, b.channelId);
      if (ch.type !== 'wa_cloud') throw new HttpError(400, 'OTP hanya lewat WhatsApp Cloud API resmi (ADR-0017). WhatsApp scan-QR tidak dipakai untuk OTP karena berisiko diblokir.');
      const tpl = await resolveTemplate(ch.id, { id: b.templateId, name: b.templateName });
      if (tpl.category !== 'AUTHENTICATION') throw new HttpError(400, 'OTP wajib memakai template kategori AUTHENTICATION');
      const phone = normalizePhone(b.to);
      if (!phone) throw new HttpError(400, 'Nomor tidak valid');
      const rk = `api:otp:${ch.id}:${phone}:${Math.floor(Date.now() / 3600_000)}`;
      const n = await redis.incr(rk);
      if (n === 1) await redis.expire(rk, 3700);
      const OTP_PER_RECIPIENT_PER_HOUR = await settings.get(k.workspaceId, 'api.otpPerRecipientPerHour');
      if (n > OTP_PER_RECIPIENT_PER_HOUR) throw new HttpError(429, `Maksimal ${OTP_PER_RECIPIENT_PER_HOUR} OTP per jam untuk nomor ini`);
      const { conv } = await ensureConversation(k.workspaceId, ch, { phone }, { source: 'api_otp' });
      const hasButton = JSON.stringify(tpl.components).includes('"BUTTON');
      const msg = await sendMessage(apiActor(k), conv, { template: { id: tpl.id, params: [b.code], buttonParams: hasButton ? [b.code] : [] }, storedBody: '🔐 Kode OTP dikirim (isi tidak disimpan)' }, { meta: { via: 'api', otp: true } });
      return { messageId: msg.id, status: msg.deliveryStatus };
    });
  });

  // ── Status nomor (dibatasi ketat) ──
  app.post('/numbers/check', async (req) => {
    const k = need(req, 'numbers:check');
    const b = S.numbersCheck.parse(req.body);
    const ch = await loadChannel(k.workspaceId, b.channelId);
    if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Cek nomor hanya tersedia di WhatsApp (scan QR)');
    const results: { phone: string; exists: boolean | null; cached?: boolean; error?: string }[] = [];
    for (const raw of b.phones) {
      const phone = normalizePhone(raw);
      if (!phone) {
        results.push({ phone: raw, exists: null, error: 'Nomor tidak valid' });
        continue;
      }
      const ck = `numchk:${ch.id}:${phone}`;
      const hit = await redis.get(ck);
      if (hit != null) {
        results.push({ phone, exists: hit === '1', cached: true });
        continue;
      }
      const qk = `numchk:quota:${ch.id}:${Math.floor(Date.now() / 3600_000)}`;
      const n = await redis.incr(qk);
      if (n === 1) await redis.expire(qk, 3700);
      const NUMBER_CHECK_PER_HOUR = await settings.get(k.workspaceId, 'api.numberCheckPerHour');
      if (n > NUMBER_CHECK_PER_HOUR) {
        results.push({ phone, exists: null, error: `Kuota ${NUMBER_CHECK_PER_HOUR} pengecekan/jam untuk nomor ini habis` });
        continue;
      }
      try {
        const r = await checkWhatsApp(ch.id, phone);
        await redis.set(ck, r.exists ? '1' : '0', 'EX', 86400);
        results.push({ phone, exists: r.exists });
      } catch (err) {
        results.push({ phone, exists: null, error: (err as Error).message });
      }
    }
    log.info({ key: k.keyId, channel: ch.id, n: b.phones.length }, 'cek nomor via API');
    return { results };
  });

  // ── Grup ──
  app.get('/groups', async (req) => {
    const k = need(req, 'groups:read');
    const { channelId } = z.object({ channelId: z.string() }).parse(req.query);
    const ch = await loadChannel(k.workspaceId, channelId);
    if (!CHANNEL_CAPABILITIES[ch.type].groups) throw new HttpError(400, 'Channel ini tidak mendukung grup');
    return waRpc({ type: 'groups', channelId: ch.id });
  });

  app.post('/groups/messages', async (req, reply) => {
    const k = need(req, 'groups:write');
    const b = S.groupMessage.parse(req.body);
    return idempotent(req, reply, async () => {
      const ch = await loadChannel(k.workspaceId, b.channelId);
      if (!CHANNEL_CAPABILITIES[ch.type].groups) throw new HttpError(400, 'Channel ini tidak mendukung grup');
      const conv = await ensureGroupConversation(k.workspaceId, ch, b.jid);
      const msg = await sendMessage(apiActor(k), conv, { body: b.text }, { meta: { via: 'api', apiKey: k.name } });
      return { messageId: msg.id, conversationId: conv.id };
    });
  });

  // ── Webhook ──
  app.get('/webhooks', async (req) => {
    const k = need(req, 'webhooks:manage');
    return (await db.select().from(webhooks).where(and(eq(webhooks.workspaceId, k.workspaceId), eq(webhooks.apiVersion, 'legacy')))).map(publicWebhook);
  });
  app.post('/webhooks', async (req) => {
    const k = need(req, 'webhooks:manage');
    return createWebhook(k.workspaceId, webhookBody.parse(req.body));
  });
  app.delete('/webhooks/:id', async (req) => {
    const k = need(req, 'webhooks:manage');
    await db.delete(webhooks).where(and(eq(webhooks.id, (req.params as { id: string }).id), eq(webhooks.workspaceId, k.workspaceId)));
    return { ok: true };
  });

  app.get('/openapi.json', async () => openApi());
}

/** Percakapan untuk grup WhatsApp (dibuat bila belum ada, tanpa AI). */
async function ensureGroupConversation(workspaceId: string, ch: { id: string }, jid: string) {
  let [identity] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, ch.id), eq(contactIdentities.identifier, jid)));
  if (!identity) {
    const groups = await waRpc<{ jid: string; subject: string }[]>({ type: 'groups', channelId: ch.id });
    const g = groups.find((x) => x.jid === jid);
    if (!g) throw new HttpError(404, 'Nomor ini bukan anggota grup tersebut');
    const [contact] = await db.insert(contacts).values({ workspaceId, name: g.subject, isGroup: true, source: 'wa_group' }).returning();
    [identity] = await db.insert(contactIdentities).values({ workspaceId, contactId: contact!.id, channelId: ch.id, identifier: jid, replyAddress: jid }).onConflictDoNothing().returning();
    if (!identity) [identity] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, ch.id), eq(contactIdentities.identifier, jid)));
  }
  await db.insert(conversations).values({ workspaceId, channelId: ch.id, contactId: identity!.contactId, identityId: identity!.id, aiMode: 'off', meta: { isGroup: true } }).onConflictDoNothing();
  const [conv] = await db.select().from(conversations).where(and(eq(conversations.channelId, ch.id), eq(conversations.identityId, identity!.id)));
  return conv!;
}

function openApi() {
  const j = (s: z.ZodType) => z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  const sec = [{ bearer: [] }];
  const idem = [{ name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } }];
  const op = (summary: string, scope: string | null, body?: z.ZodType, extra: Record<string, unknown> = {}) => ({
    summary,
    description: scope ? `Scope: \`${scope}\`` : undefined,
    security: sec,
    ...(body ? { requestBody: { required: true, content: { 'application/json': { schema: j(body) } } } } : {}),
    responses: { 200: { description: 'OK' }, 400: { description: 'Input tidak valid' }, 401: { description: 'API key tidak valid' }, 403: { description: 'Scope/IP tidak diizinkan' }, 429: { description: 'Rate limit' } },
    ...extra,
  });
  return {
    openapi: '3.1.0',
    info: { title: 'Omni CRM Public API', version: '1.0.0', description: 'Autentikasi: header `Authorization: Bearer omni_live_…`. Endpoint pengirim pesan wajib `Idempotency-Key`. Webhook ditandatangani `X-Omni-Signature: v1=HMAC_SHA256(secret, "<timestamp>.<body>")`.' },
    servers: [{ url: '/public/v1' }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    paths: {
      '/me': { get: op('Info API key', null) },
      '/channels': { get: op('Daftar channel & kemampuannya', null) },
      '/messages': { post: op('Kirim pesan (nomor/kontak baru atau percakapan)', 'messages:send', S.sendMessage, { parameters: idem }) },
      '/messages/{id}': { get: op('Status pesan', 'conversations:read') },
      '/contacts': { get: op('Cari kontak', 'contacts:read'), post: op('Buat/perbarui kontak', 'contacts:write', S.contactCreate) },
      '/contacts/{id}': { get: op('Detail kontak', 'contacts:read'), patch: op('Ubah kontak', 'contacts:write', S.contactCreate.partial()) },
      '/conversations': { get: op('Daftar percakapan', 'conversations:read') },
      '/conversations/{id}/messages': { get: op('Pesan dalam percakapan', 'conversations:read') },
      '/broadcasts': { post: op('Buat broadcast (kampanye)', 'broadcasts:write', S.broadcast, { parameters: idem }) },
      '/broadcasts/{id}': { get: op('Status broadcast', 'broadcasts:write') },
      '/otp': { post: op('Kirim OTP (Cloud API, template AUTHENTICATION)', 'otp:send', S.otp, { parameters: idem }) },
      '/numbers/check': { post: op('Cek nomor terdaftar WhatsApp (maks 10, kuota per jam)', 'numbers:check', S.numbersCheck) },
      '/groups': { get: op('Daftar grup WhatsApp', 'groups:read') },
      '/groups/messages': { post: op('Kirim pesan ke grup', 'groups:write', S.groupMessage, { parameters: idem }) },
      '/webhooks': { get: op('Daftar webhook', 'webhooks:manage'), post: op('Buat webhook (secret ditampilkan sekali)', 'webhooks:manage', webhookBody) },
      '/webhooks/{id}': { delete: op('Hapus webhook', 'webhooks:manage') },
    },
  };
}


