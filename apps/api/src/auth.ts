import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { channelMembers, channels, conversations, roles, sessions, users, workspaces } from '@omni/db';
import { newToken, sha256 } from '@omni/server';
import {
  ALL_PERMISSIONS,
  DEFAULT_SECURITY_POLICY,
  SYSTEM_ROLES,
  defaultPermissions,
  type ChannelAccess,
  type DataScope,
  type MaskableField,
  type Permission,
  type Role,
  type RoleShape,
  type SecurityPolicy,
} from '@omni/shared';
import { HttpError, db } from './context.ts';
import { maskPayload } from './services/masking.ts';

export const SESSION_COOKIE = 'omni_sid';

export interface AuthUser {
  id: string;
  workspaceId: string;
  name: string;
  email: string;
  /** Peran dasar (admin/supervisor/agent) — untuk label & notifikasi. Keputusan akses memakai `permissions`. */
  role: Role;
  roleId: string | null;
  roleName: string;
  level: number;
  permissions: ReadonlySet<Permission>;
  dataScope: DataScope;
  includeUnassigned: boolean;
  channelAccess: ChannelAccess;
  channelIds: string[];
  masked: ReadonlySet<MaskableField>;
  divisionId: string | null;
  /** Wajib diselesaikan sebelum boleh memakai aplikasi */
  pending: 'password' | '2fa' | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
    /** true setelah requireUser/requirePerm — dipakai pemantau rute live (ADR-0041) */
    guarded?: boolean;
  }
}

export const securityPolicyOf = (settings: Record<string, unknown> | null | undefined): SecurityPolicy => ({
  ...DEFAULT_SECURITY_POLICY,
  ...((settings?.security as Partial<SecurityPolicy>) ?? {}),
});

export async function securityPolicy(workspaceId: string) {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return securityPolicyOf(w?.settings);
}

type RoleRow = typeof roles.$inferSelect;

/** Baris peran (atau peran dasar bila belum tertaut) → bentuk efektif. Admin selalu penuh. */
export function effectiveRole(row: RoleRow | null, base: Role): RoleShape & { name: string } {
  if (row ? row.key === 'admin' : base === 'admin') return { ...SYSTEM_ROLES.admin, name: row?.name ?? SYSTEM_ROLES.admin.name };
  if (!row) return SYSTEM_ROLES[base];
  const stored = row.permissions as Permission[] | null;
  return {
    name: row.name,
    baseRole: row.baseRole,
    level: row.level,
    permissions: stored ? stored.filter((p) => ALL_PERMISSIONS.includes(p)) : defaultPermissions(row.baseRole),
    dataScope: row.dataScope as DataScope,
    includeUnassigned: row.includeUnassigned,
    channelAccess: row.channelAccess as ChannelAccess,
    channelIds: row.channelIds,
    maskedFields: row.maskedFields as MaskableField[],
  };
}

export function toAuthUser(u: typeof users.$inferSelect, roleRow: RoleRow | null, policy: SecurityPolicy): AuthUser {
  const r = effectiveRole(roleRow, u.role);
  const expired = policy.passwordExpiryDays > 0 && Date.now() - u.passwordChangedAt.getTime() > policy.passwordExpiryDays * 86400_000;
  const needs2fa = !u.totpEnabledAt && (policy.require2fa === 'all' || (policy.require2fa === 'admins' && r.baseRole === 'admin'));
  return {
    id: u.id,
    workspaceId: u.workspaceId,
    name: u.name,
    email: u.email,
    role: r.baseRole,
    roleId: roleRow?.id ?? null,
    roleName: r.name,
    level: r.level,
    permissions: new Set(r.permissions),
    dataScope: r.dataScope,
    includeUnassigned: r.includeUnassigned,
    channelAccess: r.channelAccess,
    channelIds: r.channelIds,
    masked: new Set(r.maskedFields),
    divisionId: u.divisionId,
    pending: u.mustChangePassword || expired ? 'password' : needs2fa ? '2fa' : null,
  };
}

/** Konteks akses user lain (pratinjau, penugasan otomatis). */
export async function loadUserAccess(userId: string, workspaceId: string): Promise<AuthUser | undefined> {
  const [row] = await db
    .select({ u: users, r: roles, settings: workspaces.settings })
    .from(users)
    .innerJoin(workspaces, eq(workspaces.id, users.workspaceId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  return row ? toAuthUser(row.u, row.r, securityPolicyOf(row.settings)) : undefined;
}

export async function createSession(reply: FastifyReply, userId: string, req: FastifyRequest, policy: SecurityPolicy) {
  const token = newToken();
  await db.insert(sessions).values({
    id: sha256(token),
    userId,
    expiresAt: new Date(Date.now() + policy.sessionDays * 86400_000),
    ip: req.ip,
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
  });
  if (policy.maxSessionsPerUser > 0) {
    await db.execute(sql`delete from sessions where user_id = ${userId} and id not in
      (select id from sessions where user_id = ${userId} order by created_at desc limit ${policy.maxSessionsPerUser})`);
  }
  await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: policy.sessionDays * 86400,
  });
}

export async function destroySession(token: string | undefined) {
  if (token) await db.delete(sessions).where(eq(sessions.id, sha256(token)));
}

