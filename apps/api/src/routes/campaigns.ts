import { salutationOf } from '@omni/shared';
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { campaignRecipients, campaigns, contactTags, contacts, messages, segments, sequenceEnrollments, sequences, statusPosts } from '@omni/db';
import { CHANNEL_CAPABILITIES } from '@omni/shared';
import { visibleChannelIds, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db, hintError } from '../context.ts';
import { assertEditable, publishStatus } from '../services/campaigns.ts';
import { waRpc } from '../services/conversation-start.ts';
import { getChannel } from '../services/ingest.ts';
import { normalizePhone } from './contacts.ts';
import { segmentContacts } from '../services/segments.ts';
import { fieldVars } from '../services/contact-fields.ts';
import { inRegions } from '../services/address.ts';
import { REGION_CODE } from '../services/regions.ts';
import { contactScope } from '../services/scope.ts';

const attachment = z.object({ kind: z.enum(['image', 'video', 'audio', 'document', 'sticker']), key: z.string(), mime: z.string(), name: z.string().optional(), size: z.number().optional() });

const audience = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('contacts'),
    tagIds: z.array(z.string()).default([]),
    leadStatusIds: z.array(z.string()).default([]),
    stageIds: z.array(z.string()).default([]),
    regionCodes: z.array(z.string().regex(REGION_CODE, 'Kode wilayah tidak valid')).max(50).default([]),
  }),
  z.object({
    type: z.literal('rows'),
    rows: z.array(z.record(z.string(), z.string())).min(1).max(20_000),
    addressColumn: z.string(),
    nameColumn: z.string().optional(),
    defaultCountryCode: z.string().regex(/^\d{1,4}$/).default('62'),
    consentAttestation: z.boolean().default(false),
  }),
  z.object({ type: z.literal('segment'), segmentId: z.string().uuid() }),
  z.object({ type: z.literal('groups'), groups: z.array(z.object({ jid: z.string().regex(/@g\.us$/), name: z.string() })).min(1).max(200) }),
]);

const campaignBody = z.object({
  name: z.string().min(1).max(120),
  channelId: z.string(),
  category: z.enum(['marketing', 'transactional']).default('marketing'),
  body: z.string().max(4096).default(''),
  attachments: z.array(attachment).max(3).default([]),
  template: z.object({ id: z.string(), params: z.array(z.string().max(500)).max(20) }).nullable().optional(),
  minDelaySec: z.number().int().min(3).max(600).default(8),
  maxDelaySec: z.number().int().min(3).max(1200).default(25),
  dailyCap: z.number().int().min(1).max(10_000).default(200),
  respectQuietHours: z.boolean().default(true),
  audience,
});

async function stats(ids: string[]) {
  if (!ids.length) return new Map<string, Record<string, number>>();
  const rows = await db
    .select({
      campaignId: campaignRecipients.campaignId,
      total: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'pending')::int`,
      sent: sql<number>`count(*) filter (where ${campaignRecipients.status} in ('sent','queued'))::int`,
      skipped: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'skipped')::int`,
      failed: sql<number>`count(*) filter (where ${campaignRecipients.status} = 'failed' or ${messages.deliveryStatus} = 'failed')::int`,
      delivered: sql<number>`count(*) filter (where ${messages.deliveryStatus} in ('delivered','read'))::int`,
      read: sql<number>`count(*) filter (where ${messages.deliveryStatus} = 'read')::int`,
    })
    .from(campaignRecipients)
    .leftJoin(messages, eq(messages.id, campaignRecipients.messageId))
    .where(inArray(campaignRecipients.campaignId, ids))
    .groupBy(campaignRecipients.campaignId);
  return new Map(rows.map((r) => [r.campaignId, r as unknown as Record<string, number>]));
}

async function assertChannel(me: AuthUser, channelId: string) {
  if (!(await visibleChannelIds(me)).includes(channelId)) throw new HttpError(403, 'Channel tidak dapat diakses');
}

/** Kampanye mengikuti hak channel-nya: izin kampanye saja tidak membuka channel yang tidak boleh diakses user. */
async function loadCampaign(me: AuthUser, id: string) {
  const [c] = await db.select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.workspaceId, me.workspaceId)));
  if (!c) throw new HttpError(404, 'Kampanye tidak ditemukan');
  await assertChannel(me, c.channelId);
  return c;
}

