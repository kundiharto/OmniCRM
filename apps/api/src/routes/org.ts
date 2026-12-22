import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { channels, divisions, roles, teams, users, workspaces } from '@omni/db';
import { ALL_PERMISSIONS, CHANNEL_ACCESS, DATA_SCOPES, MASKABLE_FIELDS, ROLE_TEMPLATES, defaultPermissions, type Permission } from '@omni/shared';
import { can, effectiveRole, requirePerm, requireUser, securityPolicy, type AuthUser } from '../auth.ts';
import { HttpError, db, isUniqueViolation, hintError } from '../context.ts';
import { refreshAccess } from '../realtime.ts';
import { audit } from '../services/audit.ts';
import { assertGrantable, ensureSystemRoles, isAdmin } from '../services/org.ts';
import { addressSchema, resolveAddress } from '../services/address.ts';

/** Struktur organisasi, peran & izin, dan kebijakan keamanan (ADR-0027). */
const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName });
const idOf = (req: FastifyRequest) => z.string().uuid('ID tidak valid').parse((req.params as { id: string }).id);

const roleBody = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().trim().max(200).nullable().default(null),
  baseRole: z.enum(['supervisor', 'agent']).default('agent'),
  level: z.number().int().min(1).max(99),
  permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(ALL_PERMISSIONS.length),
  dataScope: z.enum(DATA_SCOPES),
  includeUnassigned: z.boolean().default(true),
  channelAccess: z.enum(CHANNEL_ACCESS),
  channelIds: z.array(z.string().uuid()).max(200).default([]),
  maskedFields: z.array(z.enum(MASKABLE_FIELDS)).default([]),
});

const divisionBody = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  headUserId: z.string().uuid().nullable().optional(),
});

const policyBody = z.object({
  minPasswordLength: z.number().int().min(8).max(64),
  requireUppercase: z.boolean(),
  requireNumber: z.boolean(),
  requireSymbol: z.boolean(),
  passwordExpiryDays: z.number().int().min(0).max(730),
  require2fa: z.enum(['none', 'admins', 'all']),
  sessionDays: z.number().int().min(1).max(90),
  idleTimeoutMinutes: z.number().int().min(0).max(10080),
  maxSessionsPerUser: z.number().int().min(0).max(50),
});

async function loadRole(me: AuthUser, id: string) {
  const [r] = await db.select().from(roles).where(and(eq(roles.id, id), eq(roles.workspaceId, me.workspaceId)));
  if (!r) throw new HttpError(404, 'Peran tidak ditemukan');
  return r;
}

const summary = (r: typeof roles.$inferSelect) => {
  const e = effectiveRole(r, r.baseRole);
  return { name: e.name, level: e.level, permissions: e.permissions, dataScope: e.dataScope, includeUnassigned: e.includeUnassigned, channelAccess: e.channelAccess, channelIds: e.channelIds, maskedFields: e.maskedFields };
};

async function assertChannels(workspaceId: string, ids: string[]) {
  if (!ids.length) return;
  const rows = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.workspaceId, workspaceId), inArray(channels.id, ids)));
  if (rows.length !== new Set(ids).size) throw new HttpError(400, 'Channel tidak ditemukan');
}

async function insertRole(me: AuthUser, values: z.infer<typeof roleBody>) {
  try {
    const [row] = await db.insert(roles).values({ ...values, workspaceId: me.workspaceId }).returning();
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'Nama peran sudah dipakai');
    throw err;
  }
}

async function assertDivisionRefs(me: AuthUser, divisionId: string | null, b: { parentId?: string | null; headUserId?: string | null }) {
  if (b.parentId) {
    let cursor: string | null = b.parentId;
    for (let i = 0; cursor && i < 100; i++) {
      if (cursor === divisionId) throw new HttpError(400, 'Divisi induk tidak boleh divisi itu sendiri atau turunannya');
      const [p]: { parentId: string | null }[] = await db.select({ parentId: divisions.parentId }).from(divisions).where(and(eq(divisions.id, cursor), eq(divisions.workspaceId, me.workspaceId)));
      if (!p) throw new HttpError(400, 'Divisi induk tidak ditemukan');
      cursor = p.parentId;
    }
  }
  if (b.headUserId) {
    if (b.headUserId === me.id && !isAdmin(me)) throw new HttpError(403, 'Anda tidak dapat menunjuk diri sendiri sebagai kepala divisi');
    const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, b.headUserId), eq(users.workspaceId, me.workspaceId), eq(users.active, true)));
    if (!u) throw new HttpError(400, 'Kepala divisi tidak ditemukan');
  }
}

