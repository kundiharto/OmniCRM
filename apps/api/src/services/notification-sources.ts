import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import {
  assignmentLog,
  campaigns,
  channels,
  contacts,
  conversations,
  deals,
  divisions,
  leadStatuses,
  notificationPrefs,
  notifications,
  orders,
  pipelineStages,
  tasks,
  users,
} from '@omni/db';
import { DEFAULT_NOTIFICATION_PREFS, notificationType, resolveChannels, type NotificationType, type Permission, type Role } from '@omni/shared';
import { loadUserAccess } from '../auth.ts';
import { db, log, redis, settings } from '../context.ts';
import { emailStaff, sendPush, userNotificationPrefs, workspaceNotificationSettings } from './notification-delivery.ts';
import { actorOf, canSee, markRead, notify, pushPayloadOf, resolveGroup, wakeSnoozed } from './notifications.ts';

/**
 * Sumber peristiwa notifikasi (ADR-0030): pemicu langsung dari kode, outbox dari trigger database,
 * dan pemindai berkala (SLA, tugas terlambat, channel putus, biaya AI, eskalasi, tunda, ringkasan).
 */

// ── Penerima ─────────────────────────────────────────────────────────────────
export async function usersByRole(workspaceId: string, roles: Role[]) {
  return (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, roles)))).map((u) => u.id);
}
export const supervisorsOf = (workspaceId: string) => usersByRole(workspaceId, ['admin', 'supervisor']);

export async function usersWithPerm(workspaceId: string, perm: Permission) {
  const all = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true)));
  const out: string[] = [];
  for (const u of all) if ((await loadUserAccess(u.id, workspaceId))?.permissions.has(perm)) out.push(u.id);
  return out;
}

/** Garis eskalasi: atasan langsung → kepala divisi → supervisor/admin. */
export async function managersOf(workspaceId: string, userId: string) {
  const [u] = await db
    .select({ manager: users.managerId, head: divisions.headUserId })
    .from(users)
    .leftJoin(divisions, eq(divisions.id, users.divisionId))
    .where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  for (const id of [u?.manager, u?.head]) {
    if (!id || id === userId) continue;
    const [active] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, id), eq(users.active, true)));
    if (active) return [id];
  }
  return (await supervisorsOf(workspaceId)).filter((id) => id !== userId);
}

export async function contactName(contactId: string | null | undefined) {
  if (!contactId) return 'Pelanggan';
  const [c] = await db.select({ name: contacts.name, channelName: contacts.channelDisplayName, phone: contacts.phone, email: contacts.email }).from(contacts).where(eq(contacts.id, contactId));
  return c?.name ?? c?.channelName ?? c?.phone ?? c?.email ?? 'Pelanggan';
}
const rupiah = (n: number) => `Rp ${n.toLocaleString('id-ID')}`;

// ── Pesan masuk ──────────────────────────────────────────────────────────────
export async function onInboundMessage(conversationId: string, preview: string) {
  const [c] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!c || c.quarantined || c.deletedAt) return;
  const base = {
    workspaceId: c.workspaceId,
    title: `Pesan dari ${await contactName(c.contactId)}`,
    body: preview,
    link: `/inbox/${c.id}`,
    conversationId: c.id,
    contactId: c.contactId,
    channelId: c.channelId,
    groupKey: `msg:${c.id}`,
  };
  if (c.assigneeId) {
    await notify({ ...base, type: 'message.mine', userIds: [c.assigneeId], priority: c.priority === 'urgent' ? 'urgent' : undefined });
  } else if (c.aiMode !== 'auto' && !c.meta.isGroup) {
    await notify({ ...base, type: 'message.unassigned', userIds: await usersWithPerm(c.workspaceId, 'inbox.reply') });
  }
}

