/** Calon kontak dari chat masuk: antrean peninjauan & keputusan (ADR-0040). */
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contactTags, contacts, conversations } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';
import { attachTags, contactColumns, findDuplicateContact, newContactSchema, normalizeChannels, validTagIds } from '../services/contact-create.ts';
import { matchSuggestions, refreshAfterDecision, reviewRow } from '../services/contact-review.ts';
import { maskPayload } from '../services/masking.ts';
import { assertContactAccess, contactScope } from '../services/scope.ts';
import { loadContactForReview, mergeContactsInto } from './contacts.ts';

const UNDECIDED = ['pending', 'needs_review'] as const;

const decisionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), contact: newContactSchema }),
  z.object({ action: z.literal('merge'), targetId: z.string().uuid() }),
  z.object({ action: z.literal('ignore') }),
  z.object({ action: z.literal('not_customer') }),
  z.object({ action: z.literal('reopen') }),
  /** Untuk kontak "perlu ditinjau": setujui apa adanya */
  z.object({ action: z.literal('approve') }),
]);

export async function contactReviewRoutes(app: FastifyInstance) {
  // Antrean: calon kontak + yang dibuat otomatis tapi perlu ditinjau
  app.get('/contacts/review', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const q = z.object({ status: z.enum(['undecided', 'ignored', 'not_customer']).default('undecided') }).parse(req.query);
    const statuses = q.status === 'undecided' ? [...UNDECIDED] : [q.status];
    const rows = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), inArray(contacts.verificationStatus, statuses), await contactScope(me)))
      .orderBy(desc(contacts.createdAt))
      .limit(100);
    const items = [];
    for (const c of rows) {
      const info = await reviewRow(c);
      const m = maskPayload({ phone: c.phone, email: c.email }, me.masked);
      items.push({
        id: c.id,
        name: c.name,
        channelDisplayName: c.channelDisplayName,
        phone: m.phone,
        email: m.email,
        verificationStatus: c.verificationStatus,
        createdAt: c.createdAt,
        conversationId: info.first?.conversationId ?? null,
        channelType: info.first?.channelType ?? null,
        channelName: info.first?.channelName ?? null,
        lastMessagePreview: info.first?.preview ?? null,
        inboundCount: info.inboundCount,
        suggestions: statuses.some((s) => s === 'pending' || s === 'needs_review') ? await matchSuggestions(me, c, 3) : [],
      });
    }
    return { items };
  });

  app.get('/contacts/review/count', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const [r] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), inArray(contacts.verificationStatus, [...UNDECIDED]), await contactScope(me)));
    return { count: r?.n ?? 0 };
  });

  app.get('/contacts/:id/match-suggestions', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await loadContactForReview(me, (req.params as { id: string }).id);
    return { suggestions: await matchSuggestions(me, c, 5) };
  });

  app.post('/contacts/:id/decision', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await loadContactForReview(me, (req.params as { id: string }).id);
    const b = decisionBody.parse(req.body);
    const actor = { workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName };
    const now = new Date();
    const stamp = { verificationDecidedAt: now, verificationDecidedBy: me.id };

    if (b.action === 'reopen') {
      if (!['ignored', 'not_customer'].includes(c.verificationStatus)) throw new HttpError(409, 'Kontak ini tidak sedang diabaikan');
      await db.update(contacts).set({ verificationStatus: 'pending', ...stamp }).where(eq(contacts.id, c.id));
      await db.update(conversations).set({ quarantined: false, status: 'open' }).where(and(eq(conversations.contactId, c.id), eq(conversations.quarantined, true)));
    } else {
      if (!['pending', 'needs_review'].includes(c.verificationStatus)) throw new HttpError(409, 'Kontak ini sudah diputuskan');
      if (b.action === 'approve') {
        await db.update(contacts).set({ verificationStatus: 'verified', ...stamp }).where(eq(contacts.id, c.id));
      } else if (b.action === 'add') {
        if (!me.permissions.has('contacts.create')) throw new HttpError(403, 'Akses ditolak: peran Anda tidak punya izin membuat kontak');
        const ch = normalizeChannels(b.contact);
        const dup = await findDuplicateContact(me.workspaceId, ch, c.id);
        if (dup) throw new HttpError(409, `Nomor/email ini sudah dipakai kontak "${dup.name ?? dup.channelDisplayName ?? 'tanpa nama'}". Gabungkan saja ke kontak itu.`, undefined, { duplicateOf: { id: dup.id, name: dup.name ?? dup.channelDisplayName } });
        const cols = await contactColumns(b.contact, ch);
        // Nama profil channel tetap tersimpan terpisah; nama resmi = yang dikonfirmasi pengguna
        await db.update(contacts).set({ ...cols, verificationStatus: 'verified', source: c.source ?? 'chat', ownerUserId: c.ownerUserId ?? (me.dataScope === 'workspace' ? null : me.id), ...stamp }).where(eq(contacts.id, c.id));
        await attachTags(c.id, await validTagIds(me.workspaceId, b.contact.tagIds));
      } else if (b.action === 'merge') {
        if (!me.permissions.has('contacts.merge')) throw new HttpError(403, 'Akses ditolak: peran Anda tidak punya izin menggabungkan kontak');
        if (b.targetId === c.id) throw new HttpError(400, 'Tidak bisa menggabungkan kontak dengan dirinya sendiri');
        const target = await loadContactForReview(me, b.targetId);
        if (['pending', 'ignored', 'not_customer'].includes(target.verificationStatus)) throw new HttpError(400, 'Gabungkan ke kontak yang sudah terverifikasi');
        const mergeLogId = await mergeContactsInto(me, target, c);
        await audit(actor, 'contact.decision', 'contact', c.id, null, { action: 'merge', targetId: target.id, mergeLogId }, req.ip);
        await refreshAfterDecision(me.workspaceId, target.id);
        return { ok: true, contactId: target.id, mergeLogId };
      } else if (b.action === 'ignore') {
        await db.update(contacts).set({ verificationStatus: 'ignored', ...stamp }).where(eq(contacts.id, c.id));
        // Percakapan tetap tersimpan (bisa dipulihkan) tetapi keluar dari antrean staf, tanpa AI/otomasi
        await db.update(conversations).set({ quarantined: true, status: 'resolved', aiMode: 'off' }).where(eq(conversations.contactId, c.id));
      } else {
        await db.update(contacts).set({ verificationStatus: 'not_customer', ...stamp }).where(eq(contacts.id, c.id));
        await db.update(conversations).set({ aiMode: 'off' }).where(eq(conversations.contactId, c.id));
      }
    }
    await audit(actor, 'contact.decision', 'contact', c.id, null, { action: b.action }, req.ip);
    await refreshAfterDecision(me.workspaceId, c.id);
    const [fresh] = await db.select({ id: contacts.id, verificationStatus: contacts.verificationStatus }).from(contacts).where(eq(contacts.id, c.id));
    return { ok: true, contactId: c.id, verificationStatus: fresh?.verificationStatus };
  });
}
