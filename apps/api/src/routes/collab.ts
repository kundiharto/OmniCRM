import { maybeSendCsat } from '../services/csat.ts';
import { and, desc, eq, isNull, or, sql, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contactTags, contacts, conversations, divisions, leadStatuses, macros, messages, orchestrationSettings, orders, pipelineStages, tags, tasks, teamMembers, teams, users } from '@omni/db';
import { WS, renderVariables, salutationOf } from '@omni/shared';
import { loadAccessibleConversation, requirePerm, can, assertPerm, visibleChannelIds } from '../auth.ts';
import { HttpError, db, io } from '../context.ts';
import { emitToChannel, rooms } from '../realtime.ts';
import { fieldVars } from '../services/contact-fields.ts';
import { DEFAULT_ORCHESTRATION, INTENTS, invalidateOrchestration, orchestration } from '../services/orchestration.ts';
import { releaseHeld, sendFromAgent } from '../services/outbound.ts';
import { conversationView, messageView } from '../views.ts';
import { conversationScope } from '../services/scope.ts';
import { onConversationResolved } from '../services/extraction.ts';
import { markActor, notifyLater } from '../services/notifications.ts';

const NO_ID = '00000000-0000-0000-0000-000000000000';

/** Fase 17 (ADR-0024): bisikan, persetujuan, snooze, macro, tim & pengaturan orkestrasi. */
export async function collabRoutes(app: FastifyInstance) {
  // ── Bisikan supervisor (tidak pernah dikirim ke pelanggan) ──
  app.post('/conversations/:id/whisper', async (req) => {
    const me = requirePerm(req, 'inbox.whisper');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const b = z.object({ text: z.string().trim().min(1).max(2000), toUserId: z.string().uuid().optional() }).parse(req.body);
    const to = b.toUserId ?? conv.assigneeId;
    if (!to) throw new HttpError(400, 'Percakapan belum punya penangani — pilih staf tujuan');
    const [toUser] = await db.select({ name: users.name }).from(users).where(and(eq(users.id, to), eq(users.workspaceId, me.workspaceId)));
    if (!toUser) throw new HttpError(404, 'Staf tidak ditemukan');
    const [m] = await db
      .insert(messages)
      .values({ workspaceId: conv.workspaceId, conversationId: conv.id, channelId: conv.channelId, direction: 'out', senderType: 'user', senderId: me.id, kind: 'note', isPrivateNote: true, deliveryStatus: 'sent', body: b.text, meta: { whisper: true, whisperTo: to, whisperToName: toUser.name } })
      .returning({ id: messages.id });
    const view = await messageView(m!.id);
    // Hanya staf tujuan & manajer yang menerima
    io().to([rooms.user(to), rooms.wsAdmin(conv.workspaceId)]).emit(WS.messageNew, view);
    notifyLater({ workspaceId: me.workspaceId, type: 'whisper', userIds: [to], actorId: me.id, title: `Bisikan dari ${me.name}`, body: b.text, link: `/inbox/${conv.id}`, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, groupKey: `whisper:${conv.id}` });
    return view;
  });

  // ── Gerbang persetujuan ──
  app.post('/messages/:id/approval', async (req) => {
    const me = requirePerm(req, 'inbox.approve');
    const { action } = z.object({ action: z.enum(['approve', 'reject']) }).parse(req.body);
    const id = (req.params as { id: string }).id;
    const [target] = await db.select({ conversationId: messages.conversationId }).from(messages).where(and(eq(messages.id, id), eq(messages.workspaceId, me.workspaceId)));
    if (!target) throw new HttpError(404, 'Tidak ada balasan yang menunggu persetujuan');
    await loadAccessibleConversation(me, target.conversationId);
    return releaseHeld(me, id, action);
  });
  app.get('/approvals/pending', async (req) => {
    const me = requirePerm(req, 'inbox.approve');
    return db
      .select({ id: messages.id, body: messages.body, conversationId: messages.conversationId, createdAt: messages.createdAt, meta: messages.meta, senderName: users.name, contactName: contacts.name })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .innerJoin(contacts, eq(contacts.id, conversations.contactId))
      .leftJoin(users, eq(users.id, messages.senderId))
      .where(and(eq(messages.workspaceId, me.workspaceId), eq(messages.approvalStatus, 'pending'), inArray(messages.channelId, [NO_ID, ...(await visibleChannelIds(me))]), await conversationScope(me)))
      .orderBy(desc(messages.createdAt))
      .limit(100);
  });

  // ── Snooze ──
  app.post('/conversations/:id/snooze', async (req) => {
    const me = requirePerm(req, 'inbox.update');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const b = z.object({ until: z.iso.datetime({ offset: true }).nullable().optional(), untilReply: z.boolean().default(false) }).parse(req.body);
    const until = b.until ? new Date(b.until) : null;
    if (until && until.getTime() < Date.now() + 60_000) throw new HttpError(400, 'Waktu tunda harus di masa depan');
    await db.update(conversations).set({ snoozedUntil: until, snoozeUntilReply: b.untilReply }).where(eq(conversations.id, conv.id));
    const view = await conversationView(conv.id);
    emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, view);
    return view;
  });

  // ── Macro: template + aksi CRM ──
  app.get('/macros', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    return db.select().from(macros).where(and(eq(macros.workspaceId, me.workspaceId), or(isNull(macros.ownerId), eq(macros.ownerId, me.id)))).orderBy(macros.shortcode);
  });
  const macroBody = z.object({
    shortcode: z.string().trim().regex(/^[\w-]{1,40}$/, 'Hanya huruf, angka, - dan _'),
    title: z.string().trim().min(1).max(80),
    body: z.string().max(4096).default(''),
    shared: z.boolean().default(true),
    actions: z.array(z.object({ type: z.enum(['add_tag', 'set_lead_status', 'set_stage', 'create_task', 'assign', 'snooze', 'resolve']), value: z.string().max(120).nullable().optional(), days: z.number().int().min(0).max(365).optional(), hours: z.number().int().min(1).max(720).optional() })).max(10).default([]),
  });
  app.post('/macros', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const b = macroBody.parse(req.body);
    const shared = b.shared && can(me, 'templates.shared');
    const [m] = await db.insert(macros).values({ workspaceId: me.workspaceId, ownerId: shared ? null : me.id, shortcode: b.shortcode, title: b.title, body: b.body, actions: b.actions }).onConflictDoNothing().returning();
    if (!m) throw new HttpError(409, 'Kode macro sudah dipakai');
    return m;
  });
  app.put('/macros/:id', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const b = macroBody.parse(req.body);
    const [m] = await db.select().from(macros).where(and(eq(macros.id, (req.params as { id: string }).id), eq(macros.workspaceId, me.workspaceId)));
    if (!m) throw new HttpError(404, 'Macro tidak ditemukan');
    if (m.ownerId ? m.ownerId !== me.id : !can(me, 'templates.shared')) throw new HttpError(403, 'Akses ditolak');
    await db.update(macros).set({ shortcode: b.shortcode, title: b.title, body: b.body, actions: b.actions }).where(eq(macros.id, m.id));
    return { ok: true };
  });
  app.delete('/macros/:id', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const [m] = await db.select().from(macros).where(and(eq(macros.id, (req.params as { id: string }).id), eq(macros.workspaceId, me.workspaceId)));
    if (!m) return { ok: true };
    if (m.ownerId ? m.ownerId !== me.id : !can(me, 'templates.shared')) throw new HttpError(403, 'Akses ditolak');
    await db.delete(macros).where(eq(macros.id, m.id));
    return { ok: true };
  });

  /** Jalankan macro: isi variabel → kirim (melalui gerbang persetujuan biasa) → eksekusi aksi. preview=true hanya merender. */
  app.post('/conversations/:id/macros/:macroId', async (req) => {
    const me = requirePerm(req, 'templates.personal');
    const { id, macroId } = req.params as { id: string; macroId: string };
    const { preview, body: edited } = z.object({ preview: z.boolean().default(false), body: z.string().max(4096).optional() }).parse(req.body ?? {});
    const conv = await loadAccessibleConversation(me, id);
    const [m] = await db.select().from(macros).where(and(eq(macros.id, macroId), eq(macros.workspaceId, me.workspaceId), or(isNull(macros.ownerId), eq(macros.ownerId, me.id))));
    if (!m) throw new HttpError(404, 'Macro tidak ditemukan');
    const [contact] = await db.select().from(contacts).where(eq(contacts.id, conv.contactId));
    const [lastOrder] = await db.select().from(orders).where(eq(orders.contactId, conv.contactId)).orderBy(desc(orders.createdAt)).limit(1);
    const vars = {
      ...fieldVars(contact?.customAttrs),
      sapaan: salutationOf(contact ?? {}),
      customer_name: contact?.name ?? 'Kak',
      nama: contact?.name ?? 'Kak',
      agent_name: me.name,
      company: contact?.company ?? '',
      phone: contact?.phone ?? '',
      last_order_number: lastOrder?.number ?? '',
      last_order_total: lastOrder ? `Rp${lastOrder.total.toLocaleString('id-ID')}` : '',
      last_order_status: lastOrder?.status ?? '',
    };
    const text = renderVariables(edited ?? m.body, vars).trim();
    if (preview) return { text, actions: m.actions };
    if (text) assertPerm(me, 'inbox.reply');
    if (m.actions.length) assertPerm(me, 'inbox.update');
    const done: string[] = [];
    if (text) await sendFromAgent(me, conv, { body: text });
    for (const a of m.actions) {
      if (a.type === 'add_tag' && a.value) {
        await db.insert(tags).values({ workspaceId: me.workspaceId, name: a.value }).onConflictDoNothing();
        const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, me.workspaceId), eq(tags.name, a.value)));
        await db.insert(contactTags).values({ contactId: conv.contactId, tagId: t!.id }).onConflictDoNothing();
        done.push(`tag ${a.value}`);
      } else if (a.type === 'set_lead_status' && a.value) {
        const [ls] = await db.select({ id: leadStatuses.id }).from(leadStatuses).where(and(eq(leadStatuses.workspaceId, me.workspaceId), sql`lower(${leadStatuses.name}) = lower(${a.value})`));
        if (ls) (await db.update(contacts).set({ leadStatusId: ls.id }).where(eq(contacts.id, conv.contactId)), done.push(`status ${a.value}`));
      } else if (a.type === 'set_stage' && a.value) {
        const [st] = await db.select({ id: pipelineStages.id }).from(pipelineStages).where(and(eq(pipelineStages.workspaceId, me.workspaceId), or(eq(pipelineStages.id, a.value.match(/^[0-9a-f-]{36}$/) ? a.value : '00000000-0000-0000-0000-000000000000'), sql`lower(${pipelineStages.name}) = lower(${a.value})`)));
        if (st) (await db.update(contacts).set({ pipelineStageId: st.id }).where(eq(contacts.id, conv.contactId)), done.push(`tahap ${a.value}`));
      } else if (a.type === 'create_task') {
        await db.insert(tasks).values({ workspaceId: me.workspaceId, contactId: conv.contactId, conversationId: conv.id, assigneeId: me.id, createdBy: me.id, title: renderVariables(a.value || 'Follow-up {{customer_name}}', vars), dueAt: new Date(Date.now() + (a.days ?? 1) * 86400_000) });
        done.push(`tugas H+${a.days ?? 1}`);
      } else if (a.type === 'assign') {
        await markActor('conversations', conv.id, me.id);
        await db.update(conversations).set({ assigneeId: a.value || null }).where(eq(conversations.id, conv.id));
        done.push(a.value ? 'dialihkan' : 'dilepas');
      } else if (a.type === 'snooze') {
        await db.update(conversations).set({ snoozedUntil: new Date(Date.now() + (a.hours ?? 24) * 3600_000) }).where(eq(conversations.id, conv.id));
        done.push(`ditunda ${a.hours ?? 24} jam`);
      } else if (a.type === 'resolve') {
        await db.update(conversations).set({ status: 'resolved' }).where(eq(conversations.id, conv.id));
        if (conv.status !== 'resolved') {
          await onConversationResolved(conv.id, conv.workspaceId).catch(() => undefined);
          await maybeSendCsat(conv.id).catch(() => undefined);
        }
        done.push('diselesaikan');
      }
    }
    await db.update(macros).set({ uses: sql`${macros.uses} + 1` }).where(eq(macros.id, m.id));
    emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, await conversationView(conv.id));
    return { ok: true, sent: !!text, done };
  });

  // ── Pengaturan orkestrasi & tim ──
  app.get('/orchestration', async (req) => {
    const me = requirePerm(req, 'team.view');
    const [settings, ts, members, us] = await Promise.all([
      orchestration(me.workspaceId),
      db.select().from(teams).where(eq(teams.workspaceId, me.workspaceId)).orderBy(teams.name),
      db.select().from(teamMembers),
      db.select({ id: users.id, name: users.name, role: users.role, seniority: users.seniority, maxConcurrentChats: users.maxConcurrentChats, active: users.active }).from(users).where(eq(users.workspaceId, me.workspaceId)),
    ]);
    return { settings, defaults: DEFAULT_ORCHESTRATION, intents: INTENTS, teams: ts.map((t) => ({ ...t, memberIds: members.filter((m) => m.teamId === t.id).map((m) => m.userId) })), users: us.filter((u) => u.active) };
  });
  const minutes = z.tuple([z.number().int().min(1).max(1440), z.number().int().min(1).max(1440)]);
  app.put('/orchestration', async (req) => {
    const me = requirePerm(req, 'team.routing');
    const b = z
      .object({
        stickyDays: z.number().int().min(0).max(365),
        intentRouting: z.boolean(),
        reassignAfterMinutes: z.number().int().min(0).max(1440),
        sla: z.object({ normal: minutes, high: minutes, urgent: minutes }),
        vipTags: z.array(z.string().max(40)).max(20),
        handoverSummary: z.boolean(),
        approvalGate: z.object({ juniorAll: z.boolean(), maxDiscountPct: z.number().int().min(0).max(100).nullable(), patterns: z.array(z.string().min(2).max(120)).max(50) }),
      })
      .parse(req.body);
    await db.insert(orchestrationSettings).values({ workspaceId: me.workspaceId, data: b }).onConflictDoUpdate({ target: orchestrationSettings.workspaceId, set: { data: b, updatedAt: new Date() } });
    invalidateOrchestration(me.workspaceId);
    return { ok: true };
  });
  const teamBody = z.object({ name: z.string().trim().min(1).max(60), handle: z.string().regex(/^[a-z0-9_-]{2,30}$/, 'Handle: huruf kecil/angka, mis. gudang'), intents: z.array(z.enum(INTENTS)).default([]), memberIds: z.array(z.string().uuid()).max(200).default([]), divisionId: z.string().uuid().nullable().optional() });
  const checkDivision = async (ws: string, divisionId: string | null | undefined) => {
    if (!divisionId) return;
    const [d] = await db.select({ id: divisions.id }).from(divisions).where(and(eq(divisions.id, divisionId), eq(divisions.workspaceId, ws)));
    if (!d) throw new HttpError(400, 'Divisi tidak ditemukan');
  };
  const saveMembers = async (teamId: string, ids: string[]) => {
    await db.delete(teamMembers).where(eq(teamMembers.teamId, teamId));
    if (ids.length) await db.insert(teamMembers).values(ids.map((userId) => ({ teamId, userId }))).onConflictDoNothing();
  };
  app.post('/teams', async (req) => {
    const me = requirePerm(req, 'team.manage');
    const b = teamBody.parse(req.body);
    await checkDivision(me.workspaceId, b.divisionId);
    const [t] = await db.insert(teams).values({ workspaceId: me.workspaceId, name: b.name, handle: b.handle, intents: b.intents, divisionId: b.divisionId ?? null }).returning();
    await saveMembers(t!.id, b.memberIds);
    return t;
  });
  app.put('/teams/:id', async (req) => {
    const me = requirePerm(req, 'team.manage');
    const b = teamBody.parse(req.body);
    await checkDivision(me.workspaceId, b.divisionId);
    const [t] = await db.update(teams).set({ name: b.name, handle: b.handle, intents: b.intents, ...(b.divisionId !== undefined ? { divisionId: b.divisionId } : {}) }).where(and(eq(teams.id, (req.params as { id: string }).id), eq(teams.workspaceId, me.workspaceId))).returning();
    if (!t) throw new HttpError(404, 'Tim tidak ditemukan');
    await saveMembers(t.id, b.memberIds);
    return { ok: true };
  });
  app.delete('/teams/:id', async (req) => {
    const me = requirePerm(req, 'team.manage');
    await db.delete(teams).where(and(eq(teams.id, (req.params as { id: string }).id), eq(teams.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.patch('/users/:id/orchestration', async (req) => {
    const me = requirePerm(req, 'team.routing');
    const b = z.object({ seniority: z.enum(['junior', 'regular', 'senior']).optional(), maxConcurrentChats: z.number().int().min(1).max(500).optional() }).parse(req.body);
    await db.update(users).set(b).where(and(eq(users.id, (req.params as { id: string }).id), eq(users.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  // Daftar target @mention (staf & tim)
  app.get('/mention-targets', async (req) => {
    const me = requirePerm(req, 'users.view');
    const [us, ts] = await Promise.all([
      db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, me.workspaceId), eq(users.active, true))),
      db.select({ id: teams.id, name: teams.name, handle: teams.handle }).from(teams).where(eq(teams.workspaceId, me.workspaceId)),
    ]);
    return { users: us.map((u) => ({ ...u, handle: u.name.split(/\s+/)[0]!.toLowerCase() })), teams: ts };
  });
}
