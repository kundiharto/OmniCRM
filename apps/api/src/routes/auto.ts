import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { autoRules, autoRuns, type AutoAction, type AutoFilter } from '@omni/db';
import { decrypt, encrypt } from '@omni/server';
import { requirePerm } from '../auth.ts';
import { HttpError, db, redis, hintError } from '../context.ts';
import { ACTION_TYPES } from '../services/auto-actions.ts';
import { executeRule, fireWebhook, invalidateRules, runManual, scanTimeRule, simulate } from '../services/auto-engine.ts';
import { OPERATORS, TEMPLATE_HELP } from '../services/auto-eval.ts';
import { DENY_TABLES, ensureTriggers, introspect, modelsFor, type ModelMeta } from '../services/auto-meta.ts';
import { RECIPES } from '../services/auto-recipes.ts';
import { audit } from '../services/audit.ts';
import { newCtx } from '../services/auto-eval.ts';

const TRIGGERS = [
  { key: 'on_create', label: 'Saat data dibuat', hint: 'Record baru muncul' },
  { key: 'on_update', label: 'Saat data diubah', hint: 'Pilih field yang dipantau & syarat sebelum/sesudah' },
  { key: 'on_create_or_update', label: 'Saat dibuat atau diubah', hint: '' },
  { key: 'on_delete', label: 'Saat data dihapus', hint: '' },
  { key: 'on_time', label: 'Berdasarkan waktu', hint: 'Sekian menit/jam/hari sebelum atau sesudah field tanggal (bisa tahunan)' },
  { key: 'on_webhook', label: 'Saat webhook masuk', hint: 'URL khusus yang dapat dipanggil sistem lain' },
  { key: 'manual', label: 'Dijalankan manual', hint: 'Tombol "Jalankan" pada record terpilih' },
] as const;
const TRIGGER_KEYS = TRIGGERS.map((t) => t.key) as [string, ...string[]];

const condition: z.ZodType<AutoFilter> = z.lazy(() =>
  z.object({
    mode: z.enum(['all', 'any']),
    items: z.array(z.union([z.object({ field: z.string().min(1).max(120), op: z.string().min(1).max(30), value: z.unknown().optional() }), condition])).max(60),
  }) as unknown as z.ZodType<AutoFilter>,
);
const actionSchema = z.object({ id: z.string().min(1).max(20), type: z.string(), label: z.string().max(100).optional(), if: condition.nullish(), params: z.record(z.string(), z.unknown()).default({}) });
const timeSchema = z.object({
  field: z.string().min(1).max(120),
  delayValue: z.number().int().min(0).max(100000),
  delayUnit: z.enum(['minutes', 'hours', 'days', 'weeks', 'months']),
  direction: z.enum(['before', 'after']),
  recurrence: z.enum(['none', 'yearly']).default('none'),
  graceHours: z.number().int().min(1).max(168).default(24),
});
const ruleBody = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).nullish(),
  active: z.boolean().optional(),
  model: z.string().min(1).max(80),
  trigger: z.enum(TRIGGER_KEYS),
  triggerFields: z.array(z.string().max(120)).max(40).default([]),
  beforeFilter: condition.nullish(),
  filter: condition.nullish(),
  time: timeSchema.nullish(),
  webhookSecret: z.string().max(200).nullish(),
  webhookLookup: z.object({ field: z.string().max(80), payloadPath: z.string().max(120) }).nullish(),
  actions: z.array(actionSchema).max(30).default([]),
  onError: z.enum(['stop', 'continue']).default('stop'),
  cooldownMinutes: z.number().int().min(0).max(100000).default(0),
  maxRunsPerHour: z.number().int().min(1).max(100000).default(500),
});

const view = (r: typeof autoRules.$inferSelect, base: string) => {
  const { webhookSecretEnc, ...rest } = r;
  return { ...rest, hasWebhookSecret: !!webhookSecretEnc, webhookUrl: r.webhookToken ? `${base}/api/auto/hook/${r.webhookToken}` : null };
};
const baseUrl = () => (process.env.PUBLIC_BASE_URL ?? '').replace(/\/$/, '');

