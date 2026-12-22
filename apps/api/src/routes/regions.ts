import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { regionMeta } from '@omni/db';
import { requireUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { REGION_CODE, childRegions, getRegion, regionLabels, regionVersion, regionsByPostal, searchRegions } from '../services/regions.ts';

/** Referensi wilayah (ADR-0029): cascade, pencarian, dan kode pos. Data global, cukup login. */
export async function regionRoutes(app: FastifyInstance) {
  // Sengaja tidak mengembalikan `reply`: objeknya thenable, di-`await` akan menggantung request
  const cacheable = async (reply: FastifyReply): Promise<void> => {
    reply.header('cache-control', 'private, max-age=3600').header('x-region-version', await regionVersion());
  };

  app.get('/regions', async (req, reply) => {
    requireUser(req);
    const { parent } = z.object({ parent: z.string().regex(REGION_CODE).optional() }).parse(req.query);
    await cacheable(reply);
    return childRegions(parent ?? null);
  });
  app.get('/regions/meta', async (req) => {
    requireUser(req);
    const [m] = await db.select().from(regionMeta).where(eq(regionMeta.id, 'id'));
    return m ? { ...m.meta, version: m.version, importedAt: m.importedAt } : null;
  });
  app.get('/regions/search', async (req, reply) => {
    requireUser(req);
    const q = z.object({ q: z.string().trim().min(2).max(120), level: z.coerce.number().int().min(1).max(4).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(req.query);
    await cacheable(reply);
    return searchRegions(q.q, q);
  });
  app.get('/regions/labels', async (req, reply) => {
    requireUser(req);
    const { codes } = z.object({ codes: z.string().max(2000) }).parse(req.query);
    await cacheable(reply);
    return regionLabels(codes.split(','));
  });
  app.get('/regions/postal/:postal', async (req, reply) => {
    requireUser(req);
    const { postal } = z.object({ postal: z.string().regex(/^\d{5}$/, 'Kode pos 5 angka') }).parse(req.params);
    await cacheable(reply);
    return regionsByPostal(postal);
  });
  app.get('/regions/:code', async (req, reply) => {
    requireUser(req);
    const r = await getRegion((req.params as { code: string }).code);
    if (!r) throw new HttpError(404, 'Wilayah tidak ditemukan');
    await cacheable(reply);
    return r;
  });
}
