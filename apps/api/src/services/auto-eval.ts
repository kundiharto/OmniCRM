import { sql } from 'drizzle-orm';
import type { AutoCondition, AutoFilter } from '@omni/db';
import { db } from '../context.ts';
import { SENSITIVE_COL, introspect } from './auto-meta.ts';
import { codeWithin } from './address.ts';

/** Evaluasi path, template {{…}} dan kondisi untuk Aksi Otomatis (ADR-0026). Tanpa eval — hanya data & operator tetap. */

export interface AutoCtx {
  workspaceId: string;
  model: string;
  record: Record<string, unknown> | null;
  old: Record<string, unknown> | null;
  changed: string[];
  payload: Record<string, unknown>;
  rel: Map<string, Record<string, unknown> | null>;
  actor?: { id: string; name: string } | null;
  /** Rantai id aturan yang menghasilkan konteks ini (anti-loop) */
  chain: string[];
}

export const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Muat baris terkait lewat FK (mis. record.contact → contacts.contact_id), dibatasi workspace, tanpa kolom sensitif. */
async function loadRelated(ctx: AutoCtx, table: string, id: string): Promise<Record<string, unknown> | null> {
  const key = `${table}:${id}`;
  if (ctx.rel.has(key)) return ctx.rel.get(key) ?? null;
  const models = await introspect();
  let row: Record<string, unknown> | null = null;
  try {
    if (table === 'users') {
      [row = null] = await db.execute<Record<string, unknown>>(sql`select id, name, email, role from users where id = ${id} and workspace_id = ${ctx.workspaceId}`);
    } else {
      const m = models.get(table);
      if (m && /^[0-9a-f-]{36}$/i.test(id) && m.pk.length === 1) {
        const wsCond = 'column' in m.workspace ? sql`and workspace_id = ${ctx.workspaceId}` : sql`and ${sql.identifier(m.workspace.via.column)} in (select id from ${sql.identifier(m.workspace.via.table)} where workspace_id = ${ctx.workspaceId})`;
        [row = null] = await db.execute<Record<string, unknown>>(sql`select * from ${sql.identifier(table)} where ${sql.identifier(m.pk[0]!)} = ${id} ${wsCond}`);
        if (row) for (const k of Object.keys(row)) if (SENSITIVE_COL.test(k)) delete row[k];
        if (row && table === 'contacts') {
          const tags = await db.execute<{ name: string }>(sql`select t.name from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = ${id}`);
          row.tag_names = tags.map((t) => t.name);
          if (row.lead_status_id) row.lead_status_name = (await db.execute<{ name: string }>(sql`select name from lead_statuses where id = ${row.lead_status_id as string}`))[0]?.name ?? null;
          if (row.pipeline_stage_id) row.stage_name = (await db.execute<{ name: string }>(sql`select name from pipeline_stages where id = ${row.pipeline_stage_id as string}`))[0]?.name ?? null;
        }
      }
    }
  } catch {
    row = null;
  }
  ctx.rel.set(key, row);
  return row;
}

/** Ambil nilai dari path, mis. "status", "record.contact.name", "old.total", "payload.sku", "custom_attrs.kota". */
export async function getPath(ctx: AutoCtx, path: string): Promise<unknown> {
  const parts = path.split('.');
  let cur: unknown;
  let i = 0;
  const root = parts[0];
  if (root === 'record' || root === 'old' || root === 'payload' || root === 'now' || root === 'user') {
    i = 1;
    if (root === 'record') cur = ctx.record;
    else if (root === 'old') cur = ctx.old;
    else if (root === 'payload') cur = ctx.payload;
    else if (root === 'now') return new Date().toISOString();
    else cur = ctx.actor ?? null;
  } else cur = ctx.record;
  const models = await introspect();
  let table = ctx.model;
  for (; i < parts.length; i++) {
    if (cur == null) return null;
    const seg = parts[i]!;
    if (!isObj(cur)) return null;
    let key = seg in cur ? seg : snake(seg) in cur ? snake(seg) : null;
    if (key != null) {
      cur = cur[key];
      const m = models.get(table);
      const rel = m?.relations.find((r) => r.column === key);
      // nilai FK yang diikuti segmen lagi → muat baris terkait
      if (rel && i + 1 < parts.length && typeof cur === 'string') {
        cur = await loadRelated(ctx, rel.table, cur);
        table = rel.table;
      }
      continue;
    }
    // segmen berupa nama relasi (contact → contact_id)
    const m = models.get(table);
    const rel = m?.relations.find((r) => r.key === seg);
    const fkVal = rel ? cur[rel.column] : undefined;
    if (rel && typeof fkVal === 'string') {
      cur = await loadRelated(ctx, rel.table, fkVal);
      table = rel.table;
      continue;
    }
    // record itu sendiri adalah kontak, dan path meminta "contact.*"
    if (seg === 'contact' && table === 'contacts') continue;
    return null;
  }
  return cur;
}

