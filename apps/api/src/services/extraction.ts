import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { aiExtractions, contactRelationships, contacts, conversations, messages, workspaces } from '@omni/db';
import { WS } from '@omni/shared';
import { loadPolicy, onInboundMessage, onResolved, parseJsonLoose, refreshRollingSummary, run } from '@omni/ai';
import { db, log, redis, settings } from '../context.ts';
import { emitToChannel } from '../realtime.ts';

/**
 * AI Passive Extraction (ADR-0021): fakta keluarga/momen & janji follow-up → kartu konfirmasi.
 * Tidak pernah menulis ke profil tanpa klik staf.
 */
const QUEUE = 'extract:due';
// Waktu hening, jeda & kuota harian: menu Konfigurasi (ai.extractQuietMin / extractThrottleMin / extractDailyQuota)
const QUIET_MS = 2 * 60_000;

export async function scheduleExtraction(conversationId: string, delayMs = QUIET_MS) {
  await redis.zadd(QUEUE, Date.now() + delayMs, conversationId); // tiap pesan baru menggeser waktu tenang
}

/** Pemicu ekstraksi batch (ADR-0035): lihat @omni/ai efficiency/batch.ts. */
const quietMs = async (workspaceId: string) => (await settings.get(workspaceId, 'ai.extractQuietMin')) * 60_000;
export const noteInboundForExtraction = async (conversationId: string, workspaceId: string) => {
  const q = await quietMs(workspaceId);
  return onInboundMessage(workspaceId, conversationId, (cid, d) => scheduleExtraction(cid, d ?? q));
};
export const onConversationResolved = (conversationId: string, workspaceId: string) => onResolved(workspaceId, conversationId, scheduleExtraction);

export async function workspaceTz(workspaceId: string) {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return (w?.settings as { timezone?: string } | undefined)?.timezone ?? 'Asia/Jakarta';
}

export const todayIn = (tz: string, d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const WEEKDAY = (tz: string) => new Intl.DateTimeFormat('id-ID', { timeZone: tz, weekday: 'long' }).format(new Date());

const PROMPT = `Tugas: baca percakapan CS di bawah dan temukan HANYA hal yang disebut pelanggan secara eksplisit:
1. facts — anggota keluarga/relasi & momen penting (ulang tahun, anniversary, wisuda), atau preferensi yang jelas.
2. followups — janji tindak lanjut yang diminta pelanggan ("kabari saya Jumat", "hubungi lagi minggu depan").
Jangan menebak. Jangan sertakan apa pun yang sudah ada di "Data yang sudah tersimpan".
Tanggal relatif ubah ke tanggal absolut YYYY-MM-DD berdasarkan "Hari ini". Bila tanggal tidak jelas, isi null.
Balas JSON saja:
{"facts":[{"type":"relationship|important_date|preference","relation":"pasangan|anak|orang_tua|saudara|lainnya|null","name":"nama atau null","label":"ringkas, mis. Ulang tahun anak","date":"YYYY-MM-DD|null","evidence":"kutipan singkat"}],
 "followups":[{"title":"ringkas","due_date":"YYYY-MM-DD|null","evidence":"kutipan singkat"}]}`;

interface Fact { type?: string; relation?: string | null; name?: string | null; label?: string; date?: string | null; evidence?: string }
interface Followup { title?: string; due_date?: string | null; evidence?: string }

const RELATIONS = new Set(['pasangan', 'anak', 'orang_tua', 'saudara', 'lainnya']);
const validDate = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null);

