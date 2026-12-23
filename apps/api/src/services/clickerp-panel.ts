/**
 * Panel ERP di layar chat (ADR-0051): baca langsung dari ClickERP atas nama user yang login, tanpa menyimpan transaksinya.
 *
 * - Identitas: JWT HS256 60 detik per permintaan; `sub` = user sesi, terikat ke jalur & isi permintaan (`req`).
 * - Jawaban ClickERP dibangun ulang field demi field. Yang tidak dikenal (margin, biaya, catatan) dibuang di sini.
 * - Cache hanya di memori proses, per workspace + koneksi + user. Isi jawaban tidak pernah masuk log atau database.
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_EGRESS_POLICY, EgressBlockedError, EgressNetworkError, egressRequest, evaluatePolicy, infraDenyEntries, type EgressPolicy } from '@omni/server';
import {
  ERP_DOC_STATUS, ERP_DRAFT_KINDS, ERP_INQUIRY_STATUS, ERP_QUOTATION_STATUS, ERP_VIEWS,
  type ErpCandidate, type ErpDraftKind, type ErpDraftResult, type ErpPanel, type ErpProblem, type ErpTestResult, type ErpView,
} from '@omni/shared';
import type { AuthUser } from '../auth.ts';
import { HttpError, log } from '../context.ts';
import { loadIntegration } from './integrations-store.ts';

export const PANEL_AUDIENCE = 'clickerp-omni-panel';
export const PANEL_PATH = '/clickerp_connect/v1';
const ASSERTION_TTL = 60;
const TIMEOUT_MS = 5_000;
/** Pendek supaya perubahan hak di ClickERP cepat berlaku; cukup untuk berpindah chat bolak-balik. */
export const CACHE_TTL_MS = 15_000;
/** Setelah ClickERP tidak menjawab, jangan membuat setiap chat menunggu lagi. Tombol "Coba lagi" melewatinya. */
const DOWN_MS = 10_000;
const LIMIT = 20;

export interface PanelCfg extends Record<string, unknown> { baseUrl: string; appUrl: string; enabled: boolean; clientId: string; secret: string }
export const loadPanelCfg = (workspaceId: string) => loadIntegration<PanelCfg>(workspaceId, 'clickerp');
export const newPanelSecret = () => `omni_panel_${randomBytes(32).toString('base64url')}`;

