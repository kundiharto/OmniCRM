import { and, eq, sql } from 'drizzle-orm';
import { roles } from '@omni/db';
import { SYSTEM_ROLES, type BaseRole, type RoleShape } from '@omni/shared';
import type { AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';

/** Admin = pemegang peran sistem Admin (peran kustom tidak pernah berperan dasar admin). */
export const isAdmin = (u: AuthUser) => u.role === 'admin';

/** Baris peran sistem untuk workspace baru (migrasi 0024 menangani workspace lama). */
export async function ensureSystemRoles(workspaceId: string) {
  const existing = await db.select({ key: roles.key }).from(roles).where(and(eq(roles.workspaceId, workspaceId)));
  const missing = (['admin', 'supervisor', 'agent'] as BaseRole[]).filter((k) => !existing.some((r) => r.key === k));
  if (missing.length) await db
    .insert(roles)
    .values(
      missing.map((key) => {
        const s = SYSTEM_ROLES[key];
        return { workspaceId, key, name: s.name, description: s.description, baseRole: key, level: s.level, dataScope: s.dataScope, channelAccess: s.channelAccess };
      }),
    )
    .onConflictDoNothing();
  // Tautkan user yang belum punya peran (mis. dibuat oleh seed)
  await db.execute(sql`update users u set role_id = r.id from roles r where u.workspace_id = ${workspaceId} and r.workspace_id = u.workspace_id and r.key = u.role and u.role_id is null`);
}

const SCOPE_RANK = { own: 0, division: 1, division_tree: 2, workspace: 3 };
const CHANNEL_RANK = { assigned: 0, selected: 1, all: 2 };

/** Anti-eskalasi: selain admin, hanya boleh memberi akses yang lebih rendah & tidak melampaui miliknya. */
export function assertGrantable(me: AuthUser, role: RoleShape) {
  if (isAdmin(me)) return;
  const fail = (why: string) => {
    throw new HttpError(403, `Tidak dapat memberikan peran ini: ${why}`);
  };
  if (role.baseRole === 'admin') fail('hanya admin yang boleh menetapkan Admin');
  if (role.level >= me.level) fail(`tingkatannya harus di bawah tingkatan Anda (${me.level})`);
  if (role.permissions.some((p) => !me.permissions.has(p))) fail('memuat izin yang tidak Anda miliki');
  if (SCOPE_RANK[role.dataScope] > SCOPE_RANK[me.dataScope]) fail('cakupan datanya lebih luas dari milik Anda');
  if (CHANNEL_RANK[role.channelAccess] > CHANNEL_RANK[me.channelAccess]) fail('akses channelnya lebih luas dari milik Anda');
  if (role.channelAccess === 'selected' && me.channelAccess !== 'all') fail('daftar channel pilihan hanya boleh diatur pemilik akses semua channel');
  if ([...me.masked].some((f) => !role.maskedFields.includes(f))) fail('membuka bidang yang disamarkan bagi Anda');
}

/**
 * Selain admin, hanya boleh mengelola diri sendiri atau user yang bertingkat lebih rendah DAN aksesnya tidak melampaui
 * milik pengelola — kalau tidak, reset sandi bisa dipakai untuk mengambil alih akses yang lebih luas.
 */
export function assertManageable(me: AuthUser, target: AuthUser) {
  if (isAdmin(me) || target.id === me.id) return;
  if (target.role === 'admin' || target.level >= me.level) throw new HttpError(403, 'Anda hanya dapat mengelola user dengan tingkatan di bawah Anda');
  try {
    assertGrantable(me, {
      baseRole: target.role,
      level: target.level,
      permissions: [...target.permissions],
      dataScope: target.dataScope,
      includeUnassigned: target.includeUnassigned,
      channelAccess: target.channelAccess,
      channelIds: target.channelIds,
      maskedFields: [...target.masked],
    });
  } catch {
    throw new HttpError(403, 'Akses user ini melampaui akses Anda — minta admin yang mengelolanya');
  }
}
