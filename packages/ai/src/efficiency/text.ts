/** Fungsi murni untuk efisiensi token — diuji tanpa DB/Redis. */

/** Estimasi kasar token (≈ 4 karakter/token) — dipakai hanya untuk metrik & batas ringkasan. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);

const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s]+$/u;

export function normalizeQuestion(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\p{Extended_Pictographic}]/gu, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Zero-Token Gate ──────────────────────────────────────────────────────────
export type TrivialKind = 'greeting' | 'ack' | 'thanks' | 'sticker';

const FILLER = new Set(['kak', 'kakak', 'ka', 'min', 'admin', 'gan', 'sis', 'bang', 'mas', 'mbak', 'pak', 'bu', 'bapak', 'ibu', 'ya', 'yaa', 'yah', 'nih', 'deh', 'dong', 'banyak', 'banget', 'sekali', 'sangat', 'atas', 'bantuannya', 'infonya', 'semuanya', 'all', 'ye', 'yo']);
const THANKS = new Set(['terima', 'kasih', 'terimakasih', 'makasih', 'makasi', 'thanks', 'thank', 'you', 'thx', 'tq', 'tks', 'trims', 'trimakasih', 'mksh', 'suwun', 'matur', 'nuwun']);
const GREET = new Set(['halo', 'hallo', 'hai', 'hi', 'hello', 'hey', 'p', 'permisi', 'assalamualaikum', 'assalamu', 'alaikum', 'salam', 'selamat', 'pagi', 'siang', 'sore', 'malam', 'waalaikumsalam', 'wr', 'wb', 'test', 'tes']);
const ACK = new Set(['oke', 'ok', 'okay', 'okey', 'okee', 'oks', 'siap', 'baik', 'sip', 'sipp', 'iya', 'y', 'ya', 'noted', 'mantap', 'sudah', 'paham', 'mengerti', 'sepakat', 'deal', 'good', 'oh', 'o', 'wah', 'nah', 'betul', 'benar', 'boleh', 'gas', 'lanjut', 'ditunggu', 'tunggu', 'jelas']);

/**
 * Basa-basi yang tidak butuh AI. Hanya `true` bila SEMUA kata termasuk kosakata basa-basi
 * (≤6 kata, tanpa tanda tanya) — pertanyaan apa pun di dalamnya membatalkan gate.
 */
export function classifyTrivial(text: string | null | undefined, attachmentKinds: string[] = [], maxWords = 6): TrivialKind | null {
  const raw = (text ?? '').trim();
  if (!raw) return attachmentKinds.length > 0 && attachmentKinds.every((k) => k === 'sticker') ? 'sticker' : null;
  if (attachmentKinds.some((k) => k !== 'sticker')) return null; // gambar/dokumen/audio bukan basa-basi
  if (raw.includes('?')) return null;
  if (EMOJI_ONLY.test(raw)) return 'ack';
  const words = normalizeQuestion(raw).split(' ').filter(Boolean);
  if (!words.length || words.length > maxWords) return null;
  const core = words.filter((w) => !FILLER.has(w));
  if (!core.length) return words.some((w) => w === 'ya') ? 'ack' : null;
  if (!core.every((w) => THANKS.has(w) || GREET.has(w) || ACK.has(w))) return null;
  if (core.some((w) => THANKS.has(w))) return 'thanks';
  if (core.some((w) => GREET.has(w))) return 'greeting';
  return 'ack';
}

// ── Keluaran Co-Pilot ringkas ────────────────────────────────────────────────
export interface Suggestion {
  variant: string;
  text: string;
}
export type ParseStatus = 'ok' | 'repaired' | 'fallback' | 'empty';

const VARIANT_CODE: Record<string, string> = { i: 'informative', f: 'friendly', c: 'closing', informative: 'informative', friendly: 'friendly', closing: 'closing' };
const DEFAULT_ORDER = ['informative', 'friendly', 'closing'];

/** Potong ke maks. N kata; utamakan batas kalimat, bila tidak ada akhiri dengan titik. */
export function truncateWords(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, ' ');
  const words = t.split(' ');
  if (words.length <= max) return t;
  const cut = words.slice(0, max).join(' ');
  const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (lastStop > cut.length * 0.5) return cut.slice(0, lastStop + 1);
  return cut.replace(/[,;:\-–—\s]+$/, '') + '.';
}

function extractJson(raw: string): unknown {
  const s = raw.indexOf('{');
  const e = raw.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    return JSON.parse(raw.slice(s, e + 1));
  } catch {
    return null;
  }
}

/**
 * Validasi keluaran Co-Pilot. Menerima format ringkas {"s":[{"v":"i","t":"…"}]} maupun format lama
 * {"suggestions":[{"variant","text"}]}. Opsi >maxWords dipangkas; JSON rusak → fallback teks polos; kosong → 'empty'.
 */