// ── Jaringan ────────────────────────────────────────────────────────────────
/** Bawaan: HTTPS publik saja. ClickERP di jaringan internal harus disebut satu per satu di ERP_PANEL_PRIVATE_HOSTS. */
export function panelPolicy(): EgressPolicy {
  const allowedHosts = (process.env.ERP_PANEL_PRIVATE_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return { ...DEFAULT_EGRESS_POLICY, mode: 'allowlist', allowedHosts, deniedHosts: infraDenyEntries(), allowPlainHttp: 'private_only', maxResponseBytes: 256 * 1024, defaultTimeoutMs: TIMEOUT_MS };
}

/** Alamat dasar tanpa jalur, kueri, atau kredensial. */
export function cleanOrigin(raw: string, label: string): string {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { throw new HttpError(400, `${label} tidak valid. Contoh: https://erp.contoh.co.id`); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new HttpError(400, `${label} harus diawali https:// dan tanpa nama pengguna`);
  if (url.pathname !== '/' || url.search || url.hash) throw new HttpError(400, `${label} cukup sampai nama server, tanpa jalur. Contoh: ${url.origin}`);
  // Alamat IP literal langsung ketahuan; nama host diperiksa lagi pada setiap permintaan setelah DNS.
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  const ip = /^[\d.]+$/.test(bare) || bare.includes(':') ? bare : bare === 'localhost' ? '127.0.0.1' : '8.8.8.8';
  if (!evaluatePolicy(url, [ip], panelPolicy()).allow) {
    throw new HttpError(400, `${label} ditolak kebijakan jaringan. Pakai HTTPS publik, atau minta pengelola server menambahkan alamat internal ini ke ERP_PANEL_PRIVATE_HOSTS`);
  }
  return url.origin;
}

// ── Bukti user ──────────────────────────────────────────────────────────────
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
export const requestDigest = (path: string, body: string) => createHash('sha256').update(`POST ${path}\n${body}`).digest('hex');

export function signPanelAssertion(cfg: Pick<PanelCfg, 'clientId' | 'secret'>, userId: string, path: string, body: string, now = Math.floor(Date.now() / 1000)): string {
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: cfg.clientId, aud: PANEL_AUDIENCE, sub: userId, iat: now, exp: now + ASSERTION_TTL, jti: randomUUID(), req: requestDigest(path, body) })}`;
  return `${head}.${createHmac('sha256', cfg.secret).update(head).digest('base64url')}`;
}

// ── Cache memori ────────────────────────────────────────────────────────────
export class MemoryCache {
  private readonly items = new Map<string, { until: number; value: unknown }>();
  constructor(private readonly ttl: number, private readonly max = 500) {}
  get<T>(key: string, now = Date.now()): T | undefined {
    const hit = this.items.get(key);
    if (!hit) return undefined;
    if (hit.until > now) return hit.value as T;
    this.items.delete(key);
    return undefined;
  }
  set(key: string, value: unknown, now = Date.now()) {
    for (const [k, v] of this.items) if (v.until <= now || this.items.size >= this.max) this.items.delete(k);
    this.items.set(key, { until: now + this.ttl, value });
  }
  drop(prefix: string) { for (const k of this.items.keys()) if (k.startsWith(prefix)) this.items.delete(k); }
  get size() { return this.items.size; }
}
const cache = new MemoryCache(CACHE_TTL_MS);
const downUntil = new Map<string, number>();
const downKey = (cfg: PanelCfg) => `${cfg.clientId}|${cfg.baseUrl}`;
const isDown = (cfg: PanelCfg) => (downUntil.get(downKey(cfg)) ?? 0) > Date.now();
// Tanpa pembersih ini, isi terakhir tetap di memori sampai ada permintaan berikutnya.
setInterval(() => cache.set('', null), CACHE_TTL_MS).unref();

type Scope = { cfg: PanelCfg; user: AuthUser; prefix: string };
const digest = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 24);
/** Sidik rahasia dan alamat ikut di kunci, jadi ganti koneksi langsung membuang cache lama. */
const scopeOf = (cfg: PanelCfg, user: AuthUser): Scope => ({ cfg, user, prefix: `${user.workspaceId}|${digest(`${cfg.baseUrl}|${cfg.appUrl}|${cfg.secret}`)}|${user.id}|` });

// ── Panggilan ───────────────────────────────────────────────────────────────
class PanelProblem extends Error {
  constructor(public readonly problem: ErpProblem, public readonly code: string, public readonly status = 0) { super(code); }
}
const envelope = z.object({ data: z.unknown() });
const failure = z.object({ error: z.object({ code: z.string().regex(/^[a-z_]{1,60}$/) }) });

/** Kode yang dikenal saja yang mengubah tampilan. Pesan dari ClickERP tidak diteruskan karena bisa memuat data. */
function problemOf(status: number, code: string): ErpProblem {
  if (code === 'user_unmapped' || code === 'user_inactive') return 'unmapped';
  if (code === 'contact_not_found') return 'no_match';
  if (status === 403) return 'no_access';
  if (status === 429 || status >= 500) return 'unavailable';
  return 'misconfigured';
}

async function call<T>(s: Scope, op: string, body: unknown, shape: z.ZodType<T>, headers: Record<string, string> = {}): Promise<T> {
  const path = `${PANEL_PATH}/${op}`;
  const raw = JSON.stringify(body);
  const started = Date.now();
  const note = (outcome: string, status = 0) => log.info({ op: `erp_panel.${op}`, workspaceId: s.user.workspaceId, outcome, status, ms: Date.now() - started }, 'panel ERP');
  let res;
  try {
    res = await egressRequest(`${s.cfg.baseUrl}${path}`, {
      method: 'POST', body: raw, policy: panelPolicy(), timeoutMs: TIMEOUT_MS,
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-omni-user-assertion': signPanelAssertion(s.cfg, s.user.id, path, raw), ...headers },
    });
  } catch (err) {
    // Alamat ditolak atau dialihkan = salah pasang, bukan gangguan sementara.
    const wrong = err instanceof EgressBlockedError ? 'egress_blocked' : err instanceof EgressNetworkError && err.kind === 'redirect' ? 'redirect' : null;
    note(wrong ?? 'network');
    if (!wrong) downUntil.set(downKey(s.cfg), Date.now() + DOWN_MS);
    throw new PanelProblem(wrong ? 'misconfigured' : 'unavailable', wrong ?? 'network');
  }
  downUntil.delete(downKey(s.cfg));
  let json: unknown;
  try { json = JSON.parse(res.body.toString('utf8')); } catch { json = null; }
  if (res.status < 200 || res.status >= 300) {
    const code = failure.safeParse(json).data?.error.code ?? 'no_contract';
    note(code, res.status);
    throw new PanelProblem(problemOf(res.status, code), code, res.status);
  }
  const parsed = shape.safeParse(envelope.safeParse(json).data?.data);
  if (!parsed.success) {
    // Hanya nama field: nilai yang salah bisa jadi isi transaksi.
    log.warn({ op: `erp_panel.${op}`, workspaceId: s.user.workspaceId, fields: [...new Set(parsed.error.issues.map((i) => i.path.filter((p) => typeof p === 'string').join('.')))].slice(0, 10) }, 'jawaban ClickERP tidak sesuai kontrak');
    throw new PanelProblem('misconfigured', 'bad_response', res.status);
  }
  note('ok', res.status);
  return parsed.data;
}

// ── Bentuk jawaban ──────────────────────────────────────────────────────────
// z.object membuang field yang tidak disebut. Status berupa kode, bukan teks bebas, supaya tidak bisa menyelundupkan angka lain.
const text = (max: number) => z.string().trim().min(1).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().transform((v) => v ?? null);
const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.number().finite();
const path = z.string().max(500).nullish().transform((v) => v ?? null);
const code = <T extends Record<string, string>>(map: T) => z.string().transform((v) => (Object.hasOwn(map, v) ? v : 'unknown') as keyof T);
/** Nilai yang belum dikenal diabaikan, jadi ClickERP bisa menambah tampilan atau aksi tanpa merusak panel lama. */
const known = <T extends string>(all: readonly T[]) => z.array(z.string()).transform((v) => all.filter((x) => v.includes(x)));
const access = { views: known<ErpView>(ERP_VIEWS), actions: known<ErpDraftKind>(ERP_DRAFT_KINDS) };

const sessionShape = z.object({ user: z.object({ name: text(120) }).nullish(), ...access });
const resolveShape = z.object({
  match_count: z.number().int().min(0),
  candidates: z.array(z.object({ id: z.number().int().positive(), name: text(200), company: z.string().trim().max(200).nullish().transform((v) => v || null) })).max(20),
});
const documentsShape = z.object({
  partner_id: z.number().int().positive(),
  ...access,
  summary: z.array(z.object({ number: text(64), type: z.enum(['quotation', 'order', 'invoice']), total: amount, residual: amount.nullish().transform((v) => v ?? null), currency, due_date: day, status: code(ERP_DOC_STATUS) })).max(50).default([]),
  quotations: z.array(z.object({ number: text(64), date: day, total: amount, currency, valid_until: day, status: code(ERP_QUOTATION_STATUS), path })).max(50).default([]),
  inquiries: z.array(z.object({ number: text(64), date: day, status: code(ERP_INQUIRY_STATUS), path })).max(50).default([]),
  has_more: z.boolean().default(false),
});
const draftShape = z.object({ kind: z.enum(ERP_DRAFT_KINDS), number: text(64), path });

/** Tautan hanya boleh menuju server ClickERP sendiri: menolak `javascript:`, `//host`, dan alamat lain. */
export function erpLink(cfg: Pick<PanelCfg, 'baseUrl' | 'appUrl'>, raw: string | null): string | null {
  if (!raw || !/^\/(?![/\\])/.test(raw)) return null;
  const origin = cfg.appUrl || cfg.baseUrl;
  try {
    const url = new URL(raw, origin);
    return url.origin === new URL(origin).origin ? url.href : null;
  } catch { return null; }
}

