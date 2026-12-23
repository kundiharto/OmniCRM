/**
 * Panggilan WhatsApp masuk (ADR-0047): catat riwayat + baris di thread, tolak/balas otomatis sesuai Konfigurasi `calls.*`,
 * beri tahu tim bila terlewat. Panggilan hanya dideteksi & ditolak; belum bisa dijawab dari CRM.
 * Tanpa AI (tanpa biaya token). Penyimpanan per panggilan diserialkan kunci Redis karena offer/terminate diproses paralel.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { callEvents, contactIdentities, contacts, conversations, messages, workspaces } from '@omni/db';
import {
  CALL_NEEDS_FOLLOWUP, WS, callThreadText, decideCall, isTeamOnShift, nextCallOutcome, normalizePhone, parseCallAllowList,
  type AiHoursCfg, type CallAction, type CallEventPayload, type CallOutcome, type CallReplyMode,
} from '@omni/shared';
import { db, log, redis, settings } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { conversationView, messageView } from '../views.ts';
import { getChannel, resolveIdentity, startingAiMode } from './ingest.ts';
import { notifyLater } from './notifications.ts';
import { contactName, usersWithPerm } from './notification-sources.ts';
import { sendMessage } from './outbound.ts';

type Channel = NonNullable<Awaited<ReturnType<typeof getChannel>>>;
type CallRow = typeof callEvents.$inferSelect;
type ConvRow = typeof conversations.$inferSelect;

/** Kunci per panggilan; gagal mendapat kunci → lempar agar BullMQ mencoba lagi. */
async function withCallLock<T>(p: Pick<CallEventPayload, 'channelId' | 'callId'>, fn: () => Promise<T>): Promise<T> {
  const key = `call:lock:${p.channelId}:${p.callId}`;
  const token = randomUUID();
  for (let i = 0; !(await redis.set(key, token, 'PX', 15_000, 'NX')); i++) {
    if (i >= 100) throw new Error('Panggilan sedang diproses');
    await new Promise((r) => setTimeout(r, 50));
  }
  try {
    return await fn();
  } finally {
    await redis.eval(`if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0`, 1, key, token);
  }
}

/** Percakapan penelepon. `create` false → hanya mencari yang sudah ada (tidak membuat kontak/percakapan kosong). */
async function linkConversation(channel: Channel, p: CallEventPayload, create: boolean): Promise<ConvRow | null> {
  let identity: typeof contactIdentities.$inferSelect | undefined;
  if (create) {
    identity = await resolveIdentity(channel, { channelId: channel.id, externalId: `call:${p.callId}`, identifier: p.identifier, replyAddress: p.replyAddress, phone: p.phone, fromMe: false, timestamp: p.at });
    await db
      .insert(conversations)
      .values({ workspaceId: channel.workspaceId, channelId: channel.id, contactId: identity.contactId, identityId: identity.id, aiMode: await startingAiMode(channel, identity.contactId) })
      .onConflictDoNothing();
  } else {
    [identity] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.identifier, p.identifier))).limit(1);
  }
  if (!identity) return null;
  const [conv] = await db.select().from(conversations).where(and(eq(conversations.channelId, channel.id), eq(conversations.identityId, identity.id)));
  return conv ?? null;
}

const patch = async (id: string, set: Partial<CallRow>) => (await db.update(callEvents).set(set).where(eq(callEvents.id, id)).returning())[0]!;

