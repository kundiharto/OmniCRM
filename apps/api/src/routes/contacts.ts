import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  bookingLinks,
  bookings,
  contactAddresses,
  contactIdentities,
  contactMergeLog,
  contactNotes,
  contactRelationships,
  contactTags,
  aiExtractions,
  deals,
  orders,
  serviceRecords,
  contacts,
  conversations,
  leadStatuses,
  pipelineStages,
  tags,
  tasks,
  users,
  workspaces,
} from '@omni/db';
import { requireUser, type AuthUser, requirePerm } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { coerceField, fieldDefs } from '../services/contact-fields.ts';
import { assertContactAccess, contactScope } from '../services/scope.ts';
import { maskPayload } from '../services/masking.ts';
import { ADDRESS_ATTR_KEYS, SALUTATIONS, isAddressKey, normalizePhone, timezoneOfRegion, type AddressText } from '@omni/shared';
import { TABS, listedSql, rowSignals, tabConditions } from '../services/smart-contact.ts';
import { addressOf, addressSchema, applyResolved, hasAddress, inRegions, mapAddressText, resolveAddress } from '../services/address.ts';
import { audit } from '../services/audit.ts';

const DEFAULT_LEAD_STATUSES = [
  { name: 'Baru', color: '#3b82f6', isCustomer: false },
  { name: 'Cold', color: '#64748b', isCustomer: false },
  { name: 'Warm', color: '#f59e0b', isCustomer: false },
  { name: 'Hot', color: '#ef4444', isCustomer: false },
  { name: 'Pelanggan', color: '#10b981', isCustomer: true },
];

export async function ensureLeadStatuses(workspaceId: string) {
  const load = (d: Pick<typeof db, 'select'>) => d.select().from(leadStatuses).where(eq(leadStatuses.workspaceId, workspaceId)).orderBy(asc(leadStatuses.position));
  const rows = await load(db);
  if (rows.length) return rows;
  // Kunci baris workspace: permintaan pertama yang bersamaan tidak membuat daftar bawaan dua kali
  return db.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for('no key update');
    const again = await load(tx);
    if (again.length) return again;
    await tx.insert(leadStatuses).values(DEFAULT_LEAD_STATUSES.map((s, i) => ({ ...s, workspaceId, position: i + 1 })));
    return load(tx);
  });
}

/** Satu aturan normalisasi nomor untuk server & web (ADR-0031). */
export { normalizePhone };

const truthy = (v: unknown) => ['ya', 'yes', 'y', 'true', '1', 'setuju', 'opt-in', 'optin'].includes(String(v ?? '').trim().toLowerCase());

async function loadContact(me: AuthUser, id: string) {
  const [row] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId)));
  if (!row) throw new HttpError(404, 'Kontak tidak ditemukan');
  await assertContactAccess(me, row.id);
  return row;
}

/** Muat kontak apa pun statusnya (termasuk calon kontak) yang berada dalam cakupan data. */
export const loadContactForReview = loadContact;

const tagsAgg = sql<{ id: string; name: string; color: string }[]>`coalesce((
  select json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) order by t.name)
  from ${contactTags} ct join ${tags} t on t.id = ct.tag_id where ct.contact_id = ${contacts.id}), '[]'::json)`;

/** Tabel ber-contact_id yang ikut pindah saat gabung & kembali saat dibatalkan. */
const MOVABLE = { deals, orders, relationships: contactRelationships, services: serviceRecords, extractions: aiExtractions, notes: contactNotes, addresses: contactAddresses, bookings, bookingLinks };

type ContactRow = typeof contacts.$inferSelect;

