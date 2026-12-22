import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { assignmentLog, channelMembers, contactTags, conversations, messages, orchestrationSettings, tags, teamMembers, teams, users, type OrchestrationSettings } from '@omni/db';
import { WS } from '@omni/shared';
import { loadPolicy, parseJsonLoose, run } from '@omni/ai';
import { db, log, redis } from '../context.ts';
import { emitToChannel, isUserOnline, rooms } from '../realtime.ts';
import { conversationView } from '../views.ts';
import { autoAssign, routable } from './assignment.ts';
import { notify, notifyLater, resolveConversationNotifications } from './notifications.ts';

/** Orkestrasi multi-agen & kolaborasi (ADR-0024). */

export const DEFAULT_ORCHESTRATION: OrchestrationSettings = {
  stickyDays: 30,
  intentRouting: true,
  reassignAfterMinutes: 0,
  sla: { normal: [15, 30], high: [5, 15], urgent: [2, 10] },
  vipTags: ['VIP'],
  handoverSummary: true,
  approvalGate: { juniorAll: false, maxDiscountPct: null, patterns: [] },
};

const cache = new Map<string, { at: number; v: OrchestrationSettings }>();
export async function orchestration(workspaceId: string): Promise<OrchestrationSettings> {
  const hit = cache.get(workspaceId);
  if (hit && Date.now() - hit.at < 30_000) return hit.v;
  const [row] = await db.select().from(orchestrationSettings).where(eq(orchestrationSettings.workspaceId, workspaceId));
  const v = { ...DEFAULT_ORCHESTRATION, ...(row?.data ?? {}), sla: { ...DEFAULT_ORCHESTRATION.sla, ...(row?.data?.sla ?? {}) }, approvalGate: { ...DEFAULT_ORCHESTRATION.approvalGate, ...(row?.data?.approvalGate ?? {}) } };
  cache.set(workspaceId, { at: Date.now(), v });
  return v;
}
export const invalidateOrchestration = (ws: string) => cache.delete(ws);

// ── Kapasitas & kandidat ─────────────────────────────────────────────────────
async function availableAgents(channelId: string, onlyUserIds?: string[], exclude?: string) {
  const members = await db
    .select({ id: users.id, max: users.maxConcurrentChats })
    .from(channelMembers)
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .where(and(eq(channelMembers.channelId, channelId), eq(users.active, true), eq(users.availability, 'online'), onlyUserIds ? inArray(users.id, onlyUserIds.length ? onlyUserIds : ['00000000-0000-0000-0000-000000000000']) : undefined))
    .orderBy(asc(users.id));
  const online = [];
  for (const m of await routable(members, channelId)) if (m.id !== exclude && (await isUserOnline(m.id))) online.push(m);
  if (!online.length) return [];
  const loads = await db
    .select({ a: conversations.assigneeId, n: count() })
    .from(conversations)
    .where(and(inArray(conversations.assigneeId, online.map((m) => m.id)), eq(conversations.status, 'open'), isNull(conversations.deletedAt)))
    .groupBy(conversations.assigneeId);
  const load = new Map(loads.map((l) => [l.a, Number(l.n)]));
  return online.filter((m) => (load.get(m.id) ?? 0) < m.max);
}

async function assignTo(conversationId: string, userId: string, reason: string, fromUserId: string | null = null) {
  const updated = await db
    .update(conversations)
    .set({ assigneeId: userId, handledBy: 'human' })
    .where(and(eq(conversations.id, conversationId), fromUserId ? eq(conversations.assigneeId, fromUserId) : isNull(conversations.assigneeId)))
    .returning({ id: conversations.id });
  if (!updated.length) return null;
  await db.insert(assignmentLog).values({ conversationId, fromUserId, toUserId: userId, reason });
  return userId;
}

// ── Klasifikasi niat & sentimen (purpose classify, opsional) ─────────────────
export const INTENTS = ['produk', 'grosir_b2b', 'komplain_teknis', 'konfirmasi_bayar', 'lainnya'] as const;
async function classify(workspaceId: string, conversationId: string, text: string) {
  const policy = await loadPolicy(workspaceId);
  if (policy.features?.intentRouting === false) return null;
  try {
    const out = await run({
      workspaceId,
      purpose: 'classify',
      actor: { type: 'system' },
      conversationId,
      request: {
        system: 'Anda pengklasifikasi pesan CS. Keluaran hanya JSON.',
        messages: [{ role: 'user', content: `Klasifikasikan pesan pelanggan berikut.\nintent salah satu: ${INTENTS.join(', ')}.\nsentiment: positif | netral | negatif.\nBalas JSON {"intent":"...","sentiment":"...","confidence":0-1}\n\nPesan: ${text.slice(0, 1000)}` }],
        json: true,
        maxTokens: 80,
      },
    });
    const r = parseJsonLoose<{ intent?: string; sentiment?: string; confidence?: number }>(out.result.text);
    const intent = INTENTS.includes(r?.intent as (typeof INTENTS)[number]) ? r!.intent! : 'lainnya';
    const sentiment = ['positif', 'netral', 'negatif'].includes(r?.sentiment ?? '') ? r!.sentiment! : 'netral';
    return { intent, sentiment };
  } catch {
    return null;
  }
}

