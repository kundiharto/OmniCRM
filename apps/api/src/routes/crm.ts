import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  cannedResponses,
  channels,
  contactIdentities,
  contactRelationships,
  contactTags,
  contacts,
  conversations,
  pipelineStages,
  tags,
} from '@omni/db';
import { requireUser, visibleChannelIds, type AuthUser, requirePerm, can } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { markActor } from '../services/notifications.ts';
import { defaultPipeline } from './crm-plus.ts';
import { emitToWorkspace } from '../realtime.ts';
import { assertContactAccess, conversationScope } from '../services/scope.ts';
import { isMasked } from '../services/masking.ts';
import { DECISION_ROLES, SALUTATIONS, formatNpwp, normalizePhone, type DecisionRole } from '@omni/shared';
import { smartProfile } from '../services/smart-contact.ts';

async function loadContact(me: AuthUser, id: string): Promise<typeof contacts.$inferSelect> {
  const [row] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId)));
  if (!row || (row.deletedAt && !can(me, 'governance.trash_manage'))) throw new HttpError(404, 'Kontak tidak ditemukan');
  // Kontak yang sudah digabung → arahkan ke kontak hasil gabungan
  if (row.mergedIntoId) return loadContact(me, row.mergedIntoId);
  await assertContactAccess(me, row.id);
  return row;
}

async function contactDetail(me: AuthUser, rawId: string) {
  const contact = await loadContact(me, rawId);
  const id = contact.id;
  const visible = await visibleChannelIds(me);
  const [identities, contactTagRows, convs] = await Promise.all([
    db
      .select({
        id: contactIdentities.id,
        identifier: contactIdentities.identifier,
        channelId: channels.id,
        channelType: channels.type,
        channelName: channels.name,
      })
      .from(contactIdentities)
      .innerJoin(channels, eq(channels.id, contactIdentities.channelId))
      .where(eq(contactIdentities.contactId, id)),
    db
      .select({ id: tags.id, name: tags.name, color: tags.color })
      .from(contactTags)
      .innerJoin(tags, eq(tags.id, contactTags.tagId))
      .where(eq(contactTags.contactId, id))
      .orderBy(asc(tags.name)),
    visible.length
      ? db
          .select({
            id: conversations.id,
            status: conversations.status,
            lastMessageAt: conversations.lastMessageAt,
            lastMessagePreview: conversations.lastMessagePreview,
            channelType: channels.type,
            channelName: channels.name,
          })
          .from(conversations)
          .innerJoin(channels, eq(channels.id, conversations.channelId))
          .where(and(eq(conversations.contactId, id), inArray(conversations.channelId, visible), await conversationScope(me)))
          .orderBy(desc(conversations.lastMessageAt))
      : Promise.resolve([]),
  ]);
  const { nikEnc: _, ...safe } = contact; // NIK hanya lewat GET /contacts/:id/nik
  return { ...safe, identities, tags: contactTagRows, conversations: convs, smart: await smartProfile(contact) };
}

