import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contactIdentities, contacts, conversations, messages } from '@omni/db';
import { WS, type WaOp } from '@omni/shared';
import { loadAccessibleConversation, visibleChannelIds, type AuthUser, requirePerm, assertPerm } from '../auth.ts';
import { HttpError, db, log, redis, hintError } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { waRpc } from '../services/conversation-start.ts';
import { getChannel } from '../services/ingest.ts';
import { sendFromAgent } from '../services/outbound.ts';
import { conversationView, messageView } from '../views.ts';
import { conversationScope } from '../services/scope.ts';

/** Semua fitur Baileys (ADR-0016): pesan, chat, kontak, profil, privasi, grup. */

export const waOp = <T = unknown>(channelId: string, op: WaOp, args: Record<string, unknown>, timeoutMs = 20_000) => waRpc<T>({ type: 'op', channelId, op, args }, timeoutMs);

async function baileysChannel(id: string) {
  const ch = await getChannel(id);
  if (!ch) throw new HttpError(404, 'Channel tidak ditemukan');
  if (ch.type !== 'wa_baileys') throw new HttpError(400, 'Fitur ini hanya untuk WhatsApp (scan QR)');
  if (ch.connStatus !== 'connected') throw hintError(409, 'channel.wa_disconnected', { id: ch.id, name: ch.name });
  return ch;
}

async function chatTarget(user: AuthUser, conversationId: string) {
  const conv = await loadAccessibleConversation(user, conversationId);
  await baileysChannel(conv.channelId);
  const [identity] = await db.select().from(contactIdentities).where(eq(contactIdentities.id, conv.identityId));
  const [last] = await db
    .select({ externalId: messages.externalId, direction: messages.direction, createdAt: messages.createdAt, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), isNotNull(messages.externalId), eq(messages.isPrivateNote, false)))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const jid = identity!.replyAddress;
  const lastKey = last?.externalId ? { remoteJid: jid, id: last.externalId, fromMe: last.direction === 'out', ...senderKey(last.meta) } : undefined;
  return { conv, identity: identity!, jid, lastKey, lastTimestamp: last?.createdAt.getTime() };
}

const senderKey = (meta: unknown) => {
  const s = (meta as { sender?: { jid?: string } } | null)?.sender;
  return s?.jid ? { participant: s.jid } : {};
};

const CHAT_OPS = z.discriminatedUnion('op', [
  z.object({ op: z.literal('chatArchive'), archive: z.boolean() }),
  z.object({ op: z.literal('chatMute'), hours: z.number().min(0).max(24 * 365).nullable() }),
  z.object({ op: z.literal('chatPin'), pin: z.boolean() }),
  z.object({ op: z.literal('chatMarkUnread') }),
  z.object({ op: z.literal('chatMarkRead') }),
  z.object({ op: z.literal('chatDisappearing'), seconds: z.union([z.literal(0), z.literal(86400), z.literal(604800), z.literal(7776000)]) }),
  z.object({ op: z.literal('blockStatus'), block: z.boolean() }),
  z.object({ op: z.literal('presenceSubscribe') }),
]);

const PRIVACY_VALUES: Record<string, string[]> = {
  last: ['all', 'contacts', 'contact_blacklist', 'none'],
  online: ['all', 'match_last_seen'],
  profile: ['all', 'contacts', 'contact_blacklist', 'none'],
  status: ['all', 'contacts', 'contact_blacklist', 'none'],
  readreceipts: ['all', 'none'],
  groupadd: ['all', 'contacts', 'contact_blacklist'],
};

