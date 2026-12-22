import { aiRuntime } from './runtime-settings.ts';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  aiAssistantProfiles,
  aiFeedbackEvents,
  aiSimulations,
  aiSuggestionSets,
  aiSuggestions,
  contactTags,
  contacts,
  conversations,
  leadStatuses,
  messages,
  tags,
  users,
  contactFieldDefs,
} from '@omni/db';
import { ai } from './context.ts';
import { documentsByIds, retrieve, searchProducts } from './knowledge.ts';
import { loadPolicy } from './policy.ts';
import { COPILOT_TASK, COPILOT_TASK_COMPACT, DEFAULT_PROFILE, SIMULATE_TASK, contextBlock, copilotFormatRules, parseJsonLoose, systemPrompt, transcript } from './prompts.ts';
import { loadEfficiency } from './efficiency/config.ts';
import { lookupSemanticCache, storeSemanticCache } from './efficiency/cache.ts';
import { FALLBACK_REPLIES, quickRepliesFor } from './efficiency/gate.ts';
import { recordAvoidedCall, recordEfficiency } from './efficiency/events.ts';
import { buildWindow, countConversationMessages } from './efficiency/window.ts';
import { cacheEligibleQuestion, classifyTrivial, containsContactData, fillName, neutralizeName, parseCompactSuggestions, type Suggestion, type TrivialKind } from './efficiency/text.ts';
import { run } from './router.ts';
import { emitFeedback, rankVariants, withUserScope } from './style.ts';
import type { Actor } from './types.ts';

/** Hook gaya per user (Fase 9 — ADR-0013). Mengembalikan petunjuk gaya milik user itu saja. */
let styleHintProvider: (workspaceId: string, userId: string, query?: string) => Promise<string> = async () => '';
export function setStyleHintProvider(fn: typeof styleHintProvider) {
  styleHintProvider = fn;
}

export async function activeProfile(workspaceId: string, mode: 'published' | 'draft' = 'published') {
  const { db } = ai();
  const order = desc(aiAssistantProfiles.version);
  if (mode === 'draft') {
    const [draft] = await db
      .select()
      .from(aiAssistantProfiles)
      .where(and(eq(aiAssistantProfiles.workspaceId, workspaceId), eq(aiAssistantProfiles.status, 'draft')))
      .orderBy(order)
      .limit(1);
    if (draft) return draft;
  }
  const [pub] = await db
    .select()
    .from(aiAssistantProfiles)
    .where(and(eq(aiAssistantProfiles.workspaceId, workspaceId), eq(aiAssistantProfiles.status, 'published')))
    .orderBy(order)
    .limit(1);
  return pub ?? { ...DEFAULT_PROFILE, version: 0 };
}

async function contactInfo(contactId: string) {
  const { db } = ai();
  const [c] = await db
    .select({ name: contacts.name, leadStatus: leadStatuses.name, attrs: contacts.customAttrs })
    .from(contacts)
    .leftJoin(leadStatuses, eq(leadStatuses.id, contacts.leadStatusId))
    .where(eq(contacts.id, contactId));
  const t = await db.select({ name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(eq(contactTags.contactId, contactId));
  const defs = await db.select({ key: contactFieldDefs.key, label: contactFieldDefs.label }).from(contactFieldDefs).where(eq(contactFieldDefs.workspaceId, sql`(select workspace_id from contacts where id = ${contactId})`));
  // Data profil (label: nilai) — fakta tentang pelanggan ini saja, ADR-0009 §4
  const profile = Object.entries(c?.attrs ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${defs.find((d) => d.key === k)?.label ?? k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).slice(0, 25);
  return { name: c?.name, leadStatus: c?.leadStatus, tags: t.map((x) => x.name), profile, values: Object.values(c?.attrs ?? {}).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v != null && v !== '').map(String) };
}

/** Riwayat percakapan dari DB CRM saja (ADR-0009 §4) — tidak pernah dari akun AI eksternal. */
async function history(conversationId: string, includeNotes: boolean, limit = 20) {
  const { db } = ai();
  const rows = await db
    .select({ id: messages.id, direction: messages.direction, senderType: messages.senderType, body: messages.body, isNote: messages.isPrivateNote, attachments: messages.attachments, senderName: users.name })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.senderId))
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  return rows
    .reverse()
    .filter((m) => includeNotes || !m.isNote)
    .map((m) => ({
      id: m.id,
      direction: m.direction,
      isNote: m.isNote,
      body: m.body ?? '',
      attKinds: (m.attachments ?? []).map((a) => a.kind as string),
      who: m.isNote ? `[Catatan internal ${m.senderName ?? 'tim'}]` : m.direction === 'in' ? 'Pelanggan' : m.senderType === 'ai' ? 'Asisten' : `Staf${m.senderName ? ` (${m.senderName})` : ''}`,
      text: (m.body ?? '') + (m.attachments?.length ? ` [${m.attachments.length} lampiran]` : ''),
    }));
}