// ── Kontak baru butuh keputusan (ADR-0040) ───────────────────────────────────
export async function onNewContactNeedsDecision(contactId: string, identityId: string) {
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c || c.verificationStatus === 'verified') return;
  if (!(await settings.get<boolean>(c.workspaceId, 'contacts.notifyDecision'))) return;
  const [conv] = await db.select({ id: conversations.id, channelId: conversations.channelId }).from(conversations).where(eq(conversations.identityId, identityId)).limit(1);
  await notify({
    workspaceId: c.workspaceId,
    type: 'contact.decision',
    title: 'Kontak baru butuh keputusan',
    body: `${c.channelDisplayName ?? c.phone ?? c.email ?? 'Pengirim baru'} mengirim pesan pertama. Tambahkan sebagai kontak, gabungkan, atau abaikan.`,
    link: conv ? `/inbox/${conv.id}` : '/contacts?tab=review',
    contactId: c.id,
    conversationId: conv?.id,
    channelId: conv?.channelId,
    groupKey: `contact-decision:${c.workspaceId}`,
    userIds: await usersWithPerm(c.workspaceId, 'contacts.edit'),
  });
}

// ── Outbox (trigger database) ────────────────────────────────────────────────
type OutboxRow = { id: string; workspace_id: string; table_name: string; op: string; row_id: string; old_value: string | null; new_value: string | null };

