/**
 * Aritmetika uang & persen untuk Business Command Center (rancangan 2026-12-09, D7).
 * Semua perhitungan memakai Decimal (bukan float); nilai di batas I/O adalah string desimal.
 * Murni: tanpa I/O, tanpa waktu sistem.
 */
import Decimal from 'decimal.js';

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type Num = string | number | Decimal;
export const dec = (v: Num) => new D(v);

/** Margin = (harga − biaya) / harga. Pecahan (0.25 = 25%). Harga 0 → null (tidak terdefinisi). */
export function margin(price: Num, cost: Num): Decimal | null {
  const p = dec(price);
  return p.isZero() ? null : p.minus(cost).div(p);
}
/** Markup = (harga − biaya) / biaya. Biaya 0 → null. */
export function markup(price: Num, cost: Num): Decimal | null {
  const c = dec(cost);
  return c.isZero() ? null : dec(price).minus(c).div(c);
}
/** Harga dari target margin: biaya / (1 − margin). Margin ≥ 1 tidak mungkin → galat. */
export function priceFromMargin(cost: Num, targetMargin: Num): Decimal {
  const m = dec(targetMargin);
  if (m.gte(1)) throw new RangeError('Margin harus < 100%');
  return dec(cost).div(dec(1).minus(m));
}
/** Harga dari markup: biaya × (1 + markup). */
export const priceFromMarkup = (cost: Num, mk: Num): Decimal => dec(cost).times(dec(1).plus(mk));

export type RoundingMode = 'nearest' | 'up' | 'down';
/** Bulatkan ke kelipatan `step` (mis. 100, 500, 1000; 0.01 untuk sen). */
export function roundToStep(value: Num, step: Num, mode: RoundingMode = 'nearest'): Decimal {
  const s = dec(step);
  if (s.lte(0)) throw new RangeError('Langkah pembulatan harus > 0');
  const q = dec(value).div(s);
  const r = mode === 'up' ? q.ceil() : mode === 'down' ? q.floor() : q.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return r.times(s);
}

export type AllocationBasis = 'value' | 'quantity' | 'weight' | 'volume' | 'equal';
/**
 * Alokasikan `total` ke baris secara proporsional pada `weights`. Jumlah hasil SELALU persis `total`
 * (sisa pembulatan diberikan ke baris dengan sisa pecahan terbesar; seri → indeks terkecil).
 */
export function allocate(total: Num, weights: Num[], decimals = 2): Decimal[] {
  if (!weights.length) return [];
  const t = dec(total);
  const w = weights.map(dec);
  if (w.some((x) => x.isNeg())) throw new RangeError('Bobot tidak boleh negatif');
  const sum = w.reduce((a, b) => a.plus(b), dec(0));
  const unit = dec(10).pow(-decimals);
  const raw = sum.isZero() ? w.map(() => t.div(w.length)) : w.map((x) => t.times(x).div(sum));
  const floored = raw.map((x) => x.div(unit).floor().times(unit));
  let rest = t.minus(floored.reduce((a, b) => a.plus(b), dec(0))).div(unit).toDecimalPlaces(0).toNumber();
  const order = raw.map((x, i) => ({ i, frac: x.minus(floored[i]!) })).sort((a, b) => b.frac.cmp(a.frac) || a.i - b.i);
  const out = [...floored];
  for (let k = 0; rest > 0 && k < order.length; k = (k + 1) % order.length, rest--) out[order[k]!.i] = out[order[k]!.i]!.plus(unit);
  return out;
}

/** Konversi mata uang: jumlah × kurs (kurs = unit tujuan per 1 unit asal). */
export const convert = (amount: Num, rate: Num): Decimal => dec(amount).times(rate);

/** Serialisasi aman untuk JSON/DB (string desimal tanpa notasi ilmiah). */
export const toStr = (v: Num, decimals?: number): string => (decimals == null ? dec(v).toFixed() : dec(v).toFixed(decimals));
