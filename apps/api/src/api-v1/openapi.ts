/** OpenAPI 3.1 & koleksi Postman, seluruhnya diturunkan dari deklarasi `route()` + skema Zod. Jangan ditulis tangan. */
import { z } from 'zod';
import { API_V1_SCOPES, WEBHOOK_V1_EVENTS, type WebhookV1Event } from '@omni/shared';
import { ENTITIES } from './entities.ts';
import { ROUTES } from './index.ts';
import { ERROR_CODES, type RouteDef } from './core.ts';

type J = Record<string, any>;
export const API_VERSION = '1.0.0';
const TAGS: Record<string, string> = {
  Sistem: 'Kesehatan, identitas kunci, dan audit', 'Event & Analitik': 'Event pelacakan, tautan, dan laporan', Alur: 'Otomasi yang dijalankan manual', Webhook: 'Langganan event keluar', Direktori: 'User & inbox untuk pemetaan integrasi', Channel: 'Nomor & kanal tersambung', Percakapan: 'Status, penugasan, serah terima, dan catatan', Pesan: 'Riwayat & pengiriman pesan', Kontak: 'Data pelanggan', Deal: 'Pipeline penjualan', Tiket: 'Keluhan & permintaan', Pesanan: 'Pesanan, pembayaran, dan ongkir', Broadcast: 'Template & pesan massal', AI: 'Agen, pengetahuan, evaluasi, dan riwayat serah terima',
};
const ERRORS: Record<number, [string, string, string]> = {
  400: ['BadRequest', 'bad_request', 'Permintaan tidak bisa dibaca atau ditolak aturan bisnis'], 401: ['Unauthorized', 'unauthorized', 'API key tidak ada, tidak valid, dicabut, atau kedaluwarsa'], 403: ['Forbidden', 'insufficient_scope', 'API key tidak punya scope atau izin'], 404: ['NotFound', 'not_found', 'Data tidak ditemukan'],
  409: ['Conflict', 'conflict', 'Bentrok dengan data yang sudah ada'], 422: ['ValidationError', 'validation_error', 'Isi permintaan tidak valid'], 429: ['RateLimited', 'rate_limited', 'Batas permintaan terlampaui'], 500: ['InternalError', 'internal_error', 'Terjadi kesalahan server'],
};
const REQ_ID = 'req-8f2k';

