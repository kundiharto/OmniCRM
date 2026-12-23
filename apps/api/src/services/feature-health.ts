import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { ALL_PERMISSIONS, CAPABILITIES, CAPABILITY_GUIDE, FEATURES, PERMISSION_MODULES, REQUIRED_CAPS, featureOfTable, type Capability } from '@omni/shared';
import { db } from '../context.ts';
import { DENY_TABLES, introspect } from './auto-meta.ts';
import { pendingPermissions, staleRolePermissions } from './permission-review.ts';

/**
 * Pemantau live (ADR-0041): mencatat rute yang terdaftar dan rute yang MELAYANI permintaan tanpa melewati penjaga
 * (requireUser/requirePerm) padahal tidak dideklarasikan publik di registry fitur. Hanya di memori; tanpa data pelanggan.
 */
const PREFIXES = ['/api/v1', '/api', '/public/v1'];
const strip = (url: string) => {
  const p = PREFIXES.find((x) => url.startsWith(`${x}/`));
  return p ? url.slice(p.length) : url;
};

const declared = new Set(FEATURES.flatMap((f) => [...Object.keys(f.publicRoutes ?? {}), ...Object.keys(f.sessionRoutes ?? {})]));
export const monitor = { routes: new Set<string>(), unguarded: new Map<string, { count: number; last: string }>() };

export function installRouteMonitor(app: FastifyInstance) {
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') monitor.routes.add(`${m} ${r.url}`);
  });
  app.addHook('onResponse', async (req, reply) => {
    const url = req.routeOptions?.url;
    if (!url || reply.statusCode >= 500 || reply.statusCode === 404 || req.method === 'OPTIONS' || req.method === 'HEAD') return;
    if ((req as { guarded?: boolean }).guarded) return;
    const key = `${req.method} ${strip(url)}`;
    if (declared.has(key)) return;
    const prev = monitor.unguarded.get(`${req.method} ${url}`);
    monitor.unguarded.set(`${req.method} ${url}`, { count: (prev?.count ?? 0) + 1, last: new Date().toISOString() });
  });
}

export type Level = 'error' | 'warn' | 'info';
export interface Finding {
  id: string;
  level: Level;
  area: 'izin' | 'rute' | 'data' | 'integrasi' | 'peran';
  title: string;
  detail: string;
  /** Aksi aman satu-klik di server (POST /system/health/fix) */
  fix?: { id: string; label: string };
  /** Tautan ke tempat memperbaiki (ADR-0034) */
  to?: string;
}