/** Selaraskan baris thread, penanda belum dibaca, dan notifikasi dengan hasil panggilan terbaru. Idempoten. */
async function settle(channel: Channel, row: CallRow) {
  const outcome = row.outcome as CallOutcome;
  if (row.messageId) {
    const body = callThreadText({ isVideo: row.isVideo, outcome });
    const [changed] = await db
      .update(messages)
      .set({ body, meta: { call: { id: row.id, outcome, isVideo: row.isVideo } } })
      .where(and(eq(messages.id, row.messageId), sql`${messages.body} is distinct from ${body}`))
      .returning({ id: messages.id });
    if (changed) {
      // Pratinjau di daftar percakapan hanya diganti bila panggilan ini masih yang terakhir
      await db.update(conversations).set({ lastMessagePreview: body }).where(and(eq(conversations.id, row.conversationId!), eq(conversations.lastMessageAt, row.startedAt)));
      emitToChannel(row.workspaceId, row.channelId, WS.messageChanged, await messageView(changed.id));
    }
  }
  if (!row.conversationId || !CALL_NEEDS_FOLLOWUP.includes(outcome)) return;
  const [claimed] = await db.update(callEvents).set({ notifiedAt: new Date() }).where(and(eq(callEvents.id, row.id), isNull(callEvents.notifiedAt))).returning({ id: callEvents.id });
  if (!claimed) return;
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, row.conversationId));
  if (!conv || conv.quarantined || conv.deletedAt) return;
  await db.update(conversations).set({ unreadCount: sql`${conversations.unreadCount} + 1`, status: 'open' }).where(eq(conversations.id, conv.id));
  emitToChannel(row.workspaceId, row.channelId, WS.conversationUpsert, await conversationView(conv.id));
  if (!(await settings.get<boolean>(channel.workspaceId, 'calls.notify'))) return;
  notifyLater({
    workspaceId: row.workspaceId, type: 'call.missed',
    userIds: conv.assigneeId ? [conv.assigneeId] : await usersWithPerm(row.workspaceId, 'inbox.reply'),
    title: `Panggilan ${row.isVideo ? 'video' : 'suara'} dari ${await contactName(conv.contactId)}`,
    body: outcome === 'rejected_auto' ? 'Ditolak otomatis. Buka chat untuk menindaklanjuti.' : 'Tak terjawab. Buka chat untuk menindaklanjuti.',
    link: `/inbox/${conv.id}`, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, groupKey: `call:${conv.id}`,
  });
}

/** Simpan panggilan + baris thread, terapkan status baru. `fresh` = panggilan baru yang perlu keputusan. */
async function record(channel: Channel, p: CallEventPayload): Promise<{ row: CallRow; fresh: boolean }> {
  await db.insert(callEvents).values({ workspaceId: channel.workspaceId, channelId: channel.id, callId: p.callId, isVideo: !!p.isVideo, isGroup: !!p.isGroup, offline: p.offline, startedAt: new Date(p.at) }).onConflictDoNothing();
  let [row] = (await db.select().from(callEvents).where(and(eq(callEvents.channelId, channel.id), eq(callEvents.callId, p.callId)))) as [CallRow];

  if (!row.isGroup && !row.conversationId) {
    const conv = await linkConversation(channel, p, await settings.get<boolean>(channel.workspaceId, 'calls.record'));
    if (conv) row = await patch(row.id, { conversationId: conv.id, contactId: conv.contactId });
  }
  if (row.conversationId && !row.messageId && (await settings.get<boolean>(channel.workspaceId, 'calls.record'))) {
    const outcome = row.outcome as CallOutcome;
    const body = callThreadText({ isVideo: row.isVideo, outcome });
    // externalId sengaja kosong: ID panggilan bukan ID pesan WhatsApp (dipakai tanda dibaca & sinkron chat)
    const [m] = await db
      .insert(messages)
      .values({ workspaceId: row.workspaceId, conversationId: row.conversationId, channelId: row.channelId, direction: 'in', senderType: 'contact', kind: 'event', body, deliveryStatus: 'delivered', meta: { call: { id: row.id, outcome, isVideo: row.isVideo } }, createdAt: row.startedAt })
      .returning({ id: messages.id });
    row = await patch(row.id, { messageId: m!.id });
    await db
      .update(conversations)
      .set({ lastMessageAt: row.startedAt, lastMessagePreview: body })
      .where(and(eq(conversations.id, row.conversationId!), sql`(${conversations.lastMessagePreview} is null or ${conversations.lastMessageAt} <= ${row.startedAt.toISOString()}::timestamptz)`));
    emitToChannel(row.workspaceId, row.channelId, WS.messageNew, await messageView(m!.id));
    emitToChannel(row.workspaceId, row.channelId, WS.conversationUpsert, await conversationView(row.conversationId!));
  }

  const next = nextCallOutcome(row.outcome as CallOutcome, p.status);
  if (next !== row.outcome) row = await patch(row.id, { outcome: next, endedAt: next === 'answered' ? null : new Date(p.at) });
  else if (row.outcome !== 'ringing' && !row.endedAt && (p.status === 'terminate' || p.status === 'timeout')) row = await patch(row.id, { endedAt: new Date(p.at) });

  const fresh = p.status === 'offer' && row.outcome === 'ringing' && row.decision === null;
  if (!fresh) await settle(channel, row);
  return { row, fresh };
}

