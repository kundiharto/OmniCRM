/**
 * Fondasi API publik /api/v1 (ADR-0049): satu deklarasi per endpoint (skema, scope, contoh, idempotensi) yang dipakai
 * sekaligus untuk validasi, penegakan akses, dan pembuatan OpenAPI. Endpoint baru WAJIB lewat `route()`.
 */
import { BlockList, isIP } from 'node:net';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import { apiKeys, apiRequestLog, users } from '@omni/db';
import { sha256 } from '@omni/server';
import type { ApiV1Scope, Permission } from '@omni/shared';
import { INTERNAL_CALL, assertPerm, internalActor, loadUserAccess, type AuthUser } from '../auth.ts';
import { HttpError, db, isUniqueViolation, log, redis } from '../context.ts';
import { maskPayload } from '../services/masking.ts';

export type ErrorCode = 'bad_request' | 'unauthorized' | 'forbidden' | 'insufficient_scope' | 'not_found' | 'conflict' | 'idempotency_conflict' | 'validation_error' | 'rate_limited' | 'internal_error' | 'upstream_error';
const CODE_OF: Record<number, ErrorCode> = { 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'validation_error', 429: 'rate_limited' };

export class ApiError extends Error {
  constructor(public status: number, public code: ErrorCode, message: string, public details?: unknown, public headers: Record<string, string> = {}) {
    super(message);
  }
}
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} tidak ditemukan`);
export const invalid = (message: string, path?: string) => new ApiError(422, 'validation_error', message, path ? [{ path, message }] : undefined);

export interface V1Key { id: string; name: string; workspaceId: string; scopes: string[]; prefix: string; rateLimitPerMinute: number; expiresAt: Date | null; ipAllowlist: string[] }
export interface Ctx<P = Record<string, string>, Q = Record<string, unknown>, B = Record<string, unknown>> {
  key: V1Key;
  /** Pembuat kunci: izin peran & cakupan datanya ikut berlaku */
  actor: AuthUser;
  ws: string;
  params: P;
  query: Q;
  body: B;
  req: FastifyRequest;
  /** Panggil rute internal di dalam proses dengan izin pembuat kunci; error diteruskan sebagai error v1 */
  internal: <T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown) => Promise<T>;
  /** Samarkan bidang sensitif sesuai peran pembuat kunci (dipakai pada baris mentah sebelum dipetakan) */
  mask: <T>(v: T) => T;
  need: (perm: Permission) => void;
}

export interface Paged<T> { __page: true; data: T[]; page: number; limit: number; total: number }
export const paged = <T>(data: T[], q: { page: number; limit: number }, total: number): Paged<T> => ({ __page: true, data, page: q.page, limit: q.limit, total });
export const pageQuery = {
  page: z.coerce.number().int().min(1).max(10_000).default(1).describe('Halaman, mulai dari 1').meta({ example: 1 }),
  limit: z.coerce.number().int().min(1).max(100).default(25).describe('Jumlah data per halaman (maks. 100)').meta({ example: 25 }),
};
export const offsetOf = (q: { page: number; limit: number }) => (q.page - 1) * q.limit;

export interface RouteDef {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path gaya Fastify relatif terhadap /api/v1, mis. /contacts/:id */
  path: string;
  operationId: string;
  tag: string;
  summary: string;
  description: string;
  /** null = tidak butuh scope tertentu; 'public' = tanpa kunci */
  scope: ApiV1Scope | null | 'public';
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** Skema isi `data` */
  data: z.ZodType;
  paginated?: boolean;
  /** Mendukung header Idempotency-Key */
  idempotent?: boolean;
  /** Status sukses (bawaan 200) */
  status?: 200 | 201 | 202;
  /** Batas khusus per menit untuk endpoint mahal, di samping batas kunci */
  ratePerMinute?: number;
  /** Contoh isi permintaan (bahasa Indonesia, realistis) */
  example?: unknown;
  // Tipe tepatnya dijaga oleh route()
  handler: (c: any) => Promise<unknown>;
}
export const ROUTES: RouteDef[] = [];

type Out<S> = S extends z.ZodType ? z.output<S> : Record<string, never>;
export function route<P extends z.ZodObject | undefined = undefined, Q extends z.ZodObject | undefined = undefined, B extends z.ZodType | undefined = undefined>(
  def: Omit<RouteDef, 'handler' | 'params' | 'query' | 'body'> & { params?: P; query?: Q; body?: B; handler: (c: Ctx<P extends z.ZodType ? z.output<P> : any, Out<Q>, Out<B>>) => Promise<unknown> },
) {
  if (ROUTES.some((r) => (r.method === def.method && r.path === def.path) || r.operationId === def.operationId)) throw new Error(`Endpoint ganda: ${def.method} ${def.path} (${def.operationId})`);
  // Semua :param tanpa skema sendiri dianggap UUID
  const names = [...def.path.matchAll(/:([a-zA-Z]+)/g)].map((m) => m[1]!);
  const params = def.params ?? (names.length ? z.object(Object.fromEntries(names.map((n) => [n, z.uuid().meta({ example: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10' })]))) : undefined);
  ROUTES.push({ ...def, params } as RouteDef);
}

// ── Autentikasi, kuota, idempotensi ──────────────────────────────────────────
declare module 'fastify' {
  interface FastifyRequest {
    v1?: { key: V1Key; started: number };
  }
}

function ipAllowed(ip: string, list: string[]) {
  if (!list.length) return true;
  const bl = new BlockList();
  for (const e of list) {
    const [addr, bits] = e.split('/');
    if (!isIP(addr!)) continue;
    const fam = isIP(addr!) === 6 ? 'ipv6' : 'ipv4';
    if (bits) bl.addSubnet(addr!, Number(bits), fam);
    else bl.addAddress(addr!, fam);
  }
  const clean = ip.replace(/^::ffff:/, '');
  return bl.check(clean, isIP(clean) === 6 ? 'ipv6' : 'ipv4');
}

async function authenticate(req: FastifyRequest): Promise<{ key: V1Key; actor: AuthUser }> {
  const auth = req.headers.authorization;
  const raw = (/^Bearer\s+(.+)$/i.exec(auth ?? '')?.[1] ?? (req.headers['x-api-key'] as string | undefined) ?? '').trim();
  if (!raw) throw new ApiError(401, 'unauthorized', 'API key tidak ada. Kirim header Authorization: Bearer <api_key>');
  const [k] = raw.startsWith('omni_') ? await db.select().from(apiKeys).where(eq(apiKeys.hash, sha256(raw))) : [];
  // Satu pesan untuk semua penyebab "tidak dikenal" agar kunci tidak bisa ditebak; kunci yang pernah sah diberi alasan jelas
  if (!k) throw new ApiError(401, 'unauthorized', 'API key tidak valid');
  if (k.revokedAt) throw new ApiError(401, 'unauthorized', 'API key sudah dicabut');
  if (k.expiresAt && k.expiresAt < new Date()) throw new ApiError(401, 'unauthorized', 'API key kedaluwarsa');
  if (!ipAllowed(req.ip, k.ipAllowlist)) throw new ApiError(403, 'forbidden', `IP ${req.ip} tidak diizinkan untuk API key ini`);
  const actor = await loadUserAccess(k.createdBy, k.workspaceId);
  const [creator] = await db.select({ active: users.active }).from(users).where(eq(users.id, k.createdBy));
  if (!actor || !creator?.active) throw new ApiError(401, 'unauthorized', 'Pembuat API key sudah dinonaktifkan');
  void db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id)).catch(() => undefined);
  // Wajib ganti sandi/2FA hanya berlaku untuk login staf, bukan kunci mesin
  return { key: { id: k.id, name: k.name, workspaceId: k.workspaceId, scopes: k.scopes, prefix: k.prefix, rateLimitPerMinute: k.rateLimitPerMinute, expiresAt: k.expiresAt, ipAllowlist: k.ipAllowlist }, actor: { ...actor, pending: null } };
}

async function hit(bucket: string) {
  const n = await redis.incr(bucket);
  if (n === 1) await redis.expire(bucket, 120);
  return n;
}
async function rateLimit(key: V1Key, def: RouteDef, reply: FastifyReply) {
  const minute = Math.floor(Date.now() / 60_000);
  const reset = (minute + 1) * 60;
  let limit = key.rateLimitPerMinute;
  let used = await hit(`api:rl:${key.id}:${minute}`); // bucket yang sama dengan /public/v1: satu kunci satu kuota
  if (def.ratePerMinute) {
    const n = await hit(`api:rl:${key.id}:${def.operationId}:${minute}`);
    if (def.ratePerMinute - n < limit - used) [limit, used] = [def.ratePerMinute, n];
  }
  reply.header('X-RateLimit-Limit', limit).header('X-RateLimit-Remaining', Math.max(0, limit - used)).header('X-RateLimit-Reset', reset);
  if (used > limit) throw new ApiError(429, 'rate_limited', `Batas ${limit} permintaan per menit terlampaui`, { limit, reset_at: new Date(reset * 1000).toISOString() }, { 'Retry-After': String(Math.max(1, reset - Math.floor(Date.now() / 1000))) });
}

const IDEM_TTL = 86_400;
async function withIdempotency(req: FastifyRequest, reply: FastifyReply, key: V1Key, def: RouteDef, run: () => Promise<{ status: number; body: unknown }>) {
  const raw = req.headers['idempotency-key'];
  if (!def.idempotent || raw === undefined) return run();
  if (typeof raw !== 'string' || !/^[\w.:-]{8,128}$/.test(raw)) throw new ApiError(400, 'bad_request', 'Idempotency-Key harus 8–128 karakter: huruf, angka, dan . _ : -');
  const rk = `api:v1:idem:${key.id}:${sha256(`${def.method} ${req.url.split('?')[0]}:${raw}`)}`;
  const fp = sha256(JSON.stringify(req.body ?? null));
  const claimed = await redis.set(rk, JSON.stringify({ fp }), 'EX', IDEM_TTL, 'NX');
  if (!claimed) {
    const saved = JSON.parse((await redis.get(rk)) ?? '{}') as { fp?: string; status?: number; body?: unknown };
    if (saved.fp !== fp) throw new ApiError(409, 'idempotency_conflict', 'Idempotency-Key ini sudah dipakai untuk isi permintaan yang berbeda');
    if (saved.status === undefined) throw new ApiError(409, 'idempotency_conflict', 'Permintaan dengan Idempotency-Key ini masih diproses. Coba lagi sebentar.', undefined, { 'Retry-After': '2' });
    reply.header('Idempotent-Replay', 'true');
    return { status: saved.status, body: saved.body };
  }
  try {
    const out = await run();
    await redis.set(rk, JSON.stringify({ fp, ...out }), 'EX', IDEM_TTL);
    return out;
  } catch (err) {
    const e = toApiError(err, req);
    // Kesalahan isi boleh diperbaiki & diulang; kegagalan server dikunci supaya pesan/pesanan tidak dobel
    if (e.status < 500) await redis.del(rk);
    else await redis.set(rk, JSON.stringify({ fp, status: e.status, body: errorBody(e, req) }), 'EX', IDEM_TTL);
    throw err;
  }
}

const issues = (err: ZodError) => err.issues.map((i) => ({ path: i.path.join('.'), message: i.code === 'unrecognized_keys' ? `Field tidak dikenal: ${(i as { keys: string[] }).keys.join(', ')}` : i.message }));
export function toApiError(err: unknown, req: FastifyRequest): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return new ApiError(422, 'validation_error', 'Isi permintaan tidak valid', issues(err));
  if (isUniqueViolation(err)) return new ApiError(409, 'conflict', 'Data dengan pengenal yang sama sudah ada');
  const e = err as HttpError & { statusCode?: number; data?: unknown };
  const status = e?.statusCode ?? 500;
  if (status >= 500 || !CODE_OF[status]) {
    if (status >= 400 && status < 500) return new ApiError(400, 'bad_request', e.message);
    req.log.error({ err }, 'permintaan /api/v1 gagal');
    return new ApiError(500, 'internal_error', 'Terjadi kesalahan server');
  }
  return new ApiError(status, CODE_OF[status]!, e.message, e.data);
}
const errorBody = (e: ApiError, req: FastifyRequest) => ({ error: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) }, request_id: req.id });

export function registerV1(app: FastifyInstance, root: FastifyInstance) {
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Request-Id', req.id).header('Cache-Control', 'no-store');
  });
  app.addHook('onResponse', async (req, reply) => {
    if (!req.v1) return;
    // Hanya metode, pola path, status, dan durasi: tanpa isi permintaan, token, atau data pribadi
    void db
      .insert(apiRequestLog)
      .values({ workspaceId: req.v1.key.workspaceId, keyId: req.v1.key.id, method: req.method, path: req.routeOptions.url ?? '/api/v1', status: reply.statusCode, latencyMs: Date.now() - req.v1.started, ip: req.ip })
      .catch((err) => log.error({ err }, 'log API gagal'));
  });
  app.setErrorHandler((err, req, reply) => {
    const e = toApiError(err, req);
    return reply.code(e.status).headers(e.headers).send(errorBody(e, req));
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send(errorBody(new ApiError(404, 'not_found', `Endpoint ${req.method} ${req.url.split('?')[0]} tidak ada. Lihat /docs/api`), req)));

  for (const def of ROUTES) {
    app.route({
      method: def.method,
      url: def.path,
      handler: async (req, reply) => {
        req.guarded = true;
        let key: V1Key | undefined;
        let actor: AuthUser | undefined;
        if (def.scope !== 'public') {
          ({ key, actor } = await authenticate(req));
          req.v1 = { key, started: Date.now() - Math.round(reply.elapsedTime) };
          await rateLimit(key, def, reply);
          if (def.scope && !key.scopes.includes(def.scope)) throw new ApiError(403, 'insufficient_scope', `API key tidak punya scope "${def.scope}"`, { required_scope: def.scope });
        }
        let params: unknown;
        try {
          params = def.params?.parse(req.params) ?? {};
        } catch {
          throw new ApiError(404, 'not_found', 'Data tidak ditemukan (format ID tidak valid)');
        }
        const query = (def.query ?? z.strictObject({})).parse(req.query ?? {});
        const body = def.body ? def.body.parse(req.body ?? {}) : {};
        const c: Ctx = {
          key: key!, actor: actor!, ws: key?.workspaceId ?? '', params: params as Record<string, string>, query, body: body as Record<string, unknown>, req,
          mask: (v) => (actor?.masked.size ? maskPayload(v, actor.masked) : v),
          need: (p) => assertPerm(actor!, p),
          internal: async <T,>(method: string, url: string, payload?: unknown) => {
            const res = await internalActor.run(actor!, async () => await root.inject({ method: method as 'GET', url: `/api${url}`, remoteAddress: req.ip, headers: { 'x-internal-call': INTERNAL_CALL }, ...(payload !== undefined ? { payload: payload as object } : {}) }));
            const json = res.body ? (JSON.parse(res.body) as T & { error?: string; data?: unknown }) : (undefined as never);
            if (res.statusCode >= 500) throw new Error(`Rute internal ${method} ${url.split('?')[0]} gagal (${res.statusCode})`);
            if (res.statusCode >= 400) throw new ApiError(CODE_OF[res.statusCode] ? res.statusCode : 400, CODE_OF[res.statusCode] ?? 'bad_request', json?.error ?? 'Permintaan ditolak', json?.data);
            return json;
          },
        };
        const out = await withIdempotency(req, reply, key!, def, async () => {
          const result = (await def.handler(c)) as unknown;
          const p = result && typeof result === 'object' && '__page' in result ? (result as Paged<unknown>) : null;
          // JSON bolak-balik: tanggal menjadi ISO 8601; skema keluaran membuang bidang yang tidak didokumentasikan
          const plain = JSON.parse(JSON.stringify(p ? p.data : (result ?? null)));
          const checked = (def.paginated ? z.array(def.data) : def.data).safeParse(plain);
          if (!checked.success) {
            log.error({ op: def.operationId, issues: checked.error.issues.slice(0, 5).map((i) => ({ path: i.path.join('.'), message: i.message })) }, 'respons /api/v1 tidak sesuai skema');
            throw new Error('Respons tidak sesuai skema');
          }
          return { status: def.status ?? 200, body: { data: checked.data, meta: { request_id: req.id, ...(p ? { pagination: { page: p.page, limit: p.limit, total: p.total, total_pages: Math.ceil(p.total / p.limit), has_more: p.page * p.limit < p.total } } : {}) } } };
        });
        return reply.code(out.status).send(out.body);
      },
    });
  }
}