export async function healthReport(workspaceId: string) {
  const findings: Finding[] = [];

  const unowned = Object.keys(PERMISSION_MODULES).filter((m) => !FEATURES.some((f) => f.perms.includes(m)));
  if (unowned.length) findings.push({ id: 'perm-module-unowned', level: 'error', area: 'izin', title: `${unowned.length} modul izin belum terdaftar di registry fitur`, detail: unowned.join(', ') + ' — tambahkan ke packages/shared/src/features.ts' });

  const tables = (await db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)).map((r) => r.table_name);
  const real = tables.filter((t) => !t.startsWith('__') && !t.startsWith('drizzle') && !/_vec_/.test(t) /* tabel vektor dinamis per model embedding (kb/semcache/style) */);
  const orphanTables = real.filter((t) => featureOfTable(t).length === 0);
  if (orphanTables.length) findings.push({ id: 'table-unowned', level: 'error', area: 'data', title: `${orphanTables.length} tabel belum dimiliki fitur mana pun`, detail: orphanTables.join(', ') });

  const models = await introspect().catch(() => new Map<string, unknown>());
  const dataTables = real.filter((t) => featureOfTable(t).some((f) => f.kind === 'data'));
  const unreachable = dataTables.filter((t) => !models.has(t) && !DENY_TABLES.has(t));
  if (unreachable.length)
    findings.push({ id: 'auto-model-missing', level: 'warn', area: 'integrasi', title: `${unreachable.length} tabel tidak bisa dipakai di Aksi Otomatis`, detail: `${unreachable.join(', ')} — tidak punya jalur workspace, jadi aturan otomatis tak bisa menyentuhnya. Minta pengembang menambah kolom workspace_id atau jalur induknya.` });
  // Tabel di DENY_TABLES dikecualikan SENGAJA (rahasia/volume/infrastruktur) — bukan temuan; hanya informasi ringkas.
  const excluded = dataTables.filter((t) => DENY_TABLES.has(t));
  if (excluded.length)
    findings.push({ id: 'auto-model-excluded', level: 'info', area: 'integrasi', title: `${excluded.length} tabel sengaja tidak dibuka di Aksi Otomatis`, detail: 'Berisi kredensial/token, volume tinggi, atau data turunan sistem, jadi memang tidak bisa dipilih di aturan otomatis. Tidak perlu tindakan.' });

  if (monitor.unguarded.size)
    findings.push({
      id: 'route-unguarded-live', level: 'error', area: 'rute', title: `${monitor.unguarded.size} rute melayani permintaan tanpa penjaga login/izin`,
      detail: [...monitor.unguarded].slice(0, 12).map(([k, v]) => `${k} (${v.count}×)`).join(', ') + ' — beri requirePerm(...) atau daftarkan sebagai publik di registry fitur.',
    });

  const pending = await pendingPermissions(workspaceId);
  if (pending.length)
    findings.push({ id: 'perm-review-pending', level: 'warn', area: 'peran', title: `${pending.length} izin baru belum ditinjau`, detail: pending.slice(0, 5).map((p) => `${p.module}: ${p.label}`).join('; ') + (pending.length > 5 ? ', …' : ''), to: '/settings/roles?review=1' });

  const stale = await staleRolePermissions(workspaceId);
  if (stale.length)
    findings.push({ id: 'role-stale-perms', level: 'warn', area: 'peran', title: `${stale.length} peran menyimpan kunci izin yang sudah tidak ada`, detail: stale.map((s) => `${s.name}: ${s.stale.join(', ')}`).join('; '), fix: { id: 'clean_stale_permissions', label: 'Bersihkan kunci usang (tidak mengubah akses)' } });

  const gaps: { feature: string; featureLabel: string; cap: Capability; note: string }[] = [];
  const matrix = FEATURES.filter((f) => f.kind !== 'planned' && f.kind !== 'infra').map((f) => {
    const caps = Object.fromEntries(
      (['automation', ...REQUIRED_CAPS[f.kind]] as Capability[]).map((c) => {
        if (c === 'automation') {
          const own = real.filter((t) => featureOfTable(t)[0]?.id === f.id);
          const ok = own.some((t) => models.has(t));
          return [c, { s: ok ? 'yes' : own.length ? 'na' : 'na', note: ok ? 'terdeteksi otomatis dari skema DB' : 'tidak ada tabel yang dibuka untuk aturan' }];
        }
        const st = f.caps?.[c];
        if (st?.s === 'gap') gaps.push({ feature: f.id, featureLabel: f.label, cap: c, note: st.note });
        return [c, st ? { s: st.s, note: st.note } : { s: 'gap', note: 'belum dinyatakan' }];
      }),
    );
    const first = (f.menu ?? []).find((m) => m.to !== '/settings' && (m.perm !== null || m.to.startsWith('/')))?.to ?? null;
    return { id: f.id, label: f.label, kind: f.kind, to: first, caps };
  });
  if (gaps.length) findings.push({ id: 'capability-gaps', level: 'info', area: 'integrasi', title: `${gaps.length} celah integrasi yang diketahui`, detail: 'Tercatat jujur di registry fitur; tutup satu per satu lalu ubah statusnya menjadi yes.' });

  const planned = FEATURES.flatMap((f) => f.plannedPerms ?? []);
  if (planned.length) findings.push({ id: 'perm-planned', level: 'info', area: 'izin', title: `${planned.length} izin dicadangkan untuk modul yang belum ada`, detail: 'Sudah ada di matriks peran tetapi belum menjaga rute apa pun (rancangan BCC).' });

  return {
    generatedAt: new Date().toISOString(),
    totals: { features: FEATURES.length, permissions: ALL_PERMISSIONS.length, tables: real.length, routesSeen: monitor.routes.size, publicDeclared: FEATURES.reduce((n, f) => n + Object.keys(f.publicRoutes ?? {}).length, 0), sessionDeclared: FEATURES.reduce((n, f) => n + Object.keys(f.sessionRoutes ?? {}).length, 0) },
    status: findings.some((f) => f.level === 'error') ? 'error' : findings.some((f) => f.level === 'warn') ? 'warn' : 'ok',
    findings,
    capabilities: Object.entries(CAPABILITIES).map(([k, v]) => ({ key: k, ...v, guide: CAPABILITY_GUIDE[k as Capability] })),
    matrix,
    gaps,
  };
}
