/** Mulai Cepat (Fase 29, ADR-0037): wizard aktivasi AI + Paket Template Industri. Mengorkestrasi modul yang ada, tanpa tabel baru. */
import { and, count, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { aiAssistantProfiles, autoRules, cannedResponses, channels, kbDocuments, tags } from '@omni/db';
import { indexDocument } from '@omni/ai';
import { INDUSTRY_PACKS, INDUSTRY_PACK_BY_ID } from '@omni/shared';
import { can, requirePerm } from '../auth.ts';
import { HttpError, db, settings } from '../context.ts';
import { audit } from '../services/audit.ts';
import { modelsFor } from '../services/auto-meta.ts';
import { RECIPES } from '../services/auto-recipes.ts';

const applyBody = z.object({
  packId: z.string().min(1),
  businessName: z.string().trim().min(1).max(80),
  sop: z.string().max(20000).optional(),
  applyKb: z.boolean().default(true),
  applyQuickReplies: z.boolean().default(true),
  applyRecipes: z.boolean().default(true),
  applyTags: z.boolean().default(true),
  /** Terbitkan profil & pengetahuan sekarang (jika tidak, tersimpan sebagai draft untuk ditinjau) */
  publish: z.boolean().default(false),
  /** Atur mode AI bawaan semua channel: 'keep' = tidak diubah */
  aiMode: z.enum(['keep', 'copilot', 'auto']).default('keep'),
});

const fillName = (t: string, name: string) => t.replace(/\[nama[^\]]*\]/gi, name);