export function parseCompactSuggestions(raw: string, maxWords: number): { list: Suggestion[]; status: ParseStatus } {
  const obj = extractJson(raw) as { s?: unknown; suggestions?: unknown } | null;
  const arr = (Array.isArray(obj?.s) ? obj!.s : Array.isArray(obj?.suggestions) ? obj!.suggestions : null) as Record<string, unknown>[] | null;
  if (arr) {
    let repaired = false;
    const list: Suggestion[] = [];
    for (const [i, x] of arr.entries()) {
      const textRaw = String(x?.t ?? x?.text ?? '').trim();
      if (!textRaw) {
        repaired = true;
        continue;
      }
      const text = truncateWords(textRaw, maxWords);
      if (text !== textRaw.replace(/\s+/g, ' ')) repaired = true;
      const v = VARIANT_CODE[String(x?.v ?? x?.variant ?? '').toLowerCase()] ?? DEFAULT_ORDER[i] ?? 'informative';
      list.push({ variant: v, text });
    }
    const seen = new Set<string>();
    const uniq = list.filter((s) => (seen.has(s.variant) ? ((repaired = true), false) : (seen.add(s.variant), true))).slice(0, 3);
    if (uniq.length) return { list: uniq, status: repaired || uniq.length < 3 ? 'repaired' : 'ok' };
  }
  const plain = raw.replace(/```[a-z]*|```/gi, '').replace(/[{}[\]"]/g, ' ').trim();
  if (plain && !obj) return { list: [{ variant: 'informative', text: truncateWords(plain, maxWords) }], status: 'fallback' };
  return { list: [], status: 'empty' };
}

// ── Sliding window ───────────────────────────────────────────────────────────
export interface Line {
  who: string;
  text: string;
}

export function splitWindow<T>(lines: T[], recent: number): { older: T[]; recent: T[] } {
  const n = Math.max(1, recent);
  return { older: lines.slice(0, Math.max(0, lines.length - n)), recent: lines.slice(-n) };
}

/** Ringkasan ekstraktif murah (tanpa LLM) bagi pesan lama bila ringkasan LLM belum ada. */
export function extractiveSummary(older: Line[], maxChars = 500): string {
  if (!older.length) return '';
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const cust = older.filter((l) => l.who === 'Pelanggan');
  const picks = [...new Set([...cust.slice(0, 2), ...cust.slice(-2)])];
  const staff = older.filter((l) => l.who !== 'Pelanggan').slice(-1);
  const parts = [...picks, ...staff].map((l) => `${l.who}: ${cut(l.text.replace(/\s+/g, ' '), 90)}`);
  return cut(`(${older.length} pesan sebelumnya) ${parts.join(' | ')}`, maxChars);
}

// ── Kemiripan & privasi cache ────────────────────────────────────────────────
export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Koefisien Dice atas himpunan kata ternormalisasi — pengganti vektor bila embedding tidak tersedia. */
export function diceSimilarity(a: string, b: string): number {
  const A = new Set(normalizeQuestion(a).split(' ').filter(Boolean));
  const B = new Set(normalizeQuestion(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return (2 * inter) / (A.size + B.size);
}

const DEICTIC = /\b(tadi|barusan|sebelumnya|tersebut|yang itu|yang ini|yang tadi|itu tadi|lanjut|seperti biasa|pesanan saya|order saya|nomor pesanan|resi)\b/i;
/** Pertanyaan layak di-cache hanya bila mandiri (bukan rujukan ke konteks percakapan/pelanggan tertentu). */
export function cacheEligibleQuestion(text: string, opts: { minWords?: number; maxChars?: number } = {}): boolean {
  const n = normalizeQuestion(text);
  return n.split(' ').length >= (opts.minWords ?? 3) && n.length >= 12 && text.length <= (opts.maxChars ?? 300) && !DEICTIC.test(n);
}

const NAME_PH = '{{nama}}';
export const firstName = (name?: string | null) => {
  const n = (name ?? '').trim();
  if (!n || /\d{4,}/.test(n)) return null; // nama berupa nomor telepon
  return n.split(/\s+/)[0]!.replace(/[^\p{L}'-]/gu, '') || null;
};

/** Ganti nama kontak dengan placeholder agar jawaban tersimpan tidak membawa identitas pelanggan. */
export function neutralizeName(text: string, name?: string | null): string {
  let out = text;
  const full = (name ?? '').trim();
  const first = firstName(name);
  if (full && !/\d{4,}/.test(full)) out = out.replace(new RegExp(full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), NAME_PH);
  if (first && first.length >= 2) out = out.replace(new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), NAME_PH);
  return out;
}
export const fillName = (text: string, name?: string | null) => text.replaceAll(NAME_PH, firstName(name) ?? 'kak');

/** Apakah teks memuat data khusus kontak (nilai profil, email, nomor telepon)? Bila ya, jangan di-cache. */
export function containsContactData(text: string, contact: { name?: string | null; values?: string[] }): boolean {
  const t = text.toLowerCase();
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) return true;
  if (/\+?\d[\d\s-]{8,}\d/.test(text)) return true;
  for (const v of contact.values ?? []) {
    const x = v.trim().toLowerCase();
    if (x.length >= 3 && t.includes(x)) return true;
  }
  const full = (contact.name ?? '').trim().toLowerCase();
  return full.includes(' ') && t.includes(full) ? true : false;
}

// ── Batch ekstraksi ──────────────────────────────────────────────────────────
/** Pemicu ekstraksi batch: percakapan selesai, atau jumlah pesan pelanggan kelipatan N. */
export function shouldRunExtractionBatch(opts: { inboundCount: number; every: number; resolved?: boolean }): boolean {
  if (opts.resolved) return true;
  return opts.every > 0 && opts.inboundCount > 0 && opts.inboundCount % opts.every === 0;
}

/** Potong teks ringkasan gaya agar ≤ maxTokens (estimasi). */
export function clampTokens(text: string, maxTokens: number): string {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSep = Math.max(cut.lastIndexOf('; '), cut.lastIndexOf('. '), cut.lastIndexOf(', '));
  return (lastSep > maxChars * 0.5 ? cut.slice(0, lastSep) : cut.trimEnd()).replace(/[;,\s]+$/, '') + '.';
}
