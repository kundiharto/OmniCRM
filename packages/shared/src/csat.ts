/** Parser jawaban survei CSAT (Fase 29, ADR-0037) — murni. */
const SCORE_RE = /^\s*([1-5])\s*(?:\/\s*5)?\s*(?:[.,:;!\-–—]+\s*(.*))?$/s;

/** Parse "4", "3/5", "5 - mantap". Teks lain ("5 botol") bukan jawaban survei → null. */
export function parseCsatReply(text: string): { score: number; comment: string | null } | null {
  if (!text || text.length > 400) return null;
  const m = SCORE_RE.exec(text.trim());
  if (!m) return null;
  return { score: Number(m[1]), comment: m[2]?.trim() || null };
}

