import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { users, workspaces } from '@omni/db';
import type { AuthUser } from '../auth.ts';
import { db, log, settings } from '../context.ts';
import { audit } from './audit.ts';
import { healthReport, type Finding } from './feature-health.ts';
import { notify } from './notifications.ts';
import { applyDefaultsToSystemRoles, cleanStaleRolePermissions, pendingPermissions } from './permission-review.ts';

/**
 * Perbaikan-diri terkendali (ADR-0041). Aplikasi mendeteksi, menggolongkan risiko, dan memperbaiki HANYA yang aman:
 *  - low    : tidak mengubah akses/data siapa pun → boleh otomatis (bila health.autoFixLow aktif);
 *  - medium : mengubah izin/data → satu klik, hanya admin, tercatat di audit;
 *  - high   : butuh kode/keputusan → jadi "permintaan perbaikan" untuk pengembang (tidak pernah ditulis otomatis).
 * Keputusan admin "sengaja" disimpan sebagai pengecualian supaya temuan yang sama tidak muncul lagi.
 */
export type FixId = 'clean_stale_permissions' | 'apply_role_defaults' | 'enable_retention';
export const FIX_RISK: Record<FixId, 'low' | 'medium'> = { clean_stale_permissions: 'low', apply_role_defaults: 'medium', enable_retention: 'medium' };
export const RETENTION_SUGGESTION = { 'retention.tasksDoneDays': 365, 'retention.ticketsClosedDays': 365, 'retention.bookingsPastDays': 180 } as const;

export interface HealthState {
  dismissed: Record<string, { by: string; at: string; note: string }>;
  notified: string[];
  requests: { id: string; key: string; title: string; text: string; createdAt: string; done: boolean }[];
  autoFixed: { id: string; at: string; changed: number }[];
  lastRun: string | null;
}
const EMPTY: HealthState = { dismissed: {}, notified: [], requests: [], autoFixed: [], lastRun: null };
const KEY = 'healthState';

