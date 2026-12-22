/** Rute Smart Contact (ADR-0031). Semua data pelanggan disaring lewat services/scope.ts. */
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { companies, contactAddresses, contactInsights, contactNotes, contactTags, contacts, conversations, deals, messages, orders, tags, tasks } from '@omni/db';
import { companyNameKey, formatNik, formatNpwp, normalizePhone, parseQuickContact } from '@omni/shared';
import { decrypt, encrypt } from '@omni/server';
import { can, requirePerm, visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { assertContactAccess, contactScope, conversationScope, taskScope } from '../services/scope.ts';
import { addressSchema, mapAddressText, resolveAddress } from '../services/address.ts';
import { audit } from '../services/audit.ts';
import { emitToWorkspace } from '../realtime.ts';
import { TABS, listedSql, activeStatusIds, bestContactTime, followUpSql, lastInteractionSql, saveSmartSettings, smartSettings, tabConditions } from '../services/smart-contact.ts';
import { createOnce, pickAssignee, runSmartAutomations } from '../services/smart-task.ts';

const UUID = /^[0-9a-f-]{36}$/i;
const id = (req: { params: unknown }) => {
  const v = (req.params as { id: string }).id;
  if (!UUID.test(v)) throw new HttpError(404, 'Tidak ditemukan');
  return v;
};

async function own(me: AuthUser, contactId: string) {
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.deletedAt), isNull(contacts.mergedIntoId)));
  if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
  await assertContactAccess(me, c.id);
  return c;
}

const live = (me: AuthUser) => [eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false)];

/** Kandidat duplikat yang boleh dilihat. Bidang yang disamarkan tidak dapat dipakai menebak. */
async function duplicates(me: AuthUser, q: { phone?: string | null; email?: string | null; name?: string | null }) {
  const phone = me.masked.has('phone') ? null : normalizePhone(q.phone);
  const email = me.masked.has('email') ? null : q.email?.trim().toLowerCase() || null;
  const name = (q.name?.trim().length ?? 0) > 3 ? q.name!.trim().toLowerCase() : null;
  if (!phone && !email && !name) return [];
  return db
    .select({ id: contacts.id, name: contacts.name, phone: contacts.phone, email: contacts.email, company: contacts.company })
    .from(contacts)
    .where(and(...live(me), await contactScope(me), or(phone ? eq(contacts.phone, phone) : undefined, email ? sql`lower(${contacts.email}) = ${email}` : undefined, name ? sql`lower(${contacts.name}) = ${name}` : undefined)))
    .limit(10);
}