const handlers: Record<string, (e: OutboxRow, actor: string | null) => Promise<unknown>> = {
  async conversations(e, actor) {
    const [c] = await db.select().from(conversations).where(eq(conversations.id, e.row_id));
    if (!c || c.assigneeId !== e.new_value || c.quarantined || c.deletedAt) return;
    const name = await contactName(c.contactId);
    const [log_] = await db.select({ reason: assignmentLog.reason, actor: assignmentLog.actorId }).from(assignmentLog).where(eq(assignmentLog.conversationId, c.id)).orderBy(desc(assignmentLog.createdAt)).limit(1);
    const by = actor ?? log_?.actor ?? null;
    const base = { workspaceId: c.workspaceId, conversationId: c.id, contactId: c.contactId, channelId: c.channelId, link: `/inbox/${c.id}`, actorId: by };
    // Sudah ada yang menangani → "belum ditugaskan" tidak relevan lagi bagi siapa pun
    await markRead(and(eq(notifications.conversationId, c.id), eq(notifications.type, 'message.unassigned')));
    // Serah terima AI sudah mengirim notifikasi khusus beserta alasannya (ADR-0049)
    if (log_?.reason !== 'ai_handover') await notify({
      ...base,
      type: 'conversation.assigned',
      userIds: [c.assigneeId],
      title: `${name} ditugaskan kepada Anda${log_?.reason === 'timeout' ? ' (melewati SLA)' : ''}`,
      body: c.lastMessagePreview,
      groupKey: `assign:${c.id}`,
    });
    if (e.old_value && e.old_value !== c.assigneeId) {
      const [to] = await db.select({ name: users.name }).from(users).where(eq(users.id, c.assigneeId!));
      // Penerima lama mungkin sudah di luar cakupannya sendiri → tanpa tautan percakapan
      await notify({ workspaceId: c.workspaceId, type: 'conversation.reassigned', userIds: [e.old_value], title: `Percakapan ${name} dialihkan ke ${to?.name ?? 'rekan lain'}`, body: log_?.reason === 'timeout' ? 'Belum dibalas melewati SLA' : null, link: '/inbox', actorId: by, groupKey: `reassign:${c.id}` });
      await resolveGroup(`msg:${c.id}`);
    }
  },
  async tasks(e, actor) {
    const [t] = await db.select().from(tasks).where(eq(tasks.id, e.row_id));
    if (!t || t.status !== 'open' || t.assigneeId !== e.new_value) return;
    await notify({ workspaceId: t.workspaceId, type: 'task.assigned', userIds: [t.assigneeId], title: `Tugas baru: ${t.title}`, body: t.dueAt ? `Tenggat ${t.dueAt.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}` : null, link: `/tasks?id=${t.id}`, groupKey: `task:${t.id}`, actorId: actor ?? (e.op === 'INSERT' ? t.createdBy : null) });
  },
  async orders(e, actor) {
    const type: NotificationType | null = e.op === 'INSERT' ? 'order.new' : e.new_value === 'paid' ? 'order.paid' : null;
    if (!type) return;
    const [o] = await db.select().from(orders).where(eq(orders.id, e.row_id));
    if (!o) return;
    const [contact] = await db.select({ owner: contacts.ownerUserId }).from(contacts).where(eq(contacts.id, o.contactId));
    const [conv] = o.conversationId ? await db.select({ a: conversations.assigneeId }).from(conversations).where(eq(conversations.id, o.conversationId)) : [];
    const mine = [contact?.owner, conv?.a, type === 'order.paid' ? o.createdBy : null].filter(Boolean) as string[];
    await notify({
      workspaceId: o.workspaceId,
      type,
      userIds: mine.length ? mine : await supervisorsOf(o.workspaceId),
      title: `${type === 'order.new' ? 'Pesanan baru' : 'Pesanan dibayar'} ${o.number}`,
      body: `${await contactName(o.contactId)} · ${rupiah(o.total)}`,
      link: `/contacts?id=${o.contactId}`,
      contactId: o.contactId,
      groupKey: `${type}:${o.id}`,
      actorId: actor ?? (e.op === 'INSERT' ? o.createdBy : null),
    });
  },
  async deals(e, actor) {
    const [d] = await db.select().from(deals).where(eq(deals.id, e.row_id));
    if (!d || d.stageId !== e.new_value) return;
    const [stage] = await db.select({ name: pipelineStages.name, kind: pipelineStages.kind }).from(pipelineStages).where(eq(pipelineStages.id, d.stageId));
    const [contact] = await db.select({ owner: contacts.ownerUserId }).from(contacts).where(eq(contacts.id, d.contactId));
    await notify({ workspaceId: d.workspaceId, type: 'deal.stage', userIds: [d.ownerId ?? contact?.owner], title: `Deal ${d.title ?? (await contactName(d.contactId))} → ${stage?.name ?? 'tahap baru'}`, body: d.value ? rupiah(d.value) : null, link: `/contacts?id=${d.contactId}`, contactId: d.contactId, groupKey: `deal:${d.id}`, priority: stage?.kind === 'won' ? 'normal' : undefined, actorId: actor });
  },
  async contacts(e, actor) {
    const [status] = await db.select({ name: leadStatuses.name }).from(leadStatuses).where(eq(leadStatuses.id, e.new_value!));
    if (!status || !/hot|panas/i.test(status.name)) return;
    const [c] = await db.select().from(contacts).where(eq(contacts.id, e.row_id));
    if (!c || c.deletedAt) return;
    const [conv] = await db.select({ a: conversations.assigneeId }).from(conversations).where(and(eq(conversations.contactId, c.id), isNotNull(conversations.assigneeId))).orderBy(desc(conversations.lastMessageAt)).limit(1);
    const mine = [c.ownerUserId, conv?.a].filter(Boolean) as string[];
    await notify({ workspaceId: c.workspaceId, type: 'lead.hot', userIds: mine.length ? mine : await supervisorsOf(c.workspaceId), title: `Prospek panas: ${await contactName(c.id)}`, body: `Status prospek: ${status.name}`, link: `/contacts?id=${c.id}`, contactId: c.id, groupKey: `hot:${c.id}`, actorId: actor });
  },
  async campaigns(e) {
    const [c] = await db.select().from(campaigns).where(eq(campaigns.id, e.row_id));
    if (!c || c.status !== e.new_value) return;
    const failed = e.new_value === 'failed' || (e.new_value === 'paused' && c.statusReason !== 'Dijeda manual');
    if (!failed && e.new_value !== 'completed') return;
    const mine = [c.createdBy, c.approvedBy].filter(Boolean) as string[];
    await notify({ workspaceId: c.workspaceId, type: failed ? 'campaign.failed' : 'campaign.completed', userIds: mine.length ? mine : await usersWithPerm(c.workspaceId, 'campaigns.manage'), title: `Kampanye "${c.name}" ${failed ? 'dijeda otomatis' : 'selesai'}`, body: failed ? c.statusReason : null, link: `/campaigns/blasts?campaign=${c.id}`, channelId: c.channelId, groupKey: `camp:${c.id}` });
  },
  async channels(e) {
    if (e.new_value === 'connected') {
      await redis.hdel('notif:chdown', e.row_id);
      await resolveGroup(`chan:${e.row_id}`);
      await resolveGroup(`esc:chan:${e.row_id}`);
      return;
    }
    if (e.old_value === 'connected') await redis.hsetnx('notif:chdown', e.row_id, String(Date.now()));
    if (e.new_value === 'logged_out') await channelDown(e.row_id);
  },
};