export async function runExtraction(conversationId: string) {
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv || conv.quarantined || (conv.meta as { isGroup?: boolean }).isGroup || conv.deletedAt) return { skipped: 'not_applicable' };
  const policy = await loadPolicy(conv.workspaceId);
  if (policy.features?.extraction === false) return { skipped: 'disabled' };
  const forced = (await redis.del(`extract:force:${conv.id}`)) === 1;
  if (!forced && !(await redis.set(`extract:last:${conv.id}`, '1', 'EX', (await settings.get(conv.workspaceId, 'ai.extractThrottleMin')) * 60, 'NX'))) return { skipped: 'throttled' };
  const tz = await workspaceTz(conv.workspaceId);
  const qk = `extract:quota:${conv.workspaceId}:${todayIn(tz)}`;
  const used = await redis.incr(qk);
  if (used === 1) await redis.expire(qk, 2 * 86400);
  if (used > (await settings.get(conv.workspaceId, 'ai.extractDailyQuota'))) return { skipped: 'quota' };

  const msgs = (await db.select({ direction: messages.direction, body: messages.body, at: messages.createdAt }).from(messages).where(and(eq(messages.conversationId, conv.id), eq(messages.isPrivateNote, false))).orderBy(desc(messages.createdAt)).limit(20)).reverse();
  if (!msgs.some((m) => m.direction === 'in' && m.body)) return { skipped: 'empty' };
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, conv.contactId));
  const rels = await db.select().from(contactRelationships).where(eq(contactRelationships.contactId, conv.contactId));
  const known = [
    ...rels.map((r) => `- ${r.relation}: ${r.name}${r.birthDay ? ` (lahir ${r.birthDay}/${r.birthMonth})` : ''}${r.momentLabel ? `, ${r.momentLabel}` : ''}`),
    ...Object.entries(contact?.customAttrs ?? {}).map(([k, v]) => `- ${k}: ${String(v)}`),
  ].join('\n') || '- (belum ada)';
  const transcript = msgs.map((m) => `${m.direction === 'in' ? 'Pelanggan' : 'CS'}: ${(m.body ?? '[lampiran]').slice(0, 500)}`).join('\n');

  let parsed: { facts?: Fact[]; followups?: Followup[] };
  try {
    const out = await run({
      workspaceId: conv.workspaceId,
      purpose: 'extract',
      actor: { type: 'system' },
      conversationId: conv.id,
      request: {
        system: 'Anda adalah ekstraktor data CRM yang teliti dan konservatif. Keluaran hanya JSON.',
        context: `Hari ini: ${WEEKDAY(tz)}, ${todayIn(tz)} (zona ${tz})\nNama pelanggan: ${contact?.name ?? '-'}\nData yang sudah tersimpan:\n${known}`,
        messages: [{ role: 'user', content: `${PROMPT}\n\nPercakapan:\n${transcript}` }],
        json: true,
        maxTokens: 600,
      },
    });
    parsed = parseJsonLoose<typeof parsed>(out.result.text) ?? {};
  } catch (err) {
    await redis.del(`extract:last:${conv.id}`);
    return { skipped: `ai: ${(err as Error).message.slice(0, 120)}` };
  }

  const existing = await db.select({ label: aiExtractions.label }).from(aiExtractions).where(and(eq(aiExtractions.contactId, conv.contactId), gte(aiExtractions.createdAt, new Date(Date.now() - 30 * 86400_000))));
  const seen = new Set(existing.map((e) => e.label.toLowerCase()));
  const cards: (typeof aiExtractions.$inferInsert)[] = [];
  const today = todayIn(tz);
  for (const f of (parsed.facts ?? []).slice(0, 5)) {
    const label = String(f.label ?? '').slice(0, 120);
    if (!label || seen.has(label.toLowerCase())) continue;
    const relation = f.relation && RELATIONS.has(f.relation) ? f.relation : null;
    const name = f.name ? String(f.name).slice(0, 80) : null;
    if (relation && name && rels.some((r) => r.relation === relation && r.name.toLowerCase() === name.toLowerCase()) && !f.date) continue;
    const date = validDate(f.date);
    const kind = relation ? 'relationship' : f.type === 'important_date' && date ? 'important_date' : 'preference';
    cards.push({ workspaceId: conv.workspaceId, conversationId: conv.id, contactId: conv.contactId, kind, label, evidence: f.evidence?.slice(0, 300) ?? null, payload: { relation, name, date, label } });
    seen.add(label.toLowerCase());
  }
  for (const fu of (parsed.followups ?? []).slice(0, 3)) {
    const title = String(fu.title ?? '').slice(0, 120);
    const due = validDate(fu.due_date);
    if (!title || seen.has(title.toLowerCase()) || (due && due < today)) continue;
    cards.push({ workspaceId: conv.workspaceId, conversationId: conv.id, contactId: conv.contactId, kind: 'followup', label: title, evidence: fu.evidence?.slice(0, 300) ?? null, payload: { title, dueDate: due } });
    seen.add(title.toLowerCase());
  }
  if (cards.length) {
    await db.insert(aiExtractions).values(cards);
    emitToChannel(conv.workspaceId, conv.channelId, 'extraction:new', { contactId: conv.contactId, conversationId: conv.id, count: cards.length });
  }
  return { cards: cards.length };
}

export function startExtractionWorker() {
  setInterval(async () => {
    try {
      const due = await redis.zrangebyscore(QUEUE, 0, Date.now(), 'LIMIT', 0, 20);
      for (const id of due) {
        if ((await redis.zrem(QUEUE, id)) !== 1) continue; // instance lain sudah mengambil
        const r = await runExtraction(id).catch((err) => ({ skipped: (err as Error).message }));
        log.debug({ conv: id, r }, 'ekstraksi pasif');
        // Batch yang sama menyegarkan ringkasan bergulir (model ringan) — bukan di jalur Co-Pilot
        const [c] = await db.select({ workspaceId: conversations.workspaceId }).from(conversations).where(eq(conversations.id, id));
        if (c) await refreshRollingSummary(id, c.workspaceId).catch((err) => log.debug({ err: (err as Error).message }, 'ringkasan bergulir gagal'));
      }
    } catch (err) {
      log.error({ err }, 'worker ekstraksi gagal');
    }
  }, 30_000);
}

/** Ambil kartu tertunda untuk panel kontak. */
export function pendingExtractions(contactId: string) {
  return db.select().from(aiExtractions).where(and(eq(aiExtractions.contactId, contactId), eq(aiExtractions.status, 'pending'))).orderBy(asc(aiExtractions.createdAt));
}