/** Gabung `source` ke `survivor` (dapat dibatalkan lewat contact_merge_log). Dipakai rute gabung & kartu keputusan kontak baru (ADR-0040). */
export async function mergeContactsInto(me: AuthUser, survivor: ContactRow, source: ContactRow): Promise<string> {
  return db.transaction(async (tx) => {
    const identityIds = (await tx.select({ id: contactIdentities.id }).from(contactIdentities).where(eq(contactIdentities.contactId, source.id))).map((r) => r.id);
    const conversationIds = (await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.contactId, source.id))).map((r) => r.id);
    const taskIds = (await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.contactId, source.id))).map((r) => r.id);
    const sourceTagIds = (await tx.select({ tagId: contactTags.tagId }).from(contactTags).where(eq(contactTags.contactId, source.id))).map((r) => r.tagId);
    const survivorTagIds = (await tx.select({ tagId: contactTags.tagId }).from(contactTags).where(eq(contactTags.contactId, survivor.id))).map((r) => r.tagId);
    const addedTagIds = sourceTagIds.filter((t) => !survivorTagIds.includes(t));
    // Semua data milik kontak sumber ikut pindah (deal lebih dulu, agar trigger cermin pipeline menemukannya)
    const moved: Record<string, string[]> = {};
    for (const [key, table] of Object.entries(MOVABLE)) {
      if (key === 'relationships') continue; // ditangani khusus di bawah (hindari relasi ganda / ke diri sendiri)
      const ids = (await tx.update(table).set({ contactId: survivor.id }).where(eq(table.contactId, source.id)).returning({ id: table.id })).map((r) => r.id);
      moved[key] = ids;
    }
    // Relasi (ADR-0040): pindahkan yang tidak bentrok; yang menunjuk ke kontak sumber diarahkan ke kontak tujuan.
    moved.relationships = (
      await tx.execute<{ id: string }>(sql`
        update contact_relationships r set contact_id = ${survivor.id}
        where r.contact_id = ${source.id} and r.related_contact_id is distinct from ${survivor.id}
          and not exists (select 1 from contact_relationships x where x.contact_id = ${survivor.id} and x.related_contact_id is not distinct from r.related_contact_id and x.relation = r.relation and r.related_contact_id is not null)
          and not (r.related_contact_id is null and exists (select 1 from contact_relationships x where x.contact_id = ${survivor.id} and x.related_contact_id is null and lower(x.name) = lower(r.name) and x.relation = r.relation))
        returning r.id`)
    ).map((r) => r.id);
    moved.relRelated = (
      await tx.execute<{ id: string }>(sql`
        update contact_relationships r set related_contact_id = ${survivor.id}
        where r.related_contact_id = ${source.id} and r.contact_id <> ${survivor.id}
          and not exists (select 1 from contact_relationships x where x.contact_id = r.contact_id and x.related_contact_id = ${survivor.id} and x.relation = r.relation)
        returning r.id`)
    ).map((r) => r.id);
    moved.waiting = (await tx.update(tasks).set({ waitingOnContactId: survivor.id }).where(eq(tasks.waitingOnContactId, source.id)).returning({ id: tasks.id })).map((r) => r.id);
    moved.referrals = (await tx.update(contacts).set({ referredByContactId: survivor.id }).where(and(eq(contacts.referredByContactId, source.id), sql`${contacts.id} <> ${survivor.id}`)).returning({ id: contacts.id })).map((r) => r.id);
    await tx.execute(sql`
      insert into contact_insights (contact_id, workspace_id, last_interaction_at)
      select ${survivor.id}::uuid, workspace_id, last_interaction_at from contact_insights where contact_id = ${source.id}
      on conflict (contact_id) do update set last_interaction_at = greatest(contact_insights.last_interaction_at, excluded.last_interaction_at)`);
    const takeDob = !(survivor.dobDay && survivor.dobMonth) && !!(source.dobDay && source.dobMonth);

    if (identityIds.length) await tx.update(contactIdentities).set({ contactId: survivor.id }).where(inArray(contactIdentities.id, identityIds));
    if (conversationIds.length) await tx.update(conversations).set({ contactId: survivor.id }).where(inArray(conversations.id, conversationIds));
    if (taskIds.length) await tx.update(tasks).set({ contactId: survivor.id }).where(inArray(tasks.id, taskIds));
    if (addedTagIds.length) await tx.insert(contactTags).values(addedTagIds.map((tagId) => ({ contactId: survivor.id, tagId }))).onConflictDoNothing();

    const fill = <K extends keyof typeof survivor>(k: K) => (survivor[k] ?? source[k]) as (typeof survivor)[K];
    const takeAddress = !hasAddress(survivor) && hasAddress(source);
    const consentStatus =
      survivor.consentStatus === 'opted_out' || source.consentStatus === 'opted_out'
        ? 'opted_out'
        : survivor.consentStatus === 'opted_in' || source.consentStatus === 'opted_in'
          ? 'opted_in'
          : 'unknown';
    await tx
      .update(contacts)
      .set({
        name: fill('name'),
        channelDisplayName: fill('channelDisplayName'),
        verificationStatus: survivor.verificationStatus === 'verified' || source.verificationStatus === 'verified' ? 'verified' : survivor.verificationStatus,
        phone: fill('phone'),
        email: fill('email'),
        company: fill('company'),
        notes: [survivor.notes, source.notes].filter(Boolean).join('\n\n') || null,
        leadStatusId: fill('leadStatusId'),
        pipelineStageId: fill('pipelineStageId'),
        dealValue: fill('dealValue'),
        consentStatus,
        transactionalOptOut: survivor.transactionalOptOut || source.transactionalOptOut,
        salutation: fill('salutation'),
        isVip: survivor.isVip || source.isVip,
        partnerSince: fill('partnerSince'),
        decisionRole: fill('decisionRole'),
        companyId: fill('companyId'),
        npwp: fill('npwp'),
        nikEnc: fill('nikEnc'),
        ...(takeDob ? { dobDay: source.dobDay, dobMonth: source.dobMonth, dobYear: source.dobYear } : {}),
        // Alamat dipindah sebagai satu kesatuan, hanya bila kontak tujuan belum punya alamat
        ...(takeAddress
          ? { countryCode: source.countryCode, regionCode: source.regionCode, postalCode: source.postalCode, addressLegacy: source.addressLegacy, customAttrs: { ...survivor.customAttrs, ...addressOf(source.customAttrs) } }
          : {}),
      })
      .where(eq(contacts.id, survivor.id));
    await tx.update(contacts).set({ mergedIntoId: survivor.id }).where(eq(contacts.id, source.id));

    const [log] = await tx
      .insert(contactMergeLog)
      .values({
        workspaceId: me.workspaceId,
        survivorId: survivor.id,
        mergedId: source.id,
        actorId: me.id,
        snapshot: { survivorBefore: survivor, source, identityIds, conversationIds, taskIds, addedTagIds, takeAddress, moved, takeDob },
      })
      .returning({ id: contactMergeLog.id });
    return log!.id;
  });
}

