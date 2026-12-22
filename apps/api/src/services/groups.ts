import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import { channels, groupModerationActions, groupRules, type GroupRuleSet } from '@omni/db';
import { WS, type NormalizedInbound } from '@omni/shared';
import { db, io, log, redis, settings } from '../context.ts';
import { rooms } from '../realtime.ts';
import { waRpc } from './conversation-start.ts';
import { emitWebhook } from './webhooks.ts';
import { notifyLater } from './notifications.ts';
import { usersWithPerm } from './notification-sources.ts';
import { recordProfanity, screenGroupText } from './profanity.ts';
import { PROFANITY_LEVEL_LABEL } from '@omni/shared';
import type { Detection } from './profanity-engine.ts';

/**
 * Anti-Spam Grup (ADR-0018).
 * - Hanya berlaku pada grup yang punya aturan aktif; tindakan hanya bila nomor kita admin.
 * - Mode `monitor` (default): catat & beri tahu admin. Mode `enforce`: hapus / peringatkan / keluarkan.
 * - Admin grup & whitelist tidak pernah ditindak. Tindakan dibatasi per menit per nomor.
 */

type Rule = typeof groupRules.$inferSelect;
type ChannelRow = typeof channels.$inferSelect;

// Batas tindakan & ambang keluarkan: menu Konfigurasi (group.actionsPerMinute / group.removeAfterViolations)
const modSetKey = (channelId: string) => `wa:modgroups:${channelId}`;

const ruleCache = new Map<string, { at: number; rule: Rule | null }>();
async function loadRule(channelId: string, jid: string) {
  const k = `${channelId}:${jid}`;
  const hit = ruleCache.get(k);
  if (hit && Date.now() - hit.at < 30_000) return hit.rule;
  const [rule] = await db.select().from(groupRules).where(and(eq(groupRules.channelId, channelId), eq(groupRules.groupJid, jid)));
  ruleCache.set(k, { at: Date.now(), rule: rule ?? null });
  return rule ?? null;
}

/** Sinkronkan daftar grup yang dimoderasi ke Redis (dibaca gateway untuk memutuskan meneruskan pesan grup). */
export async function syncModeratedGroups(channelId?: string) {
  const rows = await db.select({ channelId: groupRules.channelId, jid: groupRules.groupJid, active: groupRules.active }).from(groupRules).where(channelId ? eq(groupRules.channelId, channelId) : undefined);
  const byChannel = new Map<string, string[]>();
  for (const r of rows) if (r.active) byChannel.set(r.channelId, [...(byChannel.get(r.channelId) ?? []), r.jid]);
  const ids = channelId ? [channelId] : [...new Set(rows.map((r) => r.channelId))];
  for (const id of ids) {
    const jids = byChannel.get(id) ?? [];
    const multi = redis.multi().del(modSetKey(id));
    if (jids.length) multi.sadd(modSetKey(id), ...jids);
    await multi.exec();
  }
  ruleCache.clear();
}