/** Contoh dibangun dari `.meta({ example })` tiap bidang, sehingga tidak bisa menyimpang dari skema. */
function sample(s: J, defs: J): any {
  if (s.$ref) return sample(defs[s.$ref.split('/').pop()!], defs);
  if ('example' in s) return s.example;
  if (s.examples?.length) return s.examples[0];
  if ('default' in s) return s.default;
  if ('const' in s) return s.const;
  if (s.enum) return s.enum[0];
  if (s.anyOf || s.oneOf || s.allOf) { const l = (s.anyOf ?? s.oneOf ?? s.allOf) as J[]; return sample(l.find((x) => x.type !== 'null') ?? l[0]!, defs); }
  if (s.type === 'object') return Object.fromEntries(Object.entries((s.properties ?? {}) as J).map(([k, v]) => [k, sample(v, defs)]));
  if (s.type === 'array') return s.items ? [sample(s.items, defs)] : [];
  if (s.type === 'integer' || s.type === 'number') return s.minimum ?? 1;
  if (s.type === 'boolean') return true;
  return s.type === 'null' ? null : 'teks';
}
const registry = z.registry<{ id: string }>();
for (const [id, schema] of Object.entries(ENTITIES)) registry.add(schema, { id });
const toSchema = (s: z.ZodType, io: 'input' | 'output', defs: J): J => {
  const json = z.toJSONSchema(s, { io, target: 'draft-2020-12', unrepresentable: 'any', metadata: registryWithMeta() }) as J;
  return hoist(json, defs);
};
/** toJSONSchema membaca satu registry; gabungkan meta bawaan (contoh/deskripsi) dengan nama komponen. */
let merged: z.core.$ZodRegistry<any> | null = null;
function registryWithMeta() {
  if (merged) return merged;
  const r = z.registry<any>();
  const get = r.get.bind(r);
  r.get = ((s: any) => { const m = z.globalRegistry.get(s) as J | undefined; const id = registry.get(s)?.id; return id ? { ...(m ?? {}), id } : (m ?? get(s)); }) as typeof r.get;
  r.has = ((s: any) => !!registry.get(s) || z.globalRegistry.has(s)) as typeof r.has;
  return (merged = r);
}
function hoist(node: any, defs: J): any {
  if (Array.isArray(node)) return node.map((n) => hoist(n, defs));
  if (!node || typeof node !== 'object') return node;
  const out: J = {};
  for (const [k, v] of Object.entries(node as J)) {
    if (k === '$defs') { for (const [id, d] of Object.entries(v as J)) defs[id] ??= hoist(d, defs); continue; }
    if (k === '$schema' || k === 'id' && typeof v === 'string' && (node.type || node.$ref) || k === '$id' || k === '~standard') continue;
    out[k] = k === '$ref' && typeof v === 'string' ? v.replace(/^.*\$defs\//, '#/components/schemas/') : hoist(v, defs);
  }
  // Batas bilangan bulat JS bukan informasi berguna bagi pembaca
  if (out.maximum === Number.MAX_SAFE_INTEGER) delete out.maximum;
  if (out.minimum === Number.MIN_SAFE_INTEGER) delete out.minimum;
  return out;
}
export const openPath = (p: string) => p.replace(/:([a-zA-Z]+)/g, '{$1}');

const EVENT_DATA: Record<string, string[]> = { conversation: ['conversation'], contact: ['contact'], deal: ['deal'], ticket: ['ticket'], order: ['order'], broadcast: ['broadcast'], ai: ['handover', 'conversation'] };
const EVENT_EXTRA: Partial<Record<WebhookV1Event, J>> = { 'conversation.assigned': { previous_assignee_id: null, assignee_id: '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33' }, 'contact.merged': { merged_contact_id: '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33' } };
/** Contoh isi `data` per event webhook; dipakai OpenAPI dan docs/api/webhooks.md. */
const CID = '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33';
function safeExample(ev: WebhookV1Event, defs: J): J | null {
  if (ev.startsWith('message_status.')) {
    const st = ev.split('.')[1]!;
    const m = sample(defs.MessageStatus, defs);
    const upTo = ['sent', 'delivered', 'read'].indexOf(st === 'replied' ? 'read' : st);
    return { ...m, status: st === 'replied' ? 'read' : st, sent_at: st === 'failed' ? null : m.sent_at, delivered_at: upTo >= 1 ? m.delivered_at : null, read_at: upTo >= 2 ? m.read_at : null, failed_at: st === 'failed' ? '2026-12-23T03:32:11.000Z' : null, error_code: st === 'failed' ? 'recipient_not_found' : null, replied_at: st === 'replied' ? '2026-12-23T03:36:02.000Z' : null, contact_id: CID, contact_external_id: 'CUST-0091', reply_summary: st === 'replied' ? 'Pelanggan membalas dengan teks.' : null };
  }
  if (ev === 'contact.opt_out_changed') return { contact_id: CID, contact_external_id: 'CUST-0091', phone_e164: '+6281234567890', marketing_opt_out: true, transactional_opt_out: true, previous_level: 'none', level: 'all' };
  if (ev === 'conversation.handover_changed') return { handover_id: CID, conversation_id: CID, conversation_url: `https://crm.contoh.co.id/inbox/${CID}`, inbox_id: CID, contact_id: CID, reason_code: 'user_requested_human', assigned_user_id: CID, assigned_team_id: null, started_at: '2026-12-23T03:32:10.000Z', ended_at: null, active: true };
  return null;
}
function eventExample(ev: WebhookV1Event, defs: J) {
  const safe = safeExample(ev, defs);
  if (safe) return safe;
  const ent = (n: string) => sample(defs[n[0]!.toUpperCase() + n.slice(1)], defs);
  if (ev.startsWith('message.')) return { message: { ...ent('message'), direction: ev === 'message.received' ? 'in' : 'out', ...(ev === 'message.failed' ? { status: 'failed', error: 'Nomor tidak terdaftar di WhatsApp' } : ev === 'message.status_updated' ? { status: 'delivered' } : {}) }, contact: { id: ent('contact').id, name: 'Budi Santoso', phone_e164: '+6281234567890', external_id: 'CUST-0091', channel_identifier: '6281234567890' } };
  const names = ev === 'conversation.handover_to_human' ? ['handover', 'conversation'] : EVENT_DATA[ev.split('.')[0]!]!;
  return { ...Object.fromEntries(names.map((n) => [n, ent(n)])), ...(EVENT_EXTRA[ev] ?? {}) };
}

export function buildOpenApi(baseUrl = 'http://localhost:3001') {
  const defs: J = {};
  for (const s of Object.values(ENTITIES)) toSchema(z.object({ x: s }), 'output', defs);
  const paths: J = {};
  for (const r of ROUTES) (paths[openPath(r.path)] ??= {})[r.method.toLowerCase()] = operation(r, defs);
  const errorSchema = { type: 'object', required: ['error', 'request_id'], properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string', enum: [...ERROR_CODES] }, message: { type: 'string' }, details: {} } }, request_id: { type: 'string' } } };
  return {
    openapi: '3.1.0',
    info: { title: 'Omni CRM Public API', version: API_VERSION, description: 'API untuk menghubungkan Omni CRM dengan ERP, situs, dan aplikasi Anda.\n\n**Mulai:** buat API key di Pengaturan → Developer, lalu panggil `GET /me`.\n\n- Autentikasi: `Authorization: Bearer <api_key>`\n- Izin sebuah kunci = scope kunci **dan** izin peran pembuatnya\n- Nomor telepon memakai E.164 (`+6281234567890`), uang memakai rupiah penuh, waktu memakai ISO 8601 UTC\n- Field yang tidak dikenal ditolak (422)' },
    servers: [{ url: `${baseUrl.replace(/\/$/, '')}/api/v1` }],
    tags: Object.keys(TAGS).filter((t) => ROUTES.some((r) => r.tag === t)).map((name) => ({ name, description: TAGS[name] ?? '' })),
    security: [{ bearerAuth: [] }, { apiKeyHeader: [] }],
    paths,
    webhooks: Object.fromEntries(Object.entries(WEBHOOK_V1_EVENTS).map(([ev, desc]) => {
      const example = { id: 'evt_4f1c9e2ab0d14c7f8a6e', event_id: 'evt_4f1c9e2ab0d14c7f8a6e', event: ev, timestamp: '2026-12-23T03:32:10.000Z', workspace_id: '3c9d1a77-0b52-4d0f-9b1e-6a2f7c8d9e10', data: eventExample(ev as WebhookV1Event, defs) };
      return [ev, { post: { operationId: `webhook_${ev.replace(/\W/g, '_')}`, tags: ['Webhook'], summary: desc, description: `Dikirim ke URL Anda saat: ${desc.toLowerCase()}. Balas 2xx dalam 10 detik.`, parameters: ['X-OmniCRM-Signature', 'X-OmniCRM-Event', 'X-OmniCRM-Delivery-Id'].map((name) => ({ name, in: 'header', required: true, schema: { type: 'string' } })), requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WebhookEnvelope' }, example } } }, responses: { '200': { description: 'Diterima' } } } }];
    })),
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', description: 'API key berawalan `omni_live_`' }, apiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'Alternatif bila header Authorization tidak bisa dipakai' } },
      parameters: { UserAssertion: { name: 'X-Omni-User-Assertion', in: 'header', required: false, description: 'Khusus kunci integrasi: JWT HS256 (maks. 5 menit) yang membuktikan user bertindak. Wajib untuk semua endpoint kecuali yang bertuliskan "boleh tanpa bukti user". Lihat docs/clickerp_integration_contract.md.', schema: { type: 'string' } } },
      headers: { 'X-Request-Id': { description: 'ID permintaan untuk pelacakan', schema: { type: 'string' } }, 'X-RateLimit-Limit': { description: 'Batas per menit', schema: { type: 'integer' } }, 'X-RateLimit-Remaining': { description: 'Sisa kuota menit ini', schema: { type: 'integer' } }, 'X-RateLimit-Reset': { description: 'Waktu kuota diisi ulang (detik Unix)', schema: { type: 'integer' } }, 'Retry-After': { description: 'Tunggu sekian detik sebelum mencoba lagi', schema: { type: 'integer' } } },
      responses: Object.fromEntries(Object.entries(ERRORS).map(([st, [name, code, message]]) => [name, { description: message, headers: { 'X-Request-Id': { $ref: '#/components/headers/X-Request-Id' }, ...(st === '429' ? { 'Retry-After': { $ref: '#/components/headers/Retry-After' } } : {}) }, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: { code, message, ...(st === '422' ? { details: [{ path: 'phone_e164', message: 'Gunakan format E.164, mis. +6281234567890' }] } : st === '403' ? { details: { required_scope: 'messages:send' } } : {}) }, request_id: REQ_ID } } } }])),
      schemas: { ...defs, Error: errorSchema, Pagination: { type: 'object', required: ['page', 'limit', 'total', 'total_pages', 'has_more'], properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, total_pages: { type: 'integer' }, has_more: { type: 'boolean' } } }, WebhookEnvelope: { type: 'object', required: ['id', 'event', 'timestamp', 'workspace_id', 'data'], properties: { id: { type: 'string', description: 'Sama pada setiap percobaan & kirim ulang: pakai untuk membuang duplikat' }, event_id: { type: 'string', description: 'Sama dengan `id`' }, event: { type: 'string' }, timestamp: { type: 'string', format: 'date-time' }, workspace_id: { type: 'string', format: 'uuid' }, data: { type: 'object' } } } },
    },
  };
}

