import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { aiConversationSummaries, messages } from '@omni/db';
import { ai } from '../context.ts';
import { loadPolicy } from '../policy.ts';
import { run } from '../router.ts';
import { loadEfficiency } from './config.ts';
import { estimateTokens, extractiveSummary, splitWindow, type Line } from './text.ts';

/** Ringkasan bergulir untuk pesan di luar jendela — dipakai sebagai konteks pengganti riwayat panjang. */
export async function loadRollingSummary(conversationId: string) {
  const [r] = await ai().db.select().from(aiConversationSummaries).where(eq(aiConversationSummaries.conversationId, conversationId));
  return r ?? null;
}

export async function countConversationMessages(conversationId: string, includeNotes: boolean) {
  const [r] = await ai()
    .db.select({ n: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), includeNotes ? undefined : eq(messages.isPrivateNote, false)));
  return r?.n ?? 0;
}

/**
 * Susun konteks riwayat: ≤ `recent` pesan terakhir verbatim + ringkasan bagi yang lebih lama.
 * Ringkasan LLM dipakai bila cukup segar, selain itu ringkasan ekstraktif (0 token).
 */
export async function buildWindow(conversationId: string, lines: (Line & { id?: string })[], recent: number, totalCount: number) {
  const { older, recent: tail } = splitWindow(lines, recent);
  const stored = totalCount > recent ? await loadRollingSummary(conversationId) : null;
  const olderTotal = Math.max(0, totalCount - recent);
  const fresh = !!stored && stored.coveredCount >= olderTotal - 6;
  const summary = fresh ? stored!.summary : olderTotal > 0 ? extractiveSummary(older.length ? older : []) : '';
  return { recent: tail, older, summary, summarySource: fresh ? ('llm' as const) : summary ? ('extractive' as const) : ('none' as const), olderTotal };
}

/**
 * Perbarui ringkasan bergulir dengan model ringan (tier utility) — dipanggil di batch latar,
 * bukan di jalur Co-Pilot. Gagal → ringkasan ekstraktif tersimpan (percakapan tetap berjalan).
 */
export async function refreshRollingSummary(conversationId: string, workspaceId: string) {
  const { db } = ai();
  const cfg = await loadEfficiency(workspaceId);
  if (!cfg.features.slidingWindow) return { skipped: 'disabled' as const };
  const policy = await loadPolicy(workspaceId);
  const total = await countConversationMessages(conversationId, policy.includeInternalNotes);
  const olderTotal = total - cfg.windowMessages;
  if (olderTotal < 4) return { skipped: 'short' as const };
  const stored = await loadRollingSummary(conversationId);
  if (stored && olderTotal - stored.coveredCount < 4) return { skipped: 'fresh' as const };

  const rows = await db
    .select({ direction: messages.direction, senderType: messages.senderType, body: messages.body })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), policy.includeInternalNotes ? undefined : eq(messages.isPrivateNote, false)))
    .orderBy(asc(messages.createdAt))
    .limit(olderTotal);
  const lines: Line[] = rows.map((m) => ({ who: m.direction === 'in' ? 'Pelanggan' : m.senderType === 'ai' ? 'Asisten' : 'Staf', text: m.body ?? '[lampiran]' }));
  const fallback = extractiveSummary(lines, 500);
  let summary = fallback;
  let source: 'llm' | 'extractive' = 'extractive';
  try {
    const out = await run({
      workspaceId,
      purpose: 'summarize',
      actor: { type: 'system' },
      conversationId,
      tier: 'utility',
      idempotencySalt: `rolling:${olderTotal}`,
      request: {
        system: 'Kamu meringkas percakapan layanan pelanggan. Keluaran hanya JSON.',
        messages: [
          {
            role: 'user',
            content: `${stored ? `Ringkasan sebelumnya: ${stored.summary}\n\n` : ''}Pesan baru:\n${lines.slice(stored?.coveredCount ?? 0).slice(-30).map((l) => `${l.who}: ${l.text.slice(0, 200)}`).join('\n')}\n\nRingkas seluruh konteks di atas dalam maksimal ${cfg.summaryMaxWords} kata: kebutuhan pelanggan, kesepakatan, janji yang belum selesai. Jangan memuat angka kontak/rekening.\nJawab JSON: {"rolling_summary":"..."}`,
          },
        ],
        json: true,
        maxTokens: 200,
      },
    });
    const m = /"rolling_summary"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(out.result.text);
    const text = m ? (JSON.parse(`"${m[1]}"`) as string).trim() : '';
    if (text) {
      summary = text.split(/\s+/).slice(0, Math.round(cfg.summaryMaxWords * 1.3)).join(' ');
      source = 'llm';
    }
  } catch (err) {
    ai().log.info({ err: (err as Error).message, conversationId }, 'ringkasan bergulir LLM tidak tersedia — memakai ringkasan ekstraktif');
  }
  await db
    .insert(aiConversationSummaries)
    .values({ conversationId, workspaceId, summary, coveredCount: olderTotal, source })
    .onConflictDoUpdate({ target: aiConversationSummaries.conversationId, set: { summary, coveredCount: olderTotal, source, updatedAt: new Date() } });
  return { updated: true as const, source, tokens: estimateTokens(summary) };
}
