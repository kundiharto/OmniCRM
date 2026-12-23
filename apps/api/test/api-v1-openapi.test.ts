/** Kontrak /api/v1 (ADR-0049): OpenAPI 3.1 sahih, contoh lolos skemanya, semua rute terdokumentasi, dan berkas docs/api tidak basi. Tanpa jaringan. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { API_V1_SCOPES, WEBHOOK_V1_EVENTS } from '@omni/shared';
import { API_FILES, toYaml } from '../src/api-v1/files.ts';
import { ROUTES } from '../src/api-v1/index.ts';
import { buildOpenApi, buildPostman, openPath } from '../src/api-v1/openapi.ts';
import { publicApiV1Routes } from '../src/routes/public-api-v1.ts';
import { assertHookUrl } from '../src/services/webhooks-v1.ts';

type J = Record<string, any>;
const spec = JSON.parse(JSON.stringify(buildOpenApi('https://crm.contoh.id'))) as J;
const ops = Object.entries(spec.paths as J).flatMap(([path, o]) => Object.entries(o as J).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path}`, path, op: op as J })));

const Ajv = ((Ajv2020 as any).default ?? Ajv2020) as any;
const ajv = new Ajv({ strict: false, allErrors: true });
((addFormats as any).default ?? addFormats)(ajv);
ajv.addSchema({ $id: 'https://omni/spec', ...spec });
const local = (s: J): J => JSON.parse(JSON.stringify(s).replaceAll('"#/', '"https://omni/spec#/'));

describe('OpenAPI /api/v1', () => {
  test('struktur 3.1: operationId unik, $ref terjawab, parameter path lengkap, tag & keamanan terdaftar', () => {
    assert.match(spec.openapi, /^3\.1\./);
    const ids = [...ops.map((o) => o.op.operationId), ...Object.values(spec.webhooks as J).map((w) => w.post.operationId)];
    assert.equal(new Set(ids).size, ids.length);
    for (const [, ref] of JSON.stringify(spec).matchAll(/"\$ref":"([^"]+)"/g)) {
      const target = ref!.replace(/^#\//, '').split('/').reduce<any>((n, k) => n?.[k.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
      assert.ok(target, `$ref tidak terjawab: ${ref}`);
    }
    const tags = new Set(spec.tags.map((t: J) => t.name));
    for (const { key, path, op } of ops) {
      const need = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      assert.deepEqual(op.parameters.filter((p: J) => p.in === 'path').map((p: J) => p.name).sort(), need, key);
      assert.ok(op.parameters.every((p: J) => p.in !== 'path' || p.required), key);
      assert.ok(op.tags.every((t: string) => tags.has(t)), `${key}: tag`);
      assert.ok(op.summary && op.description, `${key}: ringkasan & deskripsi`);
      assert.ok(Object.keys(op.responses).some((s) => s.startsWith('2')), `${key}: respons sukses`);
      if (op['x-required-scope']) assert.ok(op['x-required-scope'] in API_V1_SCOPES && op.responses['403'], `${key}: scope`);
      if (op.security?.length !== 0) assert.ok(op.responses['401'] && op.responses['429'], `${key}: 401 & 429`);
    }
  });
  test('setiap skema bisa dikompilasi & setiap contoh lolos skemanya', () => {
    const bad: string[] = [];
    const check = (at: string, media: J | undefined) => {
      if (!media) return;
      const v = ajv.compile(local(media.schema));
      if (media.example !== undefined && !v(media.example)) bad.push(`${at}: ${ajv.errorsText(v.errors).slice(0, 300)}`);
    };
    for (const { key, op } of ops) {
      check(`${key} permintaan`, op.requestBody?.content['application/json']);
      for (const [st, r] of Object.entries(op.responses as J)) check(`${key} ${st}`, r.content?.['application/json']);
    }
    for (const [ev, w] of Object.entries(spec.webhooks as J)) check(ev, w.post.requestBody.content['application/json']);
    for (const [n, r] of Object.entries(spec.components.responses as J)) check(n, r.content?.['application/json']);
    assert.deepEqual(bad, []);
  });
  test('semua rute yang benar-benar terdaftar di server ada di dokumentasi, dan sebaliknya', async () => {
    const app = Fastify();
    const live: string[] = [];
    app.addHook('onRoute', (r) => { for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') live.push(`${m} ${openPath(r.url.replace(/^\/api\/v1/, ''))}`); });
    await app.register(publicApiV1Routes, { prefix: '/api/v1', root: app });
    await app.ready();
    await app.close();
    const documented = new Set(ops.map((o) => o.key));
    assert.deepEqual(live.filter((k) => !documented.has(k) && !/openapi\.json|\*|^\w+ \/?$/.test(k)), []);
    assert.deepEqual([...documented].filter((k) => !live.includes(k)), []);
    assert.equal(ops.length, ROUTES.length);
    assert.deepEqual(Object.keys(spec.webhooks).sort(), Object.keys(WEBHOOK_V1_EVENTS).sort());
  });
  test('berkas di docs/api sama dengan hasil dari kode (jalankan npm run generate:openapi)', () => {
    for (const f of API_FILES()) {
      const old = readFileSync(new URL(`../../../${f.path}`, import.meta.url), 'utf8');
      assert.ok(f.render(old) === old, `${f.path} basi`);
    }
  });
  test('Postman memuat setiap endpoint; YAML mengutip teks ambigu', () => {
    const items = (buildPostman(buildOpenApi()).item as J[]).flatMap((f) => f.item);
    assert.equal(items.length, ROUTES.length);
    assert.equal(toYaml({ a: 'yes', b: '1.0', c: ['x: y', []], d: {}, 'message.sent': null }), 'a: "yes"\nb: "1.0"\nc:\n  - "x: y"\n  - []\nd: {}\nmessage.sent: null');
  });
});

describe('URL webhook (SSRF)', () => {
  // Modul rute membuka Redis & antrean saat diimpor; tidak dipakai di sini, jadi proses ditutup setelah hasil tercatat
  after(() => void setTimeout(() => process.exit(), 300));
  const withMode = (mode: string | undefined, fn: () => void) => {
    const old = process.env.WEBHOOK_EGRESS_MODE;
    if (mode) process.env.WEBHOOK_EGRESS_MODE = mode; else delete process.env.WEBHOOK_EGRESS_MODE;
    try { fn(); } finally { if (old === undefined) delete process.env.WEBHOOK_EGRESS_MODE; else process.env.WEBHOOK_EGRESS_MODE = old; }
  };
  test('bawaan menolak HTTP, alamat internal, metadata cloud, dan kredensial di URL', () => withMode(undefined, () => {
    for (const u of ['http://contoh.id/x', 'https://localhost/x', 'https://api.internal/x', 'https://127.0.0.1/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://10.0.0.5/x', 'https://192.168.1.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://[::ffff:127.0.0.1]/x', 'https://a:b@contoh.id/x', 'ftp://contoh.id/x'])
      assert.throws(() => assertHookUrl(u), { statusCode: 422 }, u);
    assert.doesNotThrow(() => assertHookUrl('https://erp.contoh.id/webhook'));
  }));
});