async function channelDown(channelId: string) {
  const [ch] = await db.select().from(channels).where(eq(channels.id, channelId));
  await redis.hdel('notif:chdown', channelId);
  if (!ch || !ch.active || ch.connStatus === 'connected') return;
  await notify({ workspaceId: ch.workspaceId, type: 'channel.disconnected', userIds: await usersWithPerm(ch.workspaceId, 'channels.operate'), title: `Channel "${ch.name}" terputus`, body: ch.connStatus === 'logged_out' ? 'Sesi keluar — perlu ditautkan ulang' : (ch.connDetail ?? 'Belum tersambung kembali'), link: `/settings/channels?focus=${ch.id}`, channelId: ch.id, groupKey: `chan:${ch.id}` });
}

export async function processOutbox() {
  // Jeda 1 detik: beri waktu route menandai pelaku setelah menulis baris baru
  const rows = await db.execute<OutboxRow>(sql`
    delete from notification_events where id in (
      select id from notification_events where created_at < now() - interval '1 second' order by id limit 200 for update skip locked
    ) returning id, workspace_id, table_name, op, row_id, old_value, new_value`);
  for (const e of [...rows].sort((a, b) => Number(a.id) - Number(b.id))) {
    try {
      await handlers[e.table_name]?.(e, await actorOf(e.table_name, e.row_id));
    } catch (err) {
      log.error({ err, table: e.table_name, rowId: e.row_id }, 'proses peristiwa notifikasi gagal');
    }
  }
}

// ── Pemindai berkala ─────────────────────────────────────────────────────────
/** true hanya sekali per kunci (idempoten lintas putaran) */
const once = async (key: string, ttlSec = 2 * 86400) => !!(await redis.set(`notif:once:${key}`, '1', 'EX', ttlSec, 'NX'));

async function scanSla() {
  const rows = await db.execute<{ id: string; workspace_id: string; channel_id: string; contact_id: string; assignee_id: string | null; due: string; breached: boolean }>(sql`
    select c.id, c.workspace_id, c.channel_id, c.contact_id, c.assignee_id, c.sla_due_at::text as due, c.sla_due_at <= now() as breached
    from conversations c
    left join notification_settings s on s.workspace_id = c.workspace_id
    where c.status = 'open' and c.sla_due_at is not null and c.snoozed_until is null and not c.quarantined and c.deleted_at is null
      and c.sla_due_at > now() - interval '24 hours'
      and c.sla_due_at <= now() + make_interval(mins => coalesce((s.data->>'slaWarnMinutes')::int, 5))
    order by c.sla_due_at limit 500`);
  for (const c of rows) {
    const type = c.breached ? 'sla.breached' : 'sla.warning';
    if (!(await once(`${type}:${c.id}:${c.due}`))) continue;
    const name = await contactName(c.contact_id);
    await notify({
      workspaceId: c.workspace_id,
      type,
      userIds: c.assignee_id ? [c.assignee_id] : await supervisorsOf(c.workspace_id),
      title: c.breached ? `SLA terlewat: ${name}` : `SLA hampir habis: ${name}`,
      body: c.assignee_id ? 'Pelanggan menunggu balasan Anda' : 'Percakapan belum ditugaskan',
      link: `/inbox/${c.id}`,
      conversationId: c.id,
      contactId: c.contact_id,
      channelId: c.channel_id,
      groupKey: `sla:${c.id}`,
    });
  }
}

