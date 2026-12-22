import { and, eq, inArray, sql, type SQL, type AnyColumn } from 'drizzle-orm';
import { regions } from '@omni/db';
import {
  ADDRESS_ATTR_KEYS,
  REGION_ATTR_KEYS,
  REGION_LEVELS,
  cityKindHint,
  countryCodeOf,
  countryName,
  regionKey,
  type AddressInput,
  type AddressText,
  type RegionPath,
} from '@omni/shared';
import { z } from 'zod';
import { db, HttpError } from '../context.ts';
import { REGION_CODE, ancestorsOf, commonCode, getRegion, regionHasPostal, regionsByPostal, withPaths } from './regions.ts';

/**
 * Satu-satunya pintu penulisan alamat (ADR-0029). Alamat Indonesia disimpan sebagai
 * kode wilayah + nama kanonik; nilai di luar referensi ditolak (400).
 */
export class AddressError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

export interface ResolvedAddress {
  countryCode: string | null;
  regionCode: string | null;
  postalCode: string | null;
  /** Nilai untuk custom_attrs / snapshot pengiriman */
  text: AddressText;
}

const str = z.string().max(500).nullable().optional();
export const addressSchema = z.object({
  country: z.string().max(2).nullable().optional(),
  regionCode: z.string().regex(REGION_CODE, 'Kode wilayah tidak valid').nullable().optional().or(z.literal('')),
  postalCode: z.string().max(12).nullable().optional(),
  street: str,
  landmark: str,
  province: str,
  city: str,
  district: str,
  village: str,
});

const clean = (v: unknown, max = 500) => (v == null ? '' : String(v).trim().replace(/[ \t]+/g, ' ').slice(0, max));
const compact = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as AddressText;
const levelLabel = (k: string) => REGION_LEVELS.find((l) => l.key === k)?.label ?? (k === 'kode_pos' ? 'Kode pos' : k);

/** Nama kanonik per level dari sebuah wilayah. */
export function regionText(r: RegionPath | null): AddressText {
  const out: AddressText = {};
  for (const p of r?.path ?? []) out[REGION_LEVELS[p.level - 1]!.key] = p.name;
  return out;
}

// ── Pencocokan nama → kode ───────────────────────────────────────────────────
export interface NameInput {
  provinsi?: string;
  kota?: string;
  kecamatan?: string;
  kelurahan?: string;
  kode_pos?: string;
}
export interface MatchResult {
  region: RegionPath | null;
  postalCode: string | null;
  /** Kunci field yang tidak cocok / ambigu */
  unmatched: string[];
  messages: string[];
}

async function candidates(given: { level: number; key: string; kind: 'kota' | 'kabupaten' | null }[], postal: string | null): Promise<RegionPath[]> {
  const deepest = given.at(-1)!;
  const rows = await db
    .select({ code: regions.code, level: regions.level, name: regions.name, kind: regions.kind, postalCode: regions.postalCode })
    .from(regions)
    .where(and(eq(regions.level, deepest.level), eq(regions.search, deepest.key), eq(regions.active, true)))
    .limit(400);
  let list = (await withPaths(rows)).filter((c) =>
    given.every((g) => {
      const node = c.path[g.level - 1];
      return !!node && regionKey(node.name, g.level) === g.key && (!g.kind || node.kind === g.kind);
    }),
  );
  if (postal) {
    const { villages } = await regionsByPostal(postal);
    list = list.filter((c) => villages.some((v) => v.code === c.code || v.code.startsWith(`${c.code}.`)));
  }
  return list;
}

