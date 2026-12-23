/** Serah terima AI → manusia (ADR-0049): kode alasan, label, sentimen, dan format teks yang dipakai API, webhook, dan UI. */

export const HANDOVER_REASONS = {
  user_requested_human: 'Pelanggan meminta dilayani staf',
  complaint_detected: 'Keluhan pelanggan terdeteksi',
  sensitive_topic: 'Topik sensitif, perlu ditangani staf',
  out_of_kb: 'Pertanyaan di luar pengetahuan AI',
  max_ai_turns: 'Batas balasan AI berturut-turut tercapai',
  ai_unavailable: 'AI tidak tersedia',
  tool_failed: 'Alat AI gagal atau melebihi batas',
  flow_requested: 'Alur otomatis meminta staf',
  ai_decision: 'Diputuskan AI',
  manual: 'Diserahkan manual oleh staf',
} as const;
export type HandoverReasonCode = keyof typeof HANDOVER_REASONS;
export const HANDOVER_REASON_CODES = Object.keys(HANDOVER_REASONS) as HandoverReasonCode[];

export const HANDOVER_ACTORS = ['ai', 'bot', 'agent'] as const;
export type HandoverActor = (typeof HANDOVER_ACTORS)[number];

export const SENTIMENTS = ['positif', 'netral', 'negatif', 'frustrasi', 'tidak_diketahui'] as const;
export type Sentiment = (typeof SENTIMENTS)[number];
export const sentimentLabel = (s: string | null | undefined) => (s && s !== 'tidak_diketahui' ? s : 'tidak diketahui');

/** Terima hanya nilai enum (AI kadang menambah alasan, mis. "negatif, kecewa karena…"); selain itu `tidak_diketahui`. */
export function normalizeSentiment(raw: unknown): Sentiment {
  const t = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '_');
  if (t.startsWith('frustras')) return 'frustrasi';
  return SENTIMENTS.find((s) => t === s || new RegExp(`^${s}(?![\\p{L}\\p{N}])`, 'u').test(t)) ?? 'tidak_diketahui';
}

export const handoverPillText = (reasonLabel: string) => `🤖→👤 Diserahkan ke manusia: ${reasonLabel}`;

export interface HandoverCard {
  /** Judul lengkap, mis. "🤝 Handover ke Rina (eskalasi AI: …)" */
  title: string;
  need: string;
  status: string;
  sentiment: Sentiment;
  /** ai = kebutuhan & sentimen dari satu panggilan AI; rules = cadangan tanpa AI */
  by: 'ai' | 'rules';
  recordId?: string;
}

export const handoverTitle = (toName: string | null | undefined, context: string) => `🤝 Handover ke ${toName || 'tim'} (${context})`;
export const handoverCardText = (c: Pick<HandoverCard, 'title' | 'need' | 'status' | 'sentiment'>) =>
  `${c.title}\nKebutuhan: ${c.need}\nStatus: ${c.status}\nSentimen: ${sentimentLabel(c.sentiment)}`;

/** Fakta penting yang bisa dibaca tanpa AI: berat, nominal rupiah, nomor pesanan. */
export function extractEntities(texts: string[]): Record<string, string> {
  const t = texts.join('\n');
  const out: Record<string, string> = {};
  const berat = /\b(\d+(?:[.,]\d+)?)\s*(kg|kilo(?:gram)?|gr|gram)\b/i.exec(t);
  if (berat) out.berat = `${berat[1]} ${/^k/i.test(berat[2]!) ? 'kg' : 'gram'}`;
  const nominal = /\brp\.?\s*(\d[\d.,]*\d|\d)/i.exec(t);
  if (nominal) out.nominal = `Rp${nominal[1]}`;
  const pesanan = /\b((?:ORD|INV)[-/]?\d[\w-]*)/i.exec(t);
  if (pesanan) out.nomor_pesanan = pesanan[1]!;
  return out;
}