async function loadSequence(me: AuthUser, id: string) {
  const [s] = await db.select().from(sequences).where(and(eq(sequences.id, id), eq(sequences.workspaceId, me.workspaceId)));
  if (!s) throw new HttpError(404, 'Sequence tidak ditemukan');
  await assertChannel(me, s.channelId);
  return s;
}

/** Bangun daftar penerima dari audiens (kontak terfilter / baris CSV / grup). */
async function buildRecipients(workspaceId: string, campaignId: string, a: z.infer<typeof audience>, channelType: string) {
  await db.delete(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId));
  const recs: (typeof campaignRecipients.$inferInsert)[] = [];
  if (a.type === 'contacts') {
    const conds: (SQL | undefined)[] = [eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), eq(contacts.isGroup, false), isNull(contacts.deletedAt)];
    if (a.leadStatusIds.length) conds.push(inArray(contacts.leadStatusId, a.leadStatusIds));
    if (a.stageIds.length) conds.push(inArray(contacts.pipelineStageId, a.stageIds));
    if (a.regionCodes.length) conds.push(inRegions(contacts.regionCode, a.regionCodes));
    if (a.tagIds.length) conds.push(sql`exists (select 1 from ${contactTags} where contact_id = ${contacts.id} and tag_id in ${a.tagIds})`);
    conds.push(channelType === 'email' ? sql`${contacts.email} is not null` : sql`${contacts.phone} is not null`);
    const rows = await db.select().from(contacts).where(and(...conds)).limit(50_000);
    for (const c of rows) {
      recs.push({ campaignId, kind: 'person', address: channelType === 'email' ? c.email! : c.phone!, name: c.name, contactId: c.id, vars: { ...fieldVars(c.customAttrs), sapaan: salutationOf(c), nama: c.name ?? '', telepon: c.phone ?? '', email: c.email ?? '', perusahaan: c.company ?? '' } });
    }
  } else if (a.type === 'rows') {
    for (const r of a.rows) {
      const raw = r[a.addressColumn];
      const address = channelType === 'email' ? raw?.trim().toLowerCase() : normalizePhone(raw, a.defaultCountryCode);
      if (!address) continue;
      const vars: Record<string, string> = {};
      for (const [k, v] of Object.entries(r)) vars[k.toLowerCase().trim()] = String(v ?? '');
      if (a.consentAttestation) vars.__consent = '1';
      recs.push({ campaignId, kind: 'person', address, name: a.nameColumn ? r[a.nameColumn] : undefined, vars });
    }
  } else if (a.type === 'segment') {
    const [seg] = await db.select().from(segments).where(and(eq(segments.id, a.segmentId), eq(segments.workspaceId, workspaceId)));
    if (!seg) throw new HttpError(404, 'Segmen tidak ditemukan');
    for (const c of await segmentContacts(workspaceId, seg.filters)) {
      const address = channelType === 'email' ? c.email : c.phone;
      if (!address) continue;
      recs.push({ campaignId, kind: 'person', address, name: c.name, contactId: c.id, vars: { ...fieldVars(c.customAttrs), sapaan: salutationOf(c), nama: c.name ?? '', telepon: c.phone ?? '', email: c.email ?? '', perusahaan: c.company ?? '' } });
    }
  } else {
    for (const g of a.groups) recs.push({ campaignId, kind: 'group', address: g.jid, name: g.name, vars: { grup: g.name } });
  }
  let inserted = 0;
  for (let i = 0; i < recs.length; i += 1000) {
    const rows = await db.insert(campaignRecipients).values(recs.slice(i, i + 1000)).onConflictDoNothing().returning({ id: campaignRecipients.id });
    inserted += rows.length;
  }
  return inserted;
}

