/**
 * Server ClickERP TIRUAN untuk kontrak panel (docs/clickerp_panel_contract.md). Memeriksa bukti user persis seperti yang
 * diwajibkan kontrak, dan bisa sengaja salah (`leaky`, `slow`, `garbage`, …) untuk menguji sisi Omni CRM. Semua data karangan.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type MockRole = 'cs' | 'cs_sales' | 'other' | 'inactive';
export type MockMode = 'normal' | 'leaky' | 'slow' | 'garbage' | 'broken' | 'wrong_partner' | 'no_module' | 'lost_reply' | 'moved';
interface Partner { id: number; name: string; company: string | null; phones: string[]; email?: string }
interface Sale { number: string; partner: number; owner: string; total: number; status: string }
export interface MockCall { op: string; sub: string | null; body: any; idempotencyKey: string | null; status: number }

const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const LEAK = { margin: 7_777_001, margin_percent: 41.5, cost: 7_777_002, purchase_price: 7_777_003, lines: [{ product: 'RAHASIA-BARANG', standard_price: 7_777_004 }], internal_note: 'RAHASIA-CATATAN' };

export class ClickErpMock {
  mode: MockMode = 'normal';
  clientId = '';
  secret = '';
  /** Pemetaan K14: ID user Omni CRM → peran di ClickERP */
  readonly users = new Map<string, MockRole>();
  partners: Partner[] = [];
  sales: Sale[] = [];
  readonly calls: MockCall[] = [];
  readonly drafts: { kind: string; number: string; partner: number; sub: string; note: string | null; conversationUrl: string | null }[] = [];
  private readonly seen = new Set<string>();
  private readonly idem = new Map<string, { print: string; data: unknown }>();
  private server: Server | null = null;

  async start(port = 0) {
    this.server = createServer((req, res) => void this.handle(req).then(({ status, body, headers }) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body)); }).catch(() => res.destroy()));
    await new Promise<void>((r) => this.server!.listen(port, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop() { this.server?.closeAllConnections(); await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r())); this.server = null; }
  count(op: string) { return this.calls.filter((c) => c.op === op).length; }
  reset() { this.mode = 'normal'; this.calls.length = 0; this.drafts.length = 0; }

  /** Urutan wajib di kontrak: algoritma → tanda tangan → klaim → masa berlaku → ikatan permintaan → sekali pakai. */
  verify(token: string | undefined, path: string, raw: string): { ok: true; sub: string } | { ok: false; reason: string } {
    const no = (reason: string) => ({ ok: false as const, reason });
    const [h, p, s, extra] = (token ?? '').split('.');
    if (!h || !p || !s || extra !== undefined) return no('malformed');
    const json = (x: string) => { try { return JSON.parse(Buffer.from(x, 'base64url').toString()); } catch { return null; } };
    if (json(h)?.alg !== 'HS256') return no('algorithm');
    const want = createHmac('sha256', this.secret).update(`${h}.${p}`).digest();
    const got = Buffer.from(s, 'base64url');
    if (want.length !== got.length || !timingSafeEqual(want, got)) return no('signature');
    const c = json(p);
    const now = Date.now() / 1000;
    if (c?.iss !== this.clientId) return no('issuer');
    if (c.aud !== 'clickerp-omni-panel') return no('audience');
    if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp) || c.exp <= c.iat || c.exp - c.iat > 60) return no('lifetime');
    if (c.exp < now - 30 || c.iat > now + 30) return no('expired');
    if (c.req !== sha(`POST ${path}\n${raw}`)) return no('request');
    if (typeof c.jti !== 'string' || this.seen.has(c.jti)) return no('replay');
    this.seen.add(c.jti);
    return { ok: true, sub: c.sub };
  }

  private async handle(req: IncomingMessage): Promise<{ status: number; body: unknown; headers?: Record<string, string> }> {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const path = req.url ?? '';
    const op = path.replace('/clickerp_connect/v1/', '');
    const idempotencyKey = (req.headers['idempotency-key'] as string) ?? null;
    const auth = this.verify(req.headers['x-omni-user-assertion'] as string | undefined, path, raw);
    const body = raw ? JSON.parse(raw) : {};
    const done = (status: number, out: unknown, headers?: Record<string, string>) => { this.calls.push({ op, sub: auth.ok ? auth.sub : null, body, idempotencyKey, status }); return { status, body: out, headers }; };
    const fail = (status: number, code: string) => done(status, { error: { code, message: 'RAHASIA-PESAN-GALAT 7777005' } });

    if (this.mode === 'no_module') return done(404, '<html>Tidak ditemukan</html>');
    if (this.mode === 'moved') return done(302, '', { location: 'http://169.254.169.254/latest' });
    if (this.mode === 'slow') await new Promise((r) => setTimeout(r, 6_500));
    if (this.mode === 'broken') return fail(500, 'internal_error');
    if (this.mode === 'garbage') return done(200, { data: { partner_id: 'x', summary: 'RAHASIA' } });
    if (!auth.ok) return fail(401, 'invalid_user_assertion');
    const role = this.users.get(auth.sub);
    if (!role) return fail(403, 'user_unmapped');
    if (role === 'inactive') return fail(403, 'user_inactive');

    const access = role === 'cs' ? { views: ['summary'], actions: [] as string[] } : role === 'cs_sales' ? { views: ['summary', 'sales'], actions: ['inquiry', 'quotation'] } : { views: [] as string[], actions: [] as string[] };
    const leak = this.mode === 'leaky' ? LEAK : {};
    if (op === 'session') return done(200, { data: { user: { name: `Pengguna ${role}` }, ...access } });
    if (op === 'contacts/resolve') {
      const hits = this.partners.filter((p) => p.phones.some((x) => body.phones.includes(x)) || (!!p.email && p.email === body.email));
      return done(200, { data: { match_count: hits.length, candidates: hits.map((p) => ({ id: p.id, name: p.name, company: p.company, ...(this.mode === 'leaky' ? { phone: '+6281200007777', credit_limit: 7_777_006 } : {}) })) } });
    }
    if (op === 'documents') {
      if (!this.partners.some((p) => p.id === body.partner_id)) return fail(404, 'contact_not_found');
      const mine = this.sales.filter((s) => s.partner === body.partner_id);
      const own = mine.filter((s) => s.owner === auth.sub);
      const summary = [
        { number: `INV/${body.partner_id}/0001`, type: 'invoice', total: 12_500_000, residual: 4_000_000, currency: 'IDR', due_date: '2026-12-10', status: 'partial', ...leak },
        ...mine.map((s) => ({ number: s.number, type: s.status === 'confirmed' ? 'order' : 'quotation', total: s.total, residual: null, currency: 'IDR', due_date: '2027-01-15', status: s.status === 'confirmed' ? 'order' : 'quotation', ...leak })),
      ];
      const quotations = own.map((s) => ({ number: s.number, date: '2026-12-20', total: s.total, currency: 'IDR', valid_until: '2027-01-15', status: s.status, path: `/odoo/sales/${s.number}`, ...leak }));
      const inquiries = [{ number: `INQ/${body.partner_id}/0007`, date: '2026-12-21', status: 'analyzing', path: '/odoo/inquiry/7', ...leak }];
      // `leaky`: seolah pemeriksaan peran di ClickERP jebol dan semuanya ikut terkirim
      const sales = access.views.includes('sales') || this.mode === 'leaky';
      return done(200, { data: { partner_id: this.mode === 'wrong_partner' ? 999_999 : body.partner_id, ...access, actions: this.mode === 'leaky' ? ['inquiry', 'quotation'] : access.actions, summary, ...(sales ? { quotations, inquiries } : {}), has_more: false, ...leak } });
    }
    if (op === 'drafts') {
      if (!access.actions.includes(body.kind)) return fail(403, 'forbidden');
      if (!idempotencyKey) return fail(400, 'idempotency_key_required');
      const key = `${auth.sub}|${idempotencyKey}`;
      const old = this.idem.get(key);
      if (old) return old.print === sha(raw) ? done(200, { data: old.data }) : fail(409, 'idempotency_conflict');
      const number = `${body.kind === 'inquiry' ? 'INQ' : 'S'}${String(this.drafts.length + 1).padStart(5, '0')}`;
      const data = { kind: body.kind, number, path: `/odoo/${body.kind}/${number}`, ...leak };
      this.drafts.push({ kind: body.kind, number, partner: body.partner_id, sub: auth.sub, note: body.note, conversationUrl: body.conversation_url });
      this.idem.set(key, { print: sha(raw), data });
      if (body.kind === 'quotation') this.sales.push({ number, partner: body.partner_id, owner: auth.sub, total: 0, status: 'draft' });
      if (this.mode === 'lost_reply') { this.calls.push({ op, sub: auth.sub, body, idempotencyKey, status: 0 }); throw new Error('putus'); }
      return done(201, { data });
    }
    return fail(404, 'not_found');
  }
}