/** Cocokkan nama bebas ke referensi; wilayah = yang terdalam yang PASTI (tidak menebak bila ambigu). */
export async function matchRegion(input: NameInput): Promise<MatchResult> {
  const given = REGION_LEVELS.filter((l) => clean(input[l.key])).map((l) => ({
    level: l.level as number,
    field: l.key,
    raw: clean(input[l.key]),
    key: regionKey(clean(input[l.key]), l.level),
    kind: l.level === 2 ? cityKindHint(clean(input[l.key])) : null,
  }));
  const rawPostal = clean(input.kode_pos).replace(/\s/g, '');
  const unmatched: string[] = [];
  const messages: string[] = [];
  let postal: string | null = null;
  if (rawPostal) {
    if ((await regionsByPostal(rawPostal)).villages.length) postal = rawPostal;
    else {
      unmatched.push('kode_pos');
      messages.push(`Kode pos "${rawPostal}" tidak ada di referensi`);
    }
  }
  const stack = [...given];
  let usePostal = postal;
  while (stack.length) {
    let found = await candidates(stack, usePostal);
    if (!found.length && usePostal) {
      found = await candidates(stack, null);
      if (found.length) {
        unmatched.push('kode_pos');
        messages.push(`Kode pos ${usePostal} tidak berada di wilayah tersebut`);
        usePostal = null;
      }
    }
    if (found.length === 1) return { region: found[0]!, postalCode: usePostal ?? found[0]!.postalCode, unmatched, messages };
    if (found.length > 1) {
      const code = commonCode(found.map((f) => f.code));
      const region = code ? await getRegion(code) : null;
      for (const g of stack.filter((g) => g.level > (region?.level ?? 0))) unmatched.push(g.field);
      const options = found.slice(0, 4).map((f) => f.label);
      messages.push(`"${stack.at(-1)!.raw}" ambigu: ${options.join(' | ')}${found.length > 4 ? ' | …' : ''}`);
      return { region, postalCode: usePostal, unmatched, messages };
    }
    const dropped = stack.pop()!;
    unmatched.push(dropped.field);
    messages.push(`${levelLabel(dropped.field)} "${dropped.raw}" tidak ditemukan`);
  }
  const byPostal = !given.length && postal ? (await regionsByPostal(postal)).common : null;
  return { region: byPostal, postalCode: byPostal ? postal : null, unmatched, messages };
}

// ── Masukan terstruktur (UI / API) ───────────────────────────────────────────
export async function resolveAddress(input: AddressInput): Promise<ResolvedAddress> {
  const cc = clean(input.country, 2).toUpperCase() || 'ID';
  const street = clean(input.street, 2000);
  const landmark = clean(input.landmark);
  const base = { alamat: street, patokan: landmark };
  if (cc !== 'ID') {
    const postal = clean(input.postalCode, 12);
    const text = compact({ ...base, negara: countryName(cc), provinsi: clean(input.province), kota: clean(input.city), kecamatan: clean(input.district), kelurahan: clean(input.village), kode_pos: postal });
    return { countryCode: cc, regionCode: null, postalCode: postal || null, text };
  }
  let postal = clean(input.postalCode, 12).replace(/\s/g, '');
  if (postal && !/^\d{5}$/.test(postal)) throw new AddressError('Kode pos Indonesia harus 5 angka');
  let region: RegionPath | null = null;
  const code = clean(input.regionCode, 13);
  if (code) {
    region = await getRegion(code);
    if (!region) throw new AddressError(`Kode wilayah "${code}" tidak ada di referensi`);
    if (postal && !(await regionHasPostal(region.code, postal))) throw new AddressError(`Kode pos ${postal} tidak berada di ${region.label}`);
  } else if (clean(input.province) || clean(input.city) || clean(input.district) || clean(input.village)) {
    const m = await matchRegion({ provinsi: clean(input.province), kota: clean(input.city), kecamatan: clean(input.district), kelurahan: clean(input.village), kode_pos: postal });
    if (m.unmatched.length) throw new AddressError(m.messages.join('; '));
    region = m.region;
  } else if (postal) {
    const { common, villages } = await regionsByPostal(postal);
    if (!villages.length) throw new AddressError(`Kode pos ${postal} tidak ada di referensi`);
    region = common;
  }
  if (!postal && region?.level === 4) postal = region.postalCode ?? '';
  const text = compact({ ...base, ...(regionText(region) as Record<string, string>), kode_pos: postal });
  return { countryCode: region || postal || street ? 'ID' : null, regionCode: region?.code ?? null, postalCode: postal || null, text };
}

// ── Penerapan ke kontak ──────────────────────────────────────────────────────
export interface ContactAddressState {
  customAttrs: Record<string, unknown>;
  countryCode: string | null;
  regionCode: string | null;
  postalCode: string | null;
  addressLegacy?: { values: Record<string, string>; unmatched: string[]; at: string } | null;
}

