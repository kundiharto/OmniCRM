/**
 * Mesin filter kata kasar (ADR-0042) — MURNI & deterministik, tanpa DB/jaringan/AI (tanpa biaya token, ADR-0035).
 * Dasar: paket `indonesian-badwords` (MIT, versi dikunci di package.json/lockfile). Mesin ini menambahkan:
 *  - tingkat ringan/sedang/berat, kata kustom (dengan tingkat sendiri) & pengecualian frasa per workspace;
 *  - "teliti" (pemisah, huruf berulang, karakter mirip) sebagai pilihan, bukan bawaan (positif palsu);
 *  - kecocokan HANYA sebagai batas kata (mode 'word' pustaka) → "Pantai", "Bajingan Sidoarjo" dll. ditangani lewat pengecualian.
 * Isi teks tidak pernah disimpan/di-log di sini; hasilnya hanya jenis/tingkat/jumlah.
 */
import { createHash } from 'node:crypto';
import { Badwords, dictionary as defaultDictionary, expandedDictionary, defaultAllowPhrases } from 'indonesian-badwords';
import { classify } from 'indonesian-badwords/metadata';
import { boundedEvasion, latinLookalikes } from 'indonesian-badwords/evasion';
import { levelOfSeverity, levelRank, type ProfanityLevel } from '@omni/shared';

export interface EngineConfig {
  expanded: boolean;
  thorough: boolean;
  /** Kata/frasa tambahan; `severity` 1–3 (bawaan 2) */
  custom: { term: string; severity?: number | null }[];
  /** Frasa yang dikecualikan dari pencocokan (mis. "Baju Bodo", nama tempat) */
  allow: string[];
}

export interface Detection {
  level: ProfanityLevel;
  severity: number;
  count: number;
  categories: string[];
  /** ada kecocokan dari kata kustom workspace */
  custom: boolean;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = { expanded: false, thorough: false, custom: [], allow: [] };

const evasion = () =>
  boundedEvasion({
    separators: { characters: [' ', '.', '_', '-'], maxGap: 1, maxTotal: 8 },
    repetitions: { maxExtraPerLetter: 3, maxTotal: 8 },
    confusables: { mappings: latinLookalikes, maxTotal: 2 },
  });

const MAX_CACHE = 200;
const cache = new Map<string, { checker: Badwords; customSev: Map<string, number> }>();

const norm = (s: string) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();

function keyOf(cfg: EngineConfig) {
  return createHash('sha1').update(JSON.stringify([cfg.expanded, cfg.thorough, cfg.custom.map((c) => [norm(c.term), c.severity ?? 2]).sort(), cfg.allow.map(norm).sort()])).digest('hex');
}

function build(cfg: EngineConfig) {
  const key = keyOf(cfg);
  const hit = cache.get(key);
  if (hit) return hit;
  const customSev = new Map<string, number>();
  for (const c of cfg.custom) {
    const t = norm(c.term);
    if (t) customSev.set(t, Math.min(3, Math.max(1, Math.round(c.severity ?? 2))));
  }
  const checker = new Badwords({
    dictionary: [...(cfg.expanded ? expandedDictionary : defaultDictionary), ...customSev.keys()],
    allowPhrases: [...defaultAllowPhrases, ...cfg.allow.map(norm).filter(Boolean)],
    ...(cfg.thorough ? { evasion: evasion() } : {}),
  });
  const built = { checker, customSev };
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
  cache.set(key, built);
  return built;
}

/** Kosongkan cache (dipanggil saat kata kustom/pengecualian/pengaturan workspace berubah). */
export function resetEngineCache() {
  cache.clear();
}

/** Periksa teks. `null` = bersih. Teks panjang dipotong (batas kerja, anti-DoS). */
export function detect(text: string | null | undefined, cfg: EngineConfig = DEFAULT_ENGINE_CONFIG): Detection | null {
  const t = (text ?? '').slice(0, 8000);
  if (t.trim().length < 2) return null;
  const { checker, customSev } = build(cfg);
  const analysis = checker.analyze(t);
  if (!analysis.locations.length) return null;
  const cls = classify(analysis);
  let max = 0;
  let custom = false;
  const cats = new Set<string>();
  for (const occ of cls.occurrences) {
    const cs = customSev.get(norm(occ.word));
    // Kata kustom memakai tingkatnya sendiri; kata pustaka tanpa tingkat dianggap "sedang" (tidak pernah dianggap bersih)
    const sev = cs ?? occ.severity ?? 2;
    if (cs !== undefined) custom = true;
    max = Math.max(max, sev);
    for (const c of occ.categories) cats.add(c);
  }
  return { level: levelOfSeverity(max), severity: max, count: cls.occurrences.length, categories: [...cats], custom };
}

export const atLeast = (d: Detection | null, min: ProfanityLevel): d is Detection => !!d && levelRank(d.level) >= levelRank(min);

export type OutboundDecision = 'send' | 'warn' | 'hold' | 'need_confirm' | 'forbidden' | 'confirmed';

/**
 * Keputusan kirim keluar (murni, diuji tanpa DB). `send` = bersih/di bawah ambang/mati.
 * warn → kirim + peringatan · block+agen → minta konfirmasi (need_confirm), setelah konfirmasi 'confirmed' (butuh izin override)
 * · block+AI → 'hold' (masuk antrean persetujuan supervisor; tidak pernah terkirim otomatis).
 */
export function decideOutbound(a: { mode: 'off' | 'warn' | 'block'; actor: 'user' | 'ai'; hit: boolean; confirmed?: boolean; canOverride?: boolean }): OutboundDecision {
  if (a.mode === 'off' || !a.hit) return 'send';
  if (a.mode === 'warn') return 'warn';
  if (a.actor === 'ai') return 'hold';
  if (!a.confirmed) return 'need_confirm';
  return a.canOverride ? 'confirmed' : 'forbidden';
}