function operation(r: RouteDef, defs: J) {
  const params = (s: z.ZodObject | undefined, where: 'path' | 'query') => {
    if (!s) return [];
    const j = toSchema(s, 'input', defs);
    return Object.entries((j.properties ?? {}) as J).map(([name, { description, ...schema }]) => ({ name, in: where, required: where === 'path' || !!j.required?.includes(name), ...(description ? { description } : {}), schema }));
  };
  const item = toSchema(r.data, 'output', defs);
  const data = r.paginated ? { type: 'array', items: item } : item;
  const ex = sample(item, defs);
  const errs = [...(r.scope === 'public' ? [] : [401, ...(r.scope ? [403] : []), 429]), ...(r.path.includes(':') ? [404] : []), ...(r.body ? [400] : []), ...(r.body || r.idempotent || r.method !== 'GET' ? [409] : []), ...(r.scope === 'public' ? [] : [422]), 500].sort();
  const reqBody = r.body ? toSchema(r.body, 'input', defs) : null;
  const ok = String(r.status ?? 200);
  return {
    operationId: r.operationId, tags: [r.tag], summary: r.summary,
    description: `${r.description}\n\n${r.scope === 'public' ? 'Tidak memerlukan API key.' : r.scope ? `Scope: \`${r.scope}\` (${API_V1_SCOPES[r.scope]}).` : 'Scope: tidak ada; cukup API key yang aktif.'}${r.ratePerMinute ? ` Batas khusus: ${r.ratePerMinute} permintaan/menit.` : ''}${r.service ? ' Kunci integrasi boleh tanpa bukti user.' : ''}`,
    ...(r.scope === 'public' ? { security: [] } : {}), 'x-required-scope': r.scope === 'public' ? null : r.scope,
    parameters: [...params(r.params, 'path'), ...params(r.query, 'query'), ...(r.scope === 'public' ? [] : [{ $ref: '#/components/parameters/UserAssertion' }]), ...(r.idempotent ? [{ name: 'Idempotency-Key', in: 'header', required: !!r.idempotencyRequired, description: 'Kunci unik (8–128 karakter). Permintaan ulang dengan kunci sama dalam 24 jam mengembalikan hasil pertama tanpa memproses dua kali. Selalu wajib bagi kunci integrasi.', schema: { type: 'string', minLength: 8, maxLength: 128, example: 'pesanan-10021-konfirmasi' } }] : [])],
    ...(reqBody ? { requestBody: { required: r.method !== 'DELETE', content: { 'application/json': { schema: reqBody, example: r.example ?? sample(reqBody, defs) } } } } : {}),
    responses: {
      [ok]: { description: 'Berhasil', headers: Object.fromEntries(['X-Request-Id', ...(r.scope === 'public' ? [] : ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'])].map((h) => [h, { $ref: `#/components/headers/${h}` }])), content: { 'application/json': { schema: { type: 'object', required: ['data', 'meta'], properties: { data, meta: { type: 'object', required: ['request_id'], properties: { request_id: { type: 'string' }, ...(r.paginated ? { pagination: { $ref: '#/components/schemas/Pagination' } } : {}) } } } }, example: { data: r.paginated ? [ex] : ex, meta: { request_id: REQ_ID, ...(r.paginated ? { pagination: { page: 1, limit: 25, total: 1, total_pages: 1, has_more: false } } : {}) } } } } },
      ...Object.fromEntries(errs.map((s) => [String(s), { $ref: `#/components/responses/${ERRORS[s]![0]}` }])),
    },
  };
}