export async function userFromToken(token: string | undefined): Promise<AuthUser | undefined> {
  if (!token) return undefined;
  const [row] = await db
    .select({ u: users, r: roles, settings: workspaces.settings, sid: sessions.id, seen: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(workspaces, eq(workspaces.id, users.workspaceId))
    .leftJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(sessions.id, sha256(token)), gt(sessions.expiresAt, new Date()), eq(users.active, true)))
    .limit(1);
  if (!row) return undefined;
  const policy = securityPolicyOf(row.settings);
  const idle = Date.now() - row.seen.getTime();
  if (policy.idleTimeoutMinutes > 0 && idle > policy.idleTimeoutMinutes * 60_000) {
    await db.delete(sessions).where(eq(sessions.id, row.sid));
    return undefined;
  }
  if (idle > 60_000) await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, row.sid));
  return toAuthUser(row.u, row.r, policy);
}

/** Respons berisi data staf sendiri (bukan pelanggan) tidak disamarkan. */
const UNMASKED = /^\/api\/(me|users|org|auth)(\/|\?|$)/;

/**
 * Pelaku panggilan internal dari /api/v1 (ADR-0049): hanya bisa diisi dari dalam proses (AsyncLocalStorage), tidak dari
 * header/cookie, sehingga rute internal memakai izin, cakupan data, dan audit yang sama seperti pemakaian lewat UI.
 */
export const internalActor = new AsyncLocalStorage<AuthUser>();
/** Pengaman kedua: rahasia per proses yang harus ikut di panggilan internal, sehingga permintaan dari jaringan tidak pernah memakai konteks itu. */
export const INTERNAL_CALL = randomUUID();

export function registerAuth(app: FastifyInstance) {
  app.decorateRequest('user', undefined);
  app.addHook('preHandler', async (req) => {
    const actor = req.headers['x-internal-call'] === INTERNAL_CALL ? internalActor.getStore() : undefined;
    req.user = actor ?? (await userFromToken(req.cookies[SESSION_COOKIE]));
  });
  // Penyamaran bidang sensitif diterapkan terpusat pada semua respons (ADR-0027)
  app.addHook('preSerialization', async (req, _reply, payload) => {
    const masked = req.user?.masked;
    return masked?.size && !UNMASKED.test(req.url) ? maskPayload(payload, masked) : payload;
  });
}

/** Rute yang tetap boleh dipakai saat wajib ganti sandi / aktifkan 2FA. */
const PENDING_ALLOWED = new Set(['/api/me', '/api/me/password', '/api/me/2fa/setup', '/api/me/2fa/enable', '/api/auth/logout']);

export function requireUser(req: FastifyRequest): AuthUser {
  req.guarded = true;
  const user = req.user;
  if (!user) throw new HttpError(401, 'Silakan login');
  if (user.pending && !PENDING_ALLOWED.has(req.routeOptions.url ?? '')) {
    throw new HttpError(403, user.pending === 'password' ? 'Anda wajib mengganti password dulu' : 'Anda wajib mengaktifkan verifikasi 2 langkah dulu');
  }
  return user;
}

export const can = (u: AuthUser, permission: Permission) => u.permissions.has(permission);

/** Satu-satunya penjaga izin untuk route (ADR-0027). */
export function requirePerm(req: FastifyRequest, ...permissions: Permission[]): AuthUser {
  const user = requireUser(req);
  for (const p of permissions) if (!can(user, p)) throw new HttpError(403, 'Akses ditolak: peran Anda tidak punya izin ini');
  return user;
}

export function assertPerm(user: AuthUser, permission: Permission) {
  if (!can(user, permission)) throw new HttpError(403, 'Akses ditolak: peran Anda tidak punya izin ini');
}

/** Channel yang boleh diakses user, sesuai `channelAccess` perannya. */
export async function visibleChannelIds(user: AuthUser): Promise<string[]> {
  if (user.channelAccess === 'all' || user.channelAccess === 'selected') {
    const rows = await db.select({ id: channels.id }).from(channels).where(eq(channels.workspaceId, user.workspaceId));
    const ids = rows.map((r) => r.id);
    return user.channelAccess === 'all' ? ids : ids.filter((id) => user.channelIds.includes(id));
  }
  const rows = await db
    .select({ id: channelMembers.channelId })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(and(eq(channelMembers.userId, user.id), eq(channels.workspaceId, user.workspaceId)));
  return rows.map((r) => r.id);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadAccessibleConversation(user: AuthUser, conversationId: string) {
  assertPerm(user, 'inbox.view');
  if (!UUID.test(conversationId)) throw new HttpError(404, 'Percakapan tidak ditemukan');
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, user.workspaceId)))
    .limit(1);
  if (!conv || (conv.deletedAt && !can(user, 'governance.trash_manage'))) throw new HttpError(404, 'Percakapan tidak ditemukan');
  if (user.channelAccess !== 'all' && !(await visibleChannelIds(user)).includes(conv.channelId)) throw new HttpError(403, 'Akses ditolak');
  const { assigneeInScope } = await import('./services/scope.ts');
  if (!(await assigneeInScope(user, conv.assigneeId))) throw new HttpError(403, 'Percakapan ini di luar cakupan data Anda');
  return conv;
}