type HistLine = Awaited<ReturnType<typeof history>>[number];

/** Pesan pelanggan beruntun di ujung percakapan (setelah balasan/catatan terakhir) — satu konteks hasil debounce. */
export function trailingCustomerLines<T extends { direction: string; isNote?: boolean }>(lines: T[]): T[] {
  const out: T[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.isNote) continue;
    if (l.direction !== 'in') break;
    out.unshift(l);
  }
  return out;
}

export interface SuggestionResult {
  setId: string;
  suggestions: { id: string; variant: string; text: string }[];
  servedBy: string;
  fallbackUsed: boolean;
  knowledgeRefs: { type: string; id: string; title: string }[];
  triggerMessageId: string | null;
}

async function loadSet(setId: string): Promise<SuggestionResult> {
  const { db } = ai();
  const [set] = await db.select().from(aiSuggestionSets).where(eq(aiSuggestionSets.id, setId));
  const sugg = await db.select().from(aiSuggestions).where(eq(aiSuggestions.setId, setId)).orderBy(asc(aiSuggestions.rank));
  return {
    setId,
    suggestions: sugg.map((s) => ({ id: s.id, variant: s.variant, text: s.text })),
    servedBy: set!.servedByName ?? '',
    fallbackUsed: set!.fallbackUsed,
    knowledgeRefs: set!.knowledgeRefs,
    triggerMessageId: set!.triggerMessageId,
  };
}

/** Saran terakhir yang masih relevan (untuk pesan masuk terakhir) — dipakai UI saat membuka chat. */
export async function latestSuggestions(conversationId: string): Promise<SuggestionResult | null> {
  const { db } = ai();
  const [lastIn] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.direction, 'in')))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!lastIn) return null;
  const [set] = await db
    .select({ id: aiSuggestionSets.id })
    .from(aiSuggestionSets)
    .where(and(eq(aiSuggestionSets.conversationId, conversationId), eq(aiSuggestionSets.triggerMessageId, lastIn.id)))
    .orderBy(desc(aiSuggestionSets.createdAt))
    .limit(1);
  return set ? loadSet(set.id) : null;
}

const TRIVIAL_PRIORITY: TrivialKind[] = ['thanks', 'greeting', 'ack', 'sticker'];

/** Simpan satu set saran (+ urutan bandit per staf) dan kembalikan hasil siap pakai UI. */
async function persistSet(
  conv: typeof conversations.$inferSelect,
  p: { triggerMessageId: string; actorUserId?: string; requestKey: string; sourceId: string | null; servedBy: string; fallbackUsed: boolean; refs: SuggestionResult['knowledgeRefs']; list: Suggestion[]; regenerate?: boolean },
) {
  const { db } = ai();
  const [set] = await db
    .insert(aiSuggestionSets)
    .values({ workspaceId: conv.workspaceId, conversationId: conv.id, triggerMessageId: p.triggerMessageId, userId: p.actorUserId ?? null, requestKey: p.requestKey, servedBySourceId: p.sourceId, servedByName: p.servedBy, fallbackUsed: p.fallbackUsed, knowledgeRefs: p.refs })
    .returning({ id: aiSuggestionSets.id });
  const items = p.list.map((s, i) => ({ variant: s.variant ?? ['informative', 'friendly', 'closing'][i]!, text: s.text.trim() }));
  // Fase 9: urutan kartu dipersonalisasi per staf (bandit), isi kartu tidak berubah
  const order = await rankVariants(conv.workspaceId, p.actorUserId, items.map((x) => x.variant));
  const ranked = [...items].sort((a, b) => order.indexOf(a.variant) - order.indexOf(b.variant));
  await db.insert(aiSuggestions).values(ranked.map((s, i) => ({ setId: set!.id, variant: s.variant, text: s.text, rank: i })));
  if (p.regenerate && p.actorUserId) {
    await withUserScope(p.actorUserId, (tx) => tx.insert(aiFeedbackEvents).values({ workspaceId: conv.workspaceId, userId: p.actorUserId!, action: 'regenerated' }));
    emitFeedback({ workspaceId: conv.workspaceId, userId: p.actorUserId, action: 'regenerated', conversationId: conv.id });
  }
  return loadSet(set!.id);
}

