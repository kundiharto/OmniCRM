/**
 * WhatsApp Business (ADR-0048): pembatasan nomor → peringatan, dan sinkron label HP ↔ tag kontak.
 * Event hanya mencatat keadaan HP; `reconcileLabels` satu-satunya tempat yang mengubah tag/label, sehingga urutan event tidak penting.
 */
import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { channels, contactTags, tags, waLabelChats, waLabels } from '@omni/db';
import { WA_LIMIT_RANK, WS, waLimitLevel, waLimitText, type ChannelEvent, type WaLabelMode, type WaLimits } from '@omni/shared';
import { db, log, redis, settings } from '../context.ts';
import { emitToWorkspace } from '../realtime.ts';
import { getChannel, invalidateChannel } from './ingest.ts';
import { notifyLater, resolveGroup } from './notifications.ts';
import { usersWithPerm } from './notification-sources.ts';

type Payload<T extends ChannelEvent['type']> = Extract<ChannelEvent, { type: T }>['payload'];

// ── Pembatasan nomor ─────────────────────────────────────────────────────────
export async function applyLimits({ channelId, lock, cap }: Payload<'channel.limits'>) {
  const change: WaLimits = { ...(lock ? { lock } : {}), ...(cap ? { cap } : {}) };
  const r = await db.transaction(async (tx) => {
    const [old] = await tx.select({ limits: channels.waLimits }).from(channels).where(eq(channels.id, channelId)).for('update');
    if (!old) return null;
    const [ch] = await tx.update(channels).set({ waLimits: { ...old.limits, ...change } }).where(eq(channels.id, channelId)).returning();
    return { before: waLimitLevel(old.limits), ch: ch! };
  });
  if (!r) return;
  invalidateChannel(channelId);
  const { ch, before } = r;
  const level = waLimitLevel(ch.waLimits);
  if (level === before) return;
  emitToWorkspace(ch.workspaceId, WS.channelLive, { channelId, status: ch.connStatus, detail: ch.connDetail, displayIdentifier: ch.displayIdentifier });
  if (level === 'ok') return void (await resolveGroup(`wa-limit:${channelId}`));
  if (WA_LIMIT_RANK[level] < WA_LIMIT_RANK[before]) return;
  const t = waLimitText(ch.waLimits)!;
  notifyLater({ workspaceId: ch.workspaceId, type: 'channel.limited', userIds: await usersWithPerm(ch.workspaceId, 'channels.operate'), title: `${t.title}: ${ch.name}`, body: t.body, link: '/settings/channels', channelId, groupKey: `wa-limit:${channelId}`, priority: level === 'warning' ? 'normal' : 'urgent' });
}

/** Alasan menahan pengiriman massal di nomor ini; null = boleh kirim. */
export async function massSendBlock(channel: { workspaceId: string; type: string; waLimits: WaLimits | null }): Promise<string | null> {
  if (channel.type !== 'wa_baileys') return null;
  const level = waLimitLevel(channel.waLimits);
  if (level !== 'locked' && level !== 'capped') return null;
  if (!(await settings.get<boolean>(channel.workspaceId, 'campaign.pauseOnLimit'))) return null;
  return waLimitText(channel.waLimits)!.title;
}

// ── Label ────────────────────────────────────────────────────────────────────
export async function applyLabelEdit(p: Payload<'label.edit'>) {
  if (!(await getChannel(p.channelId))) return;
  const set = { ...(p.name ? { name: p.name } : {}), deleted: p.deleted, updatedAt: new Date() };
  await db.insert(waLabels).values({ channelId: p.channelId, labelId: p.labelId, name: p.name, deleted: p.deleted }).onConflictDoUpdate({ target: [waLabels.channelId, waLabels.labelId], set });
  // Label dihapus di HP: tag di CRM dibiarkan (bisa dipakai segmen/otomasi), hanya hubungannya yang dilepas
  if (p.deleted) await db.delete(waLabelChats).where(and(eq(waLabelChats.channelId, p.channelId), eq(waLabelChats.labelId, p.labelId)));
}