const URL_RE = /\b((?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+(?:com|id|net|org|co|io|me|ly|xyz|link|site|shop|store|online|info|biz|app|gg|tk|ml|top|click|live|vip))(?:[/?#][^\s]*)?)/gi;

export function findLinks(text: string) {
  const out: { url: string; host: string }[] = [];
  for (const m of text.matchAll(URL_RE)) out.push({ url: m[1]!, host: m[2]!.toLowerCase().replace(/^www\./, '') });
  return out;
}

function hostAllowed(host: string, allow: string[]) {
  return allow.some((d) => {
    const x = d.toLowerCase().trim().replace(/^\*\./, '').replace(/^www\./, '');
    return x && (host === x || host.endsWith(`.${x}`));
  });
}

const userOf = (jid: string) => jid.split('@')[0]!.split(':')[0]!;

interface Violation {
  rule: keyof GroupRuleSet;
  evidence: string;
  /** Filter kata kasar: hanya dicatat (pengaturan Konfigurasi → grup: "Abaikan") */
  logOnly?: boolean;
  detection?: Detection;
}

/** Deteksi pelanggaran. Penghitung berulang/banjir selalu diperbarui agar akurat. */
export async function detectViolation(rule: Rule, msg: NormalizedInbound): Promise<Violation | null> {
  const r = rule.rules;
  const g = msg.group!;
  const text = (msg.text ?? '').trim();
  const who = `${rule.channelId}:${g.jid}:${userOf(g.participant)}`;
  const found: Violation[] = [];

  if (r.flood?.enabled) {
    const k = `gmod:flood:${who}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, 60);
    if (n > Math.max(2, r.flood.perMinute)) found.push({ rule: 'flood', evidence: `${n} pesan dalam 1 menit` });
  }
  if (r.repeat?.enabled && text.length >= 5) {
    const h = createHash('sha1').update(text.toLowerCase().replace(/\s+/g, ' ')).digest('hex').slice(0, 16);
    const k = `gmod:rep:${who}:${h}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, Math.max(1, r.repeat.windowMinutes) * 60);
    if (n > Math.max(1, r.repeat.maxSame)) found.push({ rule: 'repeat', evidence: `Pesan sama dikirim ${n}× — "${text.slice(0, 80)}"` });
  }
  if (r.keywords?.enabled && text) {
    const low = text.toLowerCase();
    const hit = r.keywords.words.map((w) => w.toLowerCase().trim()).find((w) => w && low.includes(w));
    if (hit) found.push({ rule: 'keywords', evidence: `Kata terlarang "${hit}"` });
  }
  if (r.profanity?.enabled && text) {
    const p = await screenGroupText(rule.workspaceId, text);
    if (p) found.push({ rule: 'profanity', evidence: `Kata kasar (${PROFANITY_LEVEL_LABEL[p.d.level].toLowerCase()}, ${p.d.count} kata)`, logOnly: !p.follow, detection: p.d });
  }
  const links = text ? findLinks(text) : [];
  if (r.links?.enabled) {
    const bad = links.find((l) => !hostAllowed(l.host, r.links!.allowDomains ?? []));
    if (bad) found.push({ rule: 'links', evidence: `Tautan ${bad.url.slice(0, 120)}` });
  }
  if (r.forwarded?.enabled && (g.forwardingScore ?? 0) >= 4) found.push({ rule: 'forwarded', evidence: `Pesan terusan berkali-kali (skor ${g.forwardingScore})` });
  if (r.newMember?.enabled && g.joinedAt && Date.now() - g.joinedAt < r.newMember.hours * 3600_000) {
    if (links.length || msg.attachments?.length || (g.forwardingScore ?? 0) > 0) {
      found.push({ rule: 'newMember', evidence: `Anggota baru (< ${r.newMember.hours} jam) mengirim tautan/media/terusan` });
    }
  }
  const order: (keyof GroupRuleSet)[] = ['keywords', 'profanity', 'links', 'forwarded', 'newMember', 'repeat', 'flood'];
  found.sort((a, b) => order.indexOf(a.rule) - order.indexOf(b.rule));
  return found[0] ?? null;
}

async function logAction(rule: Rule, msg: NormalizedInbound, v: Violation, action: string, status: string, error?: string, actorId?: string) {
  const g = msg.group!;
  const [row] = await db
    .insert(groupModerationActions)
    .values({
      workspaceId: rule.workspaceId,
      channelId: rule.channelId,
      groupJid: g.jid,
      participant: g.participant,
      participantName: g.participantName ?? g.participantPhone ?? null,
      rule: v.rule,
      evidence: v.evidence.slice(0, 500),
      action,
      mode: rule.mode,
      status,
      error: error ?? null,
      actorId: actorId ?? null,
      externalMessageId: msg.externalId,
    })
    .returning();
  return row!;
}

export async function takeActionSlot(channelId: string, workspaceId: string) {
  const k = `gmod:rate:${channelId}:${Math.floor(Date.now() / 60_000)}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, 120);
  return n <= (await settings.get(workspaceId, 'group.actionsPerMinute'));
}

export async function groupAction(channelId: string, action: { jid: string; action: 'delete' | 'warn' | 'remove' | 'add'; participant: string; externalId?: string; text?: string; deleteAfterSec?: number }) {
  return waRpc<{ ok: boolean }>({ type: 'groupAction', channelId, action }, 20_000);
}

/** Dipanggil ingest untuk setiap pesan grup yang diteruskan gateway. */
export async function moderateGroupMessage(channel: ChannelRow, msg: NormalizedInbound) {
  const g = msg.group;
  if (!g || msg.fromMe || g.senderIsAdmin) return;
  const rule = await loadRule(channel.id, g.jid);
  if (!rule?.active) return;
  const ids = [userOf(g.participant), g.participantPhone].filter(Boolean) as string[];
  if (rule.whitelist.some((w) => ids.includes(w.replace(/\D/g, '')))) return;

  const v = await detectViolation(rule, msg);
  if (!v) return;

  const results: { action: string; status: string; error?: string }[] = [];
  if (v.detection) await recordProfanity({ workspaceId: channel.workspaceId, channelId: channel.id }, v.detection, 'in', 'group', v.logOnly || rule.mode !== 'enforce' ? 'flag' : 'group');
  if (rule.mode !== 'enforce' || v.logOnly) {
    results.push({ action: 'logged', status: 'done' });
  } else if (!g.botIsAdmin) {
    results.push({ action: 'logged', status: 'skipped', error: 'Mode tindak aktif, tetapi nomor ini bukan admin grup' });
  } else {
    const [{ n }] = (await db
      .select({ n: sql<number>`count(distinct ${groupModerationActions.externalMessageId})::int` })
      .from(groupModerationActions)
      .where(and(eq(groupModerationActions.channelId, channel.id), eq(groupModerationActions.groupJid, g.jid), eq(groupModerationActions.participant, g.participant), gte(groupModerationActions.createdAt, new Date(Date.now() - 86400_000))))) as [{ n: number }];
    const plan: ('delete' | 'warn' | 'remove')[] = rule.actions.filter((a): a is 'delete' | 'warn' => a === 'delete' || a === 'warn');
    if (rule.actions.includes('remove') && n + 1 >= (await settings.get(channel.workspaceId, 'group.removeAfterViolations'))) plan.push('remove');
    for (const a of plan) {
      if (!(await takeActionSlot(channel.id, channel.workspaceId))) {
        results.push({ action: a, status: 'skipped', error: 'Batas tindakan per menit tercapai (melindungi nomor)' });
        continue;
      }
      try {
        await groupAction(channel.id, { jid: g.jid, action: a, participant: g.participant, externalId: msg.externalId, text: rule.warningText });
        results.push({ action: a, status: 'done' });
      } catch (err) {
        results.push({ action: a, status: 'failed', error: (err as Error).message });
      }
    }
  }

  for (const r of results) await logAction(rule, msg, v, r.action, r.status, r.error);
  log.info({ ch: channel.id, group: g.jid, rule: v.rule, results }, 'anti-spam grup');
  notifyLater({
    workspaceId: channel.workspaceId,
    type: 'spam.group',
    userIds: await usersWithPerm(channel.workspaceId, 'spam.manage'),
    title: `Anti-Spam: ${rule.groupName ?? g.subject}`,
    body: `${g.participantName ?? g.participantPhone ?? 'Anggota'} — ${v.evidence}${rule.mode === 'enforce' ? ` → ${results.map((r) => `${r.action}:${r.status}`).join(', ')}` : ' (mode pantau)'}`,
    link: '/automation/antispam',
    channelId: channel.id,
    groupKey: `spam:${g.jid}`,
  });
  await emitWebhook(channel.workspaceId, 'group.moderation', {
    channelId: channel.id,
    group: { jid: g.jid, name: rule.groupName ?? g.subject },
    participant: { jid: g.participant, phone: g.participantPhone ?? null, name: g.participantName ?? null },
    rule: v.rule,
    evidence: v.evidence,
    mode: rule.mode,
    actions: results,
  });
}

/** Undang ulang anggota yang dikeluarkan (tindakan yang dapat dibalik dari layar tinjauan). */
export async function reinvite(actionId: string, workspaceId: string, actorId: string) {
  const [a] = await db.select().from(groupModerationActions).where(and(eq(groupModerationActions.id, actionId), eq(groupModerationActions.workspaceId, workspaceId)));
  if (!a) throw new Error('Catatan tidak ditemukan');
  let status = 'done';
  let error: string | undefined;
  try {
    await groupAction(a.channelId, { jid: a.groupJid, action: 'add', participant: a.participant });
  } catch (err) {
    status = 'failed';
    error = (err as Error).message;
  }
  await db.insert(groupModerationActions).values({ ...a, id: undefined, action: 'reinvite', status, error: error ?? null, actorId, createdAt: undefined });
  if (error) throw new Error(error);
}
