import { and, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { callEvents, channels, contacts, conversations, users } from '@omni/db';
import { CALL_NEEDS_FOLLOWUP, CALL_OUTCOMES } from '@omni/shared';
import { requirePerm, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db, settings } from '../context.ts';
import { audit } from '../services/audit.ts';
import { conversationScope } from '../services/scope.ts';

const DAYS = 30;

/** Panggilan pada channel yang boleh diakses & percakapan dalam cakupan peran (ADR-0027). Panggilan grup tidak punya percakapan. */
async function callScope(me: AuthUser): Promise<SQL> {
  const visible = await visibleChannelIds(me);
  return and(
    eq(callEvents.workspaceId, me.workspaceId),
    visible.length ? inArray(callEvents.channelId, visible) : sql`false`,
    or(isNull(callEvents.conversationId), and(isNull(conversations.deletedAt), await conversationScope(me))),
  )!;
}
const needsFollowUp = and(inArray(callEvents.outcome, [...CALL_NEEDS_FOLLOWUP]), eq(callEvents.isGroup, false), isNull(callEvents.handledAt))!;

/** Riwayat panggilan WhatsApp (ADR-0047). Pengaturannya di /settings/config grup `panggilan`. */
export async function callRoutes(app: FastifyInstance) {
  app.get('/calls', async (req) => {
    const me = requirePerm(req, 'calls.view');
    const q = z.object({ outcome: z.enum(CALL_OUTCOMES).optional(), followUp: z.enum(['1']).optional(), before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(req.query);
    const scope = await callScope(me);
    const since = gte(callEvents.startedAt, new Date(Date.now() - DAYS * 86400_000));
    const [rows, byOutcome, [pending], action, reply] = await Promise.all([
      db
        .select({
          id: callEvents.id, outcome: callEvents.outcome, isVideo: callEvents.isVideo, isGroup: callEvents.isGroup, replySent: callEvents.replySent, rejectError: callEvents.rejectError, decision: callEvents.decision,
          startedAt: callEvents.startedAt, handledAt: callEvents.handledAt, handledByName: users.name, conversationId: callEvents.conversationId, channelName: channels.name,
          contactName: sql<string | null>`coalesce(${contacts.name}, ${contacts.channelDisplayName})`, contactPhone: contacts.phone,
        })
        .from(callEvents)
        .innerJoin(channels, eq(channels.id, callEvents.channelId))
        .leftJoin(conversations, eq(conversations.id, callEvents.conversationId))
        .leftJoin(contacts, eq(contacts.id, callEvents.contactId))
        .leftJoin(users, eq(users.id, callEvents.handledBy))
        .where(and(scope, q.outcome ? eq(callEvents.outcome, q.outcome) : undefined, q.followUp ? needsFollowUp : undefined, q.before ? lt(callEvents.startedAt, new Date(q.before)) : undefined))
        .orderBy(desc(callEvents.startedAt))
        .limit(q.limit),
      db.select({ outcome: callEvents.outcome, n: sql<number>`count(*)::int` }).from(callEvents).leftJoin(conversations, eq(conversations.id, callEvents.conversationId)).where(and(scope, since)).groupBy(callEvents.outcome),
      db.select({ n: sql<number>`count(*)::int` }).from(callEvents).leftJoin(conversations, eq(conversations.id, callEvents.conversationId)).where(and(scope, needsFollowUp)),
      settings.get<string>(me.workspaceId, 'calls.action'),
      settings.get<string>(me.workspaceId, 'calls.reply'),
    ]);
    return { calls: rows, stats: { days: DAYS, byOutcome, pending: pending?.n ?? 0 }, settings: { action, reply } };
  });

  /** Tandai / batalkan "sudah ditindaklanjuti". */
  app.post('/calls/:id/handled', async (req) => {
    const me = requirePerm(req, 'calls.view');
    requirePerm(req, 'inbox.reply');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const { handled } = z.object({ handled: z.boolean() }).parse(req.body);
    const [row] = await db.select({ id: callEvents.id }).from(callEvents).leftJoin(conversations, eq(conversations.id, callEvents.conversationId)).where(and(await callScope(me), eq(callEvents.id, id)));
    if (!row) throw new HttpError(404, 'Panggilan tidak ditemukan');
    await db.update(callEvents).set(handled ? { handledAt: new Date(), handledBy: me.id } : { handledAt: null, handledBy: null }).where(eq(callEvents.id, id));
    await audit(me, handled ? 'call.handled' : 'call.unhandled', 'call', id, null, { handled }, req.ip);
    return { ok: true };
  });
}
