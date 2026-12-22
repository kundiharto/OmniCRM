import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, requirePerm } from '../auth.ts';
import { HttpError } from '../context.ts';
import { FIX_RISK, createRequest, dismissFinding, healthCycle, remediationReport, restoreFinding, runFix, setRequestDone, type FixId } from '../services/health-remediation.ts';
import { acknowledgePermissions, syncWorkspaceCatalog, applyDefaultsToSystemRoles, pendingPermissions } from '../services/permission-review.ts';

/** Kesehatan izin & integrasi + peninjauan izin baru (ADR-0041). */
export async function featureHealthRoutes(app: FastifyInstance) {
  app.get('/system/health', async (req) => remediationReport(requirePerm(req, 'system.health').workspaceId));

  /** Hitung ulang izin baru tanpa menunggu restart (mis. setelah deploy tanpa boot ulang). Idempotent. */
  app.post('/system/health/resync', async (req) => {
    const me = requirePerm(req, 'system.health');
    const r = await syncWorkspaceCatalog(me.workspaceId);
    return { ok: true, added: r.added, removed: r.removed, baselined: r.baselined };
  });

  app.post('/system/health/fix', async (req) => {
    const me = requirePerm(req, 'system.health', 'users.roles');
    const { id } = z.object({ id: z.enum(['clean_stale_permissions', 'apply_role_defaults', 'enable_retention']) }).parse(req.body);
    if (FIX_RISK[id as FixId] === 'medium' && me.role !== 'admin' && !can(me, 'config.manage')) throw new HttpError(403, 'Perbaikan berisiko sedang hanya untuk admin');
    return { ok: true, changed: await runFix(me, id) };
  });

  /** Tandai temuan sebagai "sengaja" (pengecualian) / pulihkan. */
  app.post('/system/health/dismiss', async (req) => {
    const me = requirePerm(req, 'system.health');
    const b = z.object({ id: z.string().max(80), note: z.string().trim().min(3).max(200) }).parse(req.body);
    await dismissFinding(me, b.id, b.note);
    return { ok: true };
  });
  app.post('/system/health/restore', async (req) => {
    const me = requirePerm(req, 'system.health');
    await restoreFinding(me, z.object({ id: z.string().max(80) }).parse(req.body).id);
    return { ok: true };
  });

  /** Permintaan perbaikan untuk pengembang (butuh kode/keputusan) — hanya disimpan sebagai teks siap tempel. */
  app.post('/system/health/requests', async (req) => {
    const me = requirePerm(req, 'system.health');
    const b = z.object({ key: z.string().max(120), title: z.string().max(200), text: z.string().max(4000) }).parse(req.body);
    return createRequest(me, b.key, b.title, b.text);
  });
  app.patch('/system/health/requests/:id', async (req) => {
    const me = requirePerm(req, 'system.health');
    await setRequestDone(me, (req.params as { id: string }).id, z.object({ done: z.boolean() }).parse(req.body).done);
    return { ok: true };
  });

  /** Jalankan satu putaran pemeriksaan sekarang (sama seperti jadwal harian). */
  app.post('/system/health/run', async (req) => ({ ok: true, ...(await healthCycle(requirePerm(req, 'system.health').workspaceId)) }));

  // ── Izin baru perlu ditinjau (tampil di Pengaturan → Peran & izin) ──
  app.get('/org/permission-review', async (req) => {
    const me = requirePerm(req, 'users.roles');
    return { pending: await pendingPermissions(me.workspaceId) };
  });

  app.post('/org/permission-review/ack', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const b = z.object({ keys: z.union([z.literal('all'), z.array(z.string().max(60)).max(500)]) }).parse(req.body);
    return { ok: true, acknowledged: await acknowledgePermissions(me, b.keys) };
  });

  app.post('/org/permission-review/apply-defaults', async (req) => {
    const me = requirePerm(req, 'users.roles');
    const b = z.object({ keys: z.array(z.string().max(60)).min(1).max(500) }).parse(req.body);
    return { ok: true, changed: await applyDefaultsToSystemRoles(me, b.keys) };
  });
}
