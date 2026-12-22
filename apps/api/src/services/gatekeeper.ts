import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import { channels, contactIdentities, conversations, messages, spamEvents, spamLists, spamRules, type GatekeeperSettings } from '@omni/db';
import type { NormalizedInbound } from '@omni/shared';
import { db, log, redis } from '../context.ts';
import { findLinks } from './groups.ts';
import { normalizeForSpam } from './spam-normalize.ts';

/**
 * Zero-AI Anti-Spam Gatekeeper (ADR-0019). Deterministik, berbasis Redis, tanpa token AI.
 * Dipanggil ingest SEBELUM kontak/percakapan/otomasi/AI.
 */

type ChannelRow = typeof channels.$inferSelect;
export interface Signal {
  code: string;
  points: number;
  detail?: string;
}
export interface Verdict {
  spam: boolean;
  score: number;
  hard: boolean;
  signals: Signal[];
  allowlisted?: boolean;
  ms: number;
}

export const DEFAULT_GATEKEEPER: Required<GatekeeperSettings> = {
  enabled: false,
  threshold: 70,
  dmAction: 'quarantine',
  groupProtection: false,
  groupActions: ['delete', 'warn'],
  warnDeleteAfterSec: 30,
  warnText: 'Pesan dihapus otomatis oleh sistem anti-spam.',
};
export const gatekeeperOf = (ch: ChannelRow) => ({ ...DEFAULT_GATEKEEPER, ...(ch.settings.gatekeeper ?? {}) });

export const DANGEROUS_EXT = /\.(apk|xapk|apks|exe|scr|bat|cmd|vbs|vbe|js|jse|wsf|msi|jar|com|pif|ps1|lnk|hta|cpl|dll|reg)$/i;
const RISKY_TLD = new Set(['xyz', 'top', 'icu', 'buzz', 'click', 'monster', 'rest', 'cfd', 'sbs', 'cyou', 'quest', 'bond', 'lol', 'tk', 'ml', 'ga', 'cf', 'gq', 'zip', 'mov', 'win', 'bet', 'casino', 'vip', 'live']);
const SHORTENERS = new Set(['bit.ly', 'tinyurl.com', 's.id', 'cutt.ly', 'shorturl.at', 'rb.gy', 't.ly', 'is.gd', 'ow.ly', 'v.gd', 'tiny.cc', 'shorturl.asia', 'linktr.ee', 'lnk.bio']);
const PHONE_RE = /(?:\+?62|0)8\d{7,12}/;

export const K = {
  threat: 'spam:threat', // global, dari feed
  blSender: (ws: string) => `spam:bl:snd:${ws}`,
  blDomain: (ws: string) => `spam:bl:dom:${ws}`,
  allow: (ws: string) => `spam:allow:${ws}`,
  known: (ch: string, id: string) => `spam:known:${ch}:${id}`,
  rulesVer: (ws: string) => `spam:rules:ver:${ws}`,
};

/** Kandidat domain untuk lookup: a.b.example.co.id → [a.b.example.co.id, b.example.co.id, example.co.id, co.id] */
export function domainCandidates(host: string) {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}

// ── Aturan kustom (cache memori, invalidasi lewat versi di Redis) ───────────
type CompiledRule = { id: string; kind: string; weight: number; test: (s: string) => boolean; pattern: string };
const rulesCache = new Map<string, { ver: string; rules: CompiledRule[] }>();

export function compileRule(kind: string, pattern: string): ((s: string) => boolean) | null {
  if (kind === 'keyword') {
    const k = normalizeForSpam(pattern);
    return k ? (s) => s.includes(k) : null;
  }
  if (pattern.length > 300 || /\(\?<?[=!]|\\[1-9]|(\+|\*|\})\)?(\+|\*|\{)/.test(pattern)) return null; // tolak pola rawan ReDoS
  try {
    const re = new RegExp(pattern, 'iu');
    return (s) => re.test(s.slice(0, 4000));
  } catch {
    return null;
  }
}

async function loadRules(ws: string) {
  const ver = (await redis.get(K.rulesVer(ws))) ?? '0';
  const hit = rulesCache.get(ws);
  if (hit && hit.ver === ver) return hit.rules;
  const rows = await db.select().from(spamRules).where(and(eq(spamRules.workspaceId, ws), eq(spamRules.active, true)));
  const rules = rows.flatMap((r) => {
    const test = compileRule(r.kind, r.pattern);
    return test ? [{ id: r.id, kind: r.kind, weight: r.weight, test, pattern: r.pattern }] : [];
  });
  rulesCache.set(ws, { ver, rules });
  return rules;
}
export const bumpRules = (ws: string) => redis.incr(K.rulesVer(ws));

