/** Alat HTTP kustom untuk AI (Fase 31, ADR-0039): didaftarkan admin; AI hanya memilih nama & argumen. */
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { aiHttpTools } from '@omni/db';
import { encrypt, validateCustomHeaders } from '@omni/server';
import { requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { audit } from '../services/audit.ts';
import { callHttpTool } from '../services/ai-tools.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const body = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{1,29}$/, 'Nama snake_case 2–30 karakter'),
  description: z.string().trim().min(10).max(300),
  method: z.enum(['GET', 'POST']).default('GET'),
  url: z.url().max(500).refine((u) => /^https?:\/\//.test(u), 'Harus http(s)'),
  params: z.array(z.object({ name: z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), type: z.enum(['string', 'number']), required: z.boolean(), description: z.string().max(120).default('') })).max(8).default([]),
  headers: z.record(z.string(), z.string().max(500)).optional(),
  active: z.boolean().default(true),
});

export async function aiToolRoutes(app: FastifyInstance) {
  const view = (t: typeof aiHttpTools.$inferSelect) => ({ id: t.id, name: t.name, description: t.description, method: t.method, url: t.url, params: t.params, active: t.active, hasHeaders: !!t.headersEncrypted });
  const idOf = (req: { params: unknown }) => { const id = (req.params as { id: string }).id; if (!UUID.test(id)) throw new HttpError(404, 'Alat tidak ditemukan'); return id; };
  const hdr = (h?: Record<string, string>) => { if (!h || !Object.keys(h).length) return null; validateCustomHeaders(h); return encrypt(JSON.stringify(h)); };

  app.get('/ai/tools', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    return (await db.select().from(aiHttpTools).where(eq(aiHttpTools.workspaceId, me.workspaceId)).orderBy(asc(aiHttpTools.name))).map(view);
  });
  app.post('/ai/tools', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const b = body.parse(req.body);
    try {
      const [r] = await db.insert(aiHttpTools).values({ workspaceId: me.workspaceId, name: b.name, description: b.description, method: b.method, url: b.url, params: b.params, headersEncrypted: hdr(b.headers), active: b.active }).returning();
      await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'ai.tool.create', 'ai_http_tool', r!.id, null, { name: b.name, host: new URL(b.url).host }, req.ip);
      return view(r!);
    } catch (err) {
      if (String((err as { cause?: { code?: string } }).cause?.code) === '23505') throw new HttpError(409, 'Nama alat sudah dipakai');
      throw err;
    }
  });
  app.put('/ai/tools/:id', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const b = body.parse(req.body);
    const [cur] = await db.select().from(aiHttpTools).where(and(eq(aiHttpTools.id, idOf(req)), eq(aiHttpTools.workspaceId, me.workspaceId)));
    if (!cur) throw new HttpError(404, 'Alat tidak ditemukan');
    const [r] = await db.update(aiHttpTools).set({ name: b.name, description: b.description, method: b.method, url: b.url, params: b.params, active: b.active, ...(b.headers !== undefined ? { headersEncrypted: hdr(b.headers) } : {}) }).where(eq(aiHttpTools.id, cur.id)).returning();
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role }, 'ai.tool.update', 'ai_http_tool', cur.id, null, { name: b.name }, req.ip);
    return view(r!);
  });
  app.delete('/ai/tools/:id', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    await db.delete(aiHttpTools).where(and(eq(aiHttpTools.id, idOf(req)), eq(aiHttpTools.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  /** Uji panggil dengan argumen contoh (lewat kebijakan egress yang sama dengan AI) */
  app.post('/ai/tools/:id/test', async (req) => {
    const me = requirePerm(req, 'ai.admin');
    const { args } = z.object({ args: z.record(z.string(), z.unknown()).default({}) }).parse(req.body ?? {});
    const [t] = await db.select().from(aiHttpTools).where(and(eq(aiHttpTools.id, idOf(req)), eq(aiHttpTools.workspaceId, me.workspaceId)));
    if (!t) throw new HttpError(404, 'Alat tidak ditemukan');
    try {
      return await callHttpTool(me.workspaceId, t, args);
    } catch (err) {
      return { ok: false, text: `Gagal: ${(err as Error).message.slice(0, 200)}` };
    }
  });
}