/** Jawaban mentah → yang boleh ke browser. Bagian yang bukan hak peran itu dibuang walau ClickERP mengirimnya. */
export function shapeDocuments(cfg: Pick<PanelCfg, 'baseUrl' | 'appUrl'>, raw: z.output<typeof documentsShape>) {
  const sales = raw.views.includes('sales');
  return {
    views: raw.views,
    actions: sales ? raw.actions : [],
    // CS murni melihat semua jenis (keputusan pemilik, ADR-0051 no. 6). Untuk Sales, penawaran & pesanan hanya lewat `quotations` yang disaring Record Rules.
    summary: raw.views.includes('summary')
      ? raw.summary.filter((r) => !sales || r.type === 'invoice').map((r) => ({ number: r.number, type: r.type, total: r.total, residual: r.residual, currency: r.currency, dueDate: r.due_date, status: r.status }))
      : [],
    quotations: sales ? raw.quotations.map((r) => ({ number: r.number, date: r.date, total: r.total, currency: r.currency, validUntil: r.valid_until, status: r.status, url: erpLink(cfg, r.path) })) : [],
    inquiries: sales ? raw.inquiries.map((r) => ({ number: r.number, date: r.date, status: r.status, url: erpLink(cfg, r.path) })) : [],
    hasMore: raw.has_more,
  };
}
export const parseDocuments = (raw: unknown) => documentsShape.parse(raw);