/**
 * Routing percakapan tanpa assignee (ADR-0024 §1): sticky → niat/keahlian → round-robin.
 * Dipanggil ingest saat pesan pelanggan masuk.
 */
export async function routeConversation(conv: { id: string; workspaceId: string; channelId: string; contactId: string; intent: string | null }, firstText: string | null) {
  const cfg = await orchestration(conv.workspaceId);
  // 1. Sticky: staf terakhir yang menangani kontak ini ≤ N hari
  if (cfg.stickyDays > 0) {
    const [last] = await db
      .select({ to: assignmentLog.toUserId })
      .from(assignmentLog)
      .innerJoin(conversations, eq(conversations.id, assignmentLog.conversationId))
      .where(and(eq(conversations.contactId, conv.contactId), isNotNull(assignmentLog.toUserId), sql`${assignmentLog.createdAt} > now() - make_interval(days => ${cfg.stickyDays})`))
      .orderBy(desc(assignmentLog.createdAt))
      .limit(1);
    if (last?.to && (await availableAgents(conv.channelId, [last.to])).length && (await assignTo(conv.id, last.to, 'sticky'))) return { by: 'sticky', userId: last.to };
  }
  // 2. Niat → tim berkeahlian
  if (cfg.intentRouting && firstText) {
    let intent = conv.intent;
    if (!intent) {
      const c = await classify(conv.workspaceId, conv.id, firstText);
      if (c) {
        intent = c.intent;
        await db.update(conversations).set({ intent: c.intent, sentiment: c.sentiment }).where(eq(conversations.id, conv.id));
      }
    }
    if (intent) {
      const ts = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, conv.workspaceId), sql`${intent} = any(${teams.intents})`));
      if (ts.length) {
        const memberIds = (await db.select({ u: teamMembers.userId }).from(teamMembers).where(inArray(teamMembers.teamId, ts.map((t) => t.id)))).map((r) => r.u);
        const cands = await availableAgents(conv.channelId, memberIds);
        if (cands.length) {
          const turn = await redis.incr(`rr:intent:${intent}:${conv.channelId}`);
          const pick = cands[turn % cands.length]!;
          if (await assignTo(conv.id, pick.id, 'skill')) return { by: 'skill', userId: pick.id, intent };
        }
      }
    }
  }
  // 3. Round-robin umum
  const u = await autoAssign(conv.id, conv.channelId);
  return u ? { by: 'round_robin', userId: u } : null;
}

// ── SLA & prioritas ──────────────────────────────────────────────────────────
/** Pesan pelanggan masuk: tetapkan prioritas & tenggat; batalkan snooze. */
export async function onCustomerMessage(conv: { id: string; workspaceId: string; contactId: string; sentiment: string | null }, prevDirection: string | null) {
  const cfg = await orchestration(conv.workspaceId);
  const vip = cfg.vipTags.length
    ? (await db.select({ n: count() }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(and(eq(contactTags.contactId, conv.contactId), inArray(tags.name, cfg.vipTags))))[0]!.n > 0
    : false;
  const [fresh] = await db.select({ sentiment: conversations.sentiment, slaDueAt: conversations.slaDueAt }).from(conversations).where(eq(conversations.id, conv.id));
  const priority = fresh?.sentiment === 'negatif' ? 'urgent' : vip ? 'high' : 'normal';
  const [replied] = await db.select({ n: count() }).from(messages).where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'out'), eq(messages.senderType, 'user')));
  const [first, next] = cfg.sla[priority as keyof OrchestrationSettings['sla']];
  const minutes = Number(replied?.n ?? 0) > 0 ? next : first;
  // Tenggat hanya dimulai pada awal "giliran" pelanggan (pesan beruntun tidak memperpanjang)
  const startTurn = prevDirection !== 'in' || !fresh?.slaDueAt;
  await db
    .update(conversations)
    .set({ priority, snoozedUntil: null, snoozeUntilReply: false, ...(startTurn ? { slaDueAt: new Date(Date.now() + minutes * 60_000) } : {}) })
    .where(eq(conversations.id, conv.id));
}