export async function onTaskDue(taskId: string, overdue = false) {
  const [t] = await db.select().from(tasks).where(eq(tasks.id, taskId));
  if (!t || t.status !== 'open' || !t.assigneeId) return;
  await notify({
    workspaceId: t.workspaceId,
    type: overdue ? 'task.overdue' : 'task.due',
    userIds: [t.assigneeId],
    title: overdue ? `Tugas terlambat: ${t.title}` : `Pengingat: ${t.title}`,
    body: t.contactId ? `Kontak: ${await contactName(t.contactId)}` : null,
    link: `/tasks?id=${t.id}`,
    groupKey: `task${overdue ? 'over' : 'due'}:${t.id}`,
  });
}

async function scanOverdueTasks() {
  const rows = await db.execute<{ id: string; due: string }>(sql`
    select t.id, t.due_at::text as due from tasks t
    left join notification_settings s on s.workspace_id = t.workspace_id
    where t.status = 'open' and t.assignee_id is not null and t.due_at > now() - interval '7 days'
      and (t.waiting_since is null or t.waiting_until <= now())
      and not exists (select 1 from tasks b where b.id = t.blocked_by_task_id and b.status = 'open')
      and t.due_at <= now() - make_interval(mins => coalesce((s.data->>'taskOverdueMinutes')::int, 60))
    order by t.due_at desc limit 300`);
  for (const t of rows) if (await once(`overdue:${t.id}:${t.due}`, 8 * 86400)) await onTaskDue(t.id, true);
}

async function scanChannels() {
  for (const [id, since] of Object.entries(await redis.hgetall('notif:chdown'))) {
    const [ch] = await db.select({ ws: channels.workspaceId }).from(channels).where(eq(channels.id, id));
    if (!ch) {
      await redis.hdel('notif:chdown', id);
      continue;
    }
    const s = await workspaceNotificationSettings(ch.ws);
    if (Date.now() - Number(since) >= s.channelDownMinutes * 60_000) await channelDown(id);
  }
}

/** Biaya 24 jam jauh di atas rata-rata 7 hari sebelumnya, atau kuota provider habis. */
async function scanAi() {
  const rows = await db.execute<{ workspace_id: string; today: string; avg: string; quota: number }>(sql`
    select workspace_id,
      coalesce(sum(cost_micro_usd) filter (where created_at > now() - interval '24 hours'), 0)::bigint as today,
      (coalesce(sum(cost_micro_usd) filter (where created_at <= now() - interval '24 hours'), 0) / 7)::bigint as avg,
      count(*) filter (where error_class = 'quota_exhausted' and created_at > now() - interval '1 hour')::int as quota
    from ai_requests where created_at > now() - interval '8 days' group by workspace_id`);
  for (const r of rows) {
    const s = await workspaceNotificationSettings(r.workspace_id);
    const today = Number(r.today) / 1e6;
    const avg = Number(r.avg) / 1e6;
    const spike = today >= s.aiSpike.minUsd && today > avg * s.aiSpike.factor;
    if (!spike && !r.quota) continue;
    const day = new Date().toISOString().slice(0, 10);
    if (!(await once(`ai:${r.workspace_id}:${spike ? 'cost' : 'quota'}:${day}`))) continue;
    await notify({ workspaceId: r.workspace_id, type: 'ai.spike', userIds: await usersWithPerm(r.workspace_id, 'ai.admin'), title: spike ? 'Biaya AI melonjak' : 'Kuota AI habis', body: spike ? `24 jam terakhir US$ ${today.toFixed(2)} (rata-rata US$ ${avg.toFixed(2)}/hari)` : `${r.quota} permintaan ditolak kuota provider dalam 1 jam`, link: '/ai/usage', groupKey: `ai:${spike ? 'cost' : 'quota'}` });
  }
}

