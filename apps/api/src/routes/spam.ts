import { and, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contactIdentities, conversations, messages, spamEvents, spamFeeds, spamLists, spamRules } from '@omni/db';
import { WS } from '@omni/shared';
import { encrypt } from '@omni/server';
import { loadAccessibleConversation, visibleChannelIds, requirePerm } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { DEFAULT_GATEKEEPER, K, addToList, bumpRules, compileRule, evaluate, removeFromList } from '../services/gatekeeper.ts';
import { findLinks } from '../services/groups.ts';
import { getChannel } from '../services/ingest.ts';
import { normalizeForSpam } from '../services/spam-normalize.ts';
import { setFeedEnabled, syncAllFeeds, syncFeed } from '../services/threat-feeds.ts';
import { conversationView } from '../views.ts';

/** Anti-Spam Shield (ADR-0019) — pengaturan, aturan, threat feed, daftar, karantina. */
export async function spamRoutes(app: FastifyInstance) {
  app.get('/spam/overview', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const [rules, feeds, lists, threat] = await Promise.all([
      db.select().from(spamRules).where(eq(spamRules.workspaceId, me.workspaceId)).orderBy(desc(spamRules.createdAt)),
      db.select().from(spamFeeds).orderBy(spamFeeds.createdAt).then((r) => r.map(({ secretEnc, ...f }) => ({ ...f, hasSecret: !!secretEnc, needsSecret: f.url.includes('{AUTH_KEY}') }))),
      db.select().from(spamLists).where(eq(spamLists.workspaceId, me.workspaceId)).orderBy(desc(spamLists.createdAt)).limit(1000),
      redis.scard(K.threat),
    ]);
    return { rules, feeds, lists, threatDomains: threat, defaults: DEFAULT_GATEKEEPER };
  });

  // ── Aturan kata kunci / regex ──
  const ruleBody = z.object({ kind: z.enum(['keyword', 'regex']), pattern: z.string().min(2).max(300), weight: z.number().int().min(5).max(100).default(40), note: z.string().max(200).optional(), active: z.boolean().default(true) });
  app.post('/spam/rules', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const b = ruleBody.parse(req.body);
    if (!compileRule(b.kind, b.pattern)) throw new HttpError(400, b.kind === 'regex' ? 'Regex tidak valid atau berisiko lambat (ReDoS)' : 'Kata kunci kosong setelah normalisasi');
    const [r] = await db.insert(spamRules).values({ ...b, workspaceId: me.workspaceId }).returning();
    await bumpRules(me.workspaceId);
    return r;
  });
  app.patch('/spam/rules/:id', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const b = ruleBody.partial().parse(req.body);
    if (b.pattern && !compileRule(b.kind ?? 'keyword', b.pattern)) throw new HttpError(400, 'Pola tidak valid');
    await db.update(spamRules).set(b).where(and(eq(spamRules.id, (req.params as { id: string }).id), eq(spamRules.workspaceId, me.workspaceId)));
    await bumpRules(me.workspaceId);
    return { ok: true };
  });
  app.delete('/spam/rules/:id', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    await db.delete(spamRules).where(and(eq(spamRules.id, (req.params as { id: string }).id), eq(spamRules.workspaceId, me.workspaceId)));
    await bumpRules(me.workspaceId);
    return { ok: true };
  });

  /** Uji teks: tampilkan normalisasi, sinyal, skor — tanpa menyimpan apa pun. */
  app.post('/spam/test', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const b = z.object({ channelId: z.string(), text: z.string().max(4000), sender: z.string().max(40).default('6280000000000'), forwardingScore: z.number().int().min(0).max(200).default(0), fileName: z.string().max(200).optional() }).parse(req.body);
    const ch = await getChannel(b.channelId);
    if (!ch || ch.workspaceId !== me.workspaceId) throw new HttpError(404, 'Channel tidak ditemukan');
    const v = await evaluate({ ...ch, settings: { ...ch.settings, gatekeeper: { ...DEFAULT_GATEKEEPER, ...ch.settings.gatekeeper, enabled: true } } }, {
      channelId: ch.id,
      externalId: `test-${Date.now()}`,
      identifier: `test:${b.sender}`,
      replyAddress: b.sender,
      fromMe: false,
      text: b.text,
      timestamp: Date.now(),
      meta: { forwardingScore: b.forwardingScore, ...(b.fileName ? { dangerousFile: /\.(apk|exe|scr|bat|vbs|cmd|msi|jar)$/i.test(b.fileName) ? { name: b.fileName } : undefined } : {}) },
      attachments: b.fileName ? [{ kind: 'document', key: '', mime: 'application/octet-stream', name: b.fileName }] : [],
    });
    return { normalized: normalizeForSpam(b.text), links: findLinks(b.text), ...v, threshold: { ...DEFAULT_GATEKEEPER, ...ch.settings.gatekeeper }.threshold };
  });

  // ── Threat feed ──
  app.post('/spam/feeds', async (req) => {
    requirePerm(req, 'spam.feeds');
    const b = z.object({ name: z.string().min(2).max(100), url: z.url().refine((u) => u.startsWith('https://'), 'Harus HTTPS'), authKey: z.string().min(8).max(200).regex(/^[\w-]+$/).optional() }).parse(req.body);
    const { authKey, ...rest } = b;
    const [f] = await db.insert(spamFeeds).values({ ...rest, enabled: true, secretEnc: authKey ? encrypt(authKey) : null }).onConflictDoNothing().returning();
    if (!f) throw new HttpError(409, 'URL feed sudah ada');
    await setFeedEnabled(f.id, true);
    return (await db.select().from(spamFeeds).where(eq(spamFeeds.id, f.id)))[0];
  });
  app.patch('/spam/feeds/:id', async (req) => {
    requirePerm(req, 'spam.feeds');
    const b = z.object({ enabled: z.boolean().optional(), authKey: z.string().min(8).max(200).regex(/^[\w-]+$/, 'Auth-Key tidak valid').nullable().optional() }).parse(req.body);
    const id = (req.params as { id: string }).id;
    if (b.authKey !== undefined) await db.update(spamFeeds).set({ secretEnc: b.authKey ? encrypt(b.authKey) : null }).where(eq(spamFeeds.id, id));
    if (b.enabled !== undefined || b.authKey) await setFeedEnabled(id, b.enabled ?? true);
    const [f] = await db.select().from(spamFeeds).where(eq(spamFeeds.id, id));
    return { ok: !f?.lastError, error: f?.lastError ?? null, domainCount: f?.domainCount ?? 0 };
  });
  app.delete('/spam/feeds/:id', async (req) => {
    requirePerm(req, 'spam.feeds');
    const [f] = await db.select().from(spamFeeds).where(eq(spamFeeds.id, (req.params as { id: string }).id));
    if (f?.builtin) throw new HttpError(400, 'Feed bawaan hanya bisa dinonaktifkan');
    if (f) {
      await setFeedEnabled(f.id, false);
      await db.delete(spamFeeds).where(eq(spamFeeds.id, f.id));
      await redis.del(`spam:feed:${f.id}`);
    }
    return { ok: true };
  });
  app.post('/spam/feeds/sync', async (req) => {
    requirePerm(req, 'spam.feeds');
    await syncAllFeeds();
    return { ok: true, threatDomains: await redis.scard(K.threat) };
  });
  app.post('/spam/feeds/:id/sync', async (req) => {
    requirePerm(req, 'spam.feeds');
    await syncFeed((req.params as { id: string }).id);
    return { ok: true };
  });

  // ── Blacklist & whitelist bersama ──
  app.post('/spam/lists', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const b = z.object({ kind: z.enum(['block_sender', 'block_domain', 'allow_sender']), values: z.array(z.string().min(3).max(120)).min(1).max(500), reason: z.string().max(200).optional() }).parse(req.body);
    await addToList(me.workspaceId, b.kind, b.values, b.reason ?? null, me.id);
    return { ok: true };
  });
  app.post('/spam/lists/remove', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const b = z.object({ kind: z.enum(['block_sender', 'block_domain', 'allow_sender']), values: z.array(z.string()).min(1).max(500) }).parse(req.body);
    await removeFromList(me.workspaceId, b.kind, b.values);
    return { ok: true };
  });

  // ── Log karantina / tindakan ──
  app.get('/spam/events', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const ids = await visibleChannelIds(me);
    if (!ids.length) return [];
    return db.select().from(spamEvents).where(and(eq(spamEvents.workspaceId, me.workspaceId), inArray(spamEvents.channelId, ids))).orderBy(desc(spamEvents.createdAt)).limit(300);
  });

  /** Pulihkan & whitelist: keluarkan dari karantina, pengirim masuk whitelist, hapus dari blacklist. */
  app.post('/spam/events/:id/restore', async (req) => {
    const me = requirePerm(req, 'spam.manage');
    const [e] = await db.select().from(spamEvents).where(and(eq(spamEvents.id, (req.params as { id: string }).id), eq(spamEvents.workspaceId, me.workspaceId)));
    if (!e) throw new HttpError(404, 'Catatan tidak ditemukan');
    await restoreSender(me.workspaceId, me.id, e.sender, e.conversationId);
    await db.update(spamEvents).set({ status: 'restored', restoredBy: me.id, restoredAt: new Date() }).where(and(eq(spamEvents.workspaceId, me.workspaceId), eq(spamEvents.sender, e.sender)));
    return { ok: true };
  });

  /** Tandai percakapan sebagai spam (manual): karantina + blacklist pengirim & domain tautannya (semua nomor workspace). */
  app.post('/conversations/:id/spam', async (req) => {
    const me = requirePerm(req, 'inbox.spam');
    const { spam, block } = z.object({ spam: z.boolean(), block: z.boolean().default(false) }).parse(req.body);
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const [ident] = await db.select().from(contactIdentities).where(eq(contactIdentities.id, conv.identityId));
    if (!ident) throw new HttpError(404, 'Identitas tidak ditemukan');
    if (conv.meta && (conv.meta as { isGroup?: boolean }).isGroup) throw new HttpError(400, 'Grup tidak dapat ditandai spam — gunakan Anti-Spam Grup');
    const sender = ident.identifier;
    if (spam) {
      const recent = await db.select({ body: messages.body }).from(messages).where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in'))).orderBy(desc(messages.createdAt)).limit(20);
      const domains = [...new Set(recent.flatMap((m) => findLinks(m.body ?? '').map((l) => l.host)))];
      await addToList(me.workspaceId, 'block_sender', [sender], 'Ditandai spam oleh staf', me.id);
      if (domains.length) await addToList(me.workspaceId, 'block_domain', domains, 'Dari percakapan yang ditandai spam', me.id);
      await db.update(conversations).set({ quarantined: true, status: 'resolved', assigneeId: null }).where(eq(conversations.id, conv.id));
      const ch = await getChannel(conv.channelId);
      if (block && ch?.type === 'wa_baileys') {
        const { waOp } = await import('./whatsapp.ts');
        await waOp(ch.id, 'blockStatus', { jid: ident.replyAddress, block: true }).catch(() => undefined);
      }
    } else {
      await restoreSender(me.workspaceId, me.id, sender, conv.id);
    }
    emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, await conversationView(conv.id));
    return { ok: true };
  });
}

async function restoreSender(ws: string, userId: string, sender: string, conversationId: string | null) {
  await addToList(ws, 'allow_sender', [sender], 'Dipulihkan dari karantina', userId);
  if (conversationId) {
    await db.update(conversations).set({ quarantined: false, status: 'open' }).where(eq(conversations.id, conversationId));
    const [c] = await db.select({ workspaceId: conversations.workspaceId, channelId: conversations.channelId }).from(conversations).where(eq(conversations.id, conversationId));
    if (c) emitToChannel(c.workspaceId, c.channelId, WS.conversationUpsert, await conversationView(conversationId));
  }
}
