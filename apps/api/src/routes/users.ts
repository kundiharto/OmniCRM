import { and, asc, count, desc, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { channelMembers, channels, contacts, conversations, deals, divisions, roles, sessions, tasks, teamMembers, teams, users } from '@omni/db';
import { hashPassword, newToken, sha256 } from '@omni/server';
import { PERMISSION_MODULES, isWithinWorkHours, passwordProblems, type Permission } from '@omni/shared';
import { can, effectiveRole, loadUserAccess, requirePerm, securityPolicy, toAuthUser, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db, isUniqueViolation, settings } from '../context.ts';
import { disconnectUser, isUserOnline, refreshAccess } from '../realtime.ts';
import { audit } from '../services/audit.ts';
import { assertGrantable, assertManageable, ensureSystemRoles, isAdmin } from '../services/org.ts';
import { contactScope, conversationScope, ownerScope, scopeUserIds, taskScope } from '../services/scope.ts';

// Masa berlaku undangan: menu Konfigurasi (team.inviteHours)
const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName });
const idOf = (req: FastifyRequest) => z.string().uuid('ID tidak valid').parse((req.params as { id: string }).id);

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Jam format HH:MM');
export const workHoursSchema = z.object({
  timezone: z.string().min(3).max(60).refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Zona waktu tidak dikenal'),
  days: z.record(z.string().regex(/^[0-6]$/), z.tuple([time, time]).nullable()),
});

const userFields = {
  name: z.string().trim().min(1).max(80),
  /** Peran dasar lama — masih diterima; `roleId` lebih diutamakan */
  role: z.enum(['admin', 'supervisor', 'agent']),
  roleId: z.string().uuid(),
  divisionId: z.string().uuid().nullable(),
  managerId: z.string().uuid().nullable(),
  jobTitle: z.string().trim().max(80).nullable(),
  maxConcurrentChats: z.number().int().min(1).max(500),
  seniority: z.enum(['junior', 'regular', 'senior']),
  workHours: workHoursSchema.nullable(),
  channelIds: z.array(z.string().uuid()).max(200),
  teamIds: z.array(z.string().uuid()).max(100),
};
const createBody = z.object(userFields).partial().extend({ name: userFields.name, email: z.email(), password: z.string().max(200).optional() });
const patchBody = z.object(userFields).partial().extend({ active: z.boolean().optional(), password: z.string().max(200).optional(), releaseChats: z.boolean().optional() });

async function assertPassword(workspaceId: string, password: string) {
  const problems = passwordProblems(password, await securityPolicy(workspaceId));
  if (problems.length) throw new HttpError(400, `Password ${problems.join(', ')}`);
}

async function resolveRole(me: AuthUser, roleId: string | undefined, base: 'admin' | 'supervisor' | 'agent' | undefined) {
  await ensureSystemRoles(me.workspaceId);
  const [row] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.workspaceId, me.workspaceId), roleId ? eq(roles.id, roleId) : eq(roles.key, base ?? 'agent')));
  if (!row) throw new HttpError(400, 'Peran tidak ditemukan');
  assertGrantable(me, effectiveRole(row, row.baseRole));
  return row;
}

