import type { FastifyInstance } from 'fastify';
import { FEATURES } from '@omni/shared';
import { auditLogs } from '@omni/db';
import { db, log } from '../context.ts';

/** Catat aksi sensitif ke audit_logs (append-only, ADR-0023). Tidak pernah melempar ke pemanggil. */
export async function audit(
  actor: { workspaceId: string; id: string | null; name?: string | null; role?: string | null } | null,
  action: string,
  targetType: string,
  targetId: string | null,
  reason: string | null,
  meta: Record<string, unknown> = {},
  ip?: string,
) {
  if (!actor) return;
  try {
    await db.insert(auditLogs).values({ workspaceId: actor.workspaceId, actorId: actor.id, actorName: actor.name ?? null, actorRole: actor.role ?? null, action, targetType, targetId, reason, meta, ip: ip ?? null });
  } catch (err) {
    log.error({ err, action }, 'gagal menulis audit log');
  }
}

/**
 * Audit otomatis terpusat (ADR-0041): permintaan staf yang SUKSES pada rute yang dideklarasikan `autoAudit` di registry fitur
 * dicatat ke audit log (siapa, apa, target) tanpa isi permintaan (tanpa data pribadi). Fitur baru cukup mendaftarkan polanya.
 */
export function installAutoAudit(app: FastifyInstance) {
  const rules = FEATURES.flatMap((f) => (f.autoAudit ?? []).map((p) => ({ feature: f.id, re: new RegExp(p) })));
  const MUT = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  app.addHook('onResponse', async (req, reply) => {
    const url = req.routeOptions?.url;
    if (!url || !req.user || !MUT.has(req.method) || reply.statusCode >= 300) return;
    const path = url.replace(/^\/api(?=\/)/, '');
    const rule = rules.find((r) => r.re.test(`${req.method} ${path}`));
    if (!rule) return;
    const id = (req.params as { id?: string } | undefined)?.id;
    const verb = req.method === 'DELETE' ? 'delete' : req.method === 'POST' ? 'create_or_act' : 'update';
    await audit(req.user, `${rule.feature}.${verb}`, rule.feature, id && /^[0-9a-f-]{36}$/i.test(id) ? id : null, null, { route: `${req.method} ${path}` }, req.ip);
  });
}
