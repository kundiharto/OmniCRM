import { maybeSendCsat } from '../services/csat.ts';
import { and, eq, exists, ilike, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assignmentLog, contacts, conversations, messages, teams, users } from '@omni/db';
import { CHANNEL_CAPABILITIES, HANDOVER_REASON_CODES, WS } from '@omni/shared';
import { loadAccessibleConversation, visibleChannelIds, requirePerm, can } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { getChannel } from '../services/ingest.ts';
import { messageAction, replyWindow, sendFromAgent } from '../services/outbound.ts';
import { activeHandover, handoverToHuman, scheduleHandover } from '../services/handover.ts';
import { notifyMentions } from '../services/orchestration.ts';
import { sendReadReceipts } from '../services/presence.ts';
import { conversationView, conversationViews, messageViews } from '../views.ts';
import { conversationScope } from '../services/scope.ts';
import { onConversationResolved } from '../services/extraction.ts';
import { markActor, notifyLater, resolveConversationNotifications } from '../services/notifications.ts';

const attachmentSchema = z.object({
  kind: z.enum(['image', 'video', 'audio', 'document', 'sticker']),
  key: z.string().min(1),
  mime: z.string(),
  name: z.string().optional(),
  size: z.number().optional(),
});

export const waExtrasSchema = z.object({
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), name: z.string().max(200).optional(), address: z.string().max(300).optional() }).optional(),
  contacts: z.object({ displayName: z.string().min(1).max(100), vcards: z.array(z.string().max(4000)).min(1).max(10) }).optional(),
  poll: z.object({ name: z.string().min(1).max(255), options: z.array(z.string().min(1).max(100)).min(2).max(12), selectableCount: z.number().int().min(0).max(12) }).optional(),
  mentions: z.array(z.string().regex(/@(s\.whatsapp\.net|lid)$/)).max(256).optional(),
  viewOnce: z.boolean().optional(),
  forwarded: z.boolean().optional(),
  ptt: z.boolean().optional(),
});