/** Staf membalas → tenggat SLA selesai. */
export async function onAgentReply(conversationId: string) {
  await resolveConversationNotifications(conversationId);
  await db.update(conversations).set({ slaDueAt: null }).where(and(eq(conversations.id, conversationId), isNotNull(conversations.slaDueAt)));
}

// ── Ringkasan handover (warm handover) ───────────────────────────────────────
export async function handoverSummary(conversationId: string, toUserId: string | null, reason: string) {
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return;
  const cfg = await orchestration(conv.workspaceId);
  if (!cfg.handoverSummary) return;
  const msgs = (await db.select({ d: messages.direction, b: messages.body, note: messages.isPrivateNote }).from(messages).where(and(eq(messages.conversationId, conversationId), isNull(messages.trashedAt))).orderBy(desc(messages.createdAt)).limit(25)).reverse();
  if (!msgs.some((m) => m.d === 'in')) return;
  let card: { need: string; status: string; sentiment: string; by: 'ai' | 'rules' } | null = null;
  try {
    const out = await run({
      workspaceId: conv.workspaceId,
      purpose: 'summarize',
      actor: { type: 'system' },
      conversationId,
      idempotencySalt: `handover:${Date.now()}`,
      request: {
        system: 'Anda merangkum percakapan CS untuk staf yang mengambil alih. Ringkas, faktual, bahasa Indonesia. Keluaran JSON.',
        messages: [{ role: 'user', content: `Alasan percakapan ini diserahkan ke staf: ${reason}.\nBuat 3 poin: inti kebutuhan pelanggan (pertanyaan konkretnya, mis. tujuan/berat/produk), status (sertakan alasan penyerahan & apa yang perlu dikerjakan staf), sentimen pelanggan.\nJSON {"need":"...","status":"...","sentiment":"positif|netral|negatif + alasan singkat"}\n\n${msgs.filter((m) => !m.note).map((m) => `${m.d === 'in' ? 'Pelanggan' : 'CS'}: ${(m.b ?? '[lampiran]').slice(0, 300)}`).join('\n')}` }],
        json: true,
        maxTokens: 250,
      },
    });
    const r = parseJsonLoose<{ need?: string; status?: string; sentiment?: string }>(out.result.text);
    if (r?.need) card = { need: r.need.slice(0, 300), status: (r.status ?? '-').slice(0, 300), sentiment: (r.sentiment ?? '-').slice(0, 120), by: 'ai' };
  } catch {
    // tanpa AI → ringkasan deterministik
  }
  if (!card) {
    const lastIn = [...msgs].reverse().find((m) => m.d === 'in' && !m.note);
    const lastOut = [...msgs].reverse().find((m) => m.d === 'out' && !m.note);
    // Ringkasan deterministik: kebutuhan = pesan pelanggan terakhir yang bermakna (bukan sapaan/“ok”), status = alasan eskalasi + balasan terakhir bila berarti
    const meaningful = (b?: string | null) => (b ?? '').trim().length >= 12;
    const need = [...msgs].reverse().find((m) => m.d === 'in' && !m.note && meaningful(m.b)) ?? lastIn;
    const why = reason.replace(/^eskalasi AI:\s*/i, '');
    card = { need: need?.b?.slice(0, 200) ?? '-', status: `Dialihkan ke staf — ${why.slice(0, 160)}.${meaningful(lastOut?.b) ? ` Balasan terakhir: ${lastOut!.b!.slice(0, 120)}` : ' Belum ada jawaban berarti untuk pelanggan.'}`, sentiment: conv.sentiment ?? 'tidak diketahui', by: 'rules' };
  }
  const [toUser] = toUserId ? await db.select({ name: users.name }).from(users).where(eq(users.id, toUserId)) : [];
  const [note] = await db
    .insert(messages)
    .values({ workspaceId: conv.workspaceId, conversationId, channelId: conv.channelId, direction: 'out', senderType: 'system', kind: 'note', isPrivateNote: true, deliveryStatus: 'sent', body: `🤝 Handover${toUser ? ` ke ${toUser.name}` : ''} (${reason})\n• Kebutuhan: ${card.need}\n• Status: ${card.status}\n• Sentimen: ${card.sentiment}`, meta: { handoverSummary: card, reason } })
    .returning({ id: messages.id });
  const { messageView } = await import('../views.ts');
  emitToChannel(conv.workspaceId, conv.channelId, WS.messageNew, await messageView(note!.id));
}