// ── Dipakai rute ────────────────────────────────────────────────────────────
export interface PanelContact { phones: string[]; email: string | null }
type Resolved = { candidates: ErpCandidate[]; matchCount: number };

async function resolveContact(s: Scope, contact: PanelContact, fresh: boolean): Promise<Resolved> {
  const key = `${s.prefix}resolve|${digest(JSON.stringify(contact))}`;
  const hit = fresh ? undefined : cache.get<Resolved>(key);
  if (hit) return hit;
  const r = await call(s, 'contacts/resolve', { phones: contact.phones.map((p) => `+${p}`), email: contact.email }, resolveShape);
  const out = { candidates: r.candidates, matchCount: Math.max(r.match_count, r.candidates.length) };
  cache.set(key, out);
  return out;
}

const problem = (p: ErpProblem): ErpPanel => ({ state: 'problem', problem: p });
const asProblem = (err: unknown): ErpProblem => { if (err instanceof PanelProblem) return err.problem; throw err; };

export async function loadPanel(user: AuthUser, contact: PanelContact, o: { partnerId?: number; fresh?: boolean }): Promise<ErpPanel> {
  const cfg = await loadPanelCfg(user.workspaceId);
  if (!cfg?.enabled) return problem('disabled');
  if (!contact.phones.length && !contact.email) return problem('no_identity');
  if (!o.fresh && isDown(cfg)) return problem('unavailable');
  const s = scopeOf(cfg, user);
  try {
    const { candidates, matchCount } = await resolveContact(s, contact, !!o.fresh);
    if (!matchCount) return problem('no_match');
    if (!candidates.length) return problem('no_access');
    const ambiguous = matchCount > 1;
    // Pilihan dari browser hanya berlaku bila memang salah satu kandidat untuk kontak ini.
    const chosen = ambiguous ? candidates.find((c) => c.id === o.partnerId) : candidates[0];
    if (!chosen) return { state: 'ambiguous', candidates, matchCount };
    const key = `${s.prefix}documents|${chosen.id}`;
    let docs = o.fresh ? undefined : cache.get<ReturnType<typeof shapeDocuments> & { fetchedAt: string }>(key);
    if (!docs) {
      const raw = await call(s, 'documents', { partner_id: chosen.id, limit: LIMIT }, documentsShape);
      if (raw.partner_id !== chosen.id) throw new PanelProblem('misconfigured', 'partner_mismatch');
      docs = { ...shapeDocuments(cfg, raw), fetchedAt: new Date().toISOString() };
      cache.set(key, docs);
    }
    if (!docs.views.length) return problem('no_access');
    return { state: 'ready', contact: chosen, canChangeContact: ambiguous, ...docs };
  } catch (err) {
    return problem(asProblem(err));
  }
}

// ── Draf ────────────────────────────────────────────────────────────────────
export interface DraftInput { kind: ErpDraftKind; partnerId: number; note: string; requestId: string }
/** Klik ganda & permintaan ulang dengan requestId yang sama berbagi satu panggilan. Pengaman akhirnya Idempotency-Key di ClickERP. */
const drafts = new Map<string, { print: string; at: number; result: Promise<ErpDraftResult> }>();
const DRAFT_MEMORY_MS = 10 * 60_000;

