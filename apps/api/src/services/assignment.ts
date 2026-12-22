import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import { assignmentLog, channelMembers, conversations, roles, users } from '@omni/db';
import { isWithinWorkHours } from '@omni/shared';
import { effectiveRole } from '../auth.ts';
import { db, redis } from '../context.ts';
import { isUserOnline } from '../realtime.ts';

/** Saring kandidat: perannya boleh membalas channel ini dan sedang dalam jam kerja (ADR-0027). */
export async function routable<T extends { id: string }>(candidates: T[], channelId: string): Promise<T[]> {
  if (!candidates.length) return [];
  const rows = await db
    .select({ id: users.id, role: users.role, hours: users.workHours, r: roles })
    .from(users)
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(inArray(users.id, candidates.map((c) => c.id)));
  const ok = new Set(
    rows
      .filter((x) => {
        const r = effectiveRole(x.r, x.role);
        return r.permissions.includes('inbox.reply') && (r.channelAccess !== 'selected' || r.channelIds.includes(channelId)) && isWithinWorkHours(x.hours);
      })
      .map((x) => x.id),
  );
  return candidates.filter((c) => ok.has(c.id));
}

/**
 * Round-robin: pilih agen berikutnya di channel yang
 *  - aktif & status "online" (toggle ketersediaan) & punya koneksi socket aktif
 *  - jumlah chat open yang dipegang < max_concurrent_chats
 * Assignment dilakukan dengan guard `assignee_id IS NULL` agar aman dari balapan.
 */
export async function autoAssign(conversationId: string, channelId: string): Promise<string | null> {
  const members = await db
    .select({ id: users.id, max: users.maxConcurrentChats })
    .from(channelMembers)
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .where(and(eq(channelMembers.channelId, channelId), eq(users.active, true), eq(users.availability, 'online')))
    .orderBy(asc(users.id));
  if (!members.length) return null;

  const online = [];
  for (const m of await routable(members, channelId)) if (await isUserOnline(m.id)) online.push(m);
  if (!online.length) return null;

  const loads = await db
    .select({ assigneeId: conversations.assigneeId, n: count() })
    .from(conversations)
    .where(and(inArray(conversations.assigneeId, online.map((m) => m.id)), eq(conversations.status, 'open')))
    .groupBy(conversations.assigneeId);
  const loadOf = new Map(loads.map((l) => [l.assigneeId, Number(l.n)]));
  const eligible = online.filter((m) => (loadOf.get(m.id) ?? 0) < m.max);
  if (!eligible.length) return null;

  const turn = await redis.incr(`rr:${channelId}`);
  const pick = eligible[turn % eligible.length]!;

  const updated = await db
    .update(conversations)
    .set({ assigneeId: pick.id, handledBy: 'human' })
    .where(and(eq(conversations.id, conversationId), isNull(conversations.assigneeId)))
    .returning({ id: conversations.id });
  if (!updated.length) return null;

  await db.insert(assignmentLog).values({ conversationId, toUserId: pick.id, reason: 'round_robin' });
  return pick.id;
}