async function teamOnShift(workspaceId: string, at: Date) {
  const [startHour, endHour, days, [w]] = await Promise.all([
    settings.get<number>(workspaceId, 'jamai.startHour'),
    settings.get<number>(workspaceId, 'jamai.endHour'),
    settings.get<string>(workspaceId, 'jamai.days'),
    db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)),
  ]);
  const tz = (w?.settings as { timezone?: string } | undefined)?.timezone ?? 'Asia/Jakarta';
  return isTeamOnShift({ startHour: Number(startHour), endHour: Number(endHour), days: days as AiHoursCfg['days'] }, tz, at);
}

export async function handleCallEvent(p: CallEventPayload) {
  const channel = await getChannel(p.channelId);
  if (!channel) return log.warn({ channelId: p.channelId }, 'panggilan untuk channel tak dikenal');
  const ws = channel.workspaceId;

  const plan = await withCallLock(p, async () => {
    const { row, fresh } = await record(channel, p);
    if (!fresh) return null;
    const [conv] = row.conversationId ? await db.select().from(conversations).where(eq(conversations.id, row.conversationId)) : [];
    const [contact] = row.contactId ? await db.select({ consent: contacts.consentStatus }).from(contacts).where(eq(contacts.id, row.contactId)) : [];
    const [action, reply, allowRaw, onShift] = await Promise.all([
      settings.get<string>(ws, 'calls.action'),
      settings.get<string>(ws, 'calls.reply'),
      settings.get<string>(ws, 'calls.allowList'),
      teamOnShift(ws, new Date(p.at)),
    ]);
    const cooldownKey = `call:reply:${channel.id}:${p.identifier}`;
    const d = decideCall({
      action: action as CallAction, reply: reply as CallReplyMode, teamOnShift: onShift,
      allowed: !!p.phone && parseCallAllowList(allowRaw, normalizePhone).has(p.phone),
      isGroup: row.isGroup, ageSec: Math.max(0, (Date.now() - p.at) / 1000),
      optedOut: contact?.consent === 'opted_out', cooldownActive: (await redis.exists(cooldownKey)) === 1, quarantined: !!conv?.quarantined,
    });
    // Ditandai "ditolak" sebelum RPC: penolakan memicu event terminate yang tidak boleh terbaca sebagai "dibatalkan penelepon"
    const claimed = await patch(row.id, { decision: d.why, ...(d.reject ? { outcome: 'rejected_auto', autoRejected: true } : {}) });
    return { d, row: claimed, onShift, cooldownKey };
  });
  if (!plan) return;
  const { d, onShift, cooldownKey } = plan;

  let rejected = false;
  if (d.reject) {
    let rejectError: string | null = null;
    try {
      if (channel.type === 'wa_baileys') await (await import('../routes/whatsapp.ts')).waOp(channel.id, 'rejectCall', { callId: p.callId, from: p.from }, 10_000);
      rejected = true;
    } catch (err) {
      rejectError = (err as Error).message.slice(0, 300);
      log.warn({ err: rejectError, ch: channel.id }, 'menolak panggilan gagal');
    }
    await withCallLock(p, async () => {
      // Gagal ditolak = pelanggan tidak terlayani → dihitung tak terjawab
      await settle(channel, await patch(plan.row.id, rejected ? { endedAt: new Date() } : { outcome: 'missed', autoRejected: false, rejectError }));
    });
  }

  if (!d.reply || !(await redis.set(cooldownKey, '1', 'EX', Number(await settings.get<number>(ws, 'calls.replyCooldownMin')) * 60, 'NX'))) return;
  try {
    const conv = await linkConversation(channel, p, true);
    const text = String(await settings.get<string>(ws, onShift ? 'calls.replyText' : 'calls.replyTextOutside')).trim();
    if (!conv || !text) return;
    await sendMessage({ type: 'system' }, conv, { body: text }, { meta: { via: 'call_reply', callEventId: plan.row.id }, skipApproval: true, reply: true }); // jawaban atas panggilan pelanggan sendiri
    await patch(plan.row.id, { replySent: true, conversationId: conv.id, contactId: conv.contactId });
  } catch (err) {
    await redis.del(cooldownKey);
    log.warn({ err: (err as Error).message, ch: channel.id }, 'balasan panggilan gagal');
  }
}
