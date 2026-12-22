import { and, desc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { auditLogs, contactIdentities, contactRelationships, contactTags, contacts, conversations, deals, governanceSettings, messages, orders, users } from '@omni/db';
import { verifyPassword } from '@omni/server';
import { WS } from '@omni/shared';
import { type AuthUser, requirePerm, can, loadAccessibleConversation, visibleChannelIds } from '../auth.ts';
import { HttpError, db, log, redis } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { audit } from '../services/audit.ts';
import { conversationView } from '../views.ts';
import { assertContactAccess, contactScope, conversationScope } from '../services/scope.ts';

/** Fase 16 — Data governance, penghapusan aman & audit trail (ADR-0023). */

const reasonSchema = z.string().trim().min(5, 'Alasan wajib diisi (min. 5 karakter)').max(500);

export async function reauth(me: AuthUser, password: string | undefined) {
  if (!password) throw new HttpError(400, 'Masukkan ulang password Anda');
  const k = `reauth:fail:${me.id}`;
  if (Number((await redis.get(k)) ?? 0) >= 5) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
  const [u] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, me.id));
  if (!u || !(await verifyPassword(password, u.hash))) {
    await redis.multi().incr(k).expire(k, 900).exec();
    throw new HttpError(403, 'Password salah');
  }
  await redis.del(k);
}

const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });
const ip = (req: FastifyRequest) => req.ip;

async function hasTransactions(contactId: string) {
  const [o] = await db.select({ n: sql<number>`count(*)::int` }).from(orders).where(eq(orders.contactId, contactId));
  const [d] = await db.select({ n: sql<number>`count(*)::int` }).from(deals).where(and(eq(deals.contactId, contactId), eq(deals.status, 'won')));
  return (o?.n ?? 0) + (d?.n ?? 0) > 0;
}

/** Hapus PII kontak; angka transaksi tetap (ADR-0023 §4). Satu transaksi DB. */
export async function anonymizeContact(workspaceId: string, contactId: string) {
  const label = `Anonim-${contactId.slice(0, 6)}`;
  await db.transaction(async (tx) => {
    const convs = await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.contactId, contactId));
    const ids = convs.map((c) => c.id);
    if (ids.length) {
      await tx.update(messages).set({ body: '[dihapus — anonimisasi]', attachments: [], meta: {}, reactions: [] }).where(inArray(messages.conversationId, ids));
      await tx.update(conversations).set({ lastMessagePreview: '[dihapus — anonimisasi]', meta: {} }).where(inArray(conversations.id, ids));
    }
    await tx.delete(contactRelationships).where(eq(contactRelationships.contactId, contactId));
    // Relasi balik pada kontak lain tidak boleh menyimpan identitas yang dianonimkan (ADR-0040)
    await tx.execute(sql`update contact_relationships set name = 'Kontak dianonimkan', related_contact_id = null, inverse_of_id = null where related_contact_id = ${contactId}`);
    await tx.execute(sql`delete from contact_external_links where contact_id = ${contactId}`);
    // Data Smart Contact/Task yang memuat identitas (ADR-0031)
    await tx.execute(sql`delete from contact_notes where contact_id = ${contactId}`);
    await tx.execute(sql`delete from contact_addresses where contact_id = ${contactId}`);
    await tx.execute(sql`delete from contact_insights where contact_id = ${contactId}`);
    await tx.execute(sql`delete from ai_extractions where contact_id = ${contactId}`);
    await tx.execute(sql`update tasks set title = 'Tugas (kontak dianonimkan)', notes = null where contact_id = ${contactId}`);
    await tx.execute(sql`update tasks set waiting_on_label = null where waiting_on_contact_id = ${contactId}`);
    await tx.delete(contactTags).where(eq(contactTags.contactId, contactId));
    await tx.delete(contactIdentities).where(eq(contactIdentities.contactId, contactId)); // memutus channel; percakapan ikut terhapus (cascade)
    await tx
      .update(contacts)
      .set({ name: label, phone: null, email: null, company: null, notes: null, avatarKey: null, customAttrs: {}, countryCode: null, regionCode: null, postalCode: null, addressLegacy: null, ownerUserId: null, consentStatus: 'opted_out', salutation: null, dobDay: null, dobMonth: null, dobYear: null, partnerSince: null, isVip: false, decisionRole: null, referredByContactId: null, companyId: null, nikEnc: null, npwp: null, anonymizedAt: new Date(), deletedAt: null, deletedBy: null, deletionReason: null })
      .where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, workspaceId)));
    await tx.update(orders).set({ notes: null, shippingCountryCode: null, shippingRegionCode: null, shippingPostalCode: null, shippingAddress: null }).where(eq(orders.contactId, contactId));
  });
  return label;
}