const jidOrPhone = z.string().min(5).max(80);
const groupJid = z.string().regex(/@g\.us$/);
const CHANNEL_OPS = z.discriminatedUnion('op', [
  z.object({ op: z.literal('myProfile') }),
  z.object({ op: z.literal('updateProfileName'), name: z.string().min(1).max(25) }),
  z.object({ op: z.literal('updateProfileStatus'), status: z.string().max(139) }),
  z.object({ op: z.literal('updateProfilePicture'), key: z.string(), jid: groupJid.optional() }),
  z.object({ op: z.literal('removeProfilePicture'), jid: groupJid.optional() }),
  z.object({ op: z.literal('privacySettings') }),
  z.object({ op: z.literal('blocklist') }),
  z.object({ op: z.literal('updatePrivacy'), setting: z.enum(['last', 'online', 'profile', 'status', 'readreceipts', 'groupadd']), value: z.string() }),
  z.object({ op: z.literal('updateDefaultDisappearing'), seconds: z.union([z.literal(0), z.literal(86400), z.literal(604800), z.literal(7776000)]) }),
  z.object({ op: z.literal('blockStatus'), jid: jidOrPhone, block: z.boolean() }),
  z.object({ op: z.literal('groupCreate'), subject: z.string().min(1).max(100), participants: z.array(jidOrPhone).min(1).max(256) }),
  z.object({ op: z.literal('groupMetadata'), jid: groupJid }),
  z.object({ op: z.literal('groupParticipants'), jid: groupJid, participants: z.array(jidOrPhone).min(1).max(50), action: z.enum(['add', 'remove', 'promote', 'demote']) }),
  z.object({ op: z.literal('groupSubject'), jid: groupJid, subject: z.string().min(1).max(100) }),
  z.object({ op: z.literal('groupDescription'), jid: groupJid, description: z.string().max(2048).optional() }),
  z.object({ op: z.literal('groupSetting'), jid: groupJid, setting: z.enum(['announcement', 'not_announcement', 'locked', 'unlocked']) }),
  z.object({ op: z.literal('groupLeave'), jid: groupJid }),
  z.object({ op: z.literal('groupInviteCode'), jid: groupJid }),
  z.object({ op: z.literal('groupRevokeInvite'), jid: groupJid }),
  z.object({ op: z.literal('groupAcceptInvite'), code: z.string().regex(/^[A-Za-z0-9]{10,40}$/) }),
  z.object({ op: z.literal('groupInviteInfo'), code: z.string().regex(/^[A-Za-z0-9]{10,40}$/) }),
  z.object({ op: z.literal('groupRequests'), jid: groupJid }),
  z.object({ op: z.literal('groupRequestsUpdate'), jid: groupJid, participants: z.array(z.string()).min(1).max(50), action: z.enum(['approve', 'reject']) }),
  z.object({ op: z.literal('groupEphemeral'), jid: groupJid, seconds: z.union([z.literal(0), z.literal(86400), z.literal(604800), z.literal(7776000)]) }),
  z.object({ op: z.literal('groupAddMode'), jid: groupJid, mode: z.enum(['admin_add', 'all_member_add']) }),
  z.object({ op: z.literal('groupPicture'), jid: groupJid }),
]);
/** Operasi yang boleh dilakukan agent (hanya baca grup) — sisanya admin/supervisor. */
const AGENT_CHANNEL_OPS = new Set(['groupMetadata', 'groupPicture', 'groupInviteInfo']);