export async function applyLabelChat(p: Payload<'label.chat'>) {
  if (!(await getChannel(p.channelId))) return;
  await db.insert(waLabels).values({ channelId: p.channelId, labelId: p.labelId }).onConflictDoNothing();
  const at = new Date(p.at);
  await db
    .insert(waLabelChats)
    .values({ channelId: p.channelId, labelId: p.labelId, identifier: p.identifier, labeled: p.labeled, at })
    .onConflictDoUpdate({ target: [waLabelChats.channelId, waLabelChats.labelId, waLabelChats.identifier], set: { labeled: p.labeled, at }, setWhere: lt(waLabelChats.at, at) });
}

/** Pasangkan label bernama ke tag bernama sama (tanpa beda huruf besar/kecil), atau buat tag baru. */
async function autoLink(ch: { id: string; workspaceId: string }) {
  const open = await db.select().from(waLabels).where(and(eq(waLabels.channelId, ch.id), eq(waLabels.deleted, false), eq(waLabels.autoLink, true), isNull(waLabels.tagId), isNotNull(waLabels.name)));
  for (const l of open) {
    const name = l.name!.trim().slice(0, 40);
    if (!name) continue;
    const find = async () => (await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, ch.workspaceId), sql`lower(${tags.name}) = lower(${name})`)).limit(1))[0];
    let tag = await find();
    if (!tag) {
      await db.insert(tags).values({ workspaceId: ch.workspaceId, name }).onConflictDoNothing();
      tag = await find();
    }
    const [used] = await db.select({ id: waLabels.labelId }).from(waLabels).where(and(eq(waLabels.channelId, ch.id), eq(waLabels.tagId, tag!.id)));
    // Hubungan baru: terapkan ulang ke semua chat berlabel (jangan dibaca sebagai "tag dilepas di CRM")
    if (!used) await db.update(waLabelChats).set({ applied: false }).where(and(eq(waLabelChats.channelId, ch.id), eq(waLabelChats.labelId, l.labelId)));
    await db.update(waLabels).set(used ? { autoLink: false } : { tagId: tag!.id }).where(and(eq(waLabels.channelId, ch.id), eq(waLabels.labelId, l.labelId)));
  }
}

type LabelOp = (channelId: string, args: { jid: string; labelId: string; labeled: boolean }) => Promise<unknown>;
const sendLabel: LabelOp = async (channelId, args) => (await import('../routes/whatsapp.ts')).waOp(channelId, 'chatLabel', args);
/** Perubahan ke HP per putaran: pelan-pelan agar tidak tampak seperti bot. */
const PUSH_LIMIT = 5;

