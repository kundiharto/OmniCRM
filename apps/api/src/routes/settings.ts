import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LINKED_SETTINGS, SETTINGS_REGISTRY, SETTING_BY_KEY, SETTING_GROUPS, type SettingDef } from '@omni/shared';
import { effectiveDefault } from '@omni/db';
import { can, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, settings } from '../context.ts';
import { audit } from '../services/audit.ts';
import { invalidateProfanity } from '../services/profanity.ts';

/** Boleh mengubah bila punya `config.manage` ATAU izin khusus parameter itu (mis. governance.settings untuk retensi). */
const canEdit = (u: AuthUser, d: SettingDef) => can(u, 'config.manage') || (!!d.perm && can(u, d.perm));

/**
 * Konfigurasi terpusat (ADR-0036). Seluruh daftar parameter dirender dari registry di @omni/shared;
 * endpoint ini generik — menambah parameter TIDAK perlu mengubah route.
 */
export async function settingsRoutes(app: FastifyInstance) {
  app.get('/settings/config', async (req) => {
    const me = requirePerm(req, 'config.view');
    const { values, changed, defaults } = await settings.all(me.workspaceId);
    return {
      groups: SETTING_GROUPS,
      definitions: SETTINGS_REGISTRY.map((d) => ({ ...d, default: effectiveDefault(d), editable: canEdit(me, d) })),
      values,
      defaults,
      changed,
      linked: LINKED_SETTINGS.filter((l) => !l.perm || can(me, l.perm)),
      canManage: can(me, 'config.manage'),
    };
  });

  app.patch('/settings/config', async (req) => {
    const me = requirePerm(req, 'config.view');
    const body = z.object({ values: z.record(z.string(), z.unknown()).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 100, 'Tidak ada perubahan') }).strict().parse(req.body);
    const r = await settings.set(me.workspaceId, body.values, { id: me.id, name: me.name }, (d) => canEdit(me, d));
    if (!r.ok) throw new HttpError(400, r.errors.join('; '));
    if (r.changes.some((c) => c.key.startsWith('profanity.'))) invalidateProfanity(me.workspaceId);
    for (const c of r.changes) await audit(me, 'settings.update', 'setting', null, null, { key: c.key, old: c.old, new: c.new, clamped: c.clamped }, req.ip);
    return { changes: r.changes, ...(await settings.all(me.workspaceId)) };
  });

  app.post('/settings/config/reset', async (req) => {
    const me = requirePerm(req, 'config.view');
    const body = z.object({ keys: z.array(z.string()).max(200).optional(), group: z.string().optional() }).strict().parse(req.body);
    const keys = body.keys ?? SETTINGS_REGISTRY.filter((d) => d.group === body.group).map((d) => d.key);
    if (!keys.length) throw new HttpError(400, 'Tidak ada parameter yang dipilih');
    if (keys.some((k) => !SETTING_BY_KEY.has(k))) throw new HttpError(400, 'Parameter tidak dikenal');
    const r = await settings.reset(me.workspaceId, keys, { id: me.id, name: me.name }, (d) => canEdit(me, d));
    invalidateProfanity(me.workspaceId);
    for (const c of r.changes) await audit(me, 'settings.reset', 'setting', null, null, { key: c.key, old: c.old, new: c.new }, req.ip);
    return { changes: r.changes, ...(await settings.all(me.workspaceId)) };
  });

  app.get('/settings/config/history', async (req) => {
    const me = requirePerm(req, 'config.view');
    const q = z.object({ key: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    const rows = await settings.history(me.workspaceId, q);
    return { history: rows.map((h) => ({ id: h.id, key: h.key, label: SETTING_BY_KEY.get(h.key)?.label ?? h.key, oldValue: h.oldValue, newValue: h.newValue, action: h.action, by: h.changedByName, at: h.createdAt })) };
  });
}