/** Koleksi Postman v2.1 dari spesifikasi yang sama. */
export function buildPostman(spec: ReturnType<typeof buildOpenApi>) {
  const folders = spec.tags.map((t) => ({
    name: t.name, description: t.description,
    item: Object.entries(spec.paths as J).flatMap(([path, ops]) => Object.entries(ops as J).filter(([, o]) => o.tags[0] === t.name).map(([method, o]) => {
      const q = (o.parameters as J[]).filter((p) => p.in === 'query');
      const idem = (o.parameters as J[]).some((p) => p.name === 'Idempotency-Key');
      const segs = path.slice(1).split('/').map((s) => s.replace(/^\{(.+)\}$/, ':$1'));
      return {
        name: o.summary,
        request: {
          method: method.toUpperCase(), description: o.description, ...(o.security ? { auth: { type: 'noauth' } } : {}),
          header: [...(o.requestBody ? [{ key: 'Content-Type', value: 'application/json' }] : []), ...(idem ? [{ key: 'Idempotency-Key', value: '{{$guid}}' }] : [])],
          url: { raw: `{{base_url}}/${segs.join('/')}`, host: ['{{base_url}}'], path: segs, ...(q.length ? { query: q.map((p) => ({ key: p.name, value: String(p.schema.example ?? p.schema.default ?? ''), description: p.description ?? '', disabled: true })) } : {}), variable: (o.parameters as J[]).filter((p) => p.in === 'path').map((p) => ({ key: p.name, value: '' })) },
          ...(o.requestBody ? { body: { mode: 'raw', raw: JSON.stringify(o.requestBody.content['application/json'].example, null, 2), options: { raw: { language: 'json' } } } } : {}),
        },
      };
    })),
  }));
  return { info: { name: `${spec.info.title} v1`, description: spec.info.description, schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{api_key}}', type: 'string' }] }, variable: [{ key: 'base_url', value: spec.servers[0]!.url }, { key: 'api_key', value: '' }], item: folders };
}