export async function orgRoutes(app: FastifyInstance) {
  // ── Divisi ──
  app.get('/org/divisions', async (req) => {
    const me = requirePerm(req, 'users.view');
    const [rows, members, ts] = await Promise.all([
      db.select().from(divisions).where(eq(divisions.workspaceId, me.workspaceId)).orderBy(asc(divisions.name)),
      db.select({ id: users.id, name: users.name, jobTitle: users.jobTitle, divisionId: users.divisionId, managerId: users.managerId, active: users.active }).from(users).where(eq(users.workspaceId, me.workspaceId)).orderBy(asc(users.name)),
      db.select({ id: teams.id, name: teams.name, divisionId: teams.divisionId }).from(teams).where(eq(teams.workspaceId, me.workspaceId)),
    ]);
    return {
      divisions: rows.map((d) => ({ ...d, memberIds: members.filter((m) => m.divisionId === d.id).map((m) => m.id), teams: ts.filter((t) => t.divisionId === d.id) })),
      people: members,
    };
  });

  app.post('/org/divisions', async (req) => {
    const me = requirePerm(req, 'users.divisions');
    const b = divisionBody.parse(req.body);
    await assertDivisionRefs(me, null, b);
    const [d] = await db.insert(divisions).values({ ...b, workspaceId: me.workspaceId }).returning();
    await audit(actor(me), 'division.create', 'division', d!.id, null, b, req.ip);
    await refreshAccess(me.workspaceId);
    return d;
  });

  app.patch('/org/divisions/:id', async (req) => {
    const me = requirePerm(req, 'users.divisions');
    const b = divisionBody.partial().parse(req.body);
    const [before] = await db.select().from(divisions).where(and(eq(divisions.id, idOf(req)), eq(divisions.workspaceId, me.workspaceId)));
    if (!before) throw new HttpError(404, 'Divisi tidak ditemukan');
    await assertDivisionRefs(me, before.id, b);
    if (Object.keys(b).length) await db.update(divisions).set(b).where(eq(divisions.id, before.id));
    await audit(actor(me), 'division.update', 'division', before.id, null, { before: { name: before.name, parentId: before.parentId, headUserId: before.headUserId }, after: b }, req.ip);
    await refreshAccess(me.workspaceId);
    return { ok: true };
  });

  /** Hapus divisi: sub-divisi & anggota naik ke divisi induk. */
  app.delete('/org/divisions/:id', async (req) => {
    const me = requirePerm(req, 'users.divisions');
    const [d] = await db.select().from(divisions).where(and(eq(divisions.id, idOf(req)), eq(divisions.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(404, 'Divisi tidak ditemukan');
    await db.transaction(async (tx) => {
      await tx.update(divisions).set({ parentId: d.parentId }).where(eq(divisions.parentId, d.id));
      await tx.update(users).set({ divisionId: d.parentId }).where(eq(users.divisionId, d.id));
      await tx.update(teams).set({ divisionId: d.parentId }).where(eq(teams.divisionId, d.id));
      await tx.delete(divisions).where(eq(divisions.id, d.id));
    });
    await audit(actor(me), 'division.delete', 'division', d.id, null, { name: d.name, parentId: d.parentId }, req.ip);
    await refreshAccess(me.workspaceId);
    return { ok: true };
  });

  /** Tetapkan anggota divisi (satu user hanya di satu divisi). */
  app.put('/org/divisions/:id/members', async (req) => {
    const me = requirePerm(req, 'users.divisions');
    const { userIds } = z.object({ userIds: z.array(z.string().uuid()).max(500) }).parse(req.body);
    const [d] = await db.select().from(divisions).where(and(eq(divisions.id, idOf(req)), eq(divisions.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(404, 'Divisi tidak ditemukan');
    const before = (await db.select({ id: users.id }).from(users).where(eq(users.divisionId, d.id))).map((u) => u.id);
    if (!isAdmin(me) && before.includes(me.id) !== userIds.includes(me.id)) throw new HttpError(403, 'Anda tidak dapat memindahkan diri sendiri');
    await db.transaction(async (tx) => {
      await tx.update(users).set({ divisionId: null }).where(eq(users.divisionId, d.id));
      if (userIds.length) await tx.update(users).set({ divisionId: d.id }).where(and(eq(users.workspaceId, me.workspaceId), inArray(users.id, userIds)));
    });
    await audit(actor(me), 'division.members', 'division', d.id, null, { added: userIds.filter((i) => !before.includes(i)), removed: before.filter((i) => !userIds.includes(i)) }, req.ip);
    await refreshAccess(me.workspaceId);
    return { ok: true };
  });

  // ── Peran & izin ──
  app.get('/org/roles', async (req) => {
    const me = requireUser(req);
    if (!can(me, 'users.roles') && !can(me, 'users.manage')) throw new HttpError(403, 'Akses ditolak');
    await ensureSystemRoles(me.workspaceId);
    const [rows, used] = await Promise.all([
      db.select().from(roles).where(eq(roles.workspaceId, me.workspaceId)),
      db.select({ roleId: users.roleId, n: count() }).from(users).where(eq(users.workspaceId, me.workspaceId)).groupBy(users.roleId),
    ]);
    return {
      roles: rows
        .map((r) => {
          const e = effectiveRole(r, r.baseRole);
          let grantable = true;
          try {
            assertGrantable(me, e);
          } catch {
            grantable = false;
          }
          return {
            ...summary(r),
            id: r.id,
            description: r.description,
            baseRole: r.baseRole,
            system: r.key,
            locked: r.key === 'admin',
            customized: !!r.key && r.permissions !== null,
            userCount: Number(used.find((u) => u.roleId === r.id)?.n ?? 0),
            grantable,
            editable: r.key !== 'admin' && grantable && (isAdmin(me) || r.id !== me.roleId),
          };
        })
        .sort((a, b) => b.level - a.level || a.name.localeCompare(b.name)),
      templates: ROLE_TEMPLATES,
    };
  });

  app.post('/org/roles', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const b = roleBody.parse(req.body);
    assertGrantable(me, b);
    await assertChannels(me.workspaceId, b.channelIds);
    await ensureSystemRoles(me.workspaceId);
    const row = await insertRole(me, b);
    await audit(actor(me), 'role.create', 'role', row.id, null, summary(row), req.ip);
    return { id: row.id };
  });

  app.put('/org/roles/:id', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const before = await loadRole(me, idOf(req));
    if (before.key === 'admin') throw new HttpError(400, 'Peran Admin tidak dapat diubah (mencegah workspace terkunci)');
    if (!isAdmin(me)) {
      if (before.id === me.roleId) throw new HttpError(403, 'Anda tidak dapat mengubah peran Anda sendiri');
      assertGrantable(me, effectiveRole(before, before.baseRole));
    }
    const b = roleBody.parse(req.body);
    // Peran sistem: nama, tingkatan, dan peran dasar tetap
    const next = before.key ? { ...b, name: before.name, level: before.level, baseRole: before.baseRole as 'agent', description: before.description } : b;
    assertGrantable(me, next);
    await assertChannels(me.workspaceId, next.channelIds);
    let after: typeof roles.$inferSelect;
    try {
      [after] = (await db.update(roles).set({ ...next, updatedAt: new Date() }).where(eq(roles.id, before.id)).returning()) as [typeof roles.$inferSelect];
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Nama peran sudah dipakai');
      throw err;
    }
    // Peran dasar user mengikuti peran
    await db.update(users).set({ role: after.baseRole }).where(eq(users.roleId, after.id));
    const a = summary(before);
    const z2 = summary(after);
    await audit(actor(me), 'role.update', 'role', after.id, null, {
      name: after.name,
      added: z2.permissions.filter((p) => !a.permissions.includes(p)),
      removed: a.permissions.filter((p) => !z2.permissions.includes(p)),
      before: { ...a, permissions: undefined },
      after: { ...z2, permissions: undefined },
    }, req.ip);
    await refreshAccess(me.workspaceId);
    return { ok: true };
  });

  app.post('/org/roles/:id/duplicate', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const src = await loadRole(me, idOf(req));
    const e = effectiveRole(src, src.baseRole);
    const names = new Set((await db.select({ n: sql<string>`lower(${roles.name})` }).from(roles).where(eq(roles.workspaceId, me.workspaceId))).map((r) => r.n));
    const stem = `${src.name} (salinan)`.slice(0, 36);
    let name = stem;
    for (let i = 2; names.has(name.toLowerCase()); i++) name = `${stem} ${i}`;
    const values = {
      name,
      description: src.description,
      baseRole: e.baseRole === 'admin' ? ('supervisor' as const) : e.baseRole,
      level: Math.min(e.level, 99),
      permissions: e.permissions,
      dataScope: e.dataScope,
      includeUnassigned: e.includeUnassigned,
      channelAccess: e.channelAccess,
      channelIds: e.channelIds,
      maskedFields: e.maskedFields,
    };
    assertGrantable(me, values);
    const row = await insertRole(me, values);
    await audit(actor(me), 'role.duplicate', 'role', row.id, null, { from: src.name, name }, req.ip);
    return { id: row.id };
  });

  /** Kembalikan izin peran sistem ke bawaan. */
  app.post('/org/roles/:id/reset', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const r = await loadRole(me, idOf(req));
    if (!r.key || r.key === 'admin') throw new HttpError(400, 'Hanya untuk peran sistem Supervisor/Agent');
    const defaults = { permissions: null, dataScope: 'workspace', includeUnassigned: true, channelAccess: r.key === 'agent' ? 'assigned' : 'all', channelIds: [], maskedFields: [] };
    assertGrantable(me, { ...effectiveRole(r, r.baseRole), ...defaults, permissions: defaultPermissions(r.baseRole) } as never);
    await db.update(roles).set({ ...defaults, updatedAt: new Date() }).where(eq(roles.id, r.id));
    await audit(actor(me), 'role.reset', 'role', r.id, null, { name: r.name }, req.ip);
    await refreshAccess(me.workspaceId);
    return { ok: true };
  });

  app.delete('/org/roles/:id', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const r = await loadRole(me, idOf(req));
    if (r.key) throw new HttpError(400, 'Peran sistem tidak dapat dihapus');
    assertGrantable(me, effectiveRole(r, r.baseRole));
    const [used] = await db.select({ n: count() }).from(users).where(eq(users.roleId, r.id));
    if (Number(used!.n) > 0) throw hintError(400, 'org.role_in_use', {}, `Peran masih dipakai ${used!.n} user — pindahkan dulu`);
    await db.delete(roles).where(eq(roles.id, r.id));
    await audit(actor(me), 'role.delete', 'role', r.id, null, summary(r), req.ip);
    return { ok: true };
  });

  // ── Alamat usaha (ADR-0029) ──
  app.get('/org/address', async (req) => {
    const me = requireUser(req);
    const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, me.workspaceId));
    return (w?.settings as { address?: unknown } | undefined)?.address ?? null;
  });
  app.put('/org/address', async (req) => {
    const me = requirePerm(req, 'users.policy');
    const address = await resolveAddress(addressSchema.parse(req.body));
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ address })}::jsonb` }).where(eq(workspaces.id, me.workspaceId));
    await audit(actor(me), 'workspace.address', 'workspace', me.workspaceId, null, { after: address }, req.ip);
    return address;
  });

  // ── Kebijakan keamanan ──
  app.get('/org/security-policy', async (req) => securityPolicy(requirePerm(req, 'users.policy').workspaceId));

  app.put('/org/security-policy', async (req) => {
    const me = requirePerm(req, 'users.policy');
    const b = policyBody.parse(req.body);
    const before = await securityPolicy(me.workspaceId);
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ security: b })}::jsonb` }).where(eq(workspaces.id, me.workspaceId));
    await audit(actor(me), 'security.policy', 'workspace', me.workspaceId, null, { before, after: b }, req.ip);
    return { ok: true };
  });
}