export async function whatsappRoutes(app: FastifyInstance) {
  // ── Aksi pada satu pesan: sematkan, bintangi, hapus untuk saya ──
  app.post('/messages/:id/wa', async (req) => {
    const me = requirePerm(req, 'inbox.wa_actions');
    const body = z
      .discriminatedUnion('op', [
        z.object({ op: z.literal('pinMessage'), pin: z.boolean(), days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7) }),
        z.object({ op: z.literal('starMessage'), star: z.boolean() }),
        z.object({ op: z.literal('deleteForMe') }),
      ])
      .parse(req.body);
    const [m] = await db.select().from(messages).where(and(eq(messages.id, (req.params as { id: string }).id), eq(messages.workspaceId, me.workspaceId)));
    if (!m?.externalId) throw new HttpError(404, 'Pesan tidak ditemukan atau belum terkirim');
    const t = await chatTarget(me, m.conversationId);
    const key = { remoteJid: t.jid, id: m.externalId, fromMe: m.direction === 'out', ...senderKey(m.meta) };
    if (body.op === 'pinMessage') await waOp(m.channelId, 'pinMessage', { jid: t.jid, key, pin: body.pin, seconds: body.days * 86400 });
    else if (body.op === 'starMessage') await waOp(m.channelId, 'starMessage', { jid: t.jid, key, star: body.star });
    else await waOp(m.channelId, 'deleteForMe', { jid: t.jid, key, timestamp: m.createdAt.getTime() });
    // Catat status di CRM (hapus-untuk-saya hanya memengaruhi HP; riwayat CRM tetap utuh)
    const flags = { ...(m.meta as object), ...(body.op === 'pinMessage' ? { pinned: body.pin } : body.op === 'starMessage' ? { starred: body.star } : { deletedForMe: true }) };
    await db.update(messages).set({ meta: flags }).where(eq(messages.id, m.id));
    const view = await messageView(m.id);
    emitToChannel(m.workspaceId, m.channelId, WS.messageChanged, view);
    return view;
  });

  // ── Teruskan pesan ke percakapan lain (channel apa pun) ──
  app.post('/messages/:id/forward', async (req) => {
    const me = requirePerm(req, 'inbox.forward');
    const { conversationIds } = z.object({ conversationIds: z.array(z.string().uuid()).min(1).max(10) }).parse(req.body);
    const [m] = await db.select().from(messages).where(and(eq(messages.id, (req.params as { id: string }).id), eq(messages.workspaceId, me.workspaceId)));
    if (!m || m.isPrivateNote) throw new HttpError(404, 'Pesan tidak ditemukan');
    await loadAccessibleConversation(me, m.conversationId);
    const results: { conversationId: string; ok: boolean; error?: string }[] = [];
    for (const cid of conversationIds) {
      try {
        const conv = await loadAccessibleConversation(me, cid);
        const ch = await getChannel(conv.channelId);
        await sendFromAgent(me, conv, { body: m.body ?? undefined, attachments: m.attachments, ...(ch?.type === 'wa_baileys' ? { wa: { forwarded: true } } : {}) });
        results.push({ conversationId: cid, ok: true });
      } catch (err) {
        results.push({ conversationId: cid, ok: false, error: (err as Error).message });
      }
    }
    return { results };
  });

  // ── Aksi pada chat (sinkron ke HP) ──
  app.post('/conversations/:id/wa', async (req) => {
    const me = requirePerm(req, 'inbox.wa_actions');
    const body = CHAT_OPS.parse(req.body);
    const t = await chatTarget(me, (req.params as { id: string }).id);
    const ch = t.conv.channelId;
    const common = { jid: t.jid, lastKey: t.lastKey, lastTimestamp: t.lastTimestamp };
    switch (body.op) {
      case 'chatMute':
        await waOp(ch, 'chatMute', { jid: t.jid, until: body.hours ? Date.now() + body.hours * 3600_000 : null });
        break;
      case 'blockStatus':
        if (t.jid.endsWith('@g.us')) throw new HttpError(400, 'Grup tidak dapat diblokir');
        await waOp(ch, 'blockStatus', { jid: t.jid, block: body.block });
        await db.update(contactIdentities).set({ meta: { ...(t.identity.meta as object), blocked: body.block } }).where(eq(contactIdentities.id, t.identity.id));
        break;
      default:
        await waOp(ch, body.op, { ...common, ...body });
    }
    // Simpan status chat WA di meta percakapan (ditampilkan di UI)
    const key = { chatArchive: 'waArchived', chatMute: 'waMutedUntil', chatPin: 'waPinned', chatDisappearing: 'waDisappearing', blockStatus: 'waBlocked' } as Record<string, string>;
    const val = body.op === 'chatArchive' ? body.archive : body.op === 'chatMute' ? (body.hours ? Date.now() + body.hours * 3600_000 : null) : body.op === 'chatPin' ? body.pin : body.op === 'chatDisappearing' ? body.seconds : body.op === 'blockStatus' ? body.block : undefined;
    if (key[body.op] && val !== undefined) {
      await db.update(conversations).set({ meta: { ...t.conv.meta, [key[body.op]!]: val } }).where(eq(conversations.id, t.conv.id));
      emitToChannel(t.conv.workspaceId, t.conv.channelId, WS.conversationUpsert, await conversationView(t.conv.id));
    }
    return { ok: true };
  });

  // ── Anggota grup untuk mention (@) ──
  app.get('/conversations/:id/wa-group', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const t = await chatTarget(me, (req.params as { id: string }).id);
    if (!t.jid.endsWith('@g.us')) throw new HttpError(400, 'Bukan grup');
    return waOp(t.conv.channelId, 'groupMetadata', { jid: t.jid });
  });

  // ── Info WhatsApp kontak: foto, status/about, profil bisnis ──
  app.post('/conversations/:id/wa-profile', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const t = await chatTarget(me, (req.params as { id: string }).id);
    const isGroup = t.jid.endsWith('@g.us');
    const r = isGroup
      ? { about: null, business: null, ...(await waOp<{ avatarKey: string | null }>(t.conv.channelId, 'groupPicture', { jid: t.jid })) }
      : await waOp<{ about: string | null; business: unknown; avatarKey: string | null }>(t.conv.channelId, 'contactProfile', { jid: t.jid });
    if (r.avatarKey) {
      await db.update(contacts).set({ avatarKey: r.avatarKey }).where(eq(contacts.id, t.conv.contactId));
      emitToChannel(t.conv.workspaceId, t.conv.channelId, WS.conversationUpsert, await conversationView(t.conv.id));
    }
    return { ...r, blocked: !!(t.identity.meta as { blocked?: boolean }).blocked };
  });

  // ── Operasi tingkat channel: profil, privasi, blokir, grup ──
  app.post('/channels/:id/wa', async (req) => {
    const me = requirePerm(req, 'channels.view');
    const { id } = req.params as { id: string };
    const body = CHANNEL_OPS.parse(req.body);
    if (!AGENT_CHANNEL_OPS.has(body.op)) assertPerm(me, 'channels.wa_manage');
    if (!(await visibleChannelIds(me)).includes(id)) throw new HttpError(403, 'Akses ditolak');
    await baileysChannel(id);
    if (body.op === 'updatePrivacy' && !PRIVACY_VALUES[body.setting]!.includes(body.value)) throw new HttpError(400, 'Nilai privasi tidak valid');
    const { op, ...args } = body;
    log.info({ user: me.id, channel: id, op }, 'operasi WhatsApp');
    return waOp(id, op, args, op === 'groupCreate' ? 30_000 : 20_000);
  });

  // Daftar percakapan untuk dialog "Teruskan"
  app.get('/forward-targets', async (req) => {
    const me = requirePerm(req, 'inbox.forward');
    const { q } = z.object({ q: z.string().max(80).default('') }).parse(req.query);
    const ids = await visibleChannelIds(me);
    if (!ids.length) return [];
    const rows = await db
      .select({ id: conversations.id, name: contacts.name, phone: contacts.phone, channelId: conversations.channelId, last: conversations.lastMessageAt })
      .from(conversations)
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .where(and(eq(conversations.workspaceId, me.workspaceId), isNull(conversations.deletedAt), await conversationScope(me)))
      .orderBy(desc(conversations.lastMessageAt))
      .limit(300);
    const s = q.toLowerCase();
    return rows.filter((r) => ids.includes(r.channelId) && (!s || (r.name ?? '').toLowerCase().includes(s) || (!me.masked.has('phone') && (r.phone ?? '').includes(s)))).slice(0, 30);
  });
}