/** Satu jalur pembuatan kampanye untuk UI & API publik (aturan sama). */
export async function createCampaign(workspaceId: string, userId: string, body: z.infer<typeof campaignBody>) {
  const channel = await getChannel(body.channelId);
  if (!channel || channel.workspaceId !== workspaceId) throw new HttpError(404, 'Channel tidak ditemukan');
  if (['telegram', 'messenger', 'instagram'].includes(channel.type)) throw new HttpError(400, 'Platform ini tidak mengizinkan pesan massal yang dimulai bisnis');
  if (channel.type === 'wa_cloud' && !body.template) throw new HttpError(400, 'WhatsApp Cloud API: kampanye wajib memakai template resmi');
  if (!body.template && !body.body.trim() && !body.attachments.length) throw new HttpError(400, 'Isi pesan kosong');
  if (body.audience.type === 'groups' && !CHANNEL_CAPABILITIES[channel.type].groups) throw new HttpError(400, 'Channel ini tidak mendukung grup (ADR-0016)');
  const { audience: aud, ...rest } = body;
  const [c] = await db.insert(campaigns).values({ ...rest, template: rest.template ?? null, workspaceId, createdBy: userId }).returning();
  const n = await buildRecipients(workspaceId, c!.id, aud, channel.type);
  return { ...c!, recipients: n };
}

export { campaignBody };

