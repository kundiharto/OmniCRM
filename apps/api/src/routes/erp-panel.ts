/** Panel ERP di layar chat (ADR-0051). Semua identitas diambil dari sesi login; browser tidak bisa menyebut user lain. */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { channels, contactIdentities, contacts } from '@omni/db';
import { ERP_DRAFT_KINDS, normalizePhone, type ErpPanelConfig, type ErpPanelConfigSaved } from '@omni/shared';
import { mayRepresentUsers } from '../api-v1/acting-user.ts';
import { loadAccessibleConversation, requirePerm, type AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { conversationUrl } from '../services/api-status.ts';
import { audit } from '../services/audit.ts';
import { cleanOrigin, createDraft, loadPanel, loadPanelCfg, newPanelSecret, testPanel, type PanelCfg, type PanelContact } from '../services/clickerp-panel.ts';
import { removeIntegration, saveIntegration } from '../services/integrations-store.ts';
import { assertContactAccess } from '../services/scope.ts';

const actor = (me: AuthUser) => ({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.role });

/** Nomor & email kontak dibaca di server, jadi penyamaran di layar tidak mengganggu pencocokan dan nomornya tidak lewat browser. */
async function panelContact(me: AuthUser, conversationId: string): Promise<{ conversationId: string; contact: PanelContact }> {
  const conv = await loadAccessibleConversation(me, conversationId);
  if (conv.meta?.isGroup) return { conversationId: conv.id, contact: { phones: [], email: null } };
  await assertContactAccess(me, conv.contactId);
  const [c] = await db.select({ phone: contacts.phone, email: contacts.email, isGroup: contacts.isGroup }).from(contacts).where(and(eq(contacts.id, conv.contactId), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.deletedAt)));
  if (!c || c.isGroup) return { conversationId: conv.id, contact: { phones: [], email: null } };
  const wa = await db.select({ id: contactIdentities.identifier }).from(contactIdentities).innerJoin(channels, eq(channels.id, contactIdentities.channelId))
    .where(and(eq(contactIdentities.contactId, conv.contactId), inArray(channels.type, ['wa_baileys', 'wa_cloud'])));
  // Identitas WhatsApp bisa berupa ID tersamar (@lid) yang bukan nomor telepon.
  const digits = [c.phone, ...wa.map((w) => (/^\d{8,15}$/.test(w.id) ? w.id : null))].map((p) => normalizePhone(p)).filter((p): p is string => !!p);
  return { conversationId: conv.id, contact: { phones: [...new Set(digits)].sort().slice(0, 5), email: c.email?.trim().toLowerCase() || null } };
}

const configOut = (cfg: PanelCfg | null, me: AuthUser): ErpPanelConfig => ({ configured: !!cfg, enabled: !!cfg?.enabled, baseUrl: cfg?.baseUrl ?? '', appUrl: cfg?.appUrl ?? '', clientId: cfg?.clientId ?? null, canManage: mayRepresentUsers(me) });

/** Rahasia ini bisa mewakili semua user di ClickERP, jadi syaratnya sama dengan kunci integrasi (ADR-0050 nomor 3). */
function requireManager(me: AuthUser) {
  if (!mayRepresentUsers(me)) throw new HttpError(403, 'Hanya admin dengan akses penuh yang bisa mengatur sambungan ini, karena rahasianya bisa mewakili semua user');
}

export async function erpPanelRoutes(app: FastifyInstance) {
  app.get('/erp/status', async (req) => {
    const me = requirePerm(req, 'inbox.view', 'contacts.view');
    return { enabled: !!(await loadPanelCfg(me.workspaceId))?.enabled };
  });

  app.get('/conversations/:id/erp', async (req, reply) => {
    const me = requirePerm(req, 'inbox.view', 'contacts.view');
    const q = z.object({ partnerId: z.coerce.number().int().positive().optional(), refresh: z.literal('1').optional() }).parse(req.query);
    const { contact } = await panelContact(me, (req.params as { id: string }).id);
    reply.header('cache-control', 'no-store');
    return loadPanel(me, contact, { partnerId: q.partnerId, fresh: q.refresh === '1' });
  });

  app.post('/conversations/:id/erp/drafts', async (req, reply) => {
    const me = requirePerm(req, 'inbox.view', 'contacts.view');
    const body = z.strictObject({ kind: z.enum(ERP_DRAFT_KINDS), partnerId: z.number().int().positive(), note: z.string().trim().max(1000).default(''), requestId: z.uuid() }).parse(req.body);
    const { conversationId, contact } = await panelContact(me, (req.params as { id: string }).id);
    const link = conversationUrl(conversationId);
    const { result, first } = await createDraft(me, contact, /^https?:\/\//.test(link) ? link : null, body);
    // Tanpa nomor dokumen, nilai, atau catatan: isi transaksi tetap di ClickERP.
    if (first && result.status === 'created') await audit(actor(me), 'erp.draft_created', 'conversation', conversationId, null, { kind: result.kind }, req.ip);
    reply.header('cache-control', 'no-store');
    return result;
  });

  // ── Pengaturan ────────────────────────────────────────────────────────────
  app.get('/integrations/clickerp', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    return configOut(await loadPanelCfg(me.workspaceId), me);
  });

  app.put('/integrations/clickerp', async (req): Promise<ErpPanelConfigSaved> => {
    const me = requirePerm(req, 'developers.manage');
    requireManager(me);
    const body = z.strictObject({ baseUrl: z.string().max(300), appUrl: z.string().max(300).default(''), enabled: z.boolean().default(true) }).parse(req.body);
    const baseUrl = cleanOrigin(body.baseUrl, 'Alamat ClickERP');
    const appUrl = body.appUrl.trim() ? cleanOrigin(body.appUrl, 'Alamat untuk browser') : '';
    const cur = await loadPanelCfg(me.workspaceId);
    // Alamat baru = rahasia baru. Bukti yang diterima server lain jadi tidak berlaku di server ClickERP yang asli.
    const secret = cur && cur.baseUrl === baseUrl ? undefined : newPanelSecret();
    const next = await saveIntegration<PanelCfg>(me.workspaceId, 'clickerp', { baseUrl, appUrl, enabled: body.enabled, clientId: cur?.clientId ?? randomUUID(), secret }, ['secret'], me.id);
    await audit(actor(me), 'erp_panel.configured', 'integration', null, null, { host: new URL(baseUrl).host, enabled: body.enabled, newSecret: !!secret }, req.ip);
    return { ...configOut(next, me), ...(secret ? { secret } : {}) };
  });

  app.post('/integrations/clickerp/rotate', async (req): Promise<ErpPanelConfigSaved> => {
    const me = requirePerm(req, 'developers.manage');
    requireManager(me);
    if (!(await loadPanelCfg(me.workspaceId))) throw new HttpError(404, 'ClickERP belum disambungkan');
    const secret = newPanelSecret();
    const next = await saveIntegration<PanelCfg>(me.workspaceId, 'clickerp', { secret }, ['secret'], me.id);
    await audit(actor(me), 'erp_panel.secret_rotated', 'integration', null, null, {}, req.ip);
    return { ...configOut(next, me), secret };
  });

  app.post('/integrations/clickerp/test', async (req) => testPanel(requirePerm(req, 'developers.manage')));

  app.delete('/integrations/clickerp', async (req) => {
    const me = requirePerm(req, 'developers.manage');
    requireManager(me);
    await removeIntegration(me.workspaceId, 'clickerp');
    await audit(actor(me), 'erp_panel.removed', 'integration', null, null, {}, req.ip);
    return { ok: true };
  });
}
