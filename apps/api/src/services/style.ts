import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { agentStyleExamples, agentStyleProfiles, aiFactCorrections, aiFeedbackEvents, messages, users, type StyleTraits } from '@omni/db';
import { indexExampleVectors, loadEfficiency, noteStaffMessageSent as noteSent, setFeedbackListener, setStyleHintProvider, setVariantRanker, summarizeStyle, topStyleExamples, withUserScope, type FeedbackEvent } from '@omni/ai';
import { db, log, redis, settings } from '../context.ts';

/**
 * Fase 9 — Isolated per-user learning (ADR-0013).
 * Gaya dipelajari secara deterministik (tanpa LLM) dari pesan staf sendiri + umpan balik kartu Co-Pilot.
 * Fakta (harga, angka) TIDAK pernah masuk profil gaya: editan yang mengubah fakta → antrian koreksi untuk KB.
 */

// Contoh balasan minimum: menu Konfigurasi (ai.styleMinSamples)
const VARIANTS = ['informative', 'friendly', 'closing'];
const DIRTY = 'style:dirty';

// ── Deteksi fakta ────────────────────────────────────────────────────────────
const MONEY_RE = /(?:rp\.?\s?\d(?:[\d.,]*\d)?(?:\s?(?:rb|ribu|k|jt|juta))?|\d(?:[\d.,]*\d)?\s?(?:rb|ribu|k|jt|juta|%|persen|kg|gr|gram|ml|liter|hari|jam|minggu|bulan|pcs|unit))\b/gi;
const NUM_RE = /\d(?:[\d.,]*\d)?/g;
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, '').replace(/[.,]+$/, '').replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, '');
const tokens = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => norm(m[0]));
function diff(a: string[], b: string[]) {
  const rest = [...b];
  const removed: string[] = [];
  for (const x of a) {
    const i = rest.indexOf(x);
    if (i >= 0) rest.splice(i, 1);
    else removed.push(x);
  }
  return { removed, added: rest };
}

/** Editan mengubah fakta bila menambah harga/besaran, atau mengganti angka dengan angka lain. */
export function factChanges(original: string, final: string) {
  const money = diff(tokens(MONEY_RE, original), tokens(MONEY_RE, final));
  const nums = diff(tokens(NUM_RE, original), tokens(NUM_RE, final));
  const isFact = money.added.length > 0 || (nums.removed.length > 0 && nums.added.length > 0);
  return isFact ? { removed: [...new Set([...money.removed, ...nums.removed])], added: [...new Set([...money.added, ...nums.added])] } : null;
}