/** Pengirim "dikenal" = pernah kita kirimi pesan oleh staf, atau ada di whitelist. Cache 1 jam. */
async function isKnownSender(ch: ChannelRow, identifier: string) {
  if (await redis.sismember(K.allow(ch.workspaceId), identifier)) return true;
  const key = K.known(ch.id, identifier);
  const cached = await redis.get(key);
  if (cached != null) return cached === '1';
  const [row] = await db
    .select({ one: sql<number>`1` })
    .from(contactIdentities)
    .innerJoin(conversations, eq(conversations.identityId, contactIdentities.id))
    .innerJoin(messages, and(eq(messages.conversationId, conversations.id), eq(messages.direction, 'out'), eq(messages.senderType, 'user')))
    .where(and(eq(contactIdentities.channelId, ch.id), eq(contactIdentities.identifier, identifier)))
    .limit(1);
  await redis.set(key, row ? '1' : '0', 'EX', 3600);
  return !!row;
}

/** Inti penilaian. Tidak menulis ke DB. */
export async function evaluate(ch: ChannelRow, msg: NormalizedInbound): Promise<Verdict> {
  const t0 = performance.now();
  const ws = ch.workspaceId;
  const g = msg.group;
  const sender = g ? (g.participantPhone ?? g.participant.split('@')[0]!) : msg.identifier;
  const signals: Signal[] = [];
  const done = (allowlisted = false): Verdict => {
    const score = Math.min(100, signals.reduce((a, s) => a + s.points, 0));
    const hard = signals.some((s) => s.points >= 100);
    return { spam: !allowlisted && score >= gatekeeperOf(ch).threshold, score, hard, signals, allowlisted, ms: Math.round((performance.now() - t0) * 100) / 100 };
  };

  // 1. Whitelist (pesan pribadi dari kontak yang dikenal); admin grup juga lolos
  if (g?.senderIsAdmin) return done(true);
  if (!g && (await isKnownSender(ch, sender))) return done(true);
  if (g && (await redis.sismember(K.allow(ws), sender))) return done(true);

  const text = msg.text ?? '';
  const norm = normalizeForSpam(text);
  const links = findLinks(text);
  const hosts = [...new Set(links.map((l) => l.host))];

  // Redis dalam satu pipeline
  const p = redis.pipeline();
  p.sismember(K.blSender(ws), sender);
  const cands = hosts.flatMap(domainCandidates);
  if (cands.length) {
    p.smismember(K.threat, ...cands);
    p.smismember(K.blDomain(ws), ...cands);
  }
  const floodKey = `spam:flood:${ch.id}:${sender}`;
  const now = Date.now();
  p.zadd(floodKey, now, `${now}:${msg.externalId}`);
  p.zremrangebyscore(floodKey, 0, now - 3000);
  p.zcard(floodKey);
  p.pexpire(floodKey, 10_000);
  const dupKey = norm.length >= 15 ? `spam:dup:${ws}:${createHash('sha1').update(norm).digest('hex').slice(0, 20)}` : null;
  if (dupKey) {
    p.sadd(dupKey, ch.id);
    p.expire(dupKey, 600);
    p.scard(dupKey);
  }
  const res = (await p.exec())!.map(([, v]) => v);
  let i = 0;
  const blSender = res[i++] === 1;
  const threatHits = cands.length ? (res[i++] as number[]) : [];
  const blDomHits = cands.length ? (res[i++] as number[]) : [];
  i += 2; // zadd, zrem
  const floodCount = res[i++] as number;
  i++; // pexpire
  const dupCount = dupKey ? ((i += 2), res[i] as number) : 0;

  // 2. Blacklist bersama
  if (blSender) signals.push({ code: 'blacklist_sender', points: 100, detail: 'Pengirim ada di blacklist workspace' });
  const blDom = cands.find((_, j) => blDomHits[j] === 1);
  if (blDom) signals.push({ code: 'blacklist_domain', points: 100, detail: blDom });

  // 4. Berkas berbahaya (metadata; tidak diunduh)
  const danger = (msg.meta?.dangerousFile as { name?: string } | undefined)?.name ?? msg.attachments?.find((a) => DANGEROUS_EXT.test(a.name ?? ''))?.name;
  if (danger) signals.push({ code: 'dangerous_file', points: 100, detail: danger });

  // 5. Terusan berkali-kali + tautan/nomor pihak ketiga
  const fwd = Number(g?.forwardingScore ?? msg.meta?.forwardingScore ?? 0);
  if (fwd >= 5 && (links.length || PHONE_RE.test(text) || /BEGIN:VCARD|👤 Kontak/i.test(text))) signals.push({ code: 'mass_forward', points: 45, detail: `Diteruskan berkali-kali (skor ${fwd})` });
  else if (fwd >= 5) signals.push({ code: 'mass_forward_plain', points: 15, detail: `Diteruskan berkali-kali (skor ${fwd})` });

  // 6. Tautan
  const threat = cands.find((_, j) => threatHits[j] === 1);
  if (threat) signals.push({ code: 'threat_feed', points: 100, detail: `Domain berbahaya (threat feed): ${threat}` });
  for (const h of hosts) {
    const tld = h.split('.').pop()!;
    if (RISKY_TLD.has(tld)) signals.push({ code: 'risky_tld', points: 30, detail: h });
    if (SHORTENERS.has(h)) signals.push({ code: 'shortener', points: g || !(await isKnownSender(ch, sender)) ? 25 : 0, detail: h });
    if (/chat\.whatsapp\.com|t\.me\/|wa\.me\//.test(h + '/')) signals.push({ code: 'invite_link', points: 20, detail: h });
  }

  // 7. Banjir & duplikat lintas nomor
  if (floodCount > 5) signals.push({ code: 'flood', points: 60, detail: `${floodCount} pesan dalam 3 detik` });
  if (dupCount >= 2) signals.push({ code: 'cross_number_duplicate', points: 50, detail: `Pesan identik ke ${dupCount} nomor CRM` });

  // 8. Aturan kustom
  if (norm) {
    for (const r of await loadRules(ws)) {
      if (r.test(norm)) {
        signals.push({ code: `rule_${r.kind}`, points: r.weight, detail: r.pattern.slice(0, 60) });
        void db.update(spamRules).set({ hits: sql`${spamRules.hits} + 1` }).where(eq(spamRules.id, r.id)).catch(() => undefined);
      }
    }
  }
  return done();
}

export async function recordEvent(ch: ChannelRow, msg: NormalizedInbound, v: Verdict, extra: { conversationId?: string; messageId?: string; actions: { action: string; status: string; error?: string }[] }) {
  const g = msg.group;
  const [row] = await db
    .insert(spamEvents)
    .values({
      workspaceId: ch.workspaceId,
      channelId: ch.id,
      conversationId: extra.conversationId ?? null,
      messageId: extra.messageId ?? null,
      sender: g ? (g.participantPhone ?? g.participant) : msg.identifier,
      senderName: g?.participantName ?? msg.displayName ?? null,
      groupJid: g?.jid ?? null,
      score: v.score,
      signals: v.signals,
      actions: extra.actions,
      excerpt: (msg.text ?? msg.attachments?.map((a) => `📎 ${a.name ?? a.kind}`).join(', ') ?? '').slice(0, 500),
    })
    .returning({ id: spamEvents.id });
  log.info({ ch: ch.id, score: v.score, signals: v.signals.map((s) => s.code), ms: v.ms }, 'gatekeeper menahan pesan');
  return row!.id;
}

/** Pelanggaran sebelumnya oleh pengirim di grup ini dalam 24 jam (untuk kick pada pelanggaran ke-2). */
export async function priorGroupViolations(ch: ChannelRow, groupJid: string, sender: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(spamEvents)
    .where(and(eq(spamEvents.channelId, ch.id), eq(spamEvents.groupJid, groupJid), eq(spamEvents.sender, sender), gte(spamEvents.createdAt, new Date(Date.now() - 86400_000))));
  return r?.n ?? 0;
}

// ── Daftar bersama (DB + cermin Redis) ───────────────────────────────────────
const redisKeyFor = (ws: string, kind: string) => (kind === 'block_sender' ? K.blSender(ws) : kind === 'block_domain' ? K.blDomain(ws) : K.allow(ws));

export async function addToList(ws: string, kind: 'block_sender' | 'block_domain' | 'allow_sender', values: string[], reason: string | null, by: string | null) {
  const clean = [...new Set(values.map((v) => (kind === 'block_domain' ? v.trim().toLowerCase().replace(/^www\./, '') : /^\+?[\d\s().-]+$/.test(v.trim()) ? v.replace(/\D/g, '').replace(/^0/, '62') : v.trim())).filter(Boolean))];
  if (!clean.length) return;
  await db.insert(spamLists).values(clean.map((value) => ({ workspaceId: ws, kind, value, reason, createdBy: by }))).onConflictDoNothing();
  await redis.sadd(redisKeyFor(ws, kind), ...clean);
  // whitelist membatalkan blacklist pengirim yang sama (dan sebaliknya)
  if (kind === 'allow_sender') await removeFromList(ws, 'block_sender', clean);
  if (kind === 'block_sender') await removeFromList(ws, 'allow_sender', clean);
}

export async function removeFromList(ws: string, kind: 'block_sender' | 'block_domain' | 'allow_sender', values: string[]) {
  if (!values.length) return;
  for (const v of values) await db.delete(spamLists).where(and(eq(spamLists.workspaceId, ws), eq(spamLists.kind, kind), eq(spamLists.value, v)));
  await redis.srem(redisKeyFor(ws, kind), ...values);
}

/** Saat start: cermin ulang daftar dari DB ke Redis (bila Redis dikosongkan). */
export async function syncListsToRedis() {
  const rows = await db.select().from(spamLists);
  const by = new Map<string, string[]>();
  for (const r of rows) by.set(redisKeyFor(r.workspaceId, r.kind), [...(by.get(redisKeyFor(r.workspaceId, r.kind)) ?? []), r.value]);
  for (const [k, vals] of by) await redis.sadd(k, ...vals);
}