/** Kehadiran pelanggan dari gateway → room channel (per percakapan). */
export async function relayPresence(raw: string) {
  const p = JSON.parse(raw) as { channelId: string; chatJid: string; jid: string; state: string; lastSeen: number | null };
  const ch = await getChannel(p.channelId);
  if (!ch) return;
  const [ident] = await db
    .select({ id: contactIdentities.id })
    .from(contactIdentities)
    .where(and(eq(contactIdentities.channelId, ch.id), eq(contactIdentities.replyAddress, p.chatJid)))
    .limit(1);
  if (!ident) return;
  const [conv] = await db.select({ id: conversations.id }).from(conversations).where(eq(conversations.identityId, ident.id)).limit(1);
  if (!conv) return;
  emitToChannel(ch.workspaceId, ch.id, WS.contactPresence, { conversationId: conv.id, jid: p.jid, state: p.state, lastSeen: p.lastSeen });
}

/** Berlangganan kehadiran saat staf membuka chat WA (maks 1×/5 menit per percakapan). */
export async function subscribePresence(conversationId: string) {
  if (!(await redis.set(`wa:presub:${conversationId}`, '1', 'EX', 300, 'NX'))) return;
  const [row] = await db
    .select({ channelId: conversations.channelId, jid: contactIdentities.replyAddress })
    .from(conversations)
    .innerJoin(contactIdentities, eq(contactIdentities.id, conversations.identityId))
    .where(eq(conversations.id, conversationId));
  if (!row || row.jid.endsWith('@g.us')) return;
  const ch = await getChannel(row.channelId);
  if (ch?.type !== 'wa_baileys' || ch.connStatus !== 'connected') return;
  await waOp(row.channelId, 'presenceSubscribe', { jid: row.jid }, 8000).catch(() => undefined);
}
