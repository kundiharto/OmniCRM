import { and, eq, inArray, sql } from 'drizzle-orm';
import { roles, users, workspaces } from '@omni/db';
import { ALL_PERMISSIONS, PERMISSION_DEFAULT, PERMISSION_MODULES, defaultPermissions, type Permission } from '@omni/shared';
import { effectiveRole, type AuthUser } from '../auth.ts';
import { db, log } from '../context.ts';
import { audit } from './audit.ts';
import { notify } from './notifications.ts';

/**
 * Sinkronisasi katalog izin (ADR-0041). Setiap boot (setelah migrasi) katalog izin di kode dibandingkan dengan
 * yang sudah "dikenal" tiap workspace (`workspaces.settings.permissionReview.known`):
 *  - workspace baru / pertama kali: semua izin yang ada dianggap dikenal (tanpa kebisingan);
 *  - izin BARU → masuk daftar "perlu ditinjau" + admin diberi tahu (notifikasi `permission.new`).
 * Aturan akses izin baru (tidak berubah, hanya dijelaskan): admin selalu penuh; peran sistem yang belum pernah diubah
 * mengikuti tingkat bawaan izin (g/s/a); peran sistem yang sudah diubah & SEMUA peran kustom TIDAK mendapatkannya
 * (deny-by-default) sampai admin menetapkannya di matriks.
 */
export interface ReviewState {
  known: string[];
  pending: { key: string; since: string }[];
}

const KEY = 'permissionReview';

async function loadState(workspaceId: string): Promise<ReviewState | null> {
  const [w] = await db.select({ s: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const v = (w?.s as Record<string, unknown> | undefined)?.[KEY] as ReviewState | undefined;
  return v && Array.isArray(v.known) ? { known: v.known, pending: Array.isArray(v.pending) ? v.pending : [] } : null;
}

async function saveState(workspaceId: string, state: ReviewState) {
  await db.execute(sql`update workspaces set settings = jsonb_set(coalesce(settings, '{}'::jsonb), ${`{${KEY}}`}::text[], ${JSON.stringify(state)}::jsonb, true) where id = ${workspaceId}`);
}

const labelOf = (perm: string) => {
  const [m, a] = perm.split('.') as [string, string];
  const mod = (PERMISSION_MODULES as Record<string, { label: string; actions: Record<string, [string, string]> }>)[m];
  return { module: mod?.label ?? m, action: mod?.actions[a]?.[0] ?? a };
};

export interface SyncResult { baselined: boolean; added: string[]; removed: string[]; state: ReviewState }

/** Hitung & simpan selisih katalog untuk satu workspace. `notifyAdmins` mati di tes. */
export async function syncWorkspaceCatalog(workspaceId: string, opts: { notifyAdmins?: boolean; now?: Date } = {}): Promise<SyncResult> {
  const state = await loadState(workspaceId);
  const all = [...ALL_PERMISSIONS] as string[];
  if (!state) {
    const fresh = { known: all, pending: [] };
    await saveState(workspaceId, fresh);
    return { baselined: true, added: [], removed: [], state: fresh };
  }
  const known = new Set(state.known);
  const added = all.filter((p) => !known.has(p));
  const removed = state.known.filter((p) => !all.includes(p));
  if (!added.length && !removed.length) return { baselined: false, added, removed, state };
  const since = (opts.now ?? new Date()).toISOString();
  const next: ReviewState = {
    known: all,
    pending: [...state.pending.filter((p) => all.includes(p.key)), ...added.map((key) => ({ key, since }))],
  };
  await saveState(workspaceId, next);
  if (added.length && opts.notifyAdmins !== false) {
    const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.role, 'admin'), eq(users.active, true)));
    const sample = added.slice(0, 3).map((p) => labelOf(p).action).join('; ');
    await notify({
      workspaceId,
      type: 'permission.new',
      userIds: admins.map((a) => a.id),
      title: `${added.length} izin baru perlu ditinjau di Peran & izin`,
      body: `${sample}${added.length > 3 ? ', …' : ''}. Peran kustom belum mendapatkannya (aman secara bawaan).`,
      link: '/settings/roles?review=1',
      groupKey: 'permission.new',
    }).catch((err) => log.warn({ err }, 'notifikasi izin baru gagal'));
  }
  return { baselined: false, added, removed, state: next };
}

/** Dipanggil saat boot: semua workspace. */
export async function syncPermissionCatalog() {
  const rows = await db.select({ id: workspaces.id }).from(workspaces);
  let added = 0;
  for (const w of rows) {
    try {
      added += (await syncWorkspaceCatalog(w.id)).added.length;
    } catch (err) {
      log.error({ err, workspaceId: w.id }, 'sinkron katalog izin gagal');
    }
  }
  log.info({ workspaces: rows.length, permissionsAdded: added }, 'katalog izin disinkronkan');
}