/**
 * Co-Pilot: 3 kartu saran untuk pesan masuk terakhir (phase-5-ai.md §9) + Token Efficiency Engine (ADR-0035):
 * Zero-Token Gate → Semantic Cache → (Micro-RAG, gaya ringkas, sliding window, keluaran JSON ringkas) → LLM.
 */
export async function generateSuggestions(opts: { conversationId: string; requestedBy?: string; regenerate?: boolean }): Promise<SuggestionResult> {
  const { db } = ai();
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, opts.conversationId));
  if (!conv) throw new Error('Percakapan tidak ditemukan');
  const [policy, cfg] = await Promise.all([loadPolicy(conv.workspaceId), loadEfficiency(conv.workspaceId)]);
  const f = cfg.features;
  const lines = await history(conv.id, policy.includeInternalNotes);
  const lastIn = [...lines].reverse().find((l) => l.direction === 'in');
  if (!lastIn) throw new Error('Belum ada pesan dari pelanggan');

  // Debouncer: pesan pelanggan beruntun dipandang sebagai satu konteks
  const trailing: HistLine[] = f.debouncer ? trailingCustomerLines(lines) : [lastIn];
  const customerText = (trailing.map((l) => l.body).filter(Boolean).join(' ').trim() || lastIn.text).slice(0, cfg.customerTextMaxChars);

  const actorUserId = conv.assigneeId ?? opts.requestedBy;
  const actor: Actor = actorUserId ? { type: 'user', userId: actorUserId } : { type: 'system' };
  const contact = await contactInfo(conv.contactId);
  const regenerate = !!opts.regenerate;
  const replay = async (key: string) => {
    const [existing] = await db.select({ id: aiSuggestionSets.id }).from(aiSuggestionSets).where(eq(aiSuggestionSets.requestKey, key)).limit(1);
    return existing ? loadSet(existing.id) : null;
  };

  // ── Zero-Token Gate: basa-basi/acknowledgment/stiker → saran statis dari database, tanpa LLM ──
  if (f.zeroTokenGate && !regenerate) {
    const kinds = trailing.map((l) => classifyTrivial(l.body, l.attKinds, cfg.gateMaxWords));
    if (kinds.length && kinds.every(Boolean)) {
      const kind = TRIVIAL_PRIORITY.find((k) => kinds.includes(k))!;
      const key = `gate:${lastIn.id}`;
      const again = await replay(key);
      if (again) return again;
      const list = await quickRepliesFor(conv.workspaceId, kind, contact.name);
      await recordAvoidedCall(conv.workspaceId, 'gate_skip', { conversationId: conv.id, meta: { kind } });
      return persistSet(conv, { triggerMessageId: lastIn.id, actorUserId, requestKey: key, sourceId: null, servedBy: 'Balasan cepat (tanpa AI)', fallbackUsed: false, refs: [], list });
    }
  }

  // ── Semantic Cache FAQ (per workspace) ──
  const cacheOn = f.semanticCache && !regenerate && cacheEligibleQuestion(customerText, { minWords: cfg.cacheMinWords, maxChars: cfg.cacheMaxChars });
  let lookup: Awaited<ReturnType<typeof lookupSemanticCache>> | null = null;
  if (cacheOn) {
    try {
      lookup = await lookupSemanticCache(conv.workspaceId, customerText, cfg.cacheSimilarity);
    } catch (err) {
      ai().log.warn({ err: (err as Error).message }, 'semantic cache tidak tersedia — lanjut ke LLM');
    }
    if (lookup?.hit) {
      const key = `cache:${lastIn.id}`;
      const again = await replay(key);
      if (again) return again;
      await recordAvoidedCall(conv.workspaceId, 'cache_hit', { conversationId: conv.id, meta: { similarity: Number(lookup.hit.similarity.toFixed(3)), mode: lookup.hit.mode } });
      const list = lookup.hit.suggestions.map((s) => ({ variant: s.variant, text: fillName(s.text, contact.name) }));
      return persistSet(conv, { triggerMessageId: lastIn.id, actorUserId, requestKey: key, sourceId: null, servedBy: 'Cache FAQ (tanpa AI)', fallbackUsed: false, refs: lookup.hit.knowledgeRefs, list });
    }
    if (lookup) await recordEfficiency({ workspaceId: conv.workspaceId, kind: 'cache_miss', conversationId: conv.id });
  }

  // ── Retrieval: Micro-RAG (TOP-N) + produk ringkas ──
  const topK = f.microRag ? cfg.kbTopK : 5;
  const [profile, kb, prods] = await Promise.all([
    activeProfile(conv.workspaceId),
    retrieve(conv.workspaceId, customerText, ['published'], topK),
    searchProducts(conv.workspaceId, customerText, topK),
  ]);
  const style = actorUserId ? await styleHintProvider(conv.workspaceId, actorUserId, customerText) : '';

  // ── Sliding window: N pesan terakhir verbatim + ringkasan bergulir ──
  const total = f.slidingWindow ? await countConversationMessages(conv.id, policy.includeInternalNotes) : lines.length;
  const win = f.slidingWindow ? await buildWindow(conv.id, lines, cfg.windowMessages, total) : { recent: lines, older: [] as HistLine[], summary: '', summarySource: 'none' as const, olderTotal: 0 };

  const context =
    contextBlock(kb, prods, contact, { compact: f.microRag, query: customerText }) +
    (win.summary ? `\n\n## RINGKASAN PERCAKAPAN SEBELUMNYA\n${win.summary}` : '') +
    (style ? `\n\n## GAYA STAF INI (hanya untuk penulisan, bukan fakta)\n${style}` : '');
  const system = systemPrompt(profile) + (f.compactOutput ? `\n\n${copilotFormatRules(cfg.maxWordsPerOption)}` : '');

  // Ukur penghematan konteks (estimasi: 4 karakter ≈ 1 token) — hanya angka, bukan isi
  if (f.slidingWindow || f.microRag) {
    const histChars = win.older.reduce((n, l) => n + l.text.length, 0) - win.summary.length;
    const prodChars = f.microRag ? prods.reduce((n, p) => n + Math.min(300, (p.description ?? '').length), 0) : 0;
    const kbChars = f.microRag && kb.length === topK && topK < 5 ? Math.round((kb.reduce((n, k) => n + k.content.length, 0) / kb.length) * (5 - topK)) : 0;
    const tokens = Math.ceil((Math.max(0, histChars) + prodChars + kbChars) / 4);
    if (tokens > 0) await recordEfficiency({ workspaceId: conv.workspaceId, kind: 'context_trim', conversationId: conv.id, tokensAvoided: tokens, meta: { historyTokens: Math.ceil(Math.max(0, histChars) / 4), productTokens: Math.ceil(prodChars / 4), kbTokens: Math.ceil(kbChars / 4), summary: win.summarySource } });
  }

  const out = await run({
    workspaceId: conv.workspaceId,
    purpose: 'copilot',
    actor,
    conversationId: conv.id,
    triggerMessageId: lastIn.id,
    idempotencySalt: regenerate ? randomUUID() : undefined,
    request: {
      system,
      context,
      messages: [{ role: 'user', content: `Riwayat percakapan (terbaru di bawah):\n${transcript(win.recent)}\n\n${f.compactOutput ? COPILOT_TASK_COMPACT : COPILOT_TASK}` }],
      json: true,
      maxTokens: f.compactOutput ? cfg.outputMaxTokens : 4096,
      temperature: (await aiRuntime(conv.workspaceId)).temperature,
    },
  });

  if (out.deduplicated) {
    const again = await replay(out.requestKey);
    if (again) return again;
  }

  let list: Suggestion[];
  let formatStatus: 'ok' | 'repaired' | 'fallback' | 'empty' = 'ok';
  if (f.compactOutput) {
    const r = parseCompactSuggestions(out.result.text, cfg.maxWordsPerOption);
    list = r.list;
    formatStatus = r.status;
    if (r.status === 'repaired') await recordEfficiency({ workspaceId: conv.workspaceId, kind: 'format_repaired', conversationId: conv.id });
    if (r.status === 'fallback' || r.status === 'empty') await recordEfficiency({ workspaceId: conv.workspaceId, kind: 'format_fallback', conversationId: conv.id, meta: { status: r.status } });
    if (!list.length) list = FALLBACK_REPLIES.map((x) => ({ variant: x.variant, text: fillName(x.text, contact.name) }));
  } else {
    const parsed = parseJsonLoose<{ suggestions?: { variant?: string; text?: string }[] }>(out.result.text);
    list = (parsed?.suggestions ?? []).filter((s) => s.text?.trim()).slice(0, 3).map((s, i) => ({ variant: s.variant ?? ['informative', 'friendly', 'closing'][i]!, text: s.text!.trim() }));
    if (!list.length) list = [{ variant: 'informative', text: out.result.text.trim().slice(0, 2000) }];
  }

  const docs = await documentsByIds([...new Set(kb.map((k) => k.documentId))]);
  const knowledgeRefs = [...docs.map((d) => ({ type: 'kb', id: d.id, title: d.title })), ...prods.map((p) => ({ type: 'product', id: p.id, title: p.name }))];

  // Simpan ke semantic cache hanya bila jawaban bersumber dari KB/katalog, formatnya valid, dan tidak memuat data kontak
  if (lookup && (formatStatus === 'ok' || formatStatus === 'repaired') && (kb.length > 0 || prods.length > 0) && !list.some((s) => containsContactData(s.text, { name: contact.name, values: contact.values }))) {
    await storeSemanticCache(conv.workspaceId, customerText, list.map((s) => ({ variant: s.variant, text: neutralizeName(s.text, contact.name) })), knowledgeRefs, lookup, cfg.cacheMaxEntries).catch((err) => ai().log.warn({ err: (err as Error).message }, 'gagal menyimpan semantic cache'));
  }

  return persistSet(conv, { triggerMessageId: lastIn.id, actorUserId, requestKey: out.requestKey, sourceId: out.source.id, servedBy: out.source.name, fallbackUsed: out.fallbackUsed, refs: knowledgeRefs, list, regenerate });
}