/** Pastikan divisi, atasan, channel, dan tim milik workspace ini; cegah lingkaran garis pelaporan. */
async function assertRefs(me: AuthUser, userId: string | null, b: { divisionId?: string | null; managerId?: string | null; channelIds?: string[]; teamIds?: string[] }) {
  if (b.divisionId) {
    const [d] = await db.select({ id: divisions.id }).from(divisions).where(and(eq(divisions.id, b.divisionId), eq(divisions.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(400, 'Divisi tidak ditemukan');
  }
  if (b.managerId) {
    let cursor: string | null = b.managerId;
    for (let i = 0; cursor && i < 100; i++) {
      if (cursor === userId) throw new HttpError(400, 'Garis pelaporan tidak boleh melingkar (atasan tidak boleh bawahannya sendiri)');
      const [m]: { managerId: string | null }[] = await db.select({ managerId: users.managerId }).from(users).where(and(eq(users.id, cursor), eq(users.workspaceId, me.workspaceId)));
      if (!m) throw new HttpError(400, 'Atasan tidak ditemukan');
      cursor = m.managerId;
    }
  }
  if (b.channelIds?.length) {
    const allowed = new Set(isAdmin(me) ? (await db.select({ id: channels.id }).from(channels).where(eq(channels.workspaceId, me.workspaceId))).map((c) => c.id) : await visibleChannelIds(me));
    if (b.channelIds.some((c) => !allowed.has(c))) throw new HttpError(403, 'Ada channel yang tidak boleh Anda berikan');
  }
  if (b.teamIds?.length) {
    const rows = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, me.workspaceId), inArray(teams.id, b.teamIds)));
    if (rows.length !== new Set(b.teamIds).size) throw new HttpError(400, 'Tim tidak ditemukan');
  }
}

async function saveMemberships(userId: string, b: { channelIds?: string[]; teamIds?: string[] }) {
  if (b.channelIds) {
    await db.delete(channelMembers).where(eq(channelMembers.userId, userId));
    if (b.channelIds.length) await db.insert(channelMembers).values(b.channelIds.map((channelId) => ({ channelId, userId }))).onConflictDoNothing();
  }
  if (b.teamIds) {
    await db.delete(teamMembers).where(eq(teamMembers.userId, userId));
    if (b.teamIds.length) await db.insert(teamMembers).values(b.teamIds.map((teamId) => ({ teamId, userId }))).onConflictDoNothing();
  }
}

async function issueInvite(userId: string, workspaceId: string) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + (await settings.get(workspaceId, 'team.inviteHours')) * 3600_000);
  await db.update(users).set({ inviteTokenHash: sha256(token), inviteExpiresAt: expiresAt }).where(eq(users.id, userId));
  return { inviteToken: token, expiresAt };
}

async function target(me: AuthUser, id: string) {
  const access = await loadUserAccess(id, me.workspaceId);
  if (!access) throw new HttpError(404, 'User tidak ditemukan');
  assertManageable(me, access);
  return access;
}

async function activeAdminsExcept(workspaceId: string, userId: string) {
  const [row] = await db.select({ n: count() }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.role, 'admin'), eq(users.active, true), ne(users.id, userId)));
  return Number(row?.n ?? 0);
}

function isManageable(me: AuthUser, u: AuthUser) {
  try {
    assertManageable(me, u);
    return true;
  } catch {
    return false;
  }
}