export interface PendingPermission {
  key: string;
  module: string;
  moduleKey: string;
  label: string;
  /** Bawaan katalog: g = semua peran sistem, s = admin & supervisor, a = admin saja */
  tier: 'g' | 's' | 'a';
  since: string;
  /** Peran yang SUDAH memilikinya */
  holders: string[];
  /** Peran sistem yang diubah admin & seharusnya mendapatkannya menurut tingkat bawaan (bisa diterapkan satu klik) */
  fixable: { id: string; name: string }[];
  /** Peran yang belum memilikinya dan sengaja tidak diubah otomatis (kustom) */
  customWithout: number;
}

export async function pendingPermissions(workspaceId: string): Promise<PendingPermission[]> {
  let state = await loadState(workspaceId);
  if (!state) state = (await syncWorkspaceCatalog(workspaceId, { notifyAdmins: false })).state;
  if (!state.pending.length) return [];
  const rows = await db.select().from(roles).where(eq(roles.workspaceId, workspaceId));
  return state.pending
    .filter((p) => ALL_PERMISSIONS.includes(p.key as Permission))
    .map((p) => {
      const perm = p.key as Permission;
      const tier = PERMISSION_DEFAULT[perm];
      const holders: string[] = [];
      const fixable: { id: string; name: string }[] = [];
      let customWithout = 0;
      for (const r of rows) {
        const e = effectiveRole(r, r.baseRole);
        if (e.permissions.includes(perm)) holders.push(e.name);
        else if (r.key && r.key !== 'admin' && defaultPermissions(r.baseRole).includes(perm)) fixable.push({ id: r.id, name: r.name });
        else customWithout += 1;
      }
      const l = labelOf(p.key);
      return { key: p.key, module: l.module, moduleKey: p.key.split('.')[0]!, label: l.action, tier, since: p.since, holders, fixable, customWithout };
    });
}

export async function acknowledgePermissions(me: AuthUser, keys: string[] | 'all') {
  const state = await loadState(me.workspaceId);
  if (!state) return 0;
  const drop = new Set(keys === 'all' ? state.pending.map((p) => p.key) : keys);
  const remaining = state.pending.filter((p) => !drop.has(p.key));
  const n = state.pending.length - remaining.length;
  if (n) {
    await saveState(me.workspaceId, { ...state, pending: remaining });
    await audit(me, 'permission.reviewed', 'permission', null, null, { keys: [...drop] });
  }
  return n;
}

/**
 * Terapkan tingkat bawaan izin baru ke peran SISTEM (Supervisor/Agent) yang sudah diubah admin.
 * Peran kustom tidak pernah disentuh. Non-admin hanya boleh memberikan izin yang ia miliki sendiri.
 */
export async function applyDefaultsToSystemRoles(me: AuthUser, keys: string[]) {
  const pending = (await pendingPermissions(me.workspaceId)).filter((p) => keys.includes(p.key));
  const changes = new Map<string, string[]>();
  for (const p of pending) {
    if (me.role !== 'admin' && !me.permissions.has(p.key as Permission)) continue;
    for (const r of p.fixable) changes.set(r.id, [...(changes.get(r.id) ?? []), p.key]);
  }
  for (const [roleId, add] of changes) {
    const [r] = await db.select().from(roles).where(and(eq(roles.id, roleId), eq(roles.workspaceId, me.workspaceId)));
    if (!r?.permissions) continue;
    await db.update(roles).set({ permissions: [...new Set([...r.permissions, ...add])], updatedAt: new Date() }).where(eq(roles.id, roleId));
    await audit(me, 'role.permissions_defaults_applied', 'role', roleId, null, { added: add, role: r.name });
  }
  return [...changes].map(([id, added]) => ({ id, added }));
}

/** Kunci izin yang sudah tidak ada di katalog tetapi masih tersimpan di peran (aman dibersihkan: tak berefek ke akses). */
export async function staleRolePermissions(workspaceId: string) {
  const rows = await db.select({ id: roles.id, name: roles.name, permissions: roles.permissions }).from(roles).where(eq(roles.workspaceId, workspaceId));
  return rows.map((r) => ({ id: r.id, name: r.name, stale: (r.permissions ?? []).filter((p) => !ALL_PERMISSIONS.includes(p as Permission)) })).filter((r) => r.stale.length);
}

export async function cleanStaleRolePermissions(me: AuthUser) {
  const stale = await staleRolePermissions(me.workspaceId);
  for (const r of stale) {
    const [row] = await db.select({ p: roles.permissions }).from(roles).where(eq(roles.id, r.id));
    await db.update(roles).set({ permissions: (row?.p ?? []).filter((p) => ALL_PERMISSIONS.includes(p as Permission)) }).where(inArray(roles.id, [r.id]));
  }
  if (stale.length) await audit(me, 'role.permissions_cleaned', 'role', null, null, { roles: stale.map((s) => ({ name: s.name, removed: s.stale })) });
  return stale.length;
}