export async function conversationRoutes(app: FastifyInstance) {
  app.get('/conversations', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const q = z
      .object({
        filter: z.enum(['unassigned', 'mine', 'ai', 'resolved', 'all', 'spam', 'snoozed']).default('all'),
        channelId: z.string().optional(),
        q: z.string().max(100).optional(),
        before: z.string().optional(), // kursor: ISO lastMessageAt
      })
      .parse(req.query);

    let channelIds = await visibleChannelIds(me);
    if (q.channelId) channelIds = channelIds.filter((id) => id === q.channelId);
    if (!channelIds.length) return [];

    const conds: (SQL | undefined)[] = [
      eq(conversations.workspaceId, me.workspaceId),
      inArray(conversations.channelId, channelIds),
    ];
    conds.push(eq(conversations.quarantined, q.filter === 'spam'), isNull(conversations.deletedAt), await conversationScope(me));
    // Snooze (ADR-0024 §7): tersembunyi dari antrean sampai waktunya atau pelanggan membalas
    const snoozed = sql`(coalesce(${conversations.snoozedUntil} > now(), false) or ${conversations.snoozeUntilReply})`;
    conds.push(q.filter === 'snoozed' ? snoozed : q.filter === 'spam' || q.filter === 'resolved' ? undefined : sql`not ${snoozed}`);
    switch (q.filter) {
      case 'spam':
      case 'snoozed':
        break;
      case 'unassigned':
        conds.push(isNull(conversations.assigneeId), ne(conversations.status, 'resolved'));
        break;
      case 'mine':
        conds.push(eq(conversations.assigneeId, me.id), ne(conversations.status, 'resolved'));
        break;
      case 'ai':
        conds.push(eq(conversations.handledBy, 'ai'), ne(conversations.status, 'resolved'));
        break;
      case 'resolved':
        conds.push(eq(conversations.status, 'resolved'));
        break;
      default:
        conds.push(ne(conversations.status, 'resolved'));
    }
    if (q.q?.trim()) {
      const term = `%${q.q.trim().replace(/[%_]/g, '\\$&')}%`;
      conds.push(
        or(
          ilike(contacts.name, term),
          me.masked.has('phone') ? undefined : ilike(contacts.phone, term),
          me.masked.has('email') ? undefined : ilike(contacts.email, term),
          exists(
            db
              .select({ one: sql`1` })
              .from(messages)
              .where(and(eq(messages.conversationId, conversations.id), ilike(messages.body, term))),
          ),
        ),
      );
    }
    if (q.before) conds.push(lt(conversations.lastMessageAt, new Date(q.before)));
    return conversationViews(and(...conds), 50);
  });

  app.get('/conversations/counts', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const channelIds = await visibleChannelIds(me);
    if (!channelIds.length) return { unassigned: 0, mine: 0, ai: 0 };
    const [row] = await db
      .select({
        unassigned: sql<number>`count(*) filter (where ${conversations.assigneeId} is null)`,
        mine: sql<number>`count(*) filter (where ${conversations.assigneeId} = ${me.id})`,
        ai: sql<number>`count(*) filter (where ${conversations.handledBy} = 'ai')`,
      })
      .from(conversations)
      .where(and(inArray(conversations.channelId, channelIds), ne(conversations.status, 'resolved'), eq(conversations.quarantined, false), isNull(conversations.deletedAt), await conversationScope(me)));
    return { unassigned: Number(row?.unassigned ?? 0), mine: Number(row?.mine ?? 0), ai: Number(row?.ai ?? 0) };
  });

  app.get('/conversations/:id', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    return conversationView(conv.id);
  });

  app.get('/conversations/:id/messages', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const { before } = z.object({ before: z.string().optional() }).parse(req.query);
    return messageViews(
      and(
        eq(messages.conversationId, conv.id),
        isNull(messages.trashedAt),
        // Bisikan supervisor hanya untuk staf tujuan & manajer
        !can(me, 'inbox.whisper') ? sql`(not (${messages.meta} ? 'whisper') or ${messages.meta}->>'whisperTo' = ${me.id})` : undefined,
        before ? lt(messages.createdAt, new Date(before)) : undefined,
      ),
      50,
    );
  });

  app.post('/conversations/:id/messages', async (req) => {
    const me = requirePerm(req, 'inbox.reply');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const body = z
      .object({
        body: z.string().max(4096).optional(),
        attachments: z.array(attachmentSchema).max(10).optional(),
        isPrivateNote: z.boolean().optional(),
        template: z.object({ id: z.string(), params: z.array(z.string().max(1024)).max(20).optional() }).optional(),
        replyToMessageId: z.string().uuid().optional(),
        wa: waExtrasSchema.optional(),
        confirmProfanity: z.boolean().optional(),
      })
      .parse(req.body);
    const sent = await sendFromAgent(me, conv, body);
    // @mention rekan/tim di catatan internal → notifikasi + tautan lompat (ADR-0024 §4)
    if (body.isPrivateNote && body.body) {
      const mentioned = await notifyMentions(me.workspaceId, conv.id, sent.id, me.id, me.name, body.body);
      if (conv.assigneeId && !mentioned.includes(conv.assigneeId)) {
        notifyLater({ workspaceId: me.workspaceId, type: 'note.added', userIds: [conv.assigneeId], actorId: me.id, title: `${me.name} menulis catatan internal`, body: body.body, link: `/inbox/${conv.id}?m=${sent.id}`, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, groupKey: `note:${conv.id}` });
      }
    }
    return sent;
  });

  /** Info jendela balasan & kemampuan channel untuk composer. */
  app.get('/conversations/:id/compose-info', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const channel = await getChannel(conv.channelId);
    if (!channel) throw new HttpError(404, 'Channel tidak ditemukan');
    const win = replyWindow(conv, channel.type);
    return { channelType: channel.type, capabilities: CHANNEL_CAPABILITIES[channel.type], windowOpen: win.open, windowClosesAt: win.closesAt };
  });

  app.patch('/conversations/:id', async (req) => {
    const me = requirePerm(req, 'inbox.update');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const body = z
      .object({
        status: z.enum(['open', 'pending', 'resolved']).optional(),
        assigneeId: z.string().nullable().optional(),
        aiMode: z.enum(['auto', 'copilot', 'off']).optional(),
      })
      .parse(req.body);

    if (body.assigneeId !== undefined && body.assigneeId !== conv.assigneeId) {
      if (!can(me, 'inbox.assign') && body.assigneeId !== me.id && body.assigneeId !== null && conv.assigneeId !== me.id) {
        throw new HttpError(403, 'Tanpa izin mengalihkan, Anda hanya bisa mengambil chat atau mengoper chat milik Anda');
      }
      if (body.assigneeId) {
        const [target] = await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, body.assigneeId), eq(users.workspaceId, me.workspaceId)));
        if (!target) throw new HttpError(400, 'User tujuan tidak valid');
      }
      await db.insert(assignmentLog).values({
        conversationId: conv.id,
        fromUserId: conv.assigneeId,
        toUserId: body.assigneeId,
        reason: 'manual',
        actorId: me.id,
      });
      if (body.assigneeId && conv.assigneeId && body.assigneeId !== conv.assigneeId) scheduleHandover(conv.id, body.assigneeId, `transfer oleh ${me.name}`);
    }

    if (!Object.keys(body).length) throw new HttpError(400, 'Tidak ada perubahan');
    if (body.assigneeId !== undefined) await markActor('conversations', conv.id, me.id);
    if (body.status === 'resolved') {
      await resolveConversationNotifications(conv.id);
      if (conv.status !== 'resolved') {
        await onConversationResolved(conv.id, conv.workspaceId).catch(() => undefined); // ekstraksi batch (ADR-0035)
        await maybeSendCsat(conv.id).catch(() => undefined); // ADR-0037
      }
    }
    await db
      .update(conversations)
      .set({
        ...body,
        ...(body.assigneeId ? { handledBy: 'human' as const } : {}),
        ...(body.aiMode === 'off' && conv.handledBy === 'ai' ? { handledBy: 'human' as const } : {}),
      })
      .where(eq(conversations.id, conv.id));

    const view = await conversationView(conv.id);
    emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, view);
    return view;
  });

  /** Serahkan dari AI ke manusia (ADR-0049): AI berhenti, staf/tim ditugaskan, kartu ringkasan internal dibuat */
  app.post('/conversations/:id/handover', async (req) => {
    const me = requirePerm(req, 'inbox.update');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const b = z
      .object({ reasonCode: z.enum(HANDOVER_REASON_CODES).default('manual'), reasonLabel: z.string().trim().min(3).max(300).optional(), toUserId: z.uuid().optional(), toTeamId: z.uuid().optional(), metadata: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()])).optional() })
      .parse(req.body ?? {});
    if (b.toUserId && b.toUserId !== me.id && b.toUserId !== conv.assigneeId && !can(me, 'inbox.assign')) throw new HttpError(403, 'Anda tidak punya izin menugaskan percakapan ke staf lain');
    if (b.toUserId) {
      const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, b.toUserId), eq(users.workspaceId, me.workspaceId), eq(users.active, true)));
      if (!u) throw new HttpError(422, 'Staf tujuan tidak ditemukan');
    }
    if (b.toTeamId) {
      const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, b.toTeamId), eq(teams.workspaceId, me.workspaceId)));
      if (!t) throw new HttpError(422, 'Tim tujuan tidak ditemukan');
    }
    if (await activeHandover(conv.id)) throw new HttpError(409, 'Percakapan ini sudah diserahkan ke manusia');
    const id = await handoverToHuman(conv.id, { ...b, from: 'agent', actor: { id: me.id, name: me.name } });
    return { id };
  });

  // ── Aksi atas pesan: reaksi, edit, hapus untuk semua ───────────────────────
  app.post('/messages/:id/react', async (req) => {
    const me = requirePerm(req, 'inbox.reply');
    const { emoji } = z.object({ emoji: z.string().max(16) }).parse(req.body);
    await assertMessageAccess(me, (req.params as { id: string }).id);
    return messageAction(me, (req.params as { id: string }).id, { type: 'react', emoji });
  });
  app.patch('/messages/:id', async (req) => {
    const me = requirePerm(req, 'inbox.reply');
    const { body } = z.object({ body: z.string().min(1).max(4096) }).parse(req.body);
    await assertMessageAccess(me, (req.params as { id: string }).id);
    return messageAction(me, (req.params as { id: string }).id, { type: 'edit', text: body });
  });
  app.delete('/messages/:id', async (req) => {
    const me = requirePerm(req, 'inbox.reply');
    await assertMessageAccess(me, (req.params as { id: string }).id);
    return messageAction(me, (req.params as { id: string }).id, { type: 'delete' });
  });

  app.post('/conversations/:id/read', async (req) => {
    const me = requirePerm(req, 'inbox.view');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    void sendReadReceipts(conv).catch(() => undefined);
    if (conv.unreadCount > 0) {
      await db.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, conv.id));
      emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, await conversationView(conv.id));
    }
    return { ok: true };
  });
}

async function assertMessageAccess(me: Parameters<typeof loadAccessibleConversation>[0], messageId: string) {
  const [m] = await db.select({ conversationId: messages.conversationId }).from(messages).where(eq(messages.id, messageId));
  if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
  await loadAccessibleConversation(me, m.conversationId);
}