type Row = { label_id: string; identifier: string; contact_id: string; tag_id: string; jid: string };
/** Samakan tag CRM dengan label HP (dan sebaliknya pada mode `both`). */
export async function reconcileLabels(ch: { id: string; workspaceId: string; connStatus: string }, mode: WaLabelMode, op: LabelOp = sendLabel) {
  if (mode === 'off') return { applied: 0, removed: 0, pushed: 0 };
  await autoLink(ch);
  const linked = sql`from wa_labels l join wa_label_chats lc on lc.channel_id = l.channel_id and lc.label_id = l.label_id
    join contact_identities i on i.channel_id = l.channel_id and i.identifier = lc.identifier
    where l.channel_id = ${ch.id} and l.tag_id is not null and not l.deleted`;
  const mark = (r: Pick<Row, 'label_id' | 'identifier'>, set: { labeled?: boolean; applied: boolean; at?: Date }) =>
    db.update(waLabelChats).set(set).where(and(eq(waLabelChats.channelId, ch.id), eq(waLabelChats.labelId, r.label_id), eq(waLabelChats.identifier, r.identifier)));
  const cols = sql`l.label_id, lc.identifier, i.contact_id, l.tag_id, i.reply_address as jid`;

  // 1. Label dilepas di HP → lepas tag
  const off = (await db.execute(sql`select ${cols} ${linked} and not lc.labeled and lc.applied limit 500`)) as unknown as Row[];
  for (const r of off) {
    await db.delete(contactTags).where(and(eq(contactTags.contactId, r.contact_id), eq(contactTags.tagId, r.tag_id)));
    await mark(r, { applied: false });
  }
  // 2. Label baru di HP → pasang tag
  const on = (await db.execute(sql`select ${cols} ${linked} and lc.labeled and not lc.applied limit 500`)) as unknown as Row[];
  for (const r of on) {
    await db.insert(contactTags).values({ contactId: r.contact_id, tagId: r.tag_id }).onConflictDoNothing();
    await mark(r, { applied: true });
  }
  if (mode !== 'both' || ch.connStatus !== 'connected') return { applied: on.length, removed: off.length, pushed: 0 };

  // 3. Tag dilepas / dipasang di CRM → ubah label di HP
  const hasTag = sql`exists (select 1 from contact_tags ct where ct.contact_id = i.contact_id and ct.tag_id = l.tag_id)`;
  const drop = (await db.execute(sql`select ${cols} ${linked} and lc.labeled and lc.applied and not ${hasTag} limit ${PUSH_LIMIT}`)) as unknown as Row[];
  const add = (await db.execute(sql`select l.label_id, i.identifier, i.contact_id, l.tag_id, i.reply_address as jid
    from wa_labels l join contact_identities i on i.channel_id = l.channel_id
    left join wa_label_chats lc on lc.channel_id = l.channel_id and lc.label_id = l.label_id and lc.identifier = i.identifier
    where l.channel_id = ${ch.id} and l.tag_id is not null and not l.deleted and coalesce(lc.labeled, false) = false and ${hasTag}
      and exists (select 1 from conversations c where c.identity_id = i.id and c.deleted_at is null) limit ${PUSH_LIMIT - drop.length}`)) as unknown as Row[];
  let pushed = 0;
  for (const [rows, labeled] of [[drop, false], [add, true]] as const) {
    for (const r of rows) {
      await op(ch.id, { jid: r.jid, labelId: r.label_id, labeled });
      const at = new Date();
      await db.insert(waLabelChats).values({ channelId: ch.id, labelId: r.label_id, identifier: r.identifier, labeled, applied: labeled, at })
        .onConflictDoUpdate({ target: [waLabelChats.channelId, waLabelChats.labelId, waLabelChats.identifier], set: { labeled, applied: labeled, at } });
      pushed++;
    }
  }
  return { applied: on.length, removed: off.length, pushed };
}

async function tick() {
  const list = await db.select().from(channels).where(and(eq(channels.type, 'wa_baileys'), eq(channels.active, true), inArray(channels.id, db.select({ id: waLabels.channelId }).from(waLabels))));
  for (const ch of list) {
    const mode = await settings.get<string>(ch.workspaceId, 'walabel.mode');
    if (mode === 'off' || (await redis.exists(`wa:label:backoff:${ch.id}`))) continue;
    if (!(await redis.set(`wa:label:lock:${ch.id}`, '1', 'PX', 120_000, 'NX'))) continue;
    try {
      await reconcileLabels(ch, mode as WaLabelMode);
    } catch (err) {
      await redis.set(`wa:label:backoff:${ch.id}`, '1', 'EX', 600);
      log.warn({ err: (err as Error).message, ch: ch.id }, 'sinkron label gagal — dicoba lagi 10 menit lagi');
    } finally {
      await redis.del(`wa:label:lock:${ch.id}`);
    }
  }
}
export function startLabelSync() {
  return setInterval(() => void tick().catch((err) => log.error({ err }, 'penjadwal label gagal')), 15_000);
}