export async function quickstartRoutes(app: FastifyInstance) {
  app.get('/quickstart/packs', async (req) => {
    requirePerm(req, 'ai.use');
    return INDUSTRY_PACKS.map((p) => ({
      id: p.id, label: p.label, emoji: p.emoji, description: p.description, tone: p.tone,
      counts: { kb: p.kb.length, quickReplies: p.quickReplies.length, tags: p.tags.length, recipes: p.recipes.length },
      kb: p.kb.map((k) => ({ kind: k.kind, title: k.title })), quickReplies: p.quickReplies.map((q) => q.shortcode), tags: p.tags,
      recipes: p.recipes.map((k) => RECIPES.find((r) => r.key === k)?.name ?? k),
    }));
  });

  /** Daftar periksa aktivasi: apa yang sudah/ belum siap. */
  app.get('/quickstart/status', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const ws = me.workspaceId;
    const [pub] = await db.select({ id: aiAssistantProfiles.id }).from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, ws), eq(aiAssistantProfiles.status, 'published')));
    const [kb] = await db.select({ n: count() }).from(kbDocuments).where(and(eq(kbDocuments.workspaceId, ws), eq(kbDocuments.status, 'published')));
    const chs = await db.select({ id: channels.id, type: channels.type, aiDefaultMode: channels.aiDefaultMode }).from(channels).where(eq(channels.workspaceId, ws));
    const real = chs.filter((c) => c.type !== 'simulator');
    const aiHoursMode = await settings.get<string>(ws, 'jamai.mode');
    const items = [
      { key: 'profile', label: 'Profil asisten AI diterbitkan', done: !!pub, link: '/ai/profile' },
      { key: 'kb', label: 'Pengetahuan bisnis diterbitkan (min. 3 dokumen)', done: Number(kb?.n) >= 3, link: '/ai/knowledge' },
      { key: 'channel', label: 'Channel pelanggan terhubung (selain simulator)', done: real.length > 0, link: '/settings/channels' },
      { key: 'ai-mode', label: 'AI aktif di channel (Co-Pilot atau Auto-Pilot)', done: real.some((c) => c.aiDefaultMode !== 'off'), link: '/settings/channels' },
      { key: 'hours', label: 'Jam Kerja AI diatur (opsional)', done: aiHoursMode !== 'off', link: '/settings/config', optional: true },
    ];
    return { items, doneCount: items.filter((i) => i.done).length, total: items.length, canApply: can(me, 'ai.knowledge') };
  });

  app.post('/quickstart/apply', async (req) => {
    const me = requirePerm(req, 'ai.knowledge');
    const body = applyBody.parse(req.body);
    const pack = INDUSTRY_PACK_BY_ID.get(body.packId);
    if (!pack) throw new HttpError(404, 'Paket industri tidak ditemukan');
    const ws = me.workspaceId;
    const result = { profile: 'draft' as 'draft' | 'published', kbCreated: 0, kbSkipped: 0, quickRepliesCreated: 0, tagsCreated: 0, recipesCreated: 0, recipesSkipped: 0, aiMode: body.aiMode };

    // 1) Profil asisten (draft → terbit)
    const profile = {
      name: `Asisten ${body.businessName}`.slice(0, 60), persona: fillName(pack.persona, body.businessName), tone: pack.tone, language: 'id', replyLength: pack.replyLength,
      instructions: pack.instructions, forbiddenTopics: pack.forbiddenTopics, handoverRules: pack.handoverRules,
    };
    const [draft] = await db.select().from(aiAssistantProfiles).where(and(eq(aiAssistantProfiles.workspaceId, ws), eq(aiAssistantProfiles.status, 'draft')));
    let profileId: string;
    if (draft) {
      await db.update(aiAssistantProfiles).set(profile).where(eq(aiAssistantProfiles.id, draft.id));
      profileId = draft.id;
    } else {
      const [{ max }] = await db.select({ max: sql<number>`coalesce(max(${aiAssistantProfiles.version}),0)::int` }).from(aiAssistantProfiles).where(eq(aiAssistantProfiles.workspaceId, ws));
      const [row] = await db.insert(aiAssistantProfiles).values({ ...profile, workspaceId: ws, version: max + 1, status: 'draft' }).returning({ id: aiAssistantProfiles.id });
      profileId = row!.id;
    }
    if (body.publish) {
      await db.transaction(async (tx) => {
        await tx.update(aiAssistantProfiles).set({ status: 'archived' }).where(and(eq(aiAssistantProfiles.workspaceId, ws), eq(aiAssistantProfiles.status, 'published')));
        await tx.update(aiAssistantProfiles).set({ status: 'published', publishedBy: me.id, publishedAt: new Date() }).where(eq(aiAssistantProfiles.id, profileId));
      });
      result.profile = 'published';
    }

    // 2) Pengetahuan (idempoten per judul + sumber paket) & SOP tempel
    const putDoc = async (kind: string, title: string, text: string, ref: string, update: boolean) => {
      const [ex] = await db.select({ id: kbDocuments.id }).from(kbDocuments).where(and(eq(kbDocuments.workspaceId, ws), eq(kbDocuments.sourceRef, ref), eq(kbDocuments.title, title)));
      if (ex && !update) return void result.kbSkipped++;
      const pubFields = body.publish ? { status: 'published', publishedBody: text, publishedAt: new Date(), reviewerId: me.id, reviewedAt: new Date() } : { status: 'draft' };
      let id = ex?.id;
      if (ex) await db.update(kbDocuments).set({ body: text, updatedAt: new Date(), ...pubFields }).where(eq(kbDocuments.id, ex.id));
      else [{ id }] = await db.insert(kbDocuments).values({ workspaceId: ws, kind, title, body: text, sourceRef: ref, authorId: me.id, ...pubFields }).returning({ id: kbDocuments.id }) as { id: string }[];
      await indexDocument(id!);
      result.kbCreated++;
    };
    if (body.applyKb) for (const k of pack.kb) await putDoc(k.kind, k.title, fillName(k.body, body.businessName), `pack:${pack.id}`, false);
    if (body.sop?.trim()) await putDoc('guide', 'SOP & info bisnis (Mulai Cepat)', body.sop.trim(), 'quickstart:sop', true);

    // 3) Balasan cepat, tag
    if (body.applyQuickReplies) {
      for (const q of pack.quickReplies) {
        const [ex] = await db.select({ id: cannedResponses.id }).from(cannedResponses).where(and(eq(cannedResponses.workspaceId, ws), sql`${cannedResponses.ownerId} is null`, eq(cannedResponses.shortcode, q.shortcode)));
        if (!ex) { await db.insert(cannedResponses).values({ workspaceId: ws, ownerId: null, shortcode: q.shortcode, body: fillName(q.body, body.businessName) }); result.quickRepliesCreated++; }
      }
    }
    if (body.applyTags) {
      for (const t of pack.tags) {
        const r = await db.insert(tags).values({ workspaceId: ws, name: t }).onConflictDoNothing().returning({ id: tags.id });
        result.tagsCreated += r.length;
      }
    }

    // 4) Resep Aksi Otomatis (nonaktif; pemilik mengaktifkan sendiri) — hanya jika berhak
    if (body.applyRecipes && can(me, 'automation.auto_manage')) {
      const models = await modelsFor(ws);
      for (const key of pack.recipes) {
        const rec = RECIPES.find((r) => r.key === key);
        if (!rec || !models.has(rec.model)) { result.recipesSkipped++; continue; }
        const [ex] = await db.select({ id: autoRules.id }).from(autoRules).where(and(eq(autoRules.workspaceId, ws), eq(autoRules.recipe, key)));
        if (ex) { result.recipesSkipped++; continue; }
        await db.insert(autoRules).values({ workspaceId: ws, name: rec.name, description: rec.description, active: false, model: rec.model, trigger: rec.trigger, triggerFields: rec.triggerFields ?? [], beforeFilter: rec.beforeFilter ?? null, filter: rec.filter ?? null, time: rec.time ?? null, webhookToken: rec.trigger === 'on_webhook' ? randomBytes(24).toString('hex') : null, actions: rec.actions, cooldownMinutes: rec.cooldownMinutes ?? 0, recipe: rec.key, createdBy: me.id });
        result.recipesCreated++;
      }
    }

    // 5) Mode AI bawaan channel (hanya bila diminta eksplisit)
    if (body.aiMode !== 'keep' && can(me, 'channels.configure')) {
      await db.update(channels).set({ aiDefaultMode: body.aiMode }).where(and(eq(channels.workspaceId, ws), sql`${channels.type} <> 'simulator'`));
    } else result.aiMode = 'keep';

    await audit({ workspaceId: ws, id: me.id, name: me.name, role: me.role }, 'quickstart.apply', 'ai_profile', profileId, null, { pack: pack.id, ...result }, req.ip);
    return result;
  });
}