export async function crmRoutes(app: FastifyInstance) {
  // ── Kontak ────────────────────────────────────────────────────────────────
  app.get('/contacts/:id', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    return contactDetail(me, (req.params as { id: string }).id);
  });

  app.patch('/contacts/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { id } = req.params as { id: string };
    await loadContact(me, id);
    const body = z
      .object({
        name: z.string().max(120).nullable().optional(),
        email: z.string().max(200).nullable().optional(),
        phone: z.string().max(30).nullable().optional(),
        company: z.string().max(120).nullable().optional(),
        notes: z.string().max(5000).nullable().optional(),
        pipelineStageId: z.string().nullable().optional(),
        leadStatusId: z.string().nullable().optional(),
        dealValue: z.number().int().min(0).nullable().optional(),
        ownerUserId: z.string().nullable().optional(),
        source: z.string().max(60).nullable().optional(),
        consentStatus: z.enum(['unknown', 'opted_in', 'opted_out']).optional(),
        /** true = berhenti total (semua pesan otomatis & ERP); ADR-0050 */
        transactionalOptOut: z.boolean().optional(),
        // Smart Contact (ADR-0031)
        salutation: z.enum(SALUTATIONS).nullable().optional(),
        dobDay: z.number().int().min(1).max(31).nullable().optional(),
        dobMonth: z.number().int().min(1).max(12).nullable().optional(),
        dobYear: z.number().int().min(1900).max(2100).nullable().optional(),
        partnerSince: z.iso.date().nullable().optional(),
        isVip: z.boolean().optional(),
        decisionRole: z.enum(Object.keys(DECISION_ROLES) as [DecisionRole, ...DecisionRole[]]).nullable().optional(),
        referredByContactId: z.string().uuid().nullable().optional(),
        npwp: z.string().max(40).nullable().optional(),
      })
      .parse(req.body);
    // Bidang yang disamarkan bagi peran ini tidak boleh ditulis balik
    if (me.masked.has('phone')) delete body.phone;
    if (me.masked.has('email')) delete body.email;
    if (me.masked.has('deal_value')) delete body.dealValue;
    if (isMasked(body.name)) delete body.name;
    if (body.phone) {
      const phone = normalizePhone(body.phone);
      if (!phone) throw new HttpError(400, 'Nomor telepon tidak valid');
      body.phone = phone;
    }
    if (body.email) body.email = body.email.trim().toLowerCase();
    if (body.npwp) body.npwp = formatNpwp(body.npwp);
    if (body.dobDay !== undefined || body.dobMonth !== undefined || body.dobYear !== undefined) {
      const current = await loadContact(me, id);
      const day = body.dobDay === undefined ? current.dobDay : body.dobDay;
      const month = body.dobMonth === undefined ? current.dobMonth : body.dobMonth;
      const year = body.dobYear === undefined ? current.dobYear : body.dobYear;
      // Tanpa tahun, 29 Februari tetap sah
      if (day && month && day > new Date(Date.UTC(year ?? 2024, month, 0)).getUTCDate()) throw new HttpError(400, 'Tanggal lahir tidak valid');
    }
    if (body.referredByContactId) {
      if (body.referredByContactId === id) throw new HttpError(400, 'Kontak tidak bisa merujuk dirinya sendiri');
      await loadContact(me, body.referredByContactId);
    }
    const extra: Record<string, unknown> = {};
    if (body.consentStatus === 'opted_in') Object.assign(extra, { consentSource: `manual:${me.id}`, consentAt: new Date(), optedOutAt: null });
    if (body.consentStatus === 'opted_out' || body.transactionalOptOut) Object.assign(extra, { optedOutAt: new Date() });
    if (body.pipelineStageId) {
      const [stage] = await db
        .select({ id: pipelineStages.id })
        .from(pipelineStages)
        .where(and(eq(pipelineStages.id, body.pipelineStageId), eq(pipelineStages.workspaceId, me.workspaceId)));
      if (!stage) throw new HttpError(400, 'Tahap pipeline tidak valid');
    }
    if (body.leadStatusId) await markActor('contacts', id, me.id);
    if (Object.keys(body).length) await db.update(contacts).set({ ...body, ...extra }).where(eq(contacts.id, id));
    // Nama pada baris relasi yang tertaut mengikuti nama kontak (ADR-0040)
    if (body.name) await db.update(contactRelationships).set({ name: body.name }).where(eq(contactRelationships.relatedContactId, id));
    const detail = await contactDetail(me, id);
    emitToWorkspace(me.workspaceId, 'contact:update', { id });
    return detail;
  });

  app.post('/contacts/:id/tags', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { id } = req.params as { id: string };
    await loadContact(me, id);
    const body = z.object({ name: z.string().trim().min(1).max(40) }).parse(req.body);
    await db.insert(tags).values({ workspaceId: me.workspaceId, name: body.name }).onConflictDoNothing();
    const [tag] = await db
      .select()
      .from(tags)
      .where(and(eq(tags.workspaceId, me.workspaceId), eq(tags.name, body.name)));
    await db.insert(contactTags).values({ contactId: id, tagId: tag!.id }).onConflictDoNothing();
    return contactDetail(me, id);
  });

  app.delete('/contacts/:id/tags/:tagId', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { id, tagId } = req.params as { id: string; tagId: string };
    await loadContact(me, id);
    await db.delete(contactTags).where(and(eq(contactTags.contactId, id), eq(contactTags.tagId, tagId)));
    return contactDetail(me, id);
  });

  app.get('/tags', async (req) => {
    const me = requireUser(req);
    return db.select().from(tags).where(eq(tags.workspaceId, me.workspaceId)).orderBy(asc(tags.name));
  });

  app.get('/pipeline-stages', async (req) => {
    const me = requireUser(req);
    return db
      .select()
      .from(pipelineStages)
      .where(and(eq(pipelineStages.workspaceId, me.workspaceId), eq(pipelineStages.pipelineId, (await defaultPipeline(me.workspaceId)).id)))
      .orderBy(asc(pipelineStages.position));
  });

  // ── Canned responses ──────────────────────────────────────────────────────
  app.get('/canned', async (req) => {
    const me = requireUser(req);
    return db
      .select()
      .from(cannedResponses)
      .where(
        and(
          eq(cannedResponses.workspaceId, me.workspaceId),
          or(isNull(cannedResponses.ownerId), eq(cannedResponses.ownerId, me.id)),
        ),
      )
      .orderBy(asc(cannedResponses.shortcode));
  });

  app.post('/canned', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const body = z
      .object({
        shortcode: z.string().trim().min(1).max(40).regex(/^[\w-]+$/, 'Hanya huruf, angka, - dan _'),
        body: z.string().min(1).max(4096),
        shared: z.boolean().default(false),
        attachments: z.array(z.object({ kind: z.enum(['image', 'video', 'audio', 'document', 'sticker']), key: z.string(), mime: z.string(), name: z.string().optional(), size: z.number().optional() })).max(5).default([]),
      })
      .parse(req.body);
    const shared = body.shared && can(me, 'templates.shared');
    const [row] = await db
      .insert(cannedResponses)
      .values({
        workspaceId: me.workspaceId,
        ownerId: shared ? null : me.id,
        shortcode: body.shortcode,
        body: body.body,
        attachments: body.attachments,
      })
      .returning();
    return row;
  });

  app.delete('/canned/:id', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const { id } = req.params as { id: string };
    const [row] = await db
      .select()
      .from(cannedResponses)
      .where(and(eq(cannedResponses.id, id), eq(cannedResponses.workspaceId, me.workspaceId)));
    if (!row) throw new HttpError(404, 'Tidak ditemukan');
    if (row.ownerId ? row.ownerId !== me.id : !can(me, 'templates.shared')) throw new HttpError(403, 'Akses ditolak');
    await db.delete(cannedResponses).where(eq(cannedResponses.id, id));
    return { ok: true };
  });
}
