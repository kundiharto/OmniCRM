import { eq } from 'drizzle-orm';
import { conversations } from '@omni/db';
import { WS } from '@omni/shared';
import { generateSuggestions, loadEfficiency, recordAvoidedCall, scheduleDebounced, startDebouncer } from '@omni/ai';
import { db, io, log } from '../context.ts';
import { rooms } from '../realtime.ts';

/**
 * Pemicu Co-Pilot otomatis dengan Message Debouncer (ADR-0035): pesan beruntun pelanggan
 * (jendela default 2,5 dtk) digabung menjadi satu pemanggilan sebelum AI dijalankan.
 */
async function runNow(conversationId: string) {
  const [conv] = await db.select({ id: conversations.id, assigneeId: conversations.assigneeId, aiMode: conversations.aiMode, status: conversations.status }).from(conversations).where(eq(conversations.id, conversationId));
  if (!conv?.assigneeId || conv.aiMode !== 'copilot') return;
  const assigneeId = conv.assigneeId;
  await generateSuggestions({ conversationId })
    .then((result) => io().to(rooms.user(assigneeId)).emit(WS.aiSuggestions, { conversationId, ...result }))
    .catch((err) => log.info({ err: (err as Error).message, conv: conversationId }, 'saran Co-Pilot otomatis tidak tersedia'));
}

export async function triggerCopilot(conversationId: string, workspaceId: string) {
  const cfg = await loadEfficiency(workspaceId);
  // Default: Co-Pilot hanya jalan saat staf meminta (tombol "Minta saran AI") → 0 token otomatis
  if (!cfg.features.autoSuggest) return;
  if (!cfg.features.debouncer) {
    void runNow(conversationId); // perilaku lama: langsung
    return;
  }
  const r = await scheduleDebounced(conversationId, cfg.debounceMs, cfg.debounceMaxWaitMs);
  // Pesan ini digabung ke pemicu yang sudah menunggu → satu panggilan AI dihindari
  if (r.merged) await recordAvoidedCall(workspaceId, 'debounce_merge', { conversationId }).catch(() => undefined);
}

export function startCopilotDebouncer() {
  return startDebouncer(runNow);
}
