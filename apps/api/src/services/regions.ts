import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { regionMeta, regions } from '@omni/db';
import { regionKey, type RegionItem, type RegionPath } from '@omni/shared';
import { db } from '../context.ts';

/**
 * Query referensi wilayah (ADR-0029). Data global & hanya berubah saat impor,
 * sehingga hasilnya di-cache di memori proses dan dibuang bila versi data berganti.
 */
const cache = new Map<string, Promise<unknown>>();
let version = '';
let checkedAt = 0;
const MAX_ENTRIES = 4000;

export async function regionVersion() {
  if (Date.now() - checkedAt > 60_000) {
    const [m] = await db.select().from(regionMeta).where(eq(regionMeta.id, 'id'));
    if ((m?.version ?? '') !== version) cache.clear();
    version = m?.version ?? '';
    checkedAt = Date.now();
  }
  return version;
}

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  await regionVersion();
  let hit = cache.get(key) as Promise<T> | undefined;
  if (!hit) {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    hit = load();
    cache.set(key, hit);
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

const cols = { code: regions.code, level: regions.level, name: regions.name, kind: regions.kind, postalCode: regions.postalCode };
export const REGION_CODE = /^\d{2}(\.\d{2}(\.\d{2}(\.\d{4})?)?)?$/;
export const ancestorsOf = (code: string) => code.split('.').map((_, i, a) => a.slice(0, i + 1).join('.'));

export function childRegions(parent: string | null): Promise<RegionItem[]> {
  return cached(`c:${parent ?? ''}`, () =>
    db
      .select(cols)
      .from(regions)
      .where(and(parent ? eq(regions.parentCode, parent) : isNull(regions.parentCode), eq(regions.active, true)))
      .orderBy(asc(regions.name)),
  );
}

/** Lengkapi banyak wilayah dengan jalur provinsi→wilayah dalam satu query. */
export async function withPaths(items: RegionItem[]): Promise<RegionPath[]> {
  if (!items.length) return [];
  const codes = [...new Set(items.flatMap((i) => ancestorsOf(i.code)))];
  const byCode = new Map((await db.select(cols).from(regions).where(inArray(regions.code, codes))).map((r) => [r.code, r]));
  return items.map((i) => {
    const path = ancestorsOf(i.code).map((c) => byCode.get(c)!).filter(Boolean);
    return { ...i, path, label: [...path].reverse().map((p) => p.name).join(', ') };
  });
}

export function getRegion(code: string): Promise<RegionPath | null> {
  if (!REGION_CODE.test(code)) return Promise.resolve(null);
  return cached(`r:${code}`, async () => {
    const [r] = await db.select(cols).from(regions).where(and(eq(regions.code, code), eq(regions.active, true)));
    return r ? (await withPaths([r]))[0]! : null;
  });
}

/** Leluhur bersama terdalam dari sekumpulan kode (null bila beda provinsi). */
export function commonCode(codes: string[]): string | null {
  if (!codes.length) return null;
  const parts = codes.map((c) => c.split('.'));
  let n = 0;
  while (n < parts[0]!.length && parts.every((p) => p[n] === parts[0]![n])) n++;
  return n ? parts[0]!.slice(0, n).join('.') : null;
}

export function regionsByPostal(postal: string): Promise<{ villages: RegionPath[]; common: RegionPath | null }> {
  if (!/^\d{5}$/.test(postal)) return Promise.resolve({ villages: [], common: null });
  return cached(`p:${postal}`, async () => {
    const rows = await db.select(cols).from(regions).where(and(eq(regions.postalCode, postal), eq(regions.active, true))).orderBy(asc(regions.code)).limit(500);
    const villages = await withPaths(rows);
    const code = commonCode(rows.map((r) => r.code));
    return { villages, common: code ? await getRegion(code) : null };
  });
}

/** Apakah wilayah ini mencakup kode pos tersebut. */
export async function regionHasPostal(code: string, postal: string) {
  const { villages } = await regionsByPostal(postal);
  return villages.some((v) => v.code === code || v.code.startsWith(`${code}.`));
}

/** Pencarian lintas level; "Dago, Coblong" = nama, lalu penyaring leluhur. */
export function searchRegions(q: string, opts: { level?: number; limit?: number } = {}): Promise<RegionPath[]> {
  const [head, ...rest] = q.split(',').map((x) => x.trim()).filter(Boolean);
  if (!head) return Promise.resolve([]);
  const limit = Math.min(opts.limit ?? 20, 50);
  return cached(`s:${opts.level ?? ''}:${limit}:${q.toLowerCase()}`, async () => {
    const keys = [...new Set([1, 2, 3, 4].filter((l) => !opts.level || l === opts.level).map((l) => regionKey(head, l)))].filter((k) => k.length >= 2);
    if (!keys.length) return [];
    const like = sql.join(keys.map((k) => sql`${regions.search} like ${`%${k}%`}`), sql` or `);
    const conds: SQL[] = [eq(regions.active, true), sql`(${like})`];
    if (opts.level) conds.push(eq(regions.level, opts.level));
    for (const part of rest.slice(0, 3)) {
      const pk = [...new Set([1, 2, 3].map((l) => regionKey(part, l)))].filter(Boolean);
      if (!pk.length) continue;
      conds.push(sql`exists (select 1 from ${regions} a where ${regions.code} like a.code || '.%' and (${sql.join(pk.map((k) => sql`a.search like ${`%${k}%`}`), sql` or `)}))`);
    }
    const exact = sql.join(keys.map((k) => sql`${regions.search} = ${k}`), sql` or `);
    const starts = sql.join(keys.map((k) => sql`${regions.search} like ${`${k}%`}`), sql` or `);
    const rows = await db
      .select(cols)
      .from(regions)
      .where(and(...conds))
      .orderBy(sql`case when ${exact} then 0 when ${starts} then 1 else 2 end`, asc(regions.level), asc(regions.name), asc(regions.code))
      .limit(limit);
    return withPaths(rows);
  });
}

export async function regionLabels(codes: string[]) {
  const list = await Promise.all([...new Set(codes)].slice(0, 100).map(getRegion));
  return list.filter((r): r is RegionPath => !!r);
}