// ── Template {{path | filter:arg}} ───────────────────────────────────────────
const FILTERS: Record<string, (v: unknown, arg?: string) => unknown> = {
  upper: (v) => String(v ?? '').toUpperCase(),
  lower: (v) => String(v ?? '').toLowerCase(),
  title: (v) => String(v ?? '').replace(/\b\w/g, (c) => c.toUpperCase()),
  first_name: (v) => String(v ?? '').split(/\s+/)[0] ?? '',
  rupiah: (v) => (v == null || v === '' ? '' : `Rp${Number(v).toLocaleString('id-ID')}`),
  number: (v) => (v == null || v === '' ? '' : Number(v).toLocaleString('id-ID')),
  date: (v) => (v ? new Date(String(v)).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : ''),
  datetime: (v) => (v ? new Date(String(v)).toLocaleString('id-ID') : ''),
  default: (v, arg) => (v == null || v === '' ? (arg ?? '') : v),
  truncate: (v, arg) => String(v ?? '').slice(0, Number(arg) || 100),
  join: (v, arg) => (Array.isArray(v) ? v.join(arg ?? ', ') : String(v ?? '')),
};

export async function renderTpl(tpl: string, ctx: AutoCtx): Promise<string> {
  const re = /\{\{\s*([^{}|]+?)\s*(?:\|\s*([^{}]+?))?\s*\}\}/g;
  const jobs: Promise<string>[] = [];
  const matches = [...tpl.matchAll(re)];
  for (const m of matches) {
    jobs.push(
      (async () => {
        let v = await getPath(ctx, m[1]!.trim());
        for (const f of (m[2] ?? '').split('|').map((x) => x.trim()).filter(Boolean)) {
          const [name, ...rest] = f.split(':');
          const fn = FILTERS[name!.trim()];
          if (fn) v = fn(v, rest.join(':').replace(/^['"]|['"]$/g, ''));
        }
        return Array.isArray(v) ? v.join(', ') : v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      })(),
    );
  }
  const vals = await Promise.all(jobs);
  let i = 0;
  return tpl.replace(re, () => vals[i++]!);
}

/** Variabel yang tersedia untuk editor: field record + relasi + old/payload. */
export const TEMPLATE_HELP = ['record.<kolom>', 'record.contact.name', 'old.<kolom>', 'payload.<kunci>', 'user.name', 'now'];

// ── Kondisi ──────────────────────────────────────────────────────────────────
const toNum = (v: unknown) => (v === '' || v == null ? NaN : Number(v));
const isDateStr = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
const UNIT_MS: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 7 * 86_400_000, months: 30 * 86_400_000 };

function cmp(a: unknown, b: unknown): number {
  if (isDateStr(a) && isDateStr(b)) return new Date(String(a)).getTime() - new Date(String(b)).getTime();
  const na = toNum(a);
  const nb = toNum(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  return String(a ?? '').localeCompare(String(b ?? ''));
}
const loose = (a: unknown, b: unknown) => {
  if (typeof a === 'boolean' || typeof b === 'boolean') return String(a) === String(b);
  if (a == null || b == null) return a == b || (a == null && b === '') || (b == null && a === '');
  if (isDateStr(a) && isDateStr(b)) return cmp(a, b) === 0;
  const na = toNum(a);
  const nb = toNum(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na === nb;
  return String(a).toLowerCase() === String(b).toLowerCase();
};
const asList = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v == null ? [] : [v]);

async function evalCond(c: AutoCondition, ctx: AutoCtx): Promise<boolean> {
  const v = await getPath(ctx, c.field);
  const x = c.value;
  switch (c.op) {
    case 'eq': return Array.isArray(v) ? v.some((i) => loose(i, x)) : loose(v, x);
    case 'ne': return Array.isArray(v) ? !v.some((i) => loose(i, x)) : !loose(v, x);
    case 'gt': return cmp(v, x) > 0 && v != null;
    case 'gte': return cmp(v, x) >= 0 && v != null;
    case 'lt': return cmp(v, x) < 0 && v != null;
    case 'lte': return cmp(v, x) <= 0 && v != null;
    case 'contains': return Array.isArray(v) ? v.some((i) => String(i).toLowerCase() === String(x).toLowerCase()) : String(v ?? '').toLowerCase().includes(String(x ?? '').toLowerCase());
    case 'not_contains': return Array.isArray(v) ? !v.some((i) => String(i).toLowerCase() === String(x).toLowerCase()) : !String(v ?? '').toLowerCase().includes(String(x ?? '').toLowerCase());
    case 'starts_with': return String(v ?? '').toLowerCase().startsWith(String(x ?? '').toLowerCase());
    case 'ends_with': return String(v ?? '').toLowerCase().endsWith(String(x ?? '').toLowerCase());
    case 'in_region': return codeWithin(v, asList(x));
    case 'not_in_region': return !codeWithin(v, asList(x));
    case 'in': return asList(x).some((i) => loose(v, i));
    case 'not_in': return !asList(x).some((i) => loose(v, i));
    case 'is_set': return v != null && v !== '' && !(Array.isArray(v) && !v.length);
    case 'is_empty': return v == null || v === '' || (Array.isArray(v) && !v.length);
    case 'changed': return ctx.changed.includes(c.field.replace(/^record\./, '')) || ctx.changed.includes(c.field.split('.')[0]!);
    case 'changed_to': {
      const key = c.field.replace(/^record\./, '');
      return ctx.changed.includes(key.split('.')[0]!) && loose(v, x);
    }
    case 'changed_from': {
      const key = c.field.replace(/^record\./, '').split('.')[0]!;
      return ctx.changed.includes(key) && loose(ctx.old?.[key], x);
    }
    case 'within_last':
    case 'older_than': {
      const { amount, unit } = (isObj(x) ? x : { amount: Number(x), unit: 'hours' }) as { amount: number; unit: string };
      if (!v) return false;
      const age = Date.now() - new Date(String(v)).getTime();
      const lim = Number(amount) * (UNIT_MS[unit] ?? UNIT_MS.hours!);
      return c.op === 'within_last' ? age >= 0 && age <= lim : age > lim;
    }
    default:
      return false;
  }
}

export async function evalFilter(f: AutoFilter | null | undefined, ctx: AutoCtx): Promise<boolean> {
  if (!f || !f.items?.length) return true;
  const results: boolean[] = [];
  for (const it of f.items) {
    const r = 'items' in it ? await evalFilter(it, ctx) : await evalCond(it as AutoCondition, ctx);
    if (f.mode === 'any' && r) return true;
    if (f.mode !== 'any' && !r) return false;
    results.push(r);
  }
  return f.mode === 'any' ? false : true;
}

export const OPERATORS: { key: string; label: string; needsValue: boolean; types: string[] }[] = [
  { key: 'eq', label: 'sama dengan', needsValue: true, types: ['*'] },
  { key: 'ne', label: 'tidak sama dengan', needsValue: true, types: ['*'] },
  { key: 'contains', label: 'mengandung', needsValue: true, types: ['text', 'array', 'multiselect', 'uuid'] },
  { key: 'not_contains', label: 'tidak mengandung', needsValue: true, types: ['text', 'array', 'multiselect'] },
  { key: 'starts_with', label: 'diawali', needsValue: true, types: ['text'] },
  { key: 'ends_with', label: 'diakhiri', needsValue: true, types: ['text'] },
  { key: 'gt', label: 'lebih besar dari', needsValue: true, types: ['number', 'currency', 'date', 'datetime'] },
  { key: 'gte', label: 'lebih besar atau sama', needsValue: true, types: ['number', 'currency', 'date', 'datetime'] },
  { key: 'lt', label: 'lebih kecil dari', needsValue: true, types: ['number', 'currency', 'date', 'datetime'] },
  { key: 'lte', label: 'lebih kecil atau sama', needsValue: true, types: ['number', 'currency', 'date', 'datetime'] },
  { key: 'in', label: 'salah satu dari (pisah koma)', needsValue: true, types: ['*'] },
  { key: 'not_in', label: 'bukan salah satu dari', needsValue: true, types: ['*'] },
  { key: 'in_region', label: 'berada di wilayah', needsValue: true, types: ['region'] },
  { key: 'not_in_region', label: 'di luar wilayah', needsValue: true, types: ['region'] },
  { key: 'is_set', label: 'terisi', needsValue: false, types: ['*'] },
  { key: 'is_empty', label: 'kosong', needsValue: false, types: ['*'] },
  { key: 'changed', label: 'baru berubah', needsValue: false, types: ['*'] },
  { key: 'changed_to', label: 'berubah menjadi', needsValue: true, types: ['*'] },
  { key: 'changed_from', label: 'berubah dari', needsValue: true, types: ['*'] },
  { key: 'within_last', label: 'dalam … terakhir', needsValue: true, types: ['date', 'datetime'] },
  { key: 'older_than', label: 'lebih lama dari …', needsValue: true, types: ['date', 'datetime'] },
];

export function newCtx(workspaceId: string, model: string, partial: Partial<AutoCtx> = {}): AutoCtx {
  return { workspaceId, model, record: null, old: null, changed: [], payload: {}, rel: new Map(), chain: [], ...partial };
}