async function purgeConversation(id: string) {
  await db.delete(conversations).where(eq(conversations.id, id)); // pesan ikut terhapus (cascade)
}

/** Hapus permanen kontak; kontak bertransaksi → dianonimkan (dipakai retensi otomatis). */
async function purgeOrAnonymizeContact(workspaceId: string, contactId: string) {
  if (await hasTransactions(contactId)) {
    await anonymizeContact(workspaceId, contactId);
    return 'anonymized' as const;
  }
  await db.delete(contacts).where(eq(contacts.id, contactId));
  return 'purged' as const;
}

export async function governanceRoutes(app: FastifyInstance) {
  // ── Soft delete (supervisor/admin) ──
  app.post('/messages/:id/trash', async (req) => {
    const me = requirePerm(req, 'inbox.trash');
    const { reason } = z.object({ reason: reasonSchema }).parse(req.body);
    const [target] = await db.select({ conversationId: messages.conversationId }).from(messages).where(and(eq(messages.id, (req.params as { id: string }).id), eq(messages.workspaceId, me.workspaceId)));
    if (!target) throw new HttpError(404, 'Pesan tidak ditemukan');
    await loadAccessibleConversation(me, target.conversationId);
    const [m] = await db.update(messages).set({ trashedAt: new Date(), trashedBy: me.id, trashReason: reason }).where(and(eq(messages.id, (req.params as { id: string }).id), eq(messages.workspaceId, me.workspaceId))).returning();
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
    await audit(actor(me), 'message.trash', 'message', m.id, reason, { conversationId: m.conversationId }, ip(req));
    emitToChannel(m.workspaceId, m.channelId, 'message:removed', { id: m.id, conversationId: m.conversationId });
    return { ok: true };
  });

  app.post('/conversations/:id/trash', async (req) => {
    const me = requirePerm(req, 'inbox.trash');
    const { reason } = z.object({ reason: reasonSchema }).parse(req.body);
    await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const [c] = await db.update(conversations).set({ deletedAt: new Date(), deletedBy: me.id, deletionReason: reason }).where(and(eq(conversations.id, (req.params as { id: string }).id), eq(conversations.workspaceId, me.workspaceId))).returning();
    if (!c) throw new HttpError(404, 'Percakapan tidak ditemukan');
    await audit(actor(me), 'conversation.trash', 'conversation', c.id, reason, { contactId: c.contactId }, ip(req));
    emitToChannel(c.workspaceId, c.channelId, 'conversation:removed', { id: c.id });
    return { ok: true };
  });

  app.post('/contacts/:id/trash', async (req) => {
    const me = requirePerm(req, 'contacts.delete');
    const { reason } = z.object({ reason: reasonSchema }).parse(req.body);
    await assertContactAccess(me, (req.params as { id: string }).id);
    const [c] = await db.update(contacts).set({ deletedAt: new Date(), deletedBy: me.id, deletionReason: reason }).where(and(eq(contacts.id, (req.params as { id: string }).id), eq(contacts.workspaceId, me.workspaceId))).returning();
    if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
    await db.update(conversations).set({ deletedAt: new Date(), deletedBy: me.id, deletionReason: `Kontak dihapus: ${reason}` }).where(and(eq(conversations.contactId, c.id), sql`${conversations.deletedAt} is null`));
    await audit(actor(me), 'contact.trash', 'contact', c.id, reason, {}, ip(req));
    return { ok: true };
  });

  // ── Folder Sampah ──
  app.get('/trash', async (req) => {
    const me = requirePerm(req, 'governance.trash_view');
    const ws = me.workspaceId;
    // Isi Sampah mengikuti akses channel & cakupan data
    const chIds = ['00000000-0000-0000-0000-000000000000', ...(await visibleChannelIds(me))];
    const [convScope, ctScope] = [await conversationScope(me), await contactScope(me)];
    const [conv, msgs, cts, settings] = await Promise.all([
      db
        .select({ id: conversations.id, deletedAt: conversations.deletedAt, reason: conversations.deletionReason, by: users.name, contactName: contacts.name, preview: conversations.lastMessagePreview })
        .from(conversations)
        .innerJoin(contacts, eq(contacts.id, conversations.contactId))
        .leftJoin(users, eq(users.id, conversations.deletedBy))
        .where(and(eq(conversations.workspaceId, ws), isNotNull(conversations.deletedAt), inArray(conversations.channelId, chIds), convScope))
        .orderBy(desc(conversations.deletedAt))
        .limit(200),
      db
        .select({ id: messages.id, deletedAt: messages.trashedAt, reason: messages.trashReason, by: users.name, body: messages.body, conversationId: messages.conversationId })
        .from(messages)
        .leftJoin(users, eq(users.id, messages.trashedBy))
        .where(and(eq(messages.workspaceId, ws), isNotNull(messages.trashedAt), inArray(messages.channelId, chIds), convScope ? sql`${messages.conversationId} in (select ${conversations.id} from ${conversations} where ${convScope})` : undefined))
        .orderBy(desc(messages.trashedAt))
        .limit(200),
      db
        .select({ id: contacts.id, deletedAt: contacts.deletedAt, reason: contacts.deletionReason, by: users.name, name: contacts.name, phone: contacts.phone })
        .from(contacts)
        .leftJoin(users, eq(users.id, contacts.deletedBy))
        .where(and(eq(contacts.workspaceId, ws), isNotNull(contacts.deletedAt), ctScope))
        .orderBy(desc(contacts.deletedAt))
        .limit(200),
      db.select().from(governanceSettings).where(eq(governanceSettings.workspaceId, ws)),
    ]);
    const withTx = await Promise.all(cts.map(async (c) => ({ ...c, hasTransactions: await hasTransactions(c.id) })));
    return { conversations: conv, messages: msgs.map((m) => ({ ...m, body: can(me, 'governance.trash_manage') ? m.body : m.body ? '••• (hanya admin)' : null })), contacts: withTx, settings: settings[0] ?? { trashRetentionDays: 30, agentRevokeMinutes: 60 } };
  });

  app.post('/trash/:type/:id/restore', async (req) => {
    const me = requirePerm(req, 'governance.trash_manage');
    const { type, id } = req.params as { type: string; id: string };
    if (type === 'message') {
      const [m] = await db.update(messages).set({ trashedAt: null, trashedBy: null, trashReason: null }).where(and(eq(messages.id, id), eq(messages.workspaceId, me.workspaceId))).returning();
      if (!m) throw new HttpError(404, 'Tidak ditemukan');
    } else if (type === 'conversation') {
      const [c] = await db.update(conversations).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(and(eq(conversations.id, id), eq(conversations.workspaceId, me.workspaceId))).returning();
      if (!c) throw new HttpError(404, 'Tidak ditemukan');
      emitToChannel(c.workspaceId, c.channelId, WS.conversationUpsert, await conversationView(c.id));
    } else if (type === 'contact') {
      const [c] = await db.update(contacts).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId))).returning();
      if (!c) throw new HttpError(404, 'Tidak ditemukan');
      await db.update(conversations).set({ deletedAt: null, deletedBy: null, deletionReason: null }).where(and(eq(conversations.contactId, id), sql`${conversations.deletionReason} like 'Kontak dihapus:%'`));
    } else throw new HttpError(404, 'Jenis tidak dikenal');
    await audit(actor(me), `${type}.restore`, type, id, null, {}, ip(req));
    return { ok: true };
  });

  /** Hapus permanen — admin, hanya dari Sampah, dengan verifikasi ulang password. */
  app.post('/trash/:type/:id/purge', async (req) => {
    const me = requirePerm(req, 'governance.trash_manage');
    const { type, id } = req.params as { type: string; id: string };
    const { password } = z.object({ password: z.string().max(500).optional() }).parse(req.body ?? {});
    await reauth(me, password);
    if (type === 'message') {
      const [m] = await db.select().from(messages).where(and(eq(messages.id, id), eq(messages.workspaceId, me.workspaceId), isNotNull(messages.trashedAt)));
      if (!m) throw new HttpError(404, 'Pesan tidak ada di Sampah');
      await db.delete(messages).where(eq(messages.id, id));
      await audit(actor(me), 'message.purge', 'message', id, m.trashReason, { conversationId: m.conversationId }, ip(req));
    } else if (type === 'conversation') {
      const [c] = await db.select().from(conversations).where(and(eq(conversations.id, id), eq(conversations.workspaceId, me.workspaceId), isNotNull(conversations.deletedAt)));
      if (!c) throw new HttpError(404, 'Percakapan tidak ada di Sampah');
      const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(messages).where(eq(messages.conversationId, id));
      await purgeConversation(id);
      await audit(actor(me), 'conversation.purge', 'conversation', id, c.deletionReason, { contactId: c.contactId, messages: n?.n ?? 0 }, ip(req));
    } else if (type === 'contact') {
      const [c] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId), isNotNull(contacts.deletedAt)));
      if (!c) throw new HttpError(404, 'Kontak tidak ada di Sampah');
      if (await hasTransactions(id)) throw new HttpError(409, 'Kontak ini punya pesanan/deal menang — tidak dapat dihapus permanen agar laporan omzet tetap benar. Gunakan Anonimkan.');
      await db.delete(contacts).where(eq(contacts.id, id));
      await audit(actor(me), 'contact.purge', 'contact', id, c.deletionReason, {}, ip(req));
    } else throw new HttpError(404, 'Jenis tidak dikenal');
    return { ok: true };
  });

  /** Anonimkan kontak (UU PDP/GDPR) — hapus PII, pertahankan angka transaksi. */
  app.post('/contacts/:id/anonymize', async (req) => {
    const me = requirePerm(req, 'contacts.anonymize');
    const b = z.object({ password: z.string().max(500).optional(), reason: reasonSchema }).parse(req.body);
    await reauth(me, b.password);
    const [c] = await db.select().from(contacts).where(and(eq(contacts.id, (req.params as { id: string }).id), eq(contacts.workspaceId, me.workspaceId)));
    if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
    if (c.anonymizedAt) throw new HttpError(400, 'Kontak sudah dianonimkan');
    const label = await anonymizeContact(me.workspaceId, c.id);
    await audit(actor(me), 'contact.anonymize', 'contact', c.id, b.reason, { label, hadTransactions: await hasTransactions(c.id) }, ip(req));
    return { ok: true, label };
  });

  // ── Kebijakan retensi & tarik pesan ──
  app.put('/governance/settings', async (req) => {
    const me = requirePerm(req, 'governance.settings');
    const b = z.object({ trashRetentionDays: z.number().int().min(1).max(3650), agentRevokeMinutes: z.number().int().min(0).max(2880) }).parse(req.body);
    const [before] = await db.select().from(governanceSettings).where(eq(governanceSettings.workspaceId, me.workspaceId));
    await db.insert(governanceSettings).values({ workspaceId: me.workspaceId, ...b }).onConflictDoUpdate({ target: governanceSettings.workspaceId, set: { ...b, updatedAt: new Date() } });
    await audit(actor(me), 'governance.settings', 'workspace', me.workspaceId, null, { before: before ? { trashRetentionDays: before.trashRetentionDays, agentRevokeMinutes: before.agentRevokeMinutes } : null, after: b }, ip(req));
    return { ok: true };
  });

  // ── Audit log (admin, hanya baca) ──
  app.get('/audit-logs', async (req) => {
    const me = requirePerm(req, 'governance.audit');
    const q = z.object({ action: z.string().max(60).optional(), actorId: z.string().uuid().optional(), targetId: z.string().max(80).optional(), before: z.string().optional() }).parse(req.query);
    return db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.workspaceId, me.workspaceId),
          q.action ? sql`${auditLogs.action} like ${`${q.action}%`}` : undefined,
          q.actorId ? eq(auditLogs.actorId, q.actorId) : undefined,
          q.targetId ? eq(auditLogs.targetId, q.targetId) : undefined,
          q.before ? lt(auditLogs.createdAt, new Date(q.before)) : undefined,
        ),
      )
      .orderBy(desc(auditLogs.createdAt))
      .limit(200);
  });

}

