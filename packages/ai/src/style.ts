import { sql } from 'drizzle-orm';
import { ai } from './context.ts';

/**
 * Isolasi per user (ADR-0013). Semua akses ke data gaya/umpan balik melewati scope ini:
 * transaksi dengan SET LOCAL ROLE omni_app (non-superuser → RLS berlaku) dan app.user_id.
 * Query di luar scope ke tabel tersebut tidak mengembalikan baris.
 */
type Tx = Parameters<Parameters<ReturnType<typeof ai>['db']['transaction']>[0]>[0];

export async function withUserScope<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) throw new Error('userId tidak valid');
  return ai().db.transaction(async (tx) => {
    await tx.execute(sql`set local role omni_app`);
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return fn(tx);
  });
}

export interface FeedbackEvent {
  workspaceId: string;
  userId: string;
  action: string;
  variant?: string | null;
  suggestionId?: string | null;
  conversationId?: string | null;
  originalText?: string | null;
  finalText?: string | null;
}

let feedbackListener: (e: FeedbackEvent) => Promise<void> = async () => undefined;
/** Dipanggil setelah umpan balik tersimpan (Fase 9: tandai profil perlu dihitung ulang, deteksi koreksi fakta). */
export function setFeedbackListener(fn: typeof feedbackListener) {
  feedbackListener = fn;
}
export function emitFeedback(e: FeedbackEvent) {
  void feedbackListener(e).catch((err) => ai().log.warn({ err }, 'listener umpan balik gagal'));
}

let variantRanker: (workspaceId: string, userId: string, variants: string[]) => Promise<string[]> = async (_w, _u, v) => v;
/** Urutan kartu saran per user (bandit). Default: urutan dari model. */
export function setVariantRanker(fn: typeof variantRanker) {
  variantRanker = fn;
}
export function rankVariants(workspaceId: string, userId: string | undefined, variants: string[]) {
  return userId ? variantRanker(workspaceId, userId, variants).catch(() => variants) : Promise.resolve(variants);
}
