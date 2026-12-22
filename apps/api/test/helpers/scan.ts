/** Pemindai statis kode untuk tes guard fitur (ADR-0041). Hanya membaca berkas; tanpa server/DB. */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '../../../..');
export const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
export const exists = (rel: string) => existsSync(join(ROOT, rel));
export const ls = (rel: string, ext: RegExp) => readdirSync(join(ROOT, rel), { recursive: true, withFileTypes: false }).map(String).filter((f) => ext.test(f)).sort();

const ROUTE = /^[ \t]*(?:app|api)\.(get|post|put|patch|delete)(?:<[^>]*>)?\(\s*(['`])([^'`]+)\2/gm;
const PERM_TOKEN = /requirePerm\(|assertPerm\(|\bcan\(|permissions\.has\(|assertGrantable\(|assertManageable\(/;
const USER_TOKEN = /requireUser\(|\bguard\(|loadAccessible|visibleChannelIds\(/;

export interface RouteInfo { file: string; key: string; method: string; path: string; perm: boolean; user: boolean }

/** Nama fungsi pembantu di berkas yang memeriksa izin di dalamnya (mis. `const guard = (req) => requirePerm(...)`). */
function permHelpers(src: string): Set<string> {
  const names = new Set<string>();
  const re = /^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)/gm;
  const heads = [...src.matchAll(re)];
  heads.forEach((m, i) => {
    const body = src.slice(m.index!, heads[i + 1]?.index ?? src.length);
    if (PERM_TOKEN.test(body) && !/app\.(get|post|put|patch|delete)\(/.test(body)) names.add((m[1] ?? m[2])!);
  });
  return names;
}

export function scanRoutes(rel: string): RouteInfo[] {
  const src = read(rel);
  const helpers = permHelpers(src);
  const ms = [...src.matchAll(ROUTE)];
  return ms.map((m, i) => {
    const body = src.slice(m.index!, ms[i + 1]?.index ?? src.length);
    const perm = PERM_TOKEN.test(body) || [...helpers].some((h) => new RegExp(`\\b${h}\\(`).test(body));
    const user = perm || USER_TOKEN.test(body) || [...helpers].length > 0 && false;
    return { file: rel, method: m[1]!.toUpperCase(), path: m[3]!, key: `${m[1]!.toUpperCase()} ${m[3]!}`, perm, user };
  });
}