/** Retensi otomatis: kosongkan Sampah yang lebih tua dari N hari (kontak bertransaksi dianonimkan). */
export async function purgeExpiredTrash() {
  if (!(await redis.set('governance:purge:lock', '1', 'EX', 3600, 'NX'))) return;
  const all = await db.select().from(governanceSettings);
  const wsIds = (await db.execute<{ id: string }>(sql`select id from workspaces`)).map((r) => r.id);
  for (const ws of wsIds) {
    const days = all.find((s) => s.workspaceId === ws)?.trashRetentionDays ?? 30;
    const cutoff = new Date(Date.now() - days * 86400_000);
    const sys = { workspaceId: ws, id: null, name: 'Sistem (retensi)', role: 'system' };
    const msgs = await db.delete(messages).where(and(eq(messages.workspaceId, ws), lt(messages.trashedAt, cutoff))).returning({ id: messages.id });
    const convs = await db.delete(conversations).where(and(eq(conversations.workspaceId, ws), lt(conversations.deletedAt, cutoff))).returning({ id: conversations.id });
    const cts = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, ws), lt(contacts.deletedAt, cutoff)));
    let anonymized = 0;
    for (const c of cts) if ((await purgeOrAnonymizeContact(ws, c.id)) === 'anonymized') anonymized++;
    if (msgs.length + convs.length + cts.length) {
      await audit(sys, 'retention.purge', 'workspace', ws, `Sampah > ${days} hari`, { messages: msgs.length, conversations: convs.length, contacts: cts.length - anonymized, anonymized });
      log.info({ ws, messages: msgs.length, conversations: convs.length, contacts: cts.length }, 'retensi Sampah dijalankan');
    }
  }
}

export function startTrashRetention() {
  const run = () => void purgeExpiredTrash().catch((err) => log.error({ err }, 'retensi Sampah gagal'));
  setTimeout(run, 90_000);
  setInterval(run, 6 * 3600_000);
}