export const addressOf = (attrs: Record<string, unknown> | null | undefined): AddressText =>
  compact(Object.fromEntries(ADDRESS_ATTR_KEYS.map((k) => [k, clean(attrs?.[k], 2000)])));

export const hasAddress = (c: Pick<ContactAddressState, 'customAttrs' | 'regionCode' | 'postalCode'>) =>
  !!(c.regionCode || c.postalCode || Object.keys(addressOf(c.customAttrs)).length);

/**
 * Teks lama tidak pernah dibuang: sebelum ditimpa, alamat bebas yang belum berkode disalin ke address_legacy.
 * Setelah disimpan ulang, tandanya tidak lagi "perlu dicek".
 */
function keepOriginal(current: ContactAddressState): ContactAddressState['addressLegacy'] {
  if (current.addressLegacy) return { ...current.addressLegacy, unmatched: [] };
  if (current.regionCode || (current.countryCode && current.countryCode !== 'ID')) return null;
  const text = addressOf(current.customAttrs) as Record<string, string>;
  const values = Object.fromEntries(Object.entries(text).filter(([k]) => (REGION_ATTR_KEYS as readonly string[]).includes(k)));
  return Object.keys(values).length ? { values, unmatched: [], at: new Date().toISOString() } : null;
}

/** Ganti seluruh bagian alamat pada custom_attrs + kolom kode. */
export function applyResolved(current: ContactAddressState, r: ResolvedAddress) {
  const customAttrs: Record<string, unknown> = { ...current.customAttrs };
  for (const k of ADDRESS_ATTR_KEYS) delete customAttrs[k];
  Object.assign(customAttrs, r.text);
  const addressLegacy = keepOriginal(current);
  return { customAttrs, countryCode: r.countryCode, regionCode: r.regionCode, postalCode: r.postalCode, addressLegacy };
}

/**
 * Perubahan sebagian berbasis nama (field profil, impor, API publik, Aksi Otomatis).
 * Nilai wilayah Indonesia wajib cocok dengan referensi; mengubah satu level mengosongkan level di bawahnya.
 */
export async function patchAddress(current: ContactAddressState, patch: Record<string, unknown>) {
  const attrs: Record<string, unknown> = { ...current.customAttrs };
  const put = (k: string, v: unknown) => {
    const s = clean(v, 2000);
    if (s) attrs[k] = s;
    else delete attrs[k];
  };
  if ('alamat' in patch) put('alamat', patch.alamat);
  if ('patokan' in patch) put('patokan', patch.patokan);
  const keep = { customAttrs: attrs, countryCode: current.countryCode, regionCode: current.regionCode, postalCode: current.postalCode, addressLegacy: current.addressLegacy ?? null };
  if (!REGION_ATTR_KEYS.some((k) => k in patch)) return keep;

  const countryText = 'negara' in patch ? clean(patch.negara) : '';
  const cc = countryText ? (countryCodeOf(countryText) ?? 'XX') : 'negara' in patch ? 'ID' : (current.countryCode ?? 'ID');
  if (cc !== 'ID') {
    for (const k of REGION_ATTR_KEYS) if (k in patch) put(k, patch[k]);
    if (countryText) attrs.negara = cc === 'XX' ? countryText.slice(0, 80) : countryName(cc);
    return { ...keep, countryCode: cc, regionCode: null, postalCode: clean(attrs.kode_pos, 12) || null };
  }
  delete attrs.negara;
  const done = (region: RegionPath | null, postal: string | null) => {
    for (const k of REGION_ATTR_KEYS) delete attrs[k];
    Object.assign(attrs, regionText(region));
    if (postal) attrs.kode_pos = postal;
    const addressLegacy = keepOriginal(current);
    return { customAttrs: attrs, countryCode: region || postal ? 'ID' : null, regionCode: region?.code ?? null, postalCode: postal, addressLegacy };
  };
  const currentRegion = current.regionCode ? await getRegion(current.regionCode) : null;
  const levels = REGION_LEVELS.filter((l) => l.key in patch);
  const postalPatch = 'kode_pos' in patch ? clean(patch.kode_pos, 12).replace(/\s/g, '') : null;

  if (!levels.length) {
    if (!('kode_pos' in patch)) return { ...keep, countryCode: current.regionCode ? 'ID' : current.countryCode };
    if (!postalPatch) return done(currentRegion, null);
    const { villages, common } = await regionsByPostal(postalPatch);
    if (!villages.length) throw new AddressError(`Kode pos "${postalPatch}" tidak ada di referensi`);
    if (currentRegion && (await regionHasPostal(currentRegion.code, postalPatch))) {
      if (currentRegion.level === 4) return done(currentRegion, postalPatch);
      const inside = villages.filter((v) => v.code.startsWith(`${currentRegion.code}.`)).map((v) => v.code);
      return done(await getRegion(commonCode(inside)!), postalPatch);
    }
    return done(common, postalPatch);
  }

  const top = Math.min(...levels.map((l) => l.level));
  const given: NameInput = { kode_pos: postalPatch ?? '' };
  for (const l of levels) given[l.key] = clean(patch[l.key]);
  if (!levels.some((l) => given[l.key]) && !postalPatch) {
    // Mengosongkan: mundur ke level di atas yang dikosongkan
    return done(currentRegion && top > 1 ? await getRegion(ancestorsOf(currentRegion.code)[Math.min(top - 1, currentRegion.level) - 1]!) : null, null);
  }
  const context: NameInput = {};
  const known = currentRegion ? regionText(currentRegion) : addressOf(current.customAttrs);
  for (const l of REGION_LEVELS) if (l.level < top && known[l.key]) context[l.key] = known[l.key];
  let m = await matchRegion({ ...context, ...given });
  if (m.unmatched.length) m = await matchRegion(given);
  if (m.unmatched.length) throw new AddressError(m.messages.join('; '));
  return done(m.region, postalPatch || (m.region?.level === 4 ? m.region.postalCode : null));
}