/** Contoh gaya tanpa data: angka, email, tautan, nomor disamarkan. */
export function maskExample(t: string) {
  return t
    .replace(/https?:\/\/\S+|www\.\S+/gi, '[tautan]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/\+?\d[\d\s-]{7,}\d/g, '[nomor]')
    .replace(/\d/g, '#')
    .trim();
}

// ── Ekstraksi ciri gaya ──────────────────────────────────────────────────────
const GREET_RE = /^(halo+|hai+|hi+|hallo+|selamat\s+(?:pagi|siang|sore|malam)|assalamu'?alaikum|permisi|siang|pagi|sore|malam)\b[^\n,.!?]{0,20}/i;
const ADDRESS = ['kak', 'kakak', 'ka', 'kk', 'bapak', 'ibu', 'pak', 'bu', 'mas', 'mbak', 'sis', 'gan', 'anda', 'kamu', 'bunda', 'bund'];
const CASUAL = ['gak', 'nggak', 'ga', 'aja', 'yuk', 'dong', 'sih', 'kok', 'ya', 'yaa', 'nih', 'deh', 'banget', 'oke', 'ok', 'siap', 'nggih', 'kakak'];
const FORMAL = ['anda', 'silakan', 'mohon', 'bapak', 'ibu', 'kami', 'informasikan', 'demikian', 'terlampir', 'sehubungan'];
const EMOJI_RE = /\p{Extended_Pictographic}/gu;
const HAS_EMOJI = /\p{Extended_Pictographic}/u;

function top<T>(xs: T[]): [T, number] | null {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  let best: [T, number] | null = null;
  for (const e of m) if (!best || e[1] > best[1]) best = e;
  return best;
}
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0);

export function extractTraits(texts: string[], lengthRatios: number[]): StyleTraits {
  const n = texts.length;
  const words = texts.map((t) => t.toLowerCase().match(/[a-z']+/g) ?? []);
  const greetings = texts.map((t) => GREET_RE.exec(t.trim())?.[0]?.trim().replace(/\s+/g, ' ')).filter(Boolean) as string[];
  const g = top(greetings.map((x) => x.toLowerCase()));
  const addr = top(words.flat().filter((w) => ADDRESS.includes(w)));
  const lastSentences = texts.map((t) => t.trim().split(/(?<=[.!?\n])\s*/).filter(Boolean).pop()?.trim() ?? '').filter((s) => s.length > 2 && s.length <= 40);
  const sign = top(lastSentences.map((s) => s.toLowerCase()));
  const emojis = texts.flatMap((t) => t.match(EMOJI_RE) ?? []);
  const flat = words.flat();
  const casual = flat.filter((w) => CASUAL.includes(w)).length;
  const formal = flat.filter((w) => FORMAL.includes(w)).length;
  const particles = (() => {
    const m = new Map<string, number>();
    for (const w of flat) if (CASUAL.includes(w)) m.set(w, (m.get(w) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  })();
  const ratio = median(lengthRatios.filter((r) => r > 0 && r < 400));
  return {
    greeting: g && g[1] >= Math.max(2, n * 0.2) ? greetings.find((x) => x.toLowerCase() === g[0]) ?? g[0] : null,
    addressTerm: addr && addr[1] >= Math.max(2, n * 0.2) ? addr[0] : null,
    signOff: sign && sign[1] >= Math.max(2, n * 0.2) ? lastSentences.find((s) => s.toLowerCase() === sign[0]) ?? sign[0] : null,
    medianLength: median(texts.map((t) => t.length)),
    lengthVsAiPct: lengthRatios.length >= 3 ? ratio : null,
    emojiRate: n ? Math.round((texts.filter((t) => HAS_EMOJI.test(t)).length / n) * 100) / 100 : 0,
    topEmojis: (() => {
      const m = new Map<string, number>();
      for (const e of emojis) m.set(e, (m.get(e) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e]) => e);
    })(),
    tone: casual > formal * 1.5 ? 'santai' : formal > casual * 1.5 ? 'formal' : 'netral',
    exclaimRate: n ? Math.round((texts.filter((t) => t.includes('!')).length / n) * 100) / 100 : 0,
    particles,
  };
}

export function styleHintText(p: { traits: StyleTraits; manualNotes: string | null; sampleCount: number }, examples: string[], MIN_SAMPLES = 5) {
  const t = p.traits;
  const lines: string[] = [];
  if (p.sampleCount >= MIN_SAMPLES) {
    if (t.greeting) lines.push(`- Sapaan pembuka yang biasa dipakai: "${t.greeting}".`);
    if (t.addressTerm) lines.push(`- Memanggil pelanggan dengan "${t.addressTerm}".`);
    if (t.tone) lines.push(`- Nada: ${t.tone}${t.particles?.length ? ` (sering memakai: ${t.particles.join(', ')})` : ''}.`);
    if (t.medianLength) lines.push(`- Panjang balasan khas ±${t.medianLength} karakter${t.lengthVsAiPct && t.lengthVsAiPct < 85 ? `; biasanya memangkas draf AI menjadi ~${t.lengthVsAiPct}% panjangnya — tulis lebih ringkas` : t.lengthVsAiPct && t.lengthVsAiPct > 120 ? '; biasanya menambah detail pada draf AI' : ''}.`);
    if (t.emojiRate != null) lines.push(t.emojiRate >= 0.3 ? `- Emoji: sering${t.topEmojis?.length ? ` (${t.topEmojis.join(' ')})` : ''}.` : t.emojiRate > 0.05 ? `- Emoji: sesekali${t.topEmojis?.length ? ` (${t.topEmojis.join(' ')})` : ''}.` : '- Emoji: hampir tidak pernah.');
    if (t.signOff) lines.push(`- Penutup yang biasa dipakai: "${t.signOff}".`);
  }
  if (p.manualNotes?.trim()) lines.push(`- Catatan dari staf sendiri: ${p.manualNotes.trim().slice(0, 500)}`);
  if (p.sampleCount >= MIN_SAMPLES && examples.length) lines.push(`Contoh kalimat staf (angka disamarkan, JANGAN salin isinya):\n${examples.slice(0, 3).map((e) => `  • ${e.slice(0, 200)}`).join('\n')}`);
  return lines.join('\n');
}

// ── Hitung ulang profil ──────────────────────────────────────────────────────
export async function recomputeStyle(userId: string, opts: { refreshSummary?: boolean } = {}) {
  let exampleRows: { id: string; text: string }[] = [];
  const [u] = await db.select({ workspaceId: users.workspaceId }).from(users).where(eq(users.id, userId));
  if (!u) return;
  // Pesan staf sendiri (bukan catatan, bukan AI/otomasi)
  const own = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.senderId, userId), eq(messages.senderType, 'user'), eq(messages.isPrivateNote, false), isNotNull(messages.body), sql`length(${messages.body}) between 2 and 1500`, sql`not (${messages.meta} ? 'campaignId')`))
    .orderBy(desc(messages.createdAt))
    .limit(200);

  await withUserScope(userId, async (tx) => {
    const fb = await tx.select().from(aiFeedbackEvents).where(eq(aiFeedbackEvents.userId, userId)).orderBy(desc(aiFeedbackEvents.createdAt)).limit(500);
    const facts = new Set((await db.select({ s: aiFactCorrections.suggestionId }).from(aiFactCorrections).where(eq(aiFactCorrections.userId, userId))).map((r) => r.s));
    const finals = fb.filter((e) => (e.action === 'picked' || e.action === 'edited') && e.finalText && !facts.has(e.suggestionId)).map((e) => e.finalText!);
    const texts = [...own.map((m) => m.body!), ...finals];
    const traits = extractTraits(texts, fb.filter((e) => e.action === 'edited' && e.lengthRatio != null).map((e) => e.lengthRatio!));

    const [existing] = await tx.select().from(agentStyleProfiles).where(eq(agentStyleProfiles.userId, userId));
    const stats: Record<string, { a: number; b: number }> = Object.fromEntries(VARIANTS.map((v) => [v, { a: 1, b: 1 }]));
    for (const e of fb) {
      if (!e.variant || !stats[e.variant]) {
        if (e.action === 'regenerated') for (const v of VARIANTS) stats[v]!.b += 1 / 3;
        continue;
      }
      if (e.action === 'picked' || e.action === 'edited') {
        stats[e.variant]!.a += e.action === 'picked' ? 1 : 0.6;
        for (const v of VARIANTS) if (v !== e.variant) stats[v]!.b += 0.5;
      } else stats[e.variant]!.b += 1;
    }

    // Ringkasan gaya ≤60 token (ADR-0035): dibuat bila belum ada, atau saat diperbarui tiap N pesan terkirim
    const cfg = await loadEfficiency(u.workspaceId);
    const MIN_SAMPLES = await settings.get(u.workspaceId, 'ai.styleMinSamples');
    const wantSummary = cfg.features.styleCompression && texts.length >= MIN_SAMPLES && (opts.refreshSummary || !existing?.aiStyleSummary);
    const summaryPatch = wantSummary ? { aiStyleSummary: summarizeStyle(traits, existing?.manualNotes, cfg.styleSummaryMaxTokens) || null, aiStyleSummaryAt: new Date(), sentSinceSummary: 0 } : {};
    const values = { traits, variantStats: stats, sampleCount: texts.length, computedAt: new Date(), updatedAt: new Date(), ...summaryPatch };
    if (existing) await tx.update(agentStyleProfiles).set(values).where(eq(agentStyleProfiles.userId, userId));
    else await tx.insert(agentStyleProfiles).values({ userId, workspaceId: u.workspaceId, ...values });

    const examples = [...new Set(texts.filter((t) => t.length >= 20 && t.length <= 300).map(maskExample))].slice(0, 8);
    await tx.delete(agentStyleExamples).where(eq(agentStyleExamples.userId, userId));
    const inserted = examples.length ? await tx.insert(agentStyleExamples).values(examples.map((text) => ({ userId, workspaceId: u.workspaceId, text }))).returning({ id: agentStyleExamples.id, text: agentStyleExamples.text }) : [];
    exampleRows = inserted;
  });
  await indexExampleVectors(userId, u.workspaceId, exampleRows).catch((err) => log.info({ err: (err as Error).message }, 'embedding contoh gaya dilewati'));
  hintCache.delete(userId);
  summaryCache.delete(userId);
}

/** Hitung pesan terkirim staf; tiap N pesan ringkasan gaya diperbarui otomatis (ADR-0035). */
export const noteStaffMessageSent = (userId: string, workspaceId: string) => noteSent(userId, workspaceId, (id) => recomputeStyle(id, { refreshSummary: true }));

export async function loadOwnStyle(userId: string) {
  return withUserScope(userId, async (tx) => {
    const [profile] = await tx.select().from(agentStyleProfiles).where(eq(agentStyleProfiles.userId, userId));
    const examples = await tx.select({ text: agentStyleExamples.text }).from(agentStyleExamples).where(eq(agentStyleExamples.userId, userId)).orderBy(desc(agentStyleExamples.createdAt));
    const counts = await tx.select({ action: aiFeedbackEvents.action, n: sql<number>`count(*)::int` }).from(aiFeedbackEvents).where(eq(aiFeedbackEvents.userId, userId)).groupBy(aiFeedbackEvents.action);
    return { profile: profile ?? null, examples: examples.map((e) => e.text), feedback: Object.fromEntries(counts.map((c) => [c.action, c.n])) };
  });
}

const hintCache = new Map<string, { at: number; hint: string }>();
const summaryCache = new Map<string, { at: number; summary: string }>();
async function hintFor(workspaceId: string, userId: string, query?: string) {
  const cfg = await loadEfficiency(workspaceId);
  const MIN_SAMPLES = await settings.get(workspaceId, 'ai.styleMinSamples');
  if (!cfg.features.styleCompression) {
    // Perilaku lama (Fase 9): ciri gaya lengkap + 3 contoh
    const hit = hintCache.get(userId);
    if (hit && Date.now() - hit.at < 60_000) return hit.hint;
    const { profile, examples } = await loadOwnStyle(userId);
    const hint = profile?.enabled ? styleHintText(profile, examples, MIN_SAMPLES) : '';
    hintCache.set(userId, { at: Date.now(), hint });
    return hint;
  }
  // Ringkas: ringkasan ≤60 token + TOP-N contoh relevan (bukan puluhan riwayat chat)
  let sc = summaryCache.get(userId);
  if (!sc || Date.now() - sc.at > 60_000) {
    const { profile } = await loadOwnStyle(userId);
    const summary = !profile?.enabled || profile.sampleCount < MIN_SAMPLES ? '' : profile.aiStyleSummary ?? summarizeStyle(profile.traits, profile.manualNotes, cfg.styleSummaryMaxTokens);
    sc = { at: Date.now(), summary };
    summaryCache.set(userId, sc);
  }
  if (!sc.summary) return '';
  const ex = await topStyleExamples(userId, workspaceId, query ?? '', cfg.styleExamples);
  return ex.length ? `${sc.summary}\nContoh (jangan salin isinya):\n${ex.map((e) => `• ${e.slice(0, 160)}`).join('\n')}` : sc.summary;
}
export const invalidateStyleHint = (userId: string) => (hintCache.delete(userId), summaryCache.delete(userId));

// ── Bandit (Thompson sampling) ───────────────────────────────────────────────
function gamma(k: number): number {
  if (k < 1) return gamma(k + 1) * Math.random() ** (1 / k);
  const d = k - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do {
      const u1 = Math.random(), u2 = Math.random();
      x = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      v = 1 + c * x;
    } while (v <= 0);
    v = v ** 3;
    const u = Math.random();
    if (Math.log(u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}
const beta = (a: number, b: number) => {
  const x = gamma(a);
  return x / (x + gamma(b));
};

async function rankFor(_workspaceId: string, userId: string, variants: string[]) {
  const { profile } = await loadOwnStyle(userId);
  if (!profile?.enabled) return variants;
  const s = profile.variantStats;
  const score = new Map(variants.map((v) => [v, s[v] ? beta(s[v].a, s[v].b) : 0.5]));
  return [...variants].sort((x, y) => score.get(y)! - score.get(x)!);
}

// ── Umpan balik → tandai & deteksi koreksi fakta ─────────────────────────────
async function onFeedback(e: FeedbackEvent) {
  await redis.sadd(DIRTY, e.userId);
  if (e.action !== 'edited' || !e.originalText || !e.finalText) return;
  const changes = factChanges(e.originalText, e.finalText);
  if (!changes) return;
  await db.insert(aiFactCorrections).values({ workspaceId: e.workspaceId, userId: e.userId, suggestionId: e.suggestionId ?? null, conversationId: e.conversationId ?? null, originalText: e.originalText, finalText: e.finalText, changes });
  log.info({ user: e.userId, changes }, 'koreksi fakta masuk antrian tinjauan');
}

export function startStyleLearning() {
  setStyleHintProvider(hintFor);
  setVariantRanker(rankFor);
  setFeedbackListener(onFeedback);
  const tick = async () => {
    for (let i = 0; i < 20; i++) {
      const userId = await redis.spop(DIRTY);
      if (!userId) break;
      await recomputeStyle(userId).catch((err) => log.error({ err, userId }, 'hitung ulang gaya gagal'));
    }
  };
  setInterval(() => void tick(), 2 * 60_000);
}