/** Validasi aturan terhadap metadata model (field, operator, jenis aksi). */
async function validate(workspaceId: string, b: z.infer<typeof ruleBody>) {
  const models = await modelsFor(workspaceId);
  const m = models.get(b.model);
  if (!m) throw new HttpError(400, `Model "${b.model}" tidak tersedia untuk otomasi`);
  if (DENY_TABLES.has(b.model)) throw new HttpError(400, 'Model ini tidak boleh diotomasi');
  const ops = new Set(OPERATORS.map((o) => o.key));
  const types = new Set<string>(ACTION_TYPES.map((t) => t.type));
  const fieldOk = (f: string) => {
    const head = f.split('.')[0]!;
    if (['record', 'old', 'payload'].includes(head)) return true; // jalur lanjutan (relasi/payload)
    return m.fields.some((x) => x.key === f) || m.fields.some((x) => x.key === head) || /^[a-z_][a-z0-9_]*$/.test(head);
  };
  const walk = (f: AutoFilter | null | undefined, where: string) => {
    for (const it of f?.items ?? []) {
      if ('items' in it) walk(it, where);
      else {
        if (!ops.has(it.op)) throw new HttpError(400, `${where}: operator "${it.op}" tidak dikenal`);
        if (!fieldOk(it.field)) throw new HttpError(400, `${where}: field "${it.field}" tidak dikenal`);
      }
    }
  };
  walk(b.filter, 'Kondisi');
  walk(b.beforeFilter, 'Kondisi sebelum');
  const seen = new Set<string>();
  for (const a of b.actions) {
    if (!types.has(a.type)) throw new HttpError(400, `Jenis aksi "${a.type}" tidak dikenal`);
    if (seen.has(a.id)) throw new HttpError(400, 'ID aksi ganda');
    seen.add(a.id);
    walk(a.if as AutoFilter | null | undefined, `Syarat aksi ${a.type}`);
  }
  if (b.trigger === 'on_time') {
    if (!b.time) throw new HttpError(400, 'Pemicu waktu butuh pengaturan waktu');
    if (!m.dateFields.includes(b.time.field) && !m.fields.some((f) => f.key === b.time!.field && (f.type === 'date' || f.type === 'datetime'))) throw new HttpError(400, 'Field waktu harus bertipe tanggal');
    if (!('column' in m.workspace)) throw new HttpError(400, 'Pemicu waktu belum mendukung model ini (tidak punya workspace langsung)');
  }
  if (b.trigger === 'on_update' || b.trigger === 'on_create_or_update') for (const f of b.triggerFields) if (!m.fields.some((x) => x.key === f)) throw new HttpError(400, `Field pantauan "${f}" tidak dikenal`);
  if (b.actions.some((a) => a.type === 'wait') && b.trigger === 'on_delete') throw new HttpError(400, 'Aksi "Tunggu" tidak cocok untuk pemicu hapus');
  return m;
}

function prepareActions(actions: z.infer<typeof actionSchema>[], prev: AutoAction[] = []): AutoAction[] {
  return actions.map((a) => {
    const params = { ...a.params } as Record<string, unknown>;
    if (a.type === 'webhook_out') {
      const secret = typeof params.secret === 'string' ? params.secret : '';
      delete params.secret;
      if (secret) params.secretEnc = encrypt(secret);
      else if (!params.secretEnc) {
        const old = prev.find((p) => p.id === a.id)?.params.secretEnc;
        if (old) params.secretEnc = old;
      }
    }
    return { id: a.id, type: a.type, label: a.label, if: (a.if as AutoFilter | null | undefined) ?? undefined, params };
  });
}
const maskActions = (actions: AutoAction[]) => actions.map((a) => (a.type === 'webhook_out' ? { ...a, params: { ...a.params, secretEnc: undefined, hasSecret: !!a.params.secretEnc } } : a));
const actor = (me: { workspaceId: string; id: string; name: string; role: string }) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });

async function own(ws: string, id: string) {
  const [r] = await db.select().from(autoRules).where(and(eq(autoRules.id, id), eq(autoRules.workspaceId, ws)));
  if (!r) throw new HttpError(404, 'Aturan tidak ditemukan');
  return r;
}

export async function autoRoutes(app: FastifyInstance) {
  // ── Metadata (otomatis dari database; modul baru langsung muncul) ──
  app.get('/auto/meta', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const models = await modelsFor(me.workspaceId);
    const rules = await db.select({ model: autoRules.model, n: sql<number>`count(*)::int` }).from(autoRules).where(eq(autoRules.workspaceId, me.workspaceId)).groupBy(autoRules.model);
    const count = new Map(rules.map((r) => [r.model, r.n]));
    const list = [...models.values()].map((m: ModelMeta) => ({ ...m, ruleCount: count.get(m.key) ?? 0, supportsTime: 'column' in m.workspace && m.dateFields.length > 0 }));
    list.sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    const [{ n: triggers }] = (await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_trigger where tgname = 'auto_capture'`)) as unknown as { n: number }[];
    return { models: list, triggers: TRIGGERS, operators: OPERATORS, actions: ACTION_TYPES, templateHelp: TEMPLATE_HELP, denied: [...DENY_TABLES].sort(), captureTriggers: triggers };
  });

  /** Paksa pindai ulang database (mis. setelah migrasi modul baru) & pasang trigger. */
  app.post('/auto/rescan', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const before = new Set((await introspect()).keys());
    await ensureTriggers();
    const after = await introspect(true);
    return { models: after.size, added: [...after.keys()].filter((k) => !before.has(k)) };
  });

  // ── CRUD aturan ──
  app.get('/auto/rules', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const rows = await db.select().from(autoRules).where(eq(autoRules.workspaceId, me.workspaceId)).orderBy(autoRules.sortOrder, autoRules.createdAt);
    return rows.map((r) => ({ ...view(r, baseUrl()), actions: maskActions(r.actions) }));
  });

  app.get('/auto/rules/:id', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const r = await own(me.workspaceId, (req.params as { id: string }).id);
    return { ...view(r, baseUrl()), actions: maskActions(r.actions) };
  });

  app.post('/auto/rules', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const b = ruleBody.parse(req.body);
    await validate(me.workspaceId, b);
    const [r] = await db
      .insert(autoRules)
      .values({
        workspaceId: me.workspaceId, name: b.name, description: b.description ?? null, active: false, model: b.model, trigger: b.trigger, triggerFields: b.triggerFields,
        beforeFilter: b.beforeFilter ?? null, filter: b.filter ?? null, time: b.trigger === 'on_time' ? b.time ?? null : null,
        webhookToken: b.trigger === 'on_webhook' ? randomBytes(24).toString('hex') : null, webhookSecretEnc: b.webhookSecret ? encrypt(b.webhookSecret) : null, webhookLookup: b.webhookLookup ?? null,
        actions: prepareActions(b.actions), onError: b.onError, cooldownMinutes: b.cooldownMinutes, maxRunsPerHour: b.maxRunsPerHour, createdBy: me.id,
      })
      .returning();
    await audit(actor(me), 'auto.create', 'auto_rule', r!.id, null, { name: b.name, model: b.model, trigger: b.trigger }, req.ip);
    invalidateRules();
    return { ...view(r!, baseUrl()), actions: maskActions(r!.actions) };
  });

  app.put('/auto/rules/:id', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const old = await own(me.workspaceId, (req.params as { id: string }).id);
    const b = ruleBody.parse(req.body);
    await validate(me.workspaceId, b);
    const isHook = b.trigger === 'on_webhook';
    const [r] = await db
      .update(autoRules)
      .set({
        name: b.name, description: b.description ?? null, model: b.model, trigger: b.trigger, triggerFields: b.triggerFields, beforeFilter: b.beforeFilter ?? null, filter: b.filter ?? null,
        time: b.trigger === 'on_time' ? b.time ?? null : null, webhookToken: isHook ? old.webhookToken ?? randomBytes(24).toString('hex') : null,
        webhookSecretEnc: !isHook ? null : b.webhookSecret === '' ? null : b.webhookSecret ? encrypt(b.webhookSecret) : old.webhookSecretEnc,
        webhookLookup: isHook ? b.webhookLookup ?? null : null, actions: prepareActions(b.actions, old.actions), onError: b.onError, cooldownMinutes: b.cooldownMinutes, maxRunsPerHour: b.maxRunsPerHour,
        ...(b.active !== undefined ? { active: b.active, pausedReason: b.active ? null : old.pausedReason } : {}), updatedAt: new Date(),
      })
      .where(eq(autoRules.id, old.id))
      .returning();
    if (JSON.stringify(old.time) !== JSON.stringify(r!.time)) await redis.del(`auto:time:last:${old.id}`);
    await audit(actor(me), 'auto.update', 'auto_rule', old.id, null, { name: b.name }, req.ip);
    invalidateRules();
    return { ...view(r!, baseUrl()), actions: maskActions(r!.actions) };
  });

  app.post('/auto/rules/:id/toggle', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const old = await own(me.workspaceId, (req.params as { id: string }).id);
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    if (active && !old.actions.length) throw hintError(400, 'auto.no_actions', { id: old.id });
    await db.update(autoRules).set({ active, pausedReason: null, updatedAt: new Date() }).where(eq(autoRules.id, old.id));
    // Mulai dari "sekarang": tidak menjalankan ulang kejadian waktu di masa lalu
    if (active && old.trigger === 'on_time') await redis.set(`auto:time:last:${old.id}`, String(Date.now()));
    await audit(actor(me), active ? 'auto.enable' : 'auto.disable', 'auto_rule', old.id, null, { name: old.name }, req.ip);
    invalidateRules();
    return { ok: true };
  });

  app.post('/auto/rules/:id/duplicate', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const old = await own(me.workspaceId, (req.params as { id: string }).id);
    const [r] = await db
      .insert(autoRules)
      .values({ ...old, id: undefined as never, name: `${old.name} (salinan)`, active: false, webhookToken: old.trigger === 'on_webhook' ? randomBytes(24).toString('hex') : null, runCount: 0, failCount: 0, lastRunAt: null, pausedReason: null, createdAt: undefined as never, updatedAt: new Date(), createdBy: me.id })
      .returning();
    await audit(actor(me), 'auto.duplicate', 'auto_rule', r!.id, null, { from: old.id }, req.ip);
    return { ...view(r!, baseUrl()), actions: maskActions(r!.actions) };
  });

  app.delete('/auto/rules/:id', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const old = await own(me.workspaceId, (req.params as { id: string }).id);
    await db.delete(autoRules).where(eq(autoRules.id, old.id));
    await audit(actor(me), 'auto.delete', 'auto_rule', old.id, null, { name: old.name }, req.ip);
    invalidateRules();
    return { ok: true };
  });

  // ── Uji (tanpa efek) ──
  app.get('/auto/records', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const q = z.object({ model: z.string(), q: z.string().max(80).default('') }).parse(req.query);
    const m = (await modelsFor(me.workspaceId)).get(q.model);
    if (!m || !('column' in m.workspace) || m.pk.length !== 1) return [];
    const label = ['name', 'title', 'number', 'phone', 'email', 'body'].find((c) => m.fields.some((f) => f.key === c)) ?? m.pk[0]!;
    const t = sql.identifier(m.key);
    const rows = await db.execute<{ id: string; label: string | null }>(sql`select ${sql.identifier(m.pk[0]!)}::text as id, ${sql.identifier(label)}::text as label from ${t} where workspace_id = ${me.workspaceId} ${q.q ? sql`and ${sql.identifier(label)}::text ilike ${'%' + q.q.replace(/[%_]/g, '') + '%'}` : sql``} order by ${m.fields.some((f) => f.key === 'created_at') ? sql`created_at desc` : sql`1`} limit 20`);
    return rows.map((r) => ({ id: r.id, label: (r.label ?? r.id).slice(0, 80) }));
  });

  app.post('/auto/rules/:id/simulate', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const r = await own(me.workspaceId, (req.params as { id: string }).id);
    const b = z.object({ recordId: z.string().max(100).nullish(), payload: z.record(z.string(), z.unknown()).default({}) }).parse(req.body ?? {});
    return simulate(r, b.recordId ?? null, b.payload);
  });

  /** Pratinjau pemicu waktu: record mana yang akan terpicu sekarang (tanpa menjalankan). */
  app.post('/auto/rules/:id/preview-time', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const r = await own(me.workspaceId, (req.params as { id: string }).id);
    if (r.trigger !== 'on_time') throw new HttpError(400, 'Bukan aturan berbasis waktu');
    const res = await scanTimeRule(r, { dryRun: true, now: new Date(Date.now() + 24 * 3_600_000) });
    return { candidates: res.candidates.slice(0, 20).map((c) => ({ id: c.id, name: c.name ?? c.title ?? c.number ?? c.id })) };
  });

  // ── Jalankan manual ──
  app.post('/auto/rules/:id/run', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const r = await own(me.workspaceId, (req.params as { id: string }).id);
    if (r.trigger !== 'manual') throw new HttpError(400, 'Aturan ini bukan berjenis manual');
    const { recordIds } = z.object({ recordIds: z.array(z.string().max(100)).min(1).max(200) }).parse(req.body);
    await audit(actor(me), 'auto.run_manual', 'auto_rule', r.id, null, { count: recordIds.length }, req.ip);
    return { results: await runManual(r, recordIds) };
  });

  // ── Log ──
  app.get('/auto/runs', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const q = z.object({ ruleId: z.string().uuid().optional(), status: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(60) }).parse(req.query);
    const rows = await db
      .select({ id: autoRuns.id, ruleId: autoRuns.ruleId, ruleName: autoRules.name, model: autoRuns.model, recordId: autoRuns.recordId, trigger: autoRuns.trigger, status: autoRuns.status, steps: autoRuns.steps, error: autoRuns.error, startedAt: autoRuns.startedAt, finishedAt: autoRuns.finishedAt, resumeAt: autoRuns.resumeAt })
      .from(autoRuns)
      .innerJoin(autoRules, eq(autoRules.id, autoRuns.ruleId))
      .where(and(eq(autoRuns.workspaceId, me.workspaceId), q.ruleId ? eq(autoRuns.ruleId, q.ruleId) : undefined, q.status ? eq(autoRuns.status, q.status) : undefined))
      .orderBy(desc(autoRuns.startedAt))
      .limit(q.limit);
    return rows;
  });

  /** Ulangi run yang gagal: jalankan ulang aturan dengan snapshot konteks yang sama. */
  app.post('/auto/runs/:id/retry', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const [run] = await db.select().from(autoRuns).where(and(eq(autoRuns.id, (req.params as { id: string }).id), eq(autoRuns.workspaceId, me.workspaceId)));
    if (!run) throw new HttpError(404, 'Run tidak ditemukan');
    const rule = await own(me.workspaceId, run.ruleId);
    const s = run.ctx as { record: Record<string, unknown> | null; old: Record<string, unknown> | null; changed: string[]; payload: Record<string, unknown> };
    const res = await executeRule(rule, newCtx(me.workspaceId, run.model, { record: s.record, old: s.old, changed: s.changed ?? [], payload: s.payload ?? {} }), { trigger: run.trigger });
    await audit(actor(me), 'auto.retry', 'auto_run', run.id, null, {}, req.ip);
    return { status: res.status };
  });

  app.get('/auto/stats', async (req) => {
    const me = requirePerm(req, 'automation.auto_view');
    const [s] = (await db.execute(sql`select
      (select count(*)::int from auto_events where workspace_id = ${me.workspaceId} and processed_at is null) as pending,
      (select count(*)::int from auto_runs where workspace_id = ${me.workspaceId} and started_at > now() - interval '24 hours') as runs24,
      (select count(*)::int from auto_runs where workspace_id = ${me.workspaceId} and started_at > now() - interval '24 hours' and status in ('failed','partial')) as failed24,
      (select count(*)::int from auto_runs where workspace_id = ${me.workspaceId} and status = 'waiting') as waiting`)) as unknown as Record<string, number>[];
    return s;
  });

  // ── Resep ──
  app.get('/auto/recipes', async (req) => {
    requirePerm(req, 'automation.view');
    return RECIPES.map(({ actions: _a, ...r }) => ({ ...r, actionCount: _a.length }));
  });

  app.post('/auto/recipes/:key/use', async (req) => {
    const me = requirePerm(req, 'automation.auto_manage');
    const rec = RECIPES.find((r) => r.key === (req.params as { key: string }).key);
    if (!rec) throw new HttpError(404, 'Resep tidak ditemukan');
    const models = await modelsFor(me.workspaceId);
    if (!models.has(rec.model)) throw new HttpError(400, `Model "${rec.model}" belum tersedia di database ini`);
    const [r] = await db
      .insert(autoRules)
      .values({ workspaceId: me.workspaceId, name: rec.name, description: rec.description, active: false, model: rec.model, trigger: rec.trigger, triggerFields: rec.triggerFields ?? [], beforeFilter: rec.beforeFilter ?? null, filter: rec.filter ?? null, time: rec.time ?? null, webhookToken: rec.trigger === 'on_webhook' ? randomBytes(24).toString('hex') : null, actions: rec.actions, cooldownMinutes: rec.cooldownMinutes ?? 0, recipe: rec.key, createdBy: me.id })
      .returning();
    await audit(actor(me), 'auto.recipe', 'auto_rule', r!.id, null, { recipe: rec.key }, req.ip);
    return { ...view(r!, baseUrl()), actions: maskActions(r!.actions) };
  });
}

/** Webhook masuk publik (token di URL; HMAC opsional). Dipisah agar body mentah tersedia untuk tanda tangan. */
export async function autoHookRoutes(app: FastifyInstance) {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.post('/auto/hook/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    if (!/^[0-9a-f]{48}$/.test(token)) return reply.code(404).send({ error: 'not found' });
    const n = await redis.incr(`auto:hook:rl:${token}:${Math.floor(Date.now() / 60_000)}`);
    if (n === 1) await redis.expire(`auto:hook:rl:${token}:${Math.floor(Date.now() / 60_000)}`, 120);
    if (n > 120) return reply.code(429).send({ error: 'terlalu banyak permintaan' });
    const [rule] = await db.select().from(autoRules).where(and(eq(autoRules.webhookToken, token), eq(autoRules.trigger, 'on_webhook')));
    if (!rule || !rule.active) return reply.code(404).send({ error: 'not found' });
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    if (rule.webhookSecretEnc) {
      const ts = String(req.headers['x-omni-timestamp'] ?? '');
      const sig = String(req.headers['x-omni-signature'] ?? '').replace(/^v1=/, '');
      const exp = createHmac('sha256', decrypt(rule.webhookSecretEnc)).update(`${ts}.${raw.toString('utf8')}`).digest('hex');
      const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
      if (!fresh || sig.length !== exp.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return reply.code(401).send({ error: 'invalid signature' });
    }
    let payload: Record<string, unknown> = {};
    try {
      const j = raw.length ? JSON.parse(raw.toString('utf8')) : {};
      payload = j && typeof j === 'object' && !Array.isArray(j) ? j : { value: j };
    } catch {
      return reply.code(400).send({ error: 'invalid json' });
    }
    const res = await fireWebhook(rule, payload);
    return { ok: true, status: res.status };
  });
}