/** Tulisan gabungan (API publik): atribut biasa digabung, bagian alamat divalidasi, objek `address` menimpa. */
export async function writeAttrs(current: ContactAddressState, incoming?: Record<string, unknown> | null, structured?: AddressInput | null) {
  const isAddr = (k: string) => (ADDRESS_ATTR_KEYS as readonly string[]).includes(k);
  const entries = Object.entries(incoming ?? {});
  const plain = Object.fromEntries(entries.filter(([k]) => !isAddr(k)));
  let state = await patchAddress({ ...current, customAttrs: { ...current.customAttrs, ...plain } }, Object.fromEntries(entries.filter(([k]) => isAddr(k))));
  if (structured) state = applyResolved(state, await resolveAddress(structured));
  return state;
}

/**
 * Pemetaan "sebisanya" untuk data lama & impor: level yang pasti diberi kode + nama kanonik,
 * sisanya dilaporkan (tidak ditebak).
 */
export async function mapAddressText(values: AddressText) {
  const cc = values.negara ? (countryCodeOf(values.negara) ?? 'XX') : 'ID';
  if (cc !== 'ID') return { countryCode: cc, region: null, postalCode: values.kode_pos ?? null, canonical: {} as AddressText, unmatched: [] as string[], messages: [] as string[] };
  const m = await matchRegion(values);
  const canonical = regionText(m.region);
  if (m.postalCode) canonical.kode_pos = m.postalCode;
  return { countryCode: m.region || m.postalCode ? 'ID' : null, region: m.region, postalCode: m.postalCode, canonical, unmatched: m.unmatched, messages: m.messages };
}

// ── Filter wilayah ───────────────────────────────────────────────────────────
/** Kolom berada di salah satu wilayah (termasuk semua turunannya). Kode tidak valid tidak pernah cocok. */
export function inRegions(column: AnyColumn | SQL, codes: string[]): SQL {
  const valid = codes.filter((c) => REGION_CODE.test(c));
  if (!valid.length) return sql`false`;
  return sql`(${inArray(column as AnyColumn, valid)} or ${sql.join(valid.map((c) => sql`${column} like ${`${c}.%`}`), sql` or `)})`;
}

export const codeWithin = (code: unknown, codes: unknown[]) => typeof code === 'string' && codes.some((c) => typeof c === 'string' && c && (code === c || code.startsWith(`${c}.`)));
