import { and, desc, eq, gt, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { divisions, sessions, users } from '@omni/db';
import { decrypt, encrypt, hashPassword, newRecoveryCodes, newTotpSecret, sha256, totpUri, verifyPassword, verifyTotp } from '@omni/server';
import { WS, passwordProblems } from '@omni/shared';
import { SESSION_COOKIE, createSession, destroySession, requireUser, securityPolicy } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';
import { emitToWorkspace } from '../realtime.ts';
import { audit } from '../services/audit.ts';

/** Verifikasi kode TOTP (anti-replay) atau kode pemulihan sekali pakai. */
async function checkSecondFactor(user: typeof users.$inferSelect, code: string) {
  const step = verifyTotp(decrypt(user.totpSecretEnc!), code);
  if (step !== null) return !!(await redis.set(`totp:used:${user.id}:${step}`, '1', 'EX', 120, 'NX'));
  const hash = sha256(code.trim().toUpperCase());
  if (!user.totpRecovery.includes(hash)) return false;
  await db.update(users).set({ totpRecovery: user.totpRecovery.filter((h) => h !== hash) }).where(eq(users.id, user.id));
  return true;
}

async function newPassword(workspaceId: string, password: string) {
  const problems = passwordProblems(password, await securityPolicy(workspaceId));
  if (problems.length) throw new HttpError(400, `Password ${problems.join(', ')}`);
  return { passwordHash: await hashPassword(password), passwordChangedAt: new Date(), mustChangePassword: false, inviteTokenHash: null, inviteExpiresAt: null };
}

const currentSessionId = (req: FastifyRequest) => sha256(req.cookies[SESSION_COOKIE] ?? '');

async function invited(token: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.inviteTokenHash, sha256(token)), gt(users.inviteExpiresAt, new Date()), eq(users.active, true)));
  if (!user) throw new HttpError(404, 'Tautan tidak berlaku atau sudah kedaluwarsa');
  return user;
}

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', async (req, reply) => {
    const body = z.object({ email: z.string().min(3).max(200), password: z.string().min(1).max(500), code: z.string().max(20).optional() }).parse(req.body);
    // Fase 10: batasi tebakan password per IP dan per akun (jendela 15 menit)
    const win = Math.floor(Date.now() / 900_000);
    const ipKey = `login:ip:${req.ip}:${win}`;
    const acctKey = `login:acct:${sha256(body.email.toLowerCase())}:${win}`;
    const [ipFails, acctFails] = (await redis.mget(ipKey, acctKey)).map((v) => Number(v ?? 0));
    if (ipFails >= 30 || acctFails >= 8) {
      throw new HttpError(429, 'Terlalu banyak percobaan masuk. Coba lagi dalam 15 menit.');
    }
    const fail = async (message: string) => {
      await redis.multi().incr(ipKey).expire(ipKey, 960).incr(acctKey).expire(acctKey, 960).exec();
      req.log.warn({ ip: req.ip }, 'login gagal');
      throw new HttpError(401, message);
    };
    const [user] = await db
      .select()
      .from(users)
      .where(and(sql`lower(${users.email}) = lower(${body.email})`, eq(users.active, true)))
      .limit(1);
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) return fail('Email atau password salah');
    if (user.totpEnabledAt) {
      if (!body.code) return { ok: false, totpRequired: true };
      if (!(await checkSecondFactor(user, body.code))) return fail('Kode verifikasi salah');
    }
    await redis.del(acctKey);
    await createSession(reply, user.id, req, await securityPolicy(user.workspaceId));
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    await destroySession(req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ── Undangan / atur sandi (token dikirim di body, tidak pernah di URL API) ──
  const inviteRate = async (ip: string) => {
    const key = `invite:ip:${ip}:${Math.floor(Date.now() / 900_000)}`;
    const n = await redis.incr(key);
    if (n === 1) await redis.expire(key, 960);
    if (n > 30) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.');
  };
  app.post('/auth/invite/info', async (req) => {
    await inviteRate(req.ip);
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const user = await invited(token);
    return { name: user.name, email: user.email, policy: await securityPolicy(user.workspaceId) };
  });
  app.post('/auth/invite/accept', async (req) => {
    await inviteRate(req.ip);
    const b = z.object({ token: z.string().min(10).max(200), password: z.string().max(200) }).parse(req.body);
    const user = await invited(b.token);
    await db.update(users).set(await newPassword(user.workspaceId, b.password)).where(eq(users.id, user.id));
    await db.delete(sessions).where(eq(sessions.userId, user.id));
    await audit({ workspaceId: user.workspaceId, id: user.id, name: user.name, role: user.role }, 'user.invite_accept', 'user', user.id, null, {}, req.ip);
    return { ok: true };
  });

  // ── Akun sendiri ──
  app.get('/me', async (req) => {
    const me = requireUser(req);
    const [row] = await db
      .select({ availability: users.availability, jobTitle: users.jobTitle, totpEnabledAt: users.totpEnabledAt, divisionName: divisions.name })
      .from(users)
      .leftJoin(divisions, eq(divisions.id, users.divisionId))
      .where(eq(users.id, me.id));
    return {
      id: me.id,
      name: me.name,
      email: me.email,
      workspaceId: me.workspaceId,
      role: me.role,
      roleName: me.roleName,
      level: me.level,
      permissions: [...me.permissions],
      dataScope: me.dataScope,
      maskedFields: [...me.masked],
      pending: me.pending,
      availability: row!.availability,
      jobTitle: row!.jobTitle,
      divisionName: row!.divisionName,
      twoFactor: !!row!.totpEnabledAt,
      passwordPolicy: await securityPolicy(me.workspaceId),
    };
  });

  app.patch('/me', async (req) => {
    const me = requireUser(req);
    const body = z
      .object({
        name: z.string().min(1).max(80).optional(),
        availability: z.enum(['online', 'away', 'offline']).optional(),
      })
      .parse(req.body);
    if (!Object.keys(body).length) return { ok: true };
    await db.update(users).set(body).where(eq(users.id, me.id));
    if (body.availability) {
      emitToWorkspace(me.workspaceId, WS.presence, { userId: me.id, availability: body.availability });
    }
    return { ok: true };
  });

  /** Ganti password sendiri: wajib password lama; semua sesi lain otomatis dikeluarkan. */
  app.post('/me/password', async (req) => {
    const me = requireUser(req);
    const body = z.object({ currentPassword: z.string().min(1), newPassword: z.string().max(200) }).parse(req.body);
    const [row] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, me.id));
    if (!row || !(await verifyPassword(body.currentPassword, row.hash))) {
      throw new HttpError(400, 'Password lama salah');
    }
    if (body.currentPassword === body.newPassword) throw new HttpError(400, 'Password baru harus berbeda');
    await db.update(users).set(await newPassword(me.workspaceId, body.newPassword)).where(eq(users.id, me.id));
    await db.delete(sessions).where(and(eq(sessions.userId, me.id), ne(sessions.id, currentSessionId(req))));
    return { ok: true };
  });

  app.get('/me/sessions', async (req) => {
    const me = requireUser(req);
    const current = currentSessionId(req);
    const rows = await db
      .select({ id: sessions.id, ip: sessions.ip, userAgent: sessions.userAgent, createdAt: sessions.createdAt, lastSeenAt: sessions.lastSeenAt })
      .from(sessions)
      .where(and(eq(sessions.userId, me.id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
    return rows.map((r) => ({ ...r, current: r.id === current }));
  });

  /** Keluarkan satu sesi lain, atau semua sesi lain bila `sessionId` kosong. */
  app.post('/me/sessions/revoke', async (req) => {
    const me = requireUser(req);
    const { sessionId } = z.object({ sessionId: z.string().max(100).optional() }).parse(req.body ?? {});
    const gone = await db
      .delete(sessions)
      .where(and(eq(sessions.userId, me.id), ne(sessions.id, currentSessionId(req)), sessionId ? eq(sessions.id, sessionId) : undefined))
      .returning({ id: sessions.id });
    return { ok: true, sessions: gone.length };
  });

  // ── Verifikasi 2 langkah (TOTP) ──
  app.post('/me/2fa/setup', async (req) => {
    const me = requireUser(req);
    const [u] = await db.select({ on: users.totpEnabledAt }).from(users).where(eq(users.id, me.id));
    if (u?.on) throw new HttpError(400, '2FA sudah aktif — matikan dulu untuk memasang ulang');
    const secret = newTotpSecret();
    await db.update(users).set({ totpSecretEnc: encrypt(secret) }).where(eq(users.id, me.id));
    return { secret, uri: totpUri(secret, me.email) };
  });

  app.post('/me/2fa/enable', async (req) => {
    const me = requireUser(req);
    const { code } = z.object({ code: z.string().max(10) }).parse(req.body);
    const [u] = await db.select().from(users).where(eq(users.id, me.id));
    if (!u?.totpSecretEnc || u.totpEnabledAt) throw new HttpError(400, 'Mulai pemasangan 2FA lebih dulu');
    if (verifyTotp(decrypt(u.totpSecretEnc), code) === null) throw new HttpError(400, 'Kode salah — periksa jam perangkat Anda');
    const codes = newRecoveryCodes();
    await db.update(users).set({ totpEnabledAt: new Date(), totpRecovery: codes.map((c) => sha256(c)) }).where(eq(users.id, me.id));
    await db.delete(sessions).where(and(eq(sessions.userId, me.id), ne(sessions.id, currentSessionId(req))));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'user.2fa_enable', 'user', me.id, null, {}, req.ip);
    return { recoveryCodes: codes };
  });

  app.post('/me/2fa/disable', async (req) => {
    const me = requireUser(req);
    const { password } = z.object({ password: z.string().max(500) }).parse(req.body);
    const [u] = await db.select().from(users).where(eq(users.id, me.id));
    if (!u || !(await verifyPassword(password, u.passwordHash))) throw new HttpError(400, 'Password salah');
    const policy = await securityPolicy(me.workspaceId);
    if (policy.require2fa === 'all' || (policy.require2fa === 'admins' && me.role === 'admin')) throw new HttpError(400, '2FA diwajibkan oleh kebijakan workspace');
    await db.update(users).set({ totpEnabledAt: null, totpSecretEnc: null, totpRecovery: [] }).where(eq(users.id, me.id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'user.2fa_disable', 'user', me.id, null, {}, req.ip);
    return { ok: true };
  });
}