export async function createDraft(user: AuthUser, contact: PanelContact, conversationLink: string | null, d: DraftInput): Promise<{ result: ErpDraftResult; first: boolean }> {
  const cfg = await loadPanelCfg(user.workspaceId);
  if (!cfg?.enabled) throw new HttpError(409, 'Panel ERP belum aktif');
  const now = Date.now();
  for (const [k, v] of drafts) if (now - v.at > DRAFT_MEMORY_MS) drafts.delete(k);
  const key = `${user.workspaceId}|${user.id}|${d.requestId}`;
  const print = digest(JSON.stringify([d.kind, d.partnerId, d.note, conversationLink]));
  const running = drafts.get(key);
  if (running) {
    if (running.print !== print) throw new HttpError(409, 'Permintaan ini sudah dipakai untuk isi lain. Tutup formulir lalu buka lagi');
    return { result: await running.result, first: false };
  }
  const result = sendDraft(scopeOf(cfg, user), contact, conversationLink, d);
  drafts.set(key, { print, at: now, result });
  try {
    const done = await result;
    if (done.status === 'uncertain') drafts.delete(key);
    return { result: done, first: true };
  } catch (err) {
    drafts.delete(key);
    throw err;
  }
}

const DRAFT_REFUSAL: Record<Exclude<ErpProblem, 'unavailable'>, string> = {
  disabled: 'Panel ERP belum aktif',
  no_identity: 'Kontak ini belum punya nomor atau email',
  unmapped: 'Akun Anda belum dipetakan ke ClickERP. Hubungi admin mapping di ClickERP',
  no_access: 'Peran Anda di ClickERP tidak mengizinkan pembuatan draf ini',
  no_match: 'Kontak ini tidak lagi ditemukan di ClickERP',
  misconfigured: 'Sambungan ke ClickERP perlu diperiksa admin. Draf tidak dibuat',
};

async function sendDraft(s: Scope, contact: PanelContact, conversationLink: string | null, d: DraftInput): Promise<ErpDraftResult> {
  try {
    const { candidates } = await resolveContact(s, contact, false);
    if (!candidates.some((c) => c.id === d.partnerId)) throw new HttpError(409, 'Kontak ClickERP yang dipilih tidak cocok lagi. Muat ulang panel lalu pilih lagi');
    const r = await call(s, 'drafts', { kind: d.kind, partner_id: d.partnerId, note: d.note || null, conversation_url: conversationLink }, draftShape, { 'idempotency-key': `omni-${d.requestId}` });
    // Supaya draf baru langsung terlihat, bukan daftar lama dari cache.
    cache.drop(`${s.prefix}documents|`);
    return { status: 'created', kind: r.kind, number: r.number, url: erpLink(s.cfg, r.path) };
  } catch (err) {
    if (!(err instanceof PanelProblem)) throw err;
    // Jawaban rusak setelah 2xx: drafnya mungkin sudah ada.
    if (err.problem === 'unavailable' || err.code === 'bad_response' || err.code === 'idempotency_in_progress') return { status: 'uncertain' };
    if (err.code === 'idempotency_conflict') throw new HttpError(409, 'Permintaan ini sudah dipakai untuk isi lain. Tutup formulir lalu buka lagi');
    throw new HttpError(err.problem === 'no_access' || err.problem === 'unmapped' ? 403 : 409, DRAFT_REFUSAL[err.problem as keyof typeof DRAFT_REFUSAL]);
  }
}

// ── Uji koneksi ─────────────────────────────────────────────────────────────
export async function testPanel(user: AuthUser): Promise<ErpTestResult> {
  const cfg = await loadPanelCfg(user.workspaceId);
  if (!cfg) return { ok: false, problem: 'disabled' };
  try {
    const r = await call(scopeOf(cfg, user), 'session', {}, sessionShape);
    return { ok: true, mapped: true, userName: r.user?.name ?? null, views: r.views, actions: r.views.includes('sales') ? r.actions : [] };
  } catch (err) {
    const p = asProblem(err);
    // Penolakan "belum dipetakan" hanya mungkin bila alamat dan rahasianya sudah benar.
    return p === 'unmapped' ? { ok: true, mapped: false } : { ok: false, problem: p };
  }
}