export async function campaignRoutes(app: FastifyInstance) {
  app.get('/campaigns', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const rows = await db.select().from(campaigns).where(and(eq(campaigns.workspaceId, me.workspaceId), inArray(campaigns.channelId, await visibleChannelIds(me)))).orderBy(desc(campaigns.createdAt)).limit(200);
    const st = await stats(rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, stats: st.get(r.id) ?? {} }));
  });

  app.get('/campaigns/:id', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const c = await loadCampaign(me, (req.params as { id: string }).id);
    const st = await stats([c.id]);
    const reasons = await db
      .select({ reason: campaignRecipients.skipReason, n: sql<number>`count(*)::int` })
      .from(campaignRecipients)
      .where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.status, 'skipped')))
      .groupBy(campaignRecipients.skipReason);
    const recipients = await db
      .select({ r: campaignRecipients, delivery: messages.deliveryStatus })
      .from(campaignRecipients)
      .leftJoin(messages, eq(messages.id, campaignRecipients.messageId))
      .where(eq(campaignRecipients.campaignId, c.id))
      .orderBy(asc(campaignRecipients.id))
      .limit(500);
    return { ...c, stats: st.get(c.id) ?? {}, skipReasons: reasons, recipients: recipients.map((x) => ({ ...x.r, delivery: x.delivery })) };
  });

  app.post('/campaigns', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const body = campaignBody.parse(req.body);
    await assertChannel(me, body.channelId);
    return createCampaign(me.workspaceId, me.id, body);
  });

  app.patch('/campaigns/:id', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const c = await loadCampaign(me, (req.params as { id: string }).id);
    assertEditable(c);
    const body = campaignBody.partial().parse(req.body);
    if (body.channelId !== undefined) await assertChannel(me, body.channelId);
    const { audience: aud, ...rest } = body;
    await db.update(campaigns).set({ ...rest, ...(rest.template !== undefined ? { template: rest.template ?? null } : {}) }).where(eq(campaigns.id, c.id));
    if (aud) {
      const channel = await getChannel(rest.channelId ?? c.channelId);
      await buildRecipients(me.workspaceId, c.id, aud, channel!.type);
    }
    return { ok: true };
  });

  app.post('/campaigns/:id/schedule', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const c = await loadCampaign(me, (req.params as { id: string }).id);
    assertEditable(c);
    const { scheduledAt } = z.object({ scheduledAt: z.iso.datetime({ offset: true }).nullable().optional() }).parse(req.body ?? {});
    const at = scheduledAt ? new Date(scheduledAt) : null;
    await db.update(campaigns).set({ status: 'scheduled', scheduledAt: at, statusReason: null, approvedBy: me.id }).where(eq(campaigns.id, c.id));
    return { ok: true };
  });

  for (const [action, from, to] of [
    ['pause', ['running', 'scheduled'], 'paused'],
    ['resume', ['paused'], 'running'],
    ['cancel', ['draft', 'scheduled', 'running', 'paused'], 'cancelled'],
  ] as const) {
    app.post(`/campaigns/:id/${action}`, async (req) => {
      const me = requirePerm(req, 'campaigns.manage');
      const c = await loadCampaign(me, (req.params as { id: string }).id);
      if (!(from as readonly string[]).includes(c.status)) throw new HttpError(400, `Tidak dapat ${action} dari status ${c.status}`);
      await db.update(campaigns).set({ status: to, statusReason: action === 'pause' ? 'Dijeda manual' : null }).where(eq(campaigns.id, c.id));
      return { ok: true };
    });
  }

  app.delete('/campaigns/:id', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const c = await loadCampaign(me, (req.params as { id: string }).id);
    if (!['draft', 'cancelled', 'completed'].includes(c.status)) throw new HttpError(400, 'Batalkan kampanye lebih dulu');
    await db.delete(campaigns).where(eq(campaigns.id, c.id));
    return { ok: true };
  });

  app.get('/channels/:id/groups', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const { id } = req.params as { id: string };
    if (!(await visibleChannelIds(me)).includes(id)) throw new HttpError(403, 'Akses ditolak');
    const channel = await getChannel(id);
    if (channel?.type !== 'wa_baileys') throw new HttpError(400, 'Hanya WhatsApp (Baileys)');
    return waRpc<{ jid: string; subject: string; size: number; isAdmin: boolean }[]>({ type: 'groups', channelId: id }, 20_000);
  });

  // ── Kalender ──────────────────────────────────────────────────────────────
  app.get('/campaigns-calendar', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const q = z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }).parse(req.query);
    const from = new Date(q.from);
    const to = new Date(q.to);
    const visible = await visibleChannelIds(me);
    const camp = await db
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.workspaceId, me.workspaceId), inArray(campaigns.channelId, visible), or(and(gte(campaigns.scheduledAt, from), lte(campaigns.scheduledAt, to)), and(gte(campaigns.startedAt, from), lte(campaigns.startedAt, to)))));
    const posts = await db
      .select()
      .from(statusPosts)
      .where(and(eq(statusPosts.workspaceId, me.workspaceId), inArray(statusPosts.channelId, visible), or(and(gte(statusPosts.scheduledAt, from), lte(statusPosts.scheduledAt, to)), and(gte(statusPosts.postedAt, from), lte(statusPosts.postedAt, to)))));
    return {
      items: [
        ...camp.map((c) => ({ type: 'campaign', id: c.id, title: c.name, at: c.scheduledAt ?? c.startedAt, status: c.status })),
        ...posts.map((p) => ({ type: 'status', id: p.id, title: p.text?.slice(0, 40) || 'Status', at: p.scheduledAt ?? p.postedAt, status: p.status })),
      ],
    };
  });

  // ── Sequence follow-up ────────────────────────────────────────────────────
  const seqBody = z.object({
    name: z.string().min(1).max(80),
    channelId: z.string(),
    category: z.enum(['marketing', 'transactional']).default('marketing'),
    steps: z.array(z.object({ delayHours: z.number().min(0).max(24 * 90), body: z.string().min(1).max(4096), attachments: z.array(attachment).max(3).optional() })).min(1).max(20),
    stopOnReply: z.boolean().default(true),
    active: z.boolean().default(true),
  });
  app.get('/sequences', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const rows = await db.select().from(sequences).where(and(eq(sequences.workspaceId, me.workspaceId), inArray(sequences.channelId, await visibleChannelIds(me)))).orderBy(asc(sequences.name));
    const counts = rows.length
      ? await db
          .select({ id: sequenceEnrollments.sequenceId, status: sequenceEnrollments.status, n: sql<number>`count(*)::int` })
          .from(sequenceEnrollments)
          .where(inArray(sequenceEnrollments.sequenceId, rows.map((r) => r.id)))
          .groupBy(sequenceEnrollments.sequenceId, sequenceEnrollments.status)
      : [];
    return rows.map((r) => ({ ...r, enrollments: Object.fromEntries(counts.filter((c) => c.id === r.id).map((c) => [c.status, c.n])) }));
  });
  app.post('/sequences', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const body = seqBody.parse(req.body);
    await assertChannel(me, body.channelId);
    const [row] = await db.insert(sequences).values({ ...body, workspaceId: me.workspaceId }).returning();
    return row;
  });
  app.put('/sequences/:id', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const s = await loadSequence(me, (req.params as { id: string }).id);
    const body = seqBody.parse(req.body);
    await assertChannel(me, body.channelId);
    const [row] = await db.update(sequences).set(body).where(eq(sequences.id, s.id)).returning();
    return row;
  });
  app.delete('/sequences/:id', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const s = await loadSequence(me, (req.params as { id: string }).id);
    await db.delete(sequences).where(eq(sequences.id, s.id));
    return { ok: true };
  });
  app.post('/sequences/:id/enroll', async (req) => {
    const me = requirePerm(req, 'campaigns.enroll');
    const { contactIds } = z.object({ contactIds: z.array(z.string()).min(1).max(5000) }).parse(req.body);
    const s = await loadSequence(me, (req.params as { id: string }).id);
    const valid = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, me.workspaceId), inArray(contacts.id, contactIds), await contactScope(me)));
    const nextAt = new Date(Date.now() + (s.steps[0]?.delayHours ?? 0) * 3600_000);
    if (valid.length) {
      await db
        .insert(sequenceEnrollments)
        .values(valid.map((c) => ({ sequenceId: s.id, contactId: c.id, nextAt })))
        .onConflictDoUpdate({ target: [sequenceEnrollments.sequenceId, sequenceEnrollments.contactId], set: { status: 'active', stepIndex: 0, nextAt, stoppedReason: null } });
    }
    return { enrolled: valid.length };
  });
  app.get('/sequences/:id/enrollments', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    const s = await loadSequence(me, (req.params as { id: string }).id);
    return db
      .select({ e: sequenceEnrollments, name: contacts.name, phone: contacts.phone })
      .from(sequenceEnrollments)
      .innerJoin(contacts, eq(contacts.id, sequenceEnrollments.contactId))
      .where(eq(sequenceEnrollments.sequenceId, s.id))
      .orderBy(desc(sequenceEnrollments.createdAt))
      .limit(500)
      .then((rows) => rows.map((r) => ({ ...r.e, name: r.name, phone: r.phone })));
  });

  // ── Status WhatsApp ───────────────────────────────────────────────────────
  app.get('/status-posts', async (req) => {
    const me = requirePerm(req, 'campaigns.view');
    return db.select().from(statusPosts).where(and(eq(statusPosts.workspaceId, me.workspaceId), inArray(statusPosts.channelId, await visibleChannelIds(me)))).orderBy(desc(statusPosts.createdAt)).limit(200);
  });
  app.post('/status-posts', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const body = z
      .object({
        channelId: z.string(),
        kind: z.enum(['text', 'image', 'video']),
        text: z.string().max(700).optional(),
        backgroundColor: z.string().regex(/^#[0-9a-f]{6}$/i).default('#4f46e5'),
        attachment: attachment.nullable().optional(),
        scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
      })
      .parse(req.body);
    const channel = await getChannel(body.channelId);
    if (!channel || channel.workspaceId !== me.workspaceId) throw new HttpError(404, 'Channel tidak ditemukan');
    await assertChannel(me, channel.id);
    if (!CHANNEL_CAPABILITIES[channel.type].status) throw new HttpError(400, 'Status hanya tersedia di WhatsApp (Baileys) — ADR-0016');
    if (!body.scheduledAt && channel.connStatus !== 'connected') throw hintError(409, 'channel.wa_disconnected', { id: channel.id, name: channel.name });
    if (body.kind === 'text' && !body.text?.trim()) throw new HttpError(400, 'Teks status kosong');
    if (body.attachment && body.kind !== body.attachment.kind) throw new HttpError(400, `Jenis berkas (${body.attachment.kind}) tidak sesuai dengan jenis status (${body.kind})`);
    if (body.attachment?.size && body.attachment.size > 64 * 1024 * 1024) throw new HttpError(400, 'Berkas terlalu besar untuk Status WhatsApp (maks. 64 MB; video ideal ≤16 MB / 30 detik)');
    if (body.kind !== 'text' && !body.attachment) throw new HttpError(400, 'Lampirkan foto/video');
    const [row] = await db
      .insert(statusPosts)
      .values({ ...body, attachment: body.attachment ?? null, scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null, workspaceId: me.workspaceId, createdBy: me.id })
      .returning();
    if (!row!.scheduledAt) await publishStatus(row!.id);
    return row;
  });
  app.post('/status-posts/:id/cancel', async (req) => {
    const me = requirePerm(req, 'campaigns.manage');
    const [p] = await db.select().from(statusPosts).where(and(eq(statusPosts.id, (req.params as { id: string }).id), eq(statusPosts.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Status tidak ditemukan');
    await assertChannel(me, p.channelId);
    await db.update(statusPosts).set({ status: 'cancelled' }).where(and(eq(statusPosts.id, p.id), eq(statusPosts.status, 'scheduled')));
    return { ok: true };
  });
}