/** Transfer manual / eskalasi: tulis kartu ringkasan secara asinkron. */
export function scheduleHandover(conversationId: string, toUserId: string | null, reason: string) {
  void handoverSummary(conversationId, toUserId, reason).catch((err) => log.warn({ err }, 'ringkasan handover gagal'));
}

// ── @mention di catatan internal ─────────────────────────────────────────────
export async function notifyMentions(workspaceId: string, conversationId: string, messageId: string, authorId: string, authorName: string, text: string) {
  const handles = [...new Set([...text.matchAll(/(?:^|\s)@([\p{L}\p{N}_.-]{2,40})/gu)].map((m) => m[1]!.toLowerCase()))];
  if (!handles.length) return [];
  const [allUsers, allTeams] = await Promise.all([
    db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true))),
    db.select({ id: teams.id, handle: teams.handle, name: teams.name }).from(teams).where(eq(teams.workspaceId, workspaceId)),
  ]);
  const targets = new Set<string>();
  for (const h of handles) {
    for (const u of allUsers) if (u.name.toLowerCase().replace(/\s+/g, '') === h || u.name.split(/\s+/)[0]!.toLowerCase() === h || u.email.split('@')[0]!.toLowerCase() === h) targets.add(u.id);
    const t = allTeams.find((x) => x.handle.toLowerCase() === h);
    if (t) for (const m of await db.select({ u: teamMembers.userId }).from(teamMembers).where(eq(teamMembers.teamId, t.id))) targets.add(m.u);
  }
  targets.delete(authorId);
  const [conv] = await db.select({ contactId: conversations.contactId, channelId: conversations.channelId }).from(conversations).where(eq(conversations.id, conversationId));
  await notify({ workspaceId, type: 'mention', userIds: [...targets], actorId: authorId, title: `${authorName} menyebut Anda`, body: text, link: `/inbox/${conversationId}?m=${messageId}`, conversationId, contactId: conv?.contactId, channelId: conv?.channelId, groupKey: `mention:${messageId}` });
  return [...targets];
}

// ── Penjadwal: snooze berakhir & auto-reassign ───────────────────────────────
async function tick() {
  // Snooze habis → kembali ke antrean
  const woke = await db.update(conversations).set({ snoozedUntil: null }).where(and(isNotNull(conversations.snoozedUntil), lt(conversations.snoozedUntil, new Date()))).returning({ id: conversations.id, ws: conversations.workspaceId, ch: conversations.channelId, assignee: conversations.assigneeId });
  for (const c of woke) {
    emitToChannel(c.ws, c.ch, WS.conversationUpsert, await conversationView(c.id));
    if (c.assignee) notifyLater({ workspaceId: c.ws, type: 'conversation.snooze_ended', userIds: [c.assignee], title: 'Percakapan yang ditunda muncul kembali', link: `/inbox/${c.id}`, conversationId: c.id, channelId: c.ch, groupKey: `snooze:${c.id}` });
  }
  // Auto-reassign: lewat tenggat SLA + N menit tanpa balasan, atau penangani tidak terhubung
  const overdue = await db
    .select({ id: conversations.id, ws: conversations.workspaceId, ch: conversations.channelId, contactId: conversations.contactId, assignee: conversations.assigneeId, due: conversations.slaDueAt })
    .from(conversations)
    .where(and(eq(conversations.status, 'open'), isNotNull(conversations.assigneeId), isNotNull(conversations.slaDueAt), isNull(conversations.snoozedUntil), eq(conversations.quarantined, false), isNull(conversations.deletedAt), lt(conversations.slaDueAt, new Date())))
    .limit(200);
  for (const c of overdue) {
    const cfg = await orchestration(c.ws);
    if (!cfg.reassignAfterMinutes) continue;
    if (c.due!.getTime() + cfg.reassignAfterMinutes * 60_000 > Date.now()) continue;
    if (!(await redis.set(`reassign:${c.id}`, '1', 'EX', 600, 'NX'))) continue;
    const cands = await availableAgents(c.ch, undefined, c.assignee!);
    if (!cands.length) continue;
    const turn = await redis.incr(`rr:${c.ch}`);
    const pick = cands[turn % cands.length]!;
    if (await assignTo(c.id, pick.id, 'timeout', c.assignee)) {
      emitToChannel(c.ws, c.ch, WS.conversationUpsert, await conversationView(c.id));
      scheduleHandover(c.id, pick.id, 'dialihkan otomatis — melewati SLA');
    }
  }
}

export function startOrchestration() {
  setInterval(() => void tick().catch((err) => log.error({ err }, 'tick orkestrasi gagal')), 60_000);
}