async function scanEscalations() {
  const due = await db
    .update(notifications)
    .set({ escalatedAt: new Date(), escalateAt: null })
    .where(and(isNull(notifications.readAt), isNull(notifications.escalatedAt), lte(notifications.escalateAt, new Date())))
    .returning();
  for (const n of due) {
    if (n.conversationId) {
      const [c] = await db.select({ status: conversations.status, sla: conversations.slaDueAt }).from(conversations).where(eq(conversations.id, n.conversationId));
      // Sudah dibalas/diselesaikan: tidak ada yang perlu dieskalasi (mention tetap dieskalasi karena belum dibaca)
      if (!c || c.status === 'resolved' || (n.type !== 'mention' && !c.sla)) continue;
    }
    const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, n.userId));
    const key = n.conversationId ? `esc:conv:${n.conversationId}` : n.channelId ? `esc:chan:${n.channelId}` : `esc:${n.groupKey}`;
    await notify({ workspaceId: n.workspaceId, type: 'escalation', userIds: await managersOf(n.workspaceId, n.userId), title: `Belum ditindaklanjuti ${who?.name ?? ''}: ${n.title}`, body: n.body, link: n.link, conversationId: n.conversationId, contactId: n.contactId, channelId: n.channelId, groupKey: key });
  }
}

function groupByUser<T extends { userId: string }>(rows: T[]) {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(r.userId, [...(out.get(r.userId) ?? []), r]);
  return out;
}

async function scanDeferredPush() {
  const due = await db
    .update(notifications)
    .set({ pushDueAt: null, pushedAt: new Date() })
    .where(and(isNull(notifications.readAt), isNull(notifications.snoozedUntil), lte(notifications.pushDueAt, new Date())))
    .returning();
  const byUser = groupByUser(due);
  for (const [userId, list] of byUser) {
    const ws = list[0]!.workspaceId;
    const prefs = await userNotificationPrefs(userId, await workspaceNotificationSettings(ws));
    if (list.length > 3) await sendPush(ws, userId, { title: `${list.length} notifikasi menunggu`, body: 'Diterima saat jam tenang atau di luar jam kerja.', link: '/notifications', tag: 'deferred', urgent: false });
    else for (const n of list) await sendPush(ws, userId, pushPayloadOf(n, prefs.hidePreview));
  }
}

async function scanEmail() {
  const due = await db.select().from(notifications).where(and(isNull(notifications.readAt), isNull(notifications.emailedAt), lte(notifications.emailDueAt, new Date()))).orderBy(asc(notifications.createdAt)).limit(300);
  for (const [userId, list] of groupByUser(due)) {
    const ws = list[0]!.workspaceId;
    const user = await loadUserAccess(userId, ws);
    const visible = [];
    // Cakupan data dicek ulang saat kirim: bisa saja sudah dialihkan sejak notifikasi dibuat
    for (const n of list) if (user && (await canSee(user, n))) visible.push(n);
    const ids = list.map((n) => n.id);
    try {
      const sent = visible.length
        ? await emailStaff(ws, userId, visible.length === 1 ? `[Omni CRM] ${visible[0]!.title}` : `[Omni CRM] ${visible.length} notifikasi belum dibaca`, visible.map((n) => `• ${n.title}${n.count > 1 ? ` (${n.count})` : ''}${n.body ? `\n  ${n.body}` : ''}`).join('\n'))
        : false;
      await db.update(notifications).set({ emailDueAt: null, ...(sent ? { emailedAt: new Date() } : {}) }).where(inArray(notifications.id, ids));
    } catch (err) {
      log.warn({ err: (err as Error).message, userId }, 'email notifikasi gagal');
      const stale = Date.now() - list[0]!.createdAt.getTime() > 86400_000;
      await db.update(notifications).set({ emailDueAt: stale ? null : new Date(Date.now() + 15 * 60_000) }).where(inArray(notifications.id, ids));
    }
  }
}

// ── Ringkasan harian/mingguan ────────────────────────────────────────────────
const localParts = (tz: string, d = new Date()) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)!.value;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')), weekday: get('weekday') };
};