export async function loadHealthState(workspaceId: string): Promise<HealthState> {
  const [w] = await db.select({ s: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { ...EMPTY, ...(((w?.s as Record<string, unknown> | undefined)?.[KEY] as Partial<HealthState> | undefined) ?? {}) };
}
async function saveHealthState(workspaceId: string, st: HealthState) {
  await db.execute(sql`update workspaces set settings = jsonb_set(coalesce(settings, '{}'::jsonb), ${`{${KEY}}`}::text[], ${JSON.stringify(st)}::jsonb, true) where id = ${workspaceId}`);
}

const SYSTEM = (workspaceId: string) => ({ workspaceId, id: null, name: 'Sistem (pemeriksaan harian)', role: 'system', roleName: 'Sistem' }) as unknown as AuthUser;

/** Laporan + penggolongan risiko + perbaikan yang tersedia + pengecualian admin. */
export async function remediationReport(workspaceId: string) {
  const [report, state] = await Promise.all([healthReport(workspaceId), loadHealthState(workspaceId)]);
  const pending = await pendingPermissions(workspaceId);
  const fixable = pending.filter((p) => p.fixable.length);
  const retentionOff = (await Promise.all(Object.keys(RETENTION_SUGGESTION).map((k) => settings.get(workspaceId, k)))).every((v) => Number(v) === 0);
  const findings: (Finding & { risk: 'low' | 'medium' | 'high' | null; actionable: boolean })[] = report.findings.map((f) => ({ ...f, risk: null, actionable: false }));
  for (const f of findings) {
    if (f.id === 'role-stale-perms') Object.assign(f, { risk: 'low', actionable: true });
    else if (f.id === 'perm-review-pending') {
      Object.assign(f, { risk: 'medium', actionable: true });
      if (fixable.length) f.fix = { id: 'apply_role_defaults', label: `Terapkan bawaan ke peran sistem (${fixable.length} izin)` };
    } else if (f.level === 'error' || f.id === 'auto-model-missing') Object.assign(f, { risk: 'high', actionable: true });
  }
  if (retentionOff) findings.push({ id: 'retention-off', level: 'info', area: 'data', title: 'Retensi tugas, tiket & booking belum aktif', detail: 'Data lama menumpuk selamanya. Saran: tugas & tiket selesai 365 hari, booking lewat 180 hari (bisa diubah di Konfigurasi → Retensi).', fix: { id: 'enable_retention', label: 'Aktifkan saran retensi' }, risk: 'medium', actionable: true });
  const visible = findings.filter((f) => !state.dismissed[f.id]);
  const dismissed = findings.filter((f) => state.dismissed[f.id]).map((f) => ({ id: f.id, title: f.title, ...state.dismissed[f.id]! }));
  const status = visible.some((f) => f.level === 'error') ? 'error' : visible.some((f) => f.level === 'warn') ? 'warn' : 'ok';
  return { ...report, status, findings: visible, dismissed, requests: state.requests, autoFixed: state.autoFixed.slice(-10), lastRun: state.lastRun };
}

export async function runFix(me: AuthUser, id: FixId): Promise<number> {
  let changed = 0;
  if (id === 'clean_stale_permissions') changed = await cleanStaleRolePermissions(me);
  else if (id === 'apply_role_defaults') {
    const keys = (await pendingPermissions(me.workspaceId)).filter((p) => p.fixable.length).map((p) => p.key);
    changed = keys.length ? (await applyDefaultsToSystemRoles(me, keys)).length : 0;
  } else if (id === 'enable_retention') {
    const r = await settings.set(me.workspaceId, { ...RETENTION_SUGGESTION }, { id: me.id, name: me.name });
    changed = r.changes?.length ?? 0;
  }
  await audit(me, 'system.health_fix', 'system', null, id, { changed, risk: FIX_RISK[id] });
  return changed;
}

export async function dismissFinding(me: AuthUser, id: string, note: string) {
  const st = await loadHealthState(me.workspaceId);
  st.dismissed[id] = { by: me.name ?? 'admin', at: new Date().toISOString(), note: note.slice(0, 200) };
  await saveHealthState(me.workspaceId, st);
  await audit(me, 'system.health_dismiss', 'system', null, note.slice(0, 200), { finding: id });
}
export async function restoreFinding(me: AuthUser, id: string) {
  const st = await loadHealthState(me.workspaceId);
  delete st.dismissed[id];
  await saveHealthState(me.workspaceId, st);
}

/** Permintaan perbaikan untuk pengembang: teks siap tempel (mis. ke sesi Claude Code). Tidak pernah mengubah kode. */
export async function createRequest(me: AuthUser, key: string, title: string, text: string) {
  const st = await loadHealthState(me.workspaceId);
  if (st.requests.some((r) => r.key === key && !r.done)) return st.requests.find((r) => r.key === key && !r.done)!;
  const r = { id: randomUUID(), key: key.slice(0, 120), title: title.slice(0, 200), text: text.slice(0, 4000), createdAt: new Date().toISOString(), done: false };
  st.requests = [...st.requests, r].slice(-50);
  await saveHealthState(me.workspaceId, st);
  await audit(me, 'system.health_request', 'system', r.id, null, { key });
  return r;
}
export async function setRequestDone(me: AuthUser, id: string, done: boolean) {
  const st = await loadHealthState(me.workspaceId);
  st.requests = st.requests.map((r) => (r.id === id ? { ...r, done } : r));
  await saveHealthState(me.workspaceId, st);
}

/** Satu putaran pemeriksaan untuk satu workspace: perbaikan risiko rendah otomatis, lalu beri tahu admin hanya temuan BARU. */
export async function healthCycle(workspaceId: string) {
  if (!(await settings.get(workspaceId, 'health.dailyCheck'))) return { skipped: true as const };
  let rep = await remediationReport(workspaceId);
  const st = await loadHealthState(workspaceId);
  if (await settings.get(workspaceId, 'health.autoFixLow')) {
    for (const f of rep.findings.filter((x) => x.fix && x.risk === 'low')) {
      const changed = await runFix(SYSTEM(workspaceId), f.fix!.id as FixId).catch((err) => (log.error({ err }, 'perbaikan otomatis gagal'), 0));
      st.autoFixed = [...st.autoFixed, { id: f.fix!.id, at: new Date().toISOString(), changed }].slice(-30);
    }
    rep = await remediationReport(workspaceId);
  }
  const current = rep.findings.filter((f) => f.actionable && f.level !== 'info').map((f) => f.id);
  const fresh = current.filter((id) => !st.notified.includes(id));
  if (fresh.length) {
    const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.role, 'admin'), eq(users.active, true)));
    await notify({ workspaceId, type: 'health.new', userIds: admins.map((a) => a.id), title: `${fresh.length} temuan baru di Kesehatan izin & integrasi`, body: rep.findings.filter((f) => fresh.includes(f.id)).map((f) => f.title).slice(0, 3).join('; '), link: '/settings/health', groupKey: 'health.new' }).catch((err) => log.warn({ err }, 'notifikasi kesehatan gagal'));
  }
  st.notified = current;
  st.lastRun = new Date().toISOString();
  await saveHealthState(workspaceId, st);
  return { skipped: false as const, findings: current.length, notified: fresh.length };
}

export function startHealthWatch() {
  const run = async () => {
    for (const w of await db.select({ id: workspaces.id }).from(workspaces)) await healthCycle(w.id).catch((err) => log.error({ err, workspaceId: w.id }, 'pemeriksaan kesehatan gagal'));
  };
  setTimeout(() => void run(), 3 * 60_000);
  setInterval(() => void run(), 24 * 3600_000);
}