// ── Feedback & metrik editan (bahan Fase 9) ──────────────────────────────────
export function levenshtein(a: string, b: string): number {
  const s = a.slice(0, 2000);
  const t = b.slice(0, 2000);
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (s[i - 1] === t[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[t.length]!;
}

export function editDelta(original: string, final: string) {
  const words = (x: string) => x.toLowerCase().match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
  const o = words(original);
  const f = words(final);
  const count = (arr: string[]) => arr.reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>());
  const oc = count(o);
  const fc = count(f);
  const added = [...fc].filter(([w, n]) => n > (oc.get(w) ?? 0)).map(([w]) => w).slice(0, 50);
  const removed = [...oc].filter(([w, n]) => n > (fc.get(w) ?? 0)).map(([w]) => w).slice(0, 50);
  return { added, removed, emojiAdded: added.filter((w) => /\p{Extended_Pictographic}/u.test(w)), originalLength: original.length, finalLength: final.length };
}

export async function recordFeedback(input: { workspaceId: string; userId: string; suggestionId: string; action: 'picked' | 'edited' | 'ignored' | 'typed_own'; finalText?: string }) {
  const { db } = ai();
  const [s] = await db
    .select({ text: aiSuggestions.text, variant: aiSuggestions.variant, workspaceId: aiSuggestionSets.workspaceId, conversationId: aiSuggestionSets.conversationId })
    .from(aiSuggestions)
    .innerJoin(aiSuggestionSets, eq(aiSuggestionSets.id, aiSuggestions.setId))
    .where(eq(aiSuggestions.id, input.suggestionId));
  if (!s || s.workspaceId !== input.workspaceId) throw new Error('Saran tidak ditemukan');
  const final = input.finalText ?? s.text;
  const action = input.action === 'picked' && final.trim() !== s.text.trim() ? 'edited' : input.action;
  await withUserScope(input.userId, (tx) => tx.insert(aiFeedbackEvents).values({
    workspaceId: input.workspaceId,
    userId: input.userId,
    suggestionId: input.suggestionId,
    variant: s.variant,
    action,
    originalText: s.text,
    finalText: final,
    editDelta: action === 'edited' ? editDelta(s.text, final) : null,
    editDistance: levenshtein(s.text, final),
    lengthRatio: s.text.length ? Math.round((final.length / s.text.length) * 100) : null,
  }));
  emitFeedback({ workspaceId: input.workspaceId, userId: input.userId, action, variant: s.variant, suggestionId: input.suggestionId, conversationId: s.conversationId, originalText: s.text, finalText: final });
  return { action };
}

// ── Simulasi percakapan AI — tidak pernah mengirim ke channel ────────────────
export async function simulate(input: { workspaceId: string; userId: string; simulationId?: string; text: string; profileMode: 'published' | 'draft'; kbScope: 'published' | 'published_and_draft' }) {
  const { db } = ai();
  let sim = input.simulationId
    ? (await db.select().from(aiSimulations).where(and(eq(aiSimulations.id, input.simulationId), eq(aiSimulations.userId, input.userId))))[0]
    : undefined;
  if (!sim) {
    [sim] = await db.insert(aiSimulations).values({ workspaceId: input.workspaceId, userId: input.userId, profileMode: input.profileMode, kbScope: input.kbScope }).returning();
  }
  const variants: ('published' | 'draft')[] = input.kbScope === 'published_and_draft' ? ['published', 'draft'] : ['published'];
  const cfg = await loadEfficiency(input.workspaceId);
  const topK = cfg.features.microRag ? cfg.kbTopK : 5;
  const [profile, kb, prods] = await Promise.all([activeProfile(input.workspaceId, input.profileMode), retrieve(input.workspaceId, input.text, variants, topK), searchProducts(input.workspaceId, input.text, topK)]);
  const prior = (sim!.messages as { role: string; text: string }[]).slice(-16);
  const lines = [...prior.map((m) => ({ who: m.role === 'customer' ? 'Pelanggan' : 'Asisten', text: m.text })), { who: 'Pelanggan', text: input.text }];
  const out = await run({
    workspaceId: input.workspaceId,
    purpose: 'simulate',
    actor: { type: 'user', userId: input.userId },
    idempotencySalt: randomUUID(),
    request: {
      system: systemPrompt(profile),
      context: contextBlock(kb, prods, undefined, { compact: cfg.features.microRag, query: input.text }),
      messages: [{ role: 'user', content: `Riwayat percakapan (terbaru di bawah):\n${transcript(lines)}\n\n${SIMULATE_TASK}` }],
      json: true,
      maxTokens: 2048,
    },
  });
  const parsed = parseJsonLoose<{ reply?: string; handover?: boolean; reason?: string | null }>(out.result.text);
  const reply = parsed?.reply?.trim() || out.result.text.trim();
  const docs = await documentsByIds([...new Set(kb.map((k) => k.documentId))]);
  const sources = [...docs.map((d) => ({ type: 'kb', id: d.id, title: d.title })), ...prods.map((p) => ({ type: 'product', id: p.id, title: p.name }))];
  const assistantMsg = { role: 'assistant', text: reply, handover: !!parsed?.handover, reason: parsed?.reason ?? null, sources, servedBy: out.source.name, fallbackUsed: out.fallbackUsed, profileVersion: 'version' in profile ? profile.version : 0 };
  await db
    .update(aiSimulations)
    .set({ messages: sql`${aiSimulations.messages} || ${JSON.stringify([{ role: 'customer', text: input.text }, assistantMsg])}::jsonb` })
    .where(eq(aiSimulations.id, sim!.id));
  return { simulationId: sim!.id, ...assistantMsg };
}