export async function digestText(workspaceId: string, userId: string, days: number) {
  const byType = await db.execute<{ type: string; n: number }>(sql`select type, sum(count)::int as n from notifications where user_id = ${userId} and type <> 'digest' and updated_at > now() - make_interval(days => ${days}) group by type order by n desc`);
  const [open] = await db.execute<{ waiting: number; late: number; today: number; unread: number }>(sql`
    select
      (select count(*) from conversations where workspace_id = ${workspaceId} and assignee_id = ${userId} and status = 'open' and sla_due_at is not null and deleted_at is null)::int as waiting,
      (select count(*) from tasks k where assignee_id = ${userId} and status = 'open' and due_at < now() and (waiting_since is null or waiting_until <= now()) and not exists (select 1 from tasks b where b.id = k.blocked_by_task_id and b.status = 'open'))::int as late,
      (select count(*) from tasks where assignee_id = ${userId} and status = 'open' and due_at >= now() and due_at < now() + interval '24 hours')::int as today,
      (select count(*) from notifications where user_id = ${userId} and read_at is null and in_app and type <> 'digest')::int as unread`);
  const head = `${open!.waiting} percakapan menunggu balasan · ${open!.late} tugas terlambat · ${open!.today} tugas jatuh tempo 24 jam · ${open!.unread} notifikasi belum dibaca`;
  const lines = [...byType].map((r) => `• ${notificationType(r.type).label}: ${r.n}`);
  return { head, text: [head, '', `Selama ${days === 1 ? '24 jam' : `${days} hari`} terakhir:`, ...(lines.length ? lines : ['• Tidak ada notifikasi'])].join('\n') };
}

export async function sendDigest(workspaceId: string, userId: string, period: 'daily' | 'weekly') {
  const ws = await workspaceNotificationSettings(workspaceId);
  const prefs = await userNotificationPrefs(userId, ws);
  const { head, text } = await digestText(workspaceId, userId, period === 'daily' ? 1 : 7);
  const title = period === 'daily' ? 'Ringkasan harian' : 'Ringkasan mingguan';
  const groupKey = `digest:${period}`;
  await notify({ workspaceId, type: 'digest', userIds: [userId], title, body: head, link: '/notifications', groupKey });
  // Email ringkasan dikirim utuh di sini, bukan lewat antrean email per-notifikasi
  await db.update(notifications).set({ emailDueAt: null }).where(and(eq(notifications.userId, userId), eq(notifications.groupKey, groupKey)));
  if (!resolveChannels('digest', ws.defaults, prefs.matrix).email) return false;
  return emailStaff(workspaceId, userId, `[Omni CRM] ${title}`, text);
}

async function scanDigests() {
  const rows = await db
    .select({ userId: notificationPrefs.userId, data: notificationPrefs.data, last: notificationPrefs.lastDigestAt, ws: users.workspaceId, hours: users.workHours })
    .from(notificationPrefs)
    .innerJoin(users, eq(users.id, notificationPrefs.userId))
    .where(and(eq(users.active, true), sql`coalesce(${notificationPrefs.data}->>'digest', 'off') <> 'off'`));
  for (const r of rows) {
    const p = { ...DEFAULT_NOTIFICATION_PREFS, ...r.data };
    const tz = p.timezone ?? r.hours?.timezone ?? 'Asia/Jakarta';
    const now = localParts(tz);
    if (now.hour < p.digestHour || (p.digest === 'weekly' && now.weekday !== 'Mon')) continue;
    if (r.last && localParts(tz, r.last).date === now.date) continue;
    await db.update(notificationPrefs).set({ lastDigestAt: new Date() }).where(eq(notificationPrefs.userId, r.userId));
    await sendDigest(r.ws, r.userId, p.digest as 'daily' | 'weekly').catch((err) => log.warn({ err: (err as Error).message }, 'ringkasan gagal'));
  }
}

const SCANS = { sla: scanSla, tasks: scanOverdueTasks, channels: scanChannels, ai: scanAi, escalations: scanEscalations, snoozed: wakeSnoozed, push: scanDeferredPush, email: scanEmail, digest: scanDigests };

let scanning = false;
export async function runScans() {
  if (scanning) return;
  scanning = true;
  try {
    for (const [name, fn] of Object.entries(SCANS)) await fn().catch((err) => log.error({ err, scan: name }, 'pemindai notifikasi gagal'));
  } finally {
    scanning = false;
  }
}

export function startNotifications() {
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    void processOutbox()
      .catch((err) => log.error({ err }, 'outbox notifikasi gagal'))
      .finally(() => (busy = false));
  }, 1500);
  setInterval(() => void runScans(), Number(process.env.NOTIF_SCAN_MS ?? 20_000));
}
