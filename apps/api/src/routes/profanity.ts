import { createRequire } from 'node:module';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { profanityEvents, profanityTerms } from '@omni/db';
import { requirePerm } from '../auth.ts';
import { HttpError, db, isUniqueViolation } from '../context.ts';
import { audit } from '../services/audit.ts';
import { invalidateProfanity, profanityRuntime } from '../services/profanity.ts';
import { detect, DEFAULT_ENGINE_CONFIG } from '../services/profanity-engine.ts';

const lib = createRequire(import.meta.url)('indonesian-badwords/package.json') as { version: string; license: string };
const MAX_TERMS = 500;
/** Huruf/angka/spasi/tanda baca ringan; huruf besar → kecil. Tidak ada regex/AI: pencocokan batas-kata oleh mesin. */
const termText = z.string().trim().min(2).max(60).regex(/^[\p{L}\p{N}][\p{L}\p{N} '.\-]*$/u, 'Hanya huruf, angka, spasi, apostrof, titik, dan strip').transform((s) => s.toLowerCase().normalize('NFKC').replace(/\s+/g, ' '));

/** Filter kata kasar (ADR-0042) — kata kustom, pengecualian, log deteksi (tanpa isi pesan), dan uji teks. */
export async function profanityRoutes(app: FastifyInstance) {
  app.get('/profanity/overview', async (req) => {
    const me = requirePerm(req, 'profanity.view');
    const since = new Date(Date.now() - 30 * 86400_000);
    const [terms, byLevel, bySource, recent, rt] = await Promise.all([
      db.select().from(profanityTerms).where(eq(profanityTerms.workspaceId, me.workspaceId)).orderBy(profanityTerms.kind, profanityTerms.term),
      db.select({ level: profanityEvents.level, n: sql<number>`count(*)::int` }).from(profanityEvents).where(and(eq(profanityEvents.workspaceId, me.workspaceId), gte(profanityEvents.createdAt, since))).groupBy(profanityEvents.level),
      db.select({ source: profanityEvents.source, n: sql<number>`count(*)::int` }).from(profanityEvents).where(and(eq(profanityEvents.workspaceId, me.workspaceId), gte(profanityEvents.createdAt, since))).groupBy(profanityEvents.source),
      db.select().from(profanityEvents).where(eq(profanityEvents.workspaceId, me.workspaceId)).orderBy(desc(profanityEvents.createdAt)).limit(50),
      profanityRuntime(me.workspaceId),
    ]);
    return {
      library: { name: 'indonesian-badwords', version: lib.version, license: lib.license, source: 'https://github.com/drizki/indonesian-badwords' },
      settings: { inbound: rt.inbound, outbound: rt.outbound, min: rt.min, groupAction: rt.groupAction, thorough: rt.cfgIn.thorough, expanded: rt.cfgIn.expanded },
      terms, stats: { days: 30, byLevel, bySource }, recent, limits: { maxTerms: MAX_TERMS },
    };
  });

  const termBody = z.object({ kind: z.enum(['custom', 'allow']), term: termText, severity: z.number().int().min(1).max(3).optional(), scope: z.enum(['in', 'out', 'both']).default('both') });
  app.post('/profanity/terms', async (req) => {
    const me = requirePerm(req, 'profanity.manage');
    const b = termBody.parse(req.body);
    const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(profanityTerms).where(eq(profanityTerms.workspaceId, me.workspaceId))) as [{ n: number }];
    if (n >= MAX_TERMS) throw new HttpError(400, `Maksimum ${MAX_TERMS} kata/pengecualian per workspace`);
    try {
      const [row] = await db.insert(profanityTerms).values({ workspaceId: me.workspaceId, kind: b.kind, term: b.term, severity: b.kind === 'custom' ? (b.severity ?? 2) : null, scope: b.kind === 'custom' ? b.scope : 'both', createdBy: me.id }).returning();
      invalidateProfanity(me.workspaceId);
      await audit(me, 'profanity.term_add', 'profanity_term', row!.id, null, { kind: b.kind, severity: row!.severity, scope: row!.scope }, req.ip); // istilah tidak dicatat di audit
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'Sudah ada di daftar');
      throw err;
    }
  });

  app.delete('/profanity/terms/:id', async (req) => {
    const me = requirePerm(req, 'profanity.manage');
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const [row] = await db.delete(profanityTerms).where(and(eq(profanityTerms.id, id), eq(profanityTerms.workspaceId, me.workspaceId))).returning({ id: profanityTerms.id, kind: profanityTerms.kind });
    if (!row) throw new HttpError(404, 'Tidak ditemukan');
    invalidateProfanity(me.workspaceId);
    await audit(me, 'profanity.term_remove', 'profanity_term', id, null, { kind: row.kind }, req.ip);
    return { ok: true };
  });

  /** Uji teks / periksa rancangan kampanye. Teks TIDAK disimpan, tidak dicatat, dan tidak memicu notifikasi/aksi. */
  app.post('/profanity/check', async (req) => {
    const me = requirePerm(req, 'profanity.view');
    const b = z.object({ text: z.string().min(1).max(4096), direction: z.enum(['in', 'out']).default('out') }).parse(req.body);
    const rt = await profanityRuntime(me.workspaceId);
    const d = detect(b.text, b.direction === 'in' ? rt.cfgIn : rt.cfgOut);
    return { clean: !d, detection: d, minLevel: rt.min, wouldAct: !!d && ['ringan', 'sedang', 'berat'].indexOf(d.level) >= ['ringan', 'sedang', 'berat'].indexOf(rt.min), standard: !!detect(b.text, DEFAULT_ENGINE_CONFIG) };
  });
}