export async function smartRoutes(app: FastifyInstance) {
  app.get('/contacts/check-duplicate', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    return duplicates(me, z.object({ phone: z.string().max(30).optional(), email: z.string().max(200).optional(), name: z.string().max(120).optional() }).parse(req.query));
  });

  app.get('/contacts/smart-counts', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const conds = await tabConditions(me.workspaceId);
    const base = and(...live(me), await contactScope(me));
    const count = async (extra?: ReturnType<typeof and>) => (await db.select({ n: sql<number>`count(*)::int` }).from(contacts).where(and(base, extra)))[0]!.n;
    const out: Record<string, number> = { all: await count(listedSql) };
    for (const t of TABS) out[t] = await count(t === 'review' ? conds[t] : and(listedSql, conds[t]));
    return out;
  });

  /** Tambah cepat satu baris. Bila ada kandidat duplikat, tidak dibuat kecuali force. */
  app.post('/contacts/quick', async (req) => {
    const me = requirePerm(req, 'contacts.create');
    const b = z.object({ line: z.string().min(2).max(400), force: z.boolean().default(false), dryRun: z.boolean().default(false) }).parse(req.body);
    const parsed = parseQuickContact(b.line);
    const dupes = await duplicates(me, { phone: parsed.phone, email: parsed.email });
    if (b.dryRun) return { created: false, parsed, duplicates: dupes };
    if (!parsed.name) throw new HttpError(400, 'Tulis nama kontak');
    if (!parsed.phone && !parsed.email) throw new HttpError(400, 'Tulis nomor HP atau email');
    if (dupes.length && !b.force) return { created: false, parsed, duplicates: dupes };
    const [row] = await db
      .insert(contacts)
      .values({ workspaceId: me.workspaceId, ownerUserId: me.dataScope === 'workspace' ? null : me.id, name: parsed.name.slice(0, 120), company: parsed.company?.slice(0, 120) ?? null, phone: parsed.phone, email: parsed.email, source: 'manual' })
      .returning({ id: contacts.id, name: contacts.name });
    for (const name of parsed.tags.slice(0, 10)) {
      await db.insert(tags).values({ workspaceId: me.workspaceId, name }).onConflictDoNothing();
      const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, me.workspaceId), eq(tags.name, name)));
      await db.insert(contactTags).values({ contactId: row!.id, tagId: t!.id }).onConflictDoNothing();
    }
    return { created: true, contact: row, parsed, duplicates: dupes };
  });

  // ── NIK (data pribadi sensitif: terenkripsi, izin khusus, tercatat) ──
  app.get('/contacts/:id/nik', async (req) => {
    const me = requirePerm(req, 'contacts.sensitive');
    const c = await own(me, id(req));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.nik_view', 'contact', c.id, null, {}, req.ip);
    return { nik: c.nikEnc ? decrypt(c.nikEnc) : null };
  });
  app.put('/contacts/:id/nik', async (req) => {
    const me = requirePerm(req, 'contacts.sensitive');
    const c = await own(me, id(req));
    const raw = z.object({ nik: z.string().max(40).nullable() }).parse(req.body).nik;
    const nik = raw ? formatNik(raw) : null;
    if (nik && nik.length !== 16) throw new HttpError(400, 'NIK harus 16 digit');
    await db.update(contacts).set({ nikEnc: nik ? encrypt(nik) : null }).where(eq(contacts.id, c.id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.nik_update', 'contact', c.id, null, { filled: !!nik }, req.ip);
    return { ok: true };
  });

  // ── Catatan (bisa disematkan) ──
  app.get('/contacts/:id/notes', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await own(me, id(req));
    return db.select().from(contactNotes).where(eq(contactNotes.contactId, c.id)).orderBy(desc(contactNotes.isPinned), desc(contactNotes.updatedAt));
  });
  const noteBody = z.object({ body: z.string().trim().min(1).max(4000), isPinned: z.boolean().default(false) });
  app.post('/contacts/:id/notes', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await own(me, id(req));
    const [row] = await db.insert(contactNotes).values({ ...noteBody.parse(req.body), contactId: c.id, workspaceId: me.workspaceId, createdBy: me.id }).returning();
    emitToWorkspace(me.workspaceId, 'contact:update', { id: c.id });
    return row;
  });
  async function ownNote(me: AuthUser, noteId: string) {
    const [n] = await db.select().from(contactNotes).where(and(eq(contactNotes.id, noteId), eq(contactNotes.workspaceId, me.workspaceId)));
    if (!n) throw new HttpError(404, 'Catatan tidak ditemukan');
    await assertContactAccess(me, n.contactId);
    return n;
  }
  app.patch('/contact-notes/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const n = await ownNote(me, id(req));
    const b = z.object({ body: z.string().trim().min(1).max(4000).optional(), isPinned: z.boolean().optional() }).parse(req.body);
    const [row] = await db.update(contactNotes).set({ ...b, updatedAt: new Date() }).where(eq(contactNotes.id, n.id)).returning();
    emitToWorkspace(me.workspaceId, 'contact:update', { id: n.contactId });
    return row;
  });
  app.delete('/contact-notes/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const n = await ownNote(me, id(req));
    await db.delete(contactNotes).where(eq(contactNotes.id, n.id));
    emitToWorkspace(me.workspaceId, 'contact:update', { id: n.contactId });
    return { ok: true };
  });

  // ── Alamat tambahan (alamat utama tetap PUT /contacts/:id/address) ──
  app.get('/contacts/:id/addresses', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await own(me, id(req));
    return db.select().from(contactAddresses).where(eq(contactAddresses.contactId, c.id)).orderBy(asc(contactAddresses.createdAt));
  });
  app.post('/contacts/:id/addresses', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await own(me, id(req));
    const b = z.object({ label: z.string().trim().min(1).max(40), address: addressSchema }).parse(req.body);
    const r = await resolveAddress(b.address);
    const [row] = await db
      .insert(contactAddresses)
      .values({ workspaceId: me.workspaceId, contactId: c.id, label: b.label, countryCode: r.countryCode, regionCode: r.regionCode, postalCode: r.postalCode, address: r.text as Record<string, string> })
      .returning();
    return row;
  });
  app.delete('/contact-addresses/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const [a] = await db.select().from(contactAddresses).where(and(eq(contactAddresses.id, id(req)), eq(contactAddresses.workspaceId, me.workspaceId)));
    if (!a) throw new HttpError(404, 'Alamat tidak ditemukan');
    await assertContactAccess(me, a.contactId);
    await db.delete(contactAddresses).where(eq(contactAddresses.id, a.id));
    return { ok: true };
  });

  app.patch('/contacts/:id/channel-status', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await own(me, id(req));
    const b = z.object({ waStatus: z.enum(['ok', 'none']).nullable().optional(), emailStatus: z.enum(['ok', 'bounced']).nullable().optional() }).parse(req.body);
    if (Object.keys(b).length) await db.insert(contactInsights).values({ contactId: c.id, workspaceId: me.workspaceId, ...b }).onConflictDoUpdate({ target: contactInsights.contactId, set: b });
    return { ok: true };
  });

  app.get('/contacts/:id/best-time', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    return bestContactTime(await own(me, id(req)));
  });

  /** Aktivitas lintas menu, hanya yang boleh dilihat pengguna ini. */
  app.get('/contacts/:id/timeline', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await own(me, id(req));
    const items: { kind: string; id: string; at: Date; title: string; link: string | null }[] = [];
    const visible = await visibleChannelIds(me);
    if (can(me, 'inbox.view') && visible.length) {
      const rows = await db
        .select({ id: messages.id, conversationId: messages.conversationId, at: messages.createdAt, direction: messages.direction, body: messages.body })
        .from(messages)
        .innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(eq(conversations.contactId, c.id), inArray(conversations.channelId, visible), await conversationScope(me), eq(messages.isPrivateNote, false), isNull(messages.trashedAt)))
        .orderBy(desc(messages.createdAt))
        .limit(30);
      items.push(...rows.map((m) => ({ kind: 'message', id: m.id, at: m.at, title: `${m.direction === 'in' ? '← ' : '→ '}${(m.body ?? '[lampiran]').slice(0, 160)}`, link: `/inbox/${m.conversationId}` })));
    }
    if (can(me, 'tasks.view')) {
      const rows = await db.select().from(tasks).where(and(eq(tasks.contactId, c.id), eq(tasks.workspaceId, me.workspaceId), await taskScope(me))).orderBy(desc(tasks.createdAt)).limit(30);
      items.push(...rows.map((t) => ({ kind: 'task', id: t.id, at: t.doneAt ?? t.createdAt, title: `${t.status === 'done' ? 'Selesai: ' : t.status === 'cancelled' ? 'Dibatalkan: ' : 'Tugas: '}${t.title}`, link: `/tasks?id=${t.id}` })));
    }
    if (can(me, 'orders.view')) {
      const rows = await db.select().from(orders).where(eq(orders.contactId, c.id)).orderBy(desc(orders.createdAt)).limit(20);
      items.push(...rows.map((o) => ({ kind: 'order', id: o.id, at: o.createdAt, title: `Pesanan ${o.number} · ${o.status}`, link: null })));
    }
    if (can(me, 'pipeline.view')) {
      const rows = await db.select().from(deals).where(eq(deals.contactId, c.id)).orderBy(desc(deals.updatedAt)).limit(20);
      items.push(...rows.map((d) => ({ kind: 'deal', id: d.id, at: d.updatedAt, title: `Deal ${d.title ?? ''} · ${d.status}`.trim(), link: null })));
    }
    const notes = await db.select().from(contactNotes).where(eq(contactNotes.contactId, c.id)).orderBy(desc(contactNotes.createdAt)).limit(20);
    items.push(...notes.map((n) => ({ kind: 'note', id: n.id, at: n.createdAt, title: n.body.slice(0, 160), link: null })));
    return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 60);
  });

  // ── Perusahaan ──
  async function ownCompany(me: AuthUser, companyId: string) {
    const [co] = await db.select().from(companies).where(and(eq(companies.id, companyId), eq(companies.workspaceId, me.workspaceId)));
    if (!co) throw new HttpError(404, 'Perusahaan tidak ditemukan');
    const members = await db
      .select({ id: contacts.id, name: contacts.name, decisionRole: contacts.decisionRole })
      .from(contacts)
      .where(and(...live(me), eq(contacts.companyId, co.id), await contactScope(me)))
      .limit(200);
    if (!members.length && me.dataScope !== 'workspace') throw new HttpError(403, 'Perusahaan ini di luar cakupan data Anda');
    return { co, members };
  }
  app.get('/companies/suggestions', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const rows = await db.select({ id: contacts.id, name: contacts.name, company: contacts.company }).from(contacts).where(and(...live(me), await contactScope(me), isNull(contacts.companyId), sql`${contacts.company} is not null`)).limit(5000);
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const k = companyNameKey(r.company);
      if (k) groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    return [...groups.values()].filter((g) => g.length >= 2).slice(0, 50).map((g) => ({ name: g[0]!.company, contacts: g.map((x) => ({ id: x.id, name: x.name })) }));
  });
  app.post('/companies/link', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const b = z.object({ name: z.string().trim().min(1).max(120), contactIds: z.array(z.string().uuid()).min(1).max(100) }).parse(req.body);
    for (const c of b.contactIds) await own(me, c);
    const key = companyNameKey(b.name);
    let [co] = await db.select().from(companies).where(and(eq(companies.workspaceId, me.workspaceId), eq(companies.nameKey, key))).limit(1);
    if (!co) [co] = await db.insert(companies).values({ workspaceId: me.workspaceId, name: b.name, nameKey: key }).returning();
    await db.update(contacts).set({ companyId: co!.id }).where(inArray(contacts.id, b.contactIds));
    return co;
  });
  app.get('/companies/:id', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const { co, members } = await ownCompany(me, id(req));
    return { ...co, members };
  });
  app.patch('/companies/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { co } = await ownCompany(me, id(req));
    const b = z.object({ name: z.string().trim().min(1).max(120).optional(), npwp: z.string().max(40).nullable().optional(), address: addressSchema.nullable().optional() }).parse(req.body);
    let address = {};
    if (b.address !== undefined) {
      if (b.address === null) address = { countryCode: null, regionCode: null, postalCode: null, address: null };
      else {
        const r = await resolveAddress(b.address);
        address = { countryCode: r.countryCode, regionCode: r.regionCode, postalCode: r.postalCode, address: r.text };
      }
    }
    const [row] = await db
      .update(companies)
      .set({ ...(b.name ? { name: b.name, nameKey: companyNameKey(b.name) } : {}), ...(b.npwp !== undefined ? { npwp: b.npwp ? formatNpwp(b.npwp) : null } : {}), ...address, updatedAt: new Date() })
      .where(eq(companies.id, co.id))
      .returning();
    return row;
  });

  // ── Pengaturan & otomatisasi ──
  app.get('/smart-crm/settings', async (req) => smartSettings(requirePerm(req, 'contacts.view').workspaceId));
  app.put('/smart-crm/settings', async (req) => {
    const me = requirePerm(req, 'contacts.lead_statuses');
    const b = z
      .object({
        followUpDays: z.number().int().min(1).max(365),
        vipMinSpend: z.number().int().min(0).nullable(),
        loyalMinOrders: z.number().int().min(1).max(1000),
        activeLeadStatusIds: z.array(z.string().uuid()).max(20).nullable(),
        autoTasks: z.boolean(),
        quoteStaleDays: z.number().int().min(1).max(60),
      })
      .partial()
      .parse(req.body);
    return saveSmartSettings(me.workspaceId, b);
  });
  app.post('/smart-crm/run', async (req) => runSmartAutomations(requirePerm(req, 'contacts.lead_statuses').workspaceId));

  /** Antrean saran follow-up: dihitung saat dibuka, tidak membanjiri daftar tugas. */
  const followUpAnchor = sql<string>`coalesce(${lastInteractionSql}, contacts.created_at)::date::text`;
  app.get('/smart-crm/suggestions', async (req) => {
    const me = requirePerm(req, 'tasks.view');
    requirePerm(req, 'contacts.view');
    const s = await smartSettings(me.workspaceId);
    const rows = await db
      .select({ contactId: contacts.id, name: contacts.name, lastInteractionAt: sql<string | null>`${lastInteractionSql}`, createdAt: contacts.createdAt })
      .from(contacts)
      .where(
        and(
          ...live(me),
          await contactScope(me),
          followUpSql(await activeStatusIds(me.workspaceId, s), s.followUpDays),
          sql`not exists (select 1 from tasks t where t.contact_id = contacts.id and (t.status = 'open' or t.dedupe_key = 'followup:' || contacts.id::text || ':' || (coalesce(${lastInteractionSql}, contacts.created_at)::date::text)))`,
        ),
      )
      .orderBy(desc(contacts.isVip), sql`coalesce(${lastInteractionSql}, contacts.created_at) asc`)
      .limit(50);
    return rows.map((r) => ({ ...r, title: `Follow-up berkala ke ${r.name ?? 'kontak'}` }));
  });
  app.post('/smart-crm/suggestions/:id', async (req) => {
    const me = requirePerm(req, 'tasks.create');
    const c = await own(me, id(req));
    const { action } = z.object({ action: z.enum(['create', 'dismiss']) }).parse(req.body);
    const [a] = await db.select({ anchor: followUpAnchor }).from(contacts).where(eq(contacts.id, c.id));
    const row = await createOnce({
      workspaceId: me.workspaceId,
      contactId: c.id,
      assigneeId: action === 'create' ? await pickAssignee(me.workspaceId, c.id) : me.id,
      createdBy: me.id,
      title: `Follow-up berkala ke ${c.name ?? 'kontak'}`.slice(0, 200),
      type: 'followup',
      status: action === 'create' ? 'open' : 'cancelled',
      dueAt: new Date(),
      sourceKind: 'followup',
      sourceId: c.id,
      dedupeKey: `followup:${c.id}:${a!.anchor}`,
    });
    return { ok: true, task: row };
  });
}