export async function contactRoutes(app: FastifyInstance) {
  // ── Status prospek ────────────────────────────────────────────────────────
  app.get('/lead-statuses', async (req) => ensureLeadStatuses(requireUser(req).workspaceId));

  app.put('/lead-statuses', async (req) => {
    const me = requirePerm(req, 'contacts.lead_statuses');
    const body = z
      .array(z.object({ id: z.string().optional(), name: z.string().min(1).max(30), color: z.string().max(20), isCustomer: z.boolean().default(false) }))
      .min(1)
      .max(12)
      .parse(req.body);
    const existing = await ensureLeadStatuses(me.workspaceId);
    await db.transaction(async (tx) => {
      const keep = body.filter((b) => b.id).map((b) => b.id!);
      const removed = existing.filter((e) => !keep.includes(e.id)).map((e) => e.id);
      if (removed.length) await tx.delete(leadStatuses).where(inArray(leadStatuses.id, removed));
      for (const [i, s] of body.entries()) {
        if (s.id) await tx.update(leadStatuses).set({ name: s.name, color: s.color, isCustomer: s.isCustomer, position: i + 1 }).where(eq(leadStatuses.id, s.id));
        else await tx.insert(leadStatuses).values({ workspaceId: me.workspaceId, name: s.name, color: s.color, isCustomer: s.isCustomer, position: i + 1 });
      }
    });
    return ensureLeadStatuses(me.workspaceId);
  });

  // ── Daftar kontak ─────────────────────────────────────────────────────────
  app.get('/contacts', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const q = z
      .object({
        q: z.string().max(100).optional(),
        leadStatusId: z.string().optional(),
        stageId: z.string().optional(),
        tagId: z.string().optional(),
        consent: z.enum(['unknown', 'opted_in', 'opted_out']).optional(),
        /** Kode wilayah (pisah koma) — termasuk semua wilayah di bawahnya */
        region: z.string().max(500).optional(),
        /** Alamat yang belum cocok dengan referensi wilayah */
        addressIssue: z.enum(['1']).optional(),
        page: z.coerce.number().int().min(1).default(1),
        sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
        /** Tab pintar (ADR-0031) */
        tab: z.enum(TABS).optional(),
        /** Kontak di kota/kabupaten yang sama dengan kontak ini */
        sameAreaAs: z.string().uuid().optional(),
      })
      .parse(req.query);
    const conds: (SQL | undefined)[] = [eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), eq(contacts.isGroup, false), isNull(contacts.deletedAt), await contactScope(me)];
    // Filter field dinamis: ?f.kota=Bandung&f.tipe_pelanggan=Reseller&f.tanggal_lahir=month:12&f.minat=Fashion&f.instagram=*
    const defs = await fieldDefs(me.workspaceId);
    for (const [rawKey, rawVal] of Object.entries(req.query as Record<string, unknown>)) {
      if (!rawKey.startsWith('f.') || typeof rawVal !== 'string' || !rawVal) continue;
      const d = defs.find((x) => x.key === rawKey.slice(2));
      if (!d) continue;
      const col = sql`${contacts.customAttrs} -> ${d.key}`;
      const txt = sql`${contacts.customAttrs} ->> ${d.key}`;
      if (rawVal === '*') conds.push(sql`${col} is not null`);
      else if (rawVal === '!') conds.push(sql`${col} is null`);
      else if (d.type === 'date' && /^month:\d{1,2}$/.test(rawVal)) conds.push(sql`substr(${txt}, 6, 2) = ${rawVal.slice(6).padStart(2, '0')}`);
      else if (d.type === 'multiselect') conds.push(sql`${col} ? ${rawVal}`);
      else if (d.type === 'select' || d.type === 'boolean') conds.push(sql`${txt} = ${rawVal}`);
      else if (d.type === 'number' || d.type === 'currency') {
        const m = /^(\d+)?-(\d+)?$/.exec(rawVal);
        if (m?.[1]) conds.push(sql`(${txt})::numeric >= ${Number(m[1])}`);
        if (m?.[2]) conds.push(sql`(${txt})::numeric <= ${Number(m[2])}`);
      } else conds.push(sql`${txt} ilike ${`%${rawVal.replace(/[%_]/g, '\\$&')}%`}`);
    }
    if (q.q?.trim()) {
      const t = `%${q.q.trim().replace(/[%_]/g, '\\$&')}%`;
      // Pencarian juga ke semua nilai field kustom (alamat, kota, instagram, dll.)
      // Bidang yang disamarkan tidak ikut dicari (mencegah menebak isinya lewat pencarian)
      conds.push(or(ilike(contacts.name, t), me.masked.has('phone') ? undefined : ilike(contacts.phone, t), me.masked.has('email') ? undefined : ilike(contacts.email, t), ilike(contacts.company, t), me.masked.size ? undefined : sql`${contacts.customAttrs}::text ilike ${t}`));
    }
    if (q.leadStatusId) conds.push(q.leadStatusId === 'none' ? isNull(contacts.leadStatusId) : eq(contacts.leadStatusId, q.leadStatusId));
    if (q.stageId) conds.push(eq(contacts.pipelineStageId, q.stageId));
    if (q.consent) conds.push(eq(contacts.consentStatus, q.consent));
    if (q.region) conds.push(inRegions(contacts.regionCode, q.region.split(',')));
    if (q.addressIssue)
      conds.push(sql`coalesce(${contacts.countryCode}, 'ID') = 'ID' and (jsonb_array_length(coalesce(${contacts.addressLegacy} -> 'unmatched', '[]'::jsonb)) > 0 or (${contacts.regionCode} is null and ${contacts.customAttrs} ?| array['provinsi','kota','kecamatan','kelurahan','kode_pos']))`);
    if (q.tab) conds.push((await tabConditions(me.workspaceId))[q.tab]);
    if (q.tab !== 'review') conds.push(listedSql);
    if (q.sameAreaAs) {
      const ref = await loadContact(me, q.sameAreaAs);
      const area = ref.regionCode?.split('.').slice(0, 2).join('.');
      conds.push(area ? and(inRegions(contacts.regionCode, [area]), sql`contacts.id <> ${ref.id}`) : sql`false`);
    }
    if (q.tagId) conds.push(sql`exists (select 1 from ${contactTags} where contact_id = ${contacts.id} and tag_id = ${q.tagId})`);
    const where = and(...conds);
    const pageSize = 50;
    const [items, [{ total }]] = await Promise.all([
      db
        .select({
          id: contacts.id,
          name: contacts.name,
          phone: contacts.phone,
          email: contacts.email,
          company: contacts.company,
          leadStatusId: contacts.leadStatusId,
          pipelineStageId: contacts.pipelineStageId,
          dealValue: contacts.dealValue,
          consentStatus: contacts.consentStatus,
          source: contacts.source,
          customAttrs: contacts.customAttrs,
          createdAt: contacts.createdAt,
          tags: tagsAgg,
          isVip: contacts.isVip,
          salutation: contacts.salutation,
          companyId: contacts.companyId,
          regionCode: contacts.regionCode,
          dobDay: contacts.dobDay,
          dobMonth: contacts.dobMonth,
        })
        .from(contacts)
        .where(where)
        .orderBy(q.sort === 'name' ? sql`lower(${contacts.name}) asc nulls last` : q.sort === 'oldest' ? contacts.createdAt : desc(contacts.createdAt))
        .limit(pageSize)
        .offset((q.page - 1) * pageSize),
      db.select({ total: sql<number>`count(*)::int` }).from(contacts).where(where),
    ]);
    const signals = await rowSignals(me.workspaceId, items);
    return { items: items.map((c) => ({ ...c, ...signals.get(c.id)!, timezone: timezoneOfRegion(c.regionCode)?.label ?? null })), total, pageSize };
  });

  app.post('/contacts', async (req) => {
    const me = requirePerm(req, 'contacts.create');
    const body = z
      .object({ name: z.string().min(1).max(120), phone: z.string().optional(), email: z.string().optional(), company: z.string().optional(), salutation: z.enum(SALUTATIONS).optional(), address: addressSchema.optional() })
      .parse(req.body);
    // Progressive profiling: cukup nama + satu saluran
    if (!body.phone?.trim() && !body.email?.trim()) throw new HttpError(400, 'Isi nomor HP atau email');
    if (body.phone?.trim() && !normalizePhone(body.phone)) throw new HttpError(400, 'Nomor telepon tidak valid');
    const address = body.address ? applyResolved({ customAttrs: {}, countryCode: null, regionCode: null, postalCode: null }, await resolveAddress(body.address)) : {};
    const [row] = await db
      .insert(contacts)
      .values({ ownerUserId: me.dataScope === 'workspace' ? null : me.id, workspaceId: me.workspaceId, name: body.name, phone: normalizePhone(body.phone), email: body.email?.trim().toLowerCase() || null, company: body.company || null, salutation: body.salutation ?? null, source: 'manual', ...address })
      .returning();
    const { nikEnc: _, ...safe } = row!;
    return safe;
  });

  // ── Impor CSV / Excel / tabel tempel ──────────────────────────────────────
  app.post('/contacts/import', async (req) => {
    const me = requirePerm(req, 'contacts.import');
    const body = z
      .object({
        rows: z.array(z.record(z.string(), z.unknown())).min(1).max(5000),
        defaultCountryCode: z.string().regex(/^\d{1,4}$/).default('62'),
        consentAttestation: z.boolean().default(false),
        updateExisting: z.boolean().default(true),
      })
      .parse(req.body);
    const statuses = await ensureLeadStatuses(me.workspaceId);
    const statusByName = new Map(statuses.map((s) => [s.name.toLowerCase(), s.id]));
    const importDefs = await fieldDefs(me.workspaceId);
    const result = { created: 0, updated: 0, skipped: 0, errors: [] as { row: number; reason: string }[] };

    for (const [i, r] of body.rows.entries()) {
      const name = String(r.name ?? '').trim() || null;
      const phone = normalizePhone(r.phone, body.defaultCountryCode);
      const email = String(r.email ?? '').trim().toLowerCase() || null;
      if (!phone && !email) {
        result.errors.push({ row: i + 1, reason: 'Nomor/email kosong atau tidak valid' });
        result.skipped++;
        continue;
      }
      // Kolom yang dipetakan ke field dinamis: "field:<kunci>"
      const attrs: Record<string, unknown> = {};
      const rawAddress: AddressText = {};
      for (const [k, v] of Object.entries(r)) {
        if (!k.startsWith('field:')) continue;
        const key = k.slice(6);
        if (isAddressKey(key)) {
          const t = String(v ?? '').trim().slice(0, 2000);
          if (t) rawAddress[key] = t;
          continue;
        }
        const d = importDefs.find((x) => x.key === k.slice(6));
        if (!d) continue;
        try {
          const val = coerceField(d, typeof v === 'number' ? v : String(v ?? ''));
          if (val !== null) attrs[d.key] = val;
        } catch (err) {
          result.errors.push({ row: i + 1, reason: (err as Error).message });
        }
      }
      // Alamat: yang cocok referensi diberi kode & nama kanonik; yang tidak cocok disimpan sebagai teks lama untuk diperbaiki
      let address: Partial<typeof contacts.$inferInsert> = {};
      let addressAttrs: Record<string, unknown> = {};
      if (Object.keys(rawAddress).length) {
        const m = await mapAddressText(rawAddress);
        const foreign = !!m.countryCode && m.countryCode !== 'ID';
        const { alamat, patokan } = rawAddress;
        addressAttrs = foreign ? rawAddress : { ...(alamat ? { alamat } : {}), ...(patokan ? { patokan } : {}), ...m.canonical };
        address = {
          countryCode: m.countryCode ?? (alamat ? 'ID' : null),
          regionCode: m.region?.code ?? null,
          postalCode: m.postalCode,
          addressLegacy: m.unmatched.length ? { values: rawAddress as Record<string, string>, unmatched: m.unmatched, at: new Date().toISOString() } : null,
        };
        if (m.unmatched.length) result.errors.push({ row: i + 1, reason: `Alamat belum cocok (${m.messages.join('; ')}) — teks asli disimpan untuk diperbaiki` });
      }
      const consent = body.consentAttestation && truthy(r.consent);
      const leadStatusId = r.leadStatus ? (statusByName.get(String(r.leadStatus).toLowerCase()) ?? null) : null;
      const fields = {
        ...(name ? { name } : {}),
        ...(r.company ? { company: String(r.company).slice(0, 120) } : {}),
        ...(leadStatusId ? { leadStatusId } : {}),
        ...(consent ? { consentStatus: 'opted_in' as const, consentSource: 'import', consentAt: new Date() } : {}),
      };
      const [existing] = await db
        .select({ id: contacts.id, consentStatus: contacts.consentStatus, name: contacts.name, company: contacts.company, leadStatusId: contacts.leadStatusId, phone: contacts.phone, email: contacts.email, customAttrs: contacts.customAttrs, regionCode: contacts.regionCode, postalCode: contacts.postalCode })
        .from(contacts)
        .where(
          and(
            eq(contacts.workspaceId, me.workspaceId),
            isNull(contacts.mergedIntoId),
            or(phone ? eq(contacts.phone, phone) : undefined, email ? sql`lower(${contacts.email}) = ${email}` : undefined),
          ),
        )
        .limit(1);
      let contactId: string;
      if (existing) {
        if (!body.updateExisting) {
          result.skipped++;
          continue;
        }
        // Impor hanya MENGISI field yang masih kosong — data yang sudah ada tidak ditimpa.
        // Kontak yang sudah opt-out tidak pernah diubah menjadi opt-in oleh impor (ADR-0015).
        const patch: Partial<typeof contacts.$inferInsert> = {};
        if (!existing.name && fields.name) patch.name = fields.name;
        if (!existing.company && fields.company) patch.company = fields.company;
        if (!existing.leadStatusId && fields.leadStatusId) patch.leadStatusId = fields.leadStatusId;
        if (!existing.phone && phone) patch.phone = phone;
        if (!existing.email && email) patch.email = email;
        if (consent && existing.consentStatus === 'unknown') Object.assign(patch, { consentStatus: 'opted_in', consentSource: 'import', consentAt: new Date() });
        const newAttrs = Object.fromEntries(Object.entries(attrs).filter(([k]) => existing.customAttrs[k] == null));
        if (!hasAddress(existing)) {
          Object.assign(newAttrs, addressAttrs);
          Object.assign(patch, address);
        }
        if (Object.keys(newAttrs).length) patch.customAttrs = { ...existing.customAttrs, ...newAttrs };
        if (Object.keys(patch).length) await db.update(contacts).set(patch).where(eq(contacts.id, existing.id));
        contactId = existing.id;
        result.updated++;
      } else {
        const [row] = await db
          .insert(contacts)
          .values({ workspaceId: me.workspaceId, phone, email, source: 'import', customAttrs: { ...attrs, ...addressAttrs }, ...address, ...fields })
          .returning({ id: contacts.id });
        contactId = row!.id;
        result.created++;
      }
      const tagNames = String(r.tags ?? '')
        .split(/[,;|]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10);
      for (const tn of tagNames) {
        await db.insert(tags).values({ workspaceId: me.workspaceId, name: tn.slice(0, 40) }).onConflictDoNothing();
        const [tag] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, me.workspaceId), eq(tags.name, tn.slice(0, 40))));
        await db.insert(contactTags).values({ contactId, tagId: tag!.id }).onConflictDoNothing();
      }
    }
    return result;
  });

  // ── Ekspor CSV (izin contacts.export; mengikuti cakupan data & penyamaran, tercatat di audit) ──
  app.get('/contacts/export', async (req, reply) => {
    const me = requirePerm(req, 'contacts.export');
    const rows = await db
      .select({ name: contacts.name, phone: contacts.phone, email: contacts.email, company: contacts.company, dealValue: contacts.dealValue, consent: contacts.consentStatus, source: contacts.source, owner: users.name, createdAt: contacts.createdAt, customAttrs: contacts.customAttrs, regionCode: contacts.regionCode })
      .from(contacts)
      .leftJoin(users, eq(users.id, contacts.ownerUserId))
      .where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), await contactScope(me)))
      .orderBy(asc(contacts.createdAt))
      .limit(50_000);
    const cell = (v: unknown) => {
      let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // cegah injeksi formula spreadsheet
      return `"${s.replace(/"/g, '""')}"`;
    };
    const head = ['nama', 'telepon', 'email', 'perusahaan', 'nilai_deal', 'persetujuan', 'sumber', 'pemilik', 'dibuat', ...ADDRESS_ATTR_KEYS, 'kode_wilayah'];
    const lines = rows.map(({ customAttrs, regionCode, ...r }) => {
      const a = addressOf(customAttrs);
      return [...Object.values(maskPayload(r, me.masked)), ...ADDRESS_ATTR_KEYS.map((k) => a[k] ?? ''), regionCode].map(cell).join(',');
    });
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.export', 'contact', null, null, { rows: rows.length }, req.ip);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="kontak.csv"').send(`\ufeff${[head.join(','), ...lines].join('\r\n')}`);
  });

  // ── Gabung kontak ─────────────────────────────────────────────────────────
  app.get('/contacts/merge-suggestions', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const rows = await db.execute<{ a: string; b: string; reason: string; a_name: string | null; b_name: string | null; a_info: string | null; b_info: string | null }>(sql`
      with c as (select id, name, phone, email, created_at from ${contacts} where workspace_id = ${me.workspaceId} and merged_into_id is null)
      select a.id as a, b.id as b, a.name as a_name, b.name as b_name,
             coalesce(a.phone, a.email) as a_info, coalesce(b.phone, b.email) as b_info,
             case when a.email is not null and lower(a.email) = lower(b.email) then 'email sama'
                  when a.phone is not null and a.phone = b.phone then 'nomor sama'
                  else 'nama sama' end as reason
      from c a join c b on a.created_at < b.created_at or (a.created_at = b.created_at and a.id < b.id)
      where (a.email is not null and lower(a.email) = lower(b.email))
         or (a.phone is not null and a.phone = b.phone)
         or (length(a.name) > 3 and lower(a.name) = lower(b.name))
      limit 50`);
    const recent = await db
      .select()
      .from(contactMergeLog)
      .where(and(eq(contactMergeLog.workspaceId, me.workspaceId), isNull(contactMergeLog.undoneAt)))
      .orderBy(desc(contactMergeLog.createdAt))
      .limit(10);
    const scope = await contactScope(me);
    const visible = scope ? new Set((await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.workspaceId, me.workspaceId), scope))).map((r) => r.id)) : null;
    const seen = (id: string) => !visible || visible.has(id);
    return { suggestions: [...rows].filter((r) => seen(r.a) && seen(r.b)), recentMerges: recent.filter((r) => seen(r.survivorId)).map((r) => ({ id: r.id, survivorId: r.survivorId, mergedName: (r.snapshot.source as { name?: string })?.name ?? null, createdAt: r.createdAt })) };
  });

  app.post('/contacts/:id/merge', async (req) => {
    const me = requirePerm(req, 'contacts.merge');
    const { id } = req.params as { id: string };
    const { sourceId } = z.object({ sourceId: z.string() }).parse(req.body);
    if (id === sourceId) throw new HttpError(400, 'Tidak bisa menggabungkan kontak dengan dirinya sendiri');
    const survivor = await loadContact(me, id);
    const source = await loadContact(me, sourceId);

    const logId = await mergeContactsInto(me, survivor, source);
    return { ok: true, mergeLogId: logId };
  });

  app.post('/contacts/merge-log/:id/undo', async (req) => {
    const me = requirePerm(req, 'contacts.merge');
    const { id } = req.params as { id: string };
    const [log] = await db
      .select()
      .from(contactMergeLog)
      .where(and(eq(contactMergeLog.id, id), eq(contactMergeLog.workspaceId, me.workspaceId), isNull(contactMergeLog.undoneAt)));
    if (!log) throw new HttpError(404, 'Riwayat gabung tidak ditemukan atau sudah dibatalkan');
    await assertContactAccess(me, log.survivorId);
    const snap = log.snapshot as {
      survivorBefore: typeof contacts.$inferSelect;
      identityIds: string[];
      conversationIds: string[];
      taskIds: string[];
      addedTagIds: string[];
      takeAddress?: boolean;
      moved?: Record<string, string[]>;
      takeDob?: boolean;
    };
    await db.transaction(async (tx) => {
      if (snap.identityIds.length) await tx.update(contactIdentities).set({ contactId: log.mergedId }).where(inArray(contactIdentities.id, snap.identityIds));
      if (snap.conversationIds.length) await tx.update(conversations).set({ contactId: log.mergedId }).where(inArray(conversations.id, snap.conversationIds));
      if (snap.taskIds.length) await tx.update(tasks).set({ contactId: log.mergedId }).where(inArray(tasks.id, snap.taskIds));
      if (snap.addedTagIds.length) await tx.delete(contactTags).where(and(eq(contactTags.contactId, log.survivorId), inArray(contactTags.tagId, snap.addedTagIds)));
      for (const [key, table] of Object.entries(MOVABLE)) {
        const ids = snap.moved?.[key];
        if (ids?.length) await tx.update(table).set({ contactId: log.mergedId }).where(inArray(table.id, ids));
      }
      if (snap.moved?.relRelated?.length) await tx.update(contactRelationships).set({ relatedContactId: log.mergedId }).where(inArray(contactRelationships.id, snap.moved.relRelated));
      if (snap.moved?.waiting?.length) await tx.update(tasks).set({ waitingOnContactId: log.mergedId }).where(inArray(tasks.id, snap.moved.waiting));
      if (snap.moved?.referrals?.length) await tx.update(contacts).set({ referredByContactId: log.mergedId }).where(inArray(contacts.id, snap.moved.referrals));
      const b = snap.survivorBefore;
      await tx
        .update(contacts)
        .set({
          name: b.name,
          phone: b.phone,
          email: b.email,
          company: b.company,
          notes: b.notes,
          leadStatusId: b.leadStatusId,
          pipelineStageId: b.pipelineStageId,
          dealValue: b.dealValue,
          consentStatus: b.consentStatus,
          // Berhenti total yang diminta setelah penggabungan tidak boleh hilang karena pembatalan
          transactionalOptOut: sql`${contacts.transactionalOptOut} or ${b.transactionalOptOut ?? false}`,
          channelDisplayName: b.channelDisplayName ?? null,
          verificationStatus: b.verificationStatus ?? 'verified',
          // Log lama (sebelum ADR-0031) tidak memuat bidang ini
          ...(snap.moved ? { salutation: b.salutation, isVip: b.isVip, partnerSince: b.partnerSince, decisionRole: b.decisionRole, companyId: b.companyId, npwp: b.npwp, nikEnc: b.nikEnc } : {}),
          ...(snap.takeDob ? { dobDay: b.dobDay, dobMonth: b.dobMonth, dobYear: b.dobYear } : {}),
        })
        .where(eq(contacts.id, log.survivorId));
      if (snap.takeAddress) {
        const [now] = await tx.select({ customAttrs: contacts.customAttrs }).from(contacts).where(eq(contacts.id, log.survivorId));
        const rest = Object.fromEntries(Object.entries(now?.customAttrs ?? {}).filter(([k]) => !isAddressKey(k)));
        await tx.update(contacts).set({ countryCode: b.countryCode, regionCode: b.regionCode, postalCode: b.postalCode, addressLegacy: b.addressLegacy, customAttrs: { ...rest, ...addressOf(b.customAttrs) } }).where(eq(contacts.id, log.survivorId));
      }
      await tx.update(contacts).set({ mergedIntoId: null }).where(eq(contacts.id, log.mergedId));
      await tx.update(contactMergeLog).set({ undoneAt: new Date() }).where(eq(contactMergeLog.id, log.id));
    });
    return { ok: true };
  });

  // ── Papan pipeline ────────────────────────────────────────────────────────
  app.get('/pipeline/board', async (req) => {
    const me = requirePerm(req, 'pipeline.view');
    const stages = await db.select().from(pipelineStages).where(eq(pipelineStages.workspaceId, me.workspaceId)).orderBy(asc(pipelineStages.position));
    const cards = await db
      .select({
        id: contacts.id,
        name: contacts.name,
        phone: contacts.phone,
        company: contacts.company,
        dealValue: contacts.dealValue,
        leadStatusId: contacts.leadStatusId,
        pipelineStageId: contacts.pipelineStageId,
        ownerName: users.name,
        tags: tagsAgg,
      })
      .from(contacts)
      .leftJoin(users, eq(users.id, contacts.ownerUserId))
      .where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), sql`${contacts.pipelineStageId} is not null`, await contactScope(me)))
      .orderBy(desc(contacts.createdAt))
      .limit(1000);
    return stages.map((s) => {
      const list = cards.filter((c) => c.pipelineStageId === s.id);
      return { ...s, total: list.reduce((n, c) => n + (c.dealValue ?? 0), 0), cards: list };
    });
  });
}