export async function userRoutes(app: FastifyInstance) {
  /** Daftar rekan (untuk assign chat, mention, dll.) — tanpa data keamanan. */
  app.get('/users', async (req) => {
    const me = requirePerm(req, 'users.view');
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        roleId: users.roleId,
        roleName: roles.name,
        divisionId: users.divisionId,
        divisionName: divisions.name,
        jobTitle: users.jobTitle,
        availability: users.availability,
        maxConcurrentChats: users.maxConcurrentChats,
        active: users.active,
      })
      .from(users)
      .leftJoin(roles, eq(roles.id, users.roleId))
      .leftJoin(divisions, eq(divisions.id, users.divisionId))
      .where(eq(users.workspaceId, me.workspaceId))
      .orderBy(asc(users.name));
    return Promise.all(rows.map(async (u) => ({ ...u, online: await isUserOnline(u.id) })));
  });

  /** Tabel pengelolaan pengguna. */
  app.get('/org/users', async (req) => {
    const me = requirePerm(req, 'users.manage');
    await ensureSystemRoles(me.workspaceId);
    const policy = await securityPolicy(me.workspaceId);
    const [rows, roleRows, members, teamRows, live] = await Promise.all([
      db.select().from(users).where(eq(users.workspaceId, me.workspaceId)).orderBy(asc(users.name)),
      db.select().from(roles).where(eq(roles.workspaceId, me.workspaceId)),
      db.select({ channelId: channelMembers.channelId, userId: channelMembers.userId }).from(channelMembers).innerJoin(channels, eq(channels.id, channelMembers.channelId)).where(eq(channels.workspaceId, me.workspaceId)),
      db.select({ teamId: teamMembers.teamId, userId: teamMembers.userId }).from(teamMembers).innerJoin(teams, eq(teams.id, teamMembers.teamId)).where(eq(teams.workspaceId, me.workspaceId)),
      db.select({ userId: sessions.userId, n: count() }).from(sessions).where(gt(sessions.expiresAt, new Date())).groupBy(sessions.userId),
    ]);
    return Promise.all(
      rows.map(async (u) => {
        const role = roleRows.find((r) => r.id === u.roleId) ?? roleRows.find((r) => r.key === u.role) ?? null;
        const eff = effectiveRole(role, u.role);
        return {
          id: u.id,
          name: u.name,
          email: u.email,
          role: u.role,
          roleId: role?.id ?? null,
          roleName: eff.name,
          level: eff.level,
          divisionId: u.divisionId,
          managerId: u.managerId,
          jobTitle: u.jobTitle,
          workHours: u.workHours,
          inWorkHours: isWithinWorkHours(u.workHours),
          seniority: u.seniority,
          availability: u.availability,
          maxConcurrentChats: u.maxConcurrentChats,
          active: u.active,
          online: await isUserOnline(u.id),
          twoFactor: !!u.totpEnabledAt,
          mustChangePassword: u.mustChangePassword,
          invitePending: !!u.inviteTokenHash && !u.lastLoginAt,
          lastLoginAt: u.lastLoginAt,
          sessionCount: Number(live.find((s) => s.userId === u.id)?.n ?? 0),
          channelIds: members.filter((m) => m.userId === u.id).map((m) => m.channelId),
          teamIds: teamRows.filter((m) => m.userId === u.id).map((m) => m.teamId),
          manageable: isManageable(me, toAuthUser(u, role, policy)),
        };
      }),
    );
  });

  /** Buat user. Tanpa password → undangan: kembalikan token untuk tautan "atur sandi". */
  app.post('/users', async (req) => {
    const me = requirePerm(req, 'users.manage');
    const b = createBody.parse(req.body);
    const role = await resolveRole(me, b.roleId, b.role);
    await assertRefs(me, null, b);
    if (b.password) await assertPassword(me.workspaceId, b.password);
    let id: string;
    try {
      const [created] = await db
        .insert(users)
        .values({
          workspaceId: me.workspaceId,
          name: b.name,
          email: b.email.toLowerCase(),
          role: role.baseRole,
          roleId: role.id,
          divisionId: b.divisionId ?? null,
          managerId: b.managerId ?? null,
          jobTitle: b.jobTitle ?? null,
          seniority: b.seniority ?? 'regular',
          workHours: b.workHours ?? null,
          maxConcurrentChats: b.maxConcurrentChats ?? 20,
          mustChangePassword: !!b.password,
          passwordHash: await hashPassword(b.password ?? newToken()),
        })
        .returning({ id: users.id });
      id = created!.id;
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Email sudah dipakai');
      throw err;
    }
    await saveMemberships(id, b);
    const invite = b.password ? null : await issueInvite(id, me.workspaceId);
    await audit(actor(me), 'user.create', 'user', id, null, { email: b.email.toLowerCase(), role: role.name, divisionId: b.divisionId ?? null, invited: !!invite }, req.ip);
    return { id, ...invite };
  });

  app.patch('/users/:id', async (req) => {
    const me = requirePerm(req, 'users.manage');
    const id = idOf(req);
    const b = patchBody.parse(req.body);
    if (!Object.keys(b).length) throw new HttpError(400, 'Tidak ada perubahan');
    const current = await target(me, id);
    const [before] = await db.select().from(users).where(eq(users.id, id));
    const role = b.roleId || b.role ? await resolveRole(me, b.roleId, b.role) : null;
    const roleChanges = !!role && role.id !== before!.roleId;
    if (id === me.id) {
      if (b.active === false || (roleChanges && role!.baseRole !== current.role)) throw new HttpError(400, 'Tidak bisa menonaktifkan / menurunkan role akun sendiri');
      if (!isAdmin(me) && (roleChanges || (b.divisionId !== undefined && b.divisionId !== before!.divisionId) || b.managerId !== undefined || b.channelIds)) throw new HttpError(403, 'Anda tidak dapat mengubah akses akun sendiri');
    }
    if (current.role === 'admin' && (b.active === false || (role && role.baseRole !== 'admin')) && !(await activeAdminsExcept(me.workspaceId, id))) {
      throw new HttpError(400, 'Harus ada minimal satu admin aktif');
    }
    await assertRefs(me, id, b);
    if (b.password) {
      requirePerm(req, 'users.security');
      await assertPassword(me.workspaceId, b.password);
    }
    const { password, role: _base, roleId: _roleId, channelIds, teamIds, releaseChats, ...rest } = b;
    const set: Partial<typeof users.$inferInsert> = { ...rest };
    if (role) Object.assign(set, { roleId: role.id, role: role.baseRole });
    if (password) Object.assign(set, { passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: id !== me.id, inviteTokenHash: null, inviteExpiresAt: null });
    if (b.active === false) Object.assign(set, { inviteTokenHash: null, inviteExpiresAt: null, availability: 'offline' });
    if (Object.keys(set).length) await db.update(users).set(set).where(eq(users.id, id));
    await saveMemberships(id, { channelIds, teamIds });

    if (b.active === false || password) await db.delete(sessions).where(eq(sessions.userId, id));
    let released = 0;
    if (b.active === false && releaseChats !== false) {
      released = (await db.update(conversations).set({ assigneeId: null }).where(and(eq(conversations.assigneeId, id), ne(conversations.status, 'resolved'))).returning({ id: conversations.id })).length;
    }
    if (b.active === false) disconnectUser(id);
    // Perubahan peran/divisi/atasan memengaruhi cakupan orang lain juga
    else await refreshAccess(me.workspaceId);

    const changes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(set)) {
      const old = (before as Record<string, unknown>)[k];
      if (['passwordHash', 'passwordChangedAt', 'inviteTokenHash', 'inviteExpiresAt'].includes(k)) continue;
      if (JSON.stringify(old) !== JSON.stringify(v)) changes[k] = { from: old ?? null, to: v };
    }
    if (channelIds) changes.channelIds = channelIds;
    if (teamIds) changes.teamIds = teamIds;
    if (password) changes.passwordReset = true;
    if (released) changes.releasedChats = released;
    if (Object.keys(changes).length) await audit(actor(me), roleChanges ? 'user.role_change' : 'user.update', 'user', id, null, { ...changes, ...(role ? { roleName: role.name } : {}) }, req.ip);
    return { ok: true, released };
  });

  /** Tautan atur sandi (undang ulang / lupa sandi). Masa berlaku diatur di Konfigurasi (bawaan 72 jam), sekali pakai. */
  app.post('/users/:id/invite', async (req) => {
    const me = requirePerm(req, 'users.security');
    const t = await target(me, idOf(req));
    const invite = await issueInvite(t.id, me.workspaceId);
    await audit(actor(me), 'user.invite_link', 'user', t.id, null, {}, req.ip);
    return invite;
  });

  app.get('/users/:id/sessions', async (req) => {
    const me = requirePerm(req, 'users.security');
    const t = await target(me, idOf(req));
    return db
      .select({ id: sessions.id, ip: sessions.ip, userAgent: sessions.userAgent, createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt, expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(and(eq(sessions.userId, t.id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
  });

  /** Paksa keluar: semua sesi, atau satu sesi bila `sessionId` diisi. */
  app.post('/users/:id/logout', async (req) => {
    const me = requirePerm(req, 'users.security');
    const t = await target(me, idOf(req));
    const { sessionId } = z.object({ sessionId: z.string().max(100).optional() }).parse(req.body ?? {});
    const gone = await db.delete(sessions).where(and(eq(sessions.userId, t.id), sessionId ? eq(sessions.id, sessionId) : undefined)).returning({ id: sessions.id });
    disconnectUser(t.id);
    await audit(actor(me), 'user.force_logout', 'user', t.id, null, { sessions: gone.length }, req.ip);
    return { ok: true, sessions: gone.length };
  });

  app.post('/users/:id/2fa/reset', async (req) => {
    const me = requirePerm(req, 'users.security');
    const t = await target(me, idOf(req));
    await db.update(users).set({ totpEnabledAt: null, totpSecretEnc: null, totpRecovery: [] }).where(eq(users.id, t.id));
    await audit(actor(me), 'user.2fa_reset', 'user', t.id, null, {}, req.ip);
    return { ok: true };
  });

  /** Pratinjau "apa yang bisa dilihat user ini" — dihitung dengan helper yang sama dengan penegakan API. */
  app.get('/users/:id/access', async (req) => {
    const me = requirePerm(req, 'users.manage');
    const u = await loadUserAccess(idOf(req), me.workspaceId);
    if (!u) throw new HttpError(404, 'User tidak ditemukan');
    const scoped = await scopeUserIds(u);
    const channelIds = await visibleChannelIds(u);
    const [chRows, people] = await Promise.all([
      channelIds.length ? db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels).where(inArray(channels.id, channelIds)) : [],
      scoped ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, scoped)).orderBy(asc(users.name)) : null,
    ]);
    const n = async (p: Promise<{ n: number }[]>) => Number((await p)[0]?.n ?? 0);
    const none = '00000000-0000-0000-0000-000000000000';
    const counts = {
      conversations: can(u, 'inbox.view')
        ? await n(db.select({ n: count() }).from(conversations).where(and(eq(conversations.workspaceId, u.workspaceId), inArray(conversations.channelId, [none, ...channelIds]), isNull(conversations.deletedAt), await conversationScope(u))))
        : 0,
      contacts: can(u, 'contacts.view') ? await n(db.select({ n: count() }).from(contacts).where(and(eq(contacts.workspaceId, u.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), await contactScope(u)))) : 0,
      deals: can(u, 'pipeline.view') ? await n(db.select({ n: count() }).from(deals).where(and(eq(deals.workspaceId, u.workspaceId), await ownerScope(u, deals.ownerId)))) : 0,
      tasks: can(u, 'tasks.view') ? await n(db.select({ n: count() }).from(tasks).where(and(eq(tasks.workspaceId, u.workspaceId), eq(tasks.status, 'open'), await taskScope(u)))) : 0,
    };
    const modules = Object.entries(PERMISSION_MODULES as Record<string, { label: string; actions: Record<string, [string, string]> }>).map(([key, m]) => {
      const all = Object.entries(m.actions).map(([a, [label]]) => ({ key: `${key}.${a}` as Permission, label }));
      return { key, label: m.label, allowed: all.filter((x) => can(u, x.key)).map((x) => x.label), denied: all.filter((x) => !can(u, x.key)).map((x) => x.label) };
    });
    return {
      user: { id: u.id, name: u.name, roleName: u.roleName, level: u.level, pending: u.pending },
      dataScope: u.dataScope,
      includeUnassigned: u.includeUnassigned,
      channelAccess: u.channelAccess,
      maskedFields: [...u.masked],
      channels: chRows,
      people,
      counts,
      modules,
    };
  });
}
