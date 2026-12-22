import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contactFieldDefs, contactRelationships, contacts, deals, orderItems, orders, pipelineStages, pipelines, productVariants, products, users } from '@omni/db';
import { requireUser, type AuthUser, requirePerm, can } from '../auth.ts';
import { HttpError, db, hintError } from '../context.ts';
import { emitToWorkspace } from '../realtime.ts';
import { findAttribution } from '../services/attribution.ts';
import { audit } from '../services/audit.ts';
import { FIELD_TYPES, PRESET_FIELDS, PRESET_GROUPS, coerceField, fieldDefs, installPreset } from '../services/contact-fields.ts';
import { assertContactAccess, assigneeInScope, contactScope, ownerScope } from '../services/scope.ts';
import { isMasked } from '../services/masking.ts';
import { RELATION_TYPES, inverseRelation, isAddressKey, type AddressInput } from '@omni/shared';
import { createVerifiedContact, newContactSchema } from '../services/contact-create.ts';
import { addressOf, addressSchema, applyResolved, hasAddress, patchAddress, resolveAddress } from '../services/address.ts';
import { markActor } from '../services/notifications.ts';

/** Kunci yang sudah menjadi kolom bawaan kontak / variabel sistem. */
const RESERVED_KEYS = new Set(['name', 'nama', 'phone', 'telepon', 'email', 'company', 'perusahaan', 'notes', 'source', 'tags']);

/** Fase 12 (ADR-0020): field dinamis, relasi keluarga, varian, pesanan & LTV, multi-pipeline. */

async function ownContact(me: AuthUser, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'Kontak tidak ditemukan');
  const [c] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.deletedAt)));
  if (!c) throw new HttpError(404, 'Kontak tidak ditemukan');
  await assertContactAccess(me, c.id);
  return c;
}

async function ownRelationship(me: AuthUser, id: string) {
  const [r] = await db.select().from(contactRelationships).where(and(eq(contactRelationships.id, id), eq(contactRelationships.workspaceId, me.workspaceId)));
  if (!r) throw new HttpError(404, 'Relasi tidak ditemukan');
  await assertContactAccess(me, r.contactId);
  return r;
}

/** Deal dalam cakupan: pemiliknya dalam cakupan, atau kontaknya boleh diakses. */
async function assertDealAccess(me: AuthUser, d: { ownerId: string | null; contactId: string }) {
  if (d.ownerId && (await assigneeInScope(me, d.ownerId))) return;
  await assertContactAccess(me, d.contactId);
}

export async function defaultPipeline(workspaceId: string) {
  const [p] = await db.select().from(pipelines).where(and(eq(pipelines.workspaceId, workspaceId), eq(pipelines.isDefault, true))).limit(1);
  if (p) return p;
  const [created] = await db.insert(pipelines).values({ workspaceId, name: 'Penjualan', isDefault: true }).returning();
  return created!;
}

const day = z.number().int().min(1).max(31).nullable().optional();
const month = z.number().int().min(1).max(12).nullable().optional();
const year = z.number().int().min(1900).max(2100).nullable().optional();
export const relationshipBody = z.object({
  name: z.string().trim().min(1).max(120),
  relation: z.enum(RELATION_TYPES),
  birthDay: day,
  birthMonth: month,
  birthYear: year,
  momentLabel: z.string().max(80).nullable().optional(),
  momentDay: day,
  momentMonth: month,
  momentYear: year,
  notes: z.string().max(1000).nullable().optional(),
  relatedContactId: z.string().uuid().nullable().optional(),
});

const ORDER_FLOW: Record<string, string[]> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['paid', 'cancelled', 'draft'],
  paid: ['shipped', 'completed', 'cancelled'],
  shipped: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};
const PAID_STATES = ['paid', 'shipped', 'completed'];

/** Ubah stok produk/varian (null = stok tidak dilacak). */
async function adjustStock(orderId: string, sign: 1 | -1) {
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const it of items) {
    if (it.variantId) await db.update(productVariants).set({ stock: sql`case when ${productVariants.stock} is null then null else ${productVariants.stock} + ${sign * it.qty} end` }).where(eq(productVariants.id, it.variantId));
    else if (it.productId) await db.update(products).set({ stock: sql`case when ${products.stock} is null then null else ${products.stock} + ${sign * it.qty} end` }).where(eq(products.id, it.productId));
  }
}

/** Alamat pengiriman pesanan: yang dikirim (divalidasi), atau salinan alamat kontak bila tidak disebut. */
async function shippingColumns(contactId: string, input: AddressInput | null | undefined) {
  const empty = { shippingCountryCode: null, shippingRegionCode: null, shippingPostalCode: null, shippingAddress: null };
  if (input === null) return empty;
  if (input) {
    const r = await resolveAddress(input);
    return { shippingCountryCode: r.countryCode, shippingRegionCode: r.regionCode, shippingPostalCode: r.postalCode, shippingAddress: Object.keys(r.text).length ? (r.text as Record<string, string>) : null };
  }
  const [c] = await db.select().from(contacts).where(eq(contacts.id, contactId));
  if (!c || !hasAddress(c)) return empty;
  return { shippingCountryCode: c.countryCode, shippingRegionCode: c.regionCode, shippingPostalCode: c.postalCode, shippingAddress: addressOf(c.customAttrs) as Record<string, string> };
}

export async function createOrder(
  me: { workspaceId: string; id: string | null },
  b: { contactId: string; conversationId?: string | null; items: { productId?: string; variantId?: string; name?: string; price?: number; qty: number }[]; discount?: number; shipping?: number; notes?: string | null; status?: 'draft' | 'confirmed'; source?: string; shippingAddress?: AddressInput | null },
) {
  const shippingTo = await shippingColumns(b.contactId, b.shippingAddress);
  const lines: (typeof orderItems.$inferInsert)[] = [];
  for (const it of b.items) {
    let name = it.name ?? '';
    let price = it.price ?? 0;
    let sku: string | null = null;
    let productId: string | null = null;
    let variantId: string | null = null;
    if (it.variantId) {
      const [v] = await db.select({ v: productVariants, p: products }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(productVariants.id, it.variantId), eq(products.workspaceId, me.workspaceId)));
      if (!v) throw new HttpError(400, 'Varian tidak ditemukan');
      name = `${v.p.name} — ${v.v.name}`;
      price = it.price ?? v.v.price ?? v.p.price;
      sku = v.v.sku ?? v.p.sku;
      productId = v.p.id;
      variantId = v.v.id;
    } else if (it.productId) {
      const [p] = await db.select().from(products).where(and(eq(products.id, it.productId), eq(products.workspaceId, me.workspaceId)));
      if (!p) throw new HttpError(400, 'Produk tidak ditemukan');
      name = p.name;
      price = it.price ?? p.price;
      sku = p.sku;
      productId = p.id;
    } else if (!name) throw new HttpError(400, 'Item tanpa produk wajib punya nama & harga');
    lines.push({ orderId: '', productId, variantId, name, sku, qty: it.qty, price, total: price * it.qty });
  }
  const subtotal = lines.reduce((a, l) => a + l.total!, 0);
  const total = Math.max(0, subtotal - (b.discount ?? 0) + (b.shipping ?? 0));
  const number = `ORD-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const attribution = await findAttribution(b.contactId);
  const [o] = await db
    .insert(orders)
    .values({ workspaceId: me.workspaceId, number, contactId: b.contactId, conversationId: b.conversationId ?? null, status: b.status ?? 'draft', subtotal, discount: b.discount ?? 0, shipping: b.shipping ?? 0, total, notes: b.notes ?? null, source: b.source ?? 'chat', attribution, createdBy: me.id, ...shippingTo })
    .returning();
  await db.insert(orderItems).values(lines.map((l) => ({ ...l, orderId: o!.id })));
  return o!;
}

export async function contactSummary(contactId: string) {
  const [s] = await db
    .select({
      ltv: sql<number>`coalesce(sum(${orders.total}) filter (where ${orders.status} in ('paid','shipped','completed')), 0)::bigint`,
      paidOrders: sql<number>`count(*) filter (where ${orders.status} in ('paid','shipped','completed'))::int`,
      openOrders: sql<number>`count(*) filter (where ${orders.status} in ('draft','confirmed'))::int`,
      firstOrderAt: sql<string | null>`min(${orders.createdAt}) filter (where ${orders.status} in ('paid','shipped','completed'))`,
      lastOrderAt: sql<string | null>`max(${orders.createdAt}) filter (where ${orders.status} in ('paid','shipped','completed'))`,
    })
    .from(orders)
    .where(eq(orders.contactId, contactId));
  const paid = Number(s?.paidOrders ?? 0);
  return { ltv: Number(s?.ltv ?? 0), paidOrders: paid, openOrders: Number(s?.openOrders ?? 0), avgOrder: paid ? Math.round(Number(s!.ltv) / paid) : 0, firstOrderAt: s?.firstOrderAt ?? null, lastOrderAt: s?.lastOrderAt ?? null };
}

export async function crmPlusRoutes(app: FastifyInstance) {
  // ── Field dinamis (lengkap: 12 tipe, grup, preset, urutan) ──
  app.get('/contact-fields', async (req) => {
    const me = requireUser(req);
    return fieldDefs(me.workspaceId);
  });
  app.get('/contact-fields/presets', async (req) => {
    requireUser(req);
    return { groups: PRESET_GROUPS, fields: PRESET_FIELDS, types: FIELD_TYPES };
  });
  const fieldBody = z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'Kunci: huruf kecil/angka/_ (mis. tanggal_lahir)'),
    label: z.string().trim().min(1).max(60),
    type: z.enum(FIELD_TYPES),
    options: z.array(z.string().trim().min(1).max(60)).max(100).default([]),
    required: z.boolean().default(false),
    position: z.number().int().default(0),
    group: z.string().trim().min(1).max(40).default('Lainnya'),
    helpText: z.string().max(200).nullable().optional(),
    placeholder: z.string().max(100).nullable().optional(),
    showInList: z.boolean().default(false),
    showInPanel: z.boolean().default(true),
  });
  const checkOptions = (b: { type?: string; options?: string[] }) => {
    if ((b.type === 'select' || b.type === 'multiselect') && !b.options?.length) throw new HttpError(400, 'Tipe pilihan wajib punya minimal 1 opsi');
  };
  app.post('/contact-fields', async (req) => {
    const me = requirePerm(req, 'contacts.fields');
    const b = fieldBody.parse(req.body);
    checkOptions(b);
    if (RESERVED_KEYS.has(b.key)) throw new HttpError(400, `Kunci "${b.key}" sudah dipakai field bawaan kontak`);
    const [r] = await db.insert(contactFieldDefs).values({ ...b, workspaceId: me.workspaceId }).onConflictDoNothing().returning();
    if (!r) throw new HttpError(409, 'Kunci field sudah dipakai');
    return r;
  });
  app.patch('/contact-fields/:id', async (req) => {
    const me = requirePerm(req, 'contacts.fields');
    const b = fieldBody.omit({ key: true }).partial().parse(req.body);
    const [d] = await db.select().from(contactFieldDefs).where(and(eq(contactFieldDefs.id, (req.params as { id: string }).id), eq(contactFieldDefs.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(404, 'Field tidak ditemukan');
    checkOptions({ type: b.type ?? d.type, options: b.options ?? d.options });
    await db.update(contactFieldDefs).set(b).where(eq(contactFieldDefs.id, d.id));
    return { ok: true };
  });
  app.delete('/contact-fields/:id', async (req) => {
    const me = requirePerm(req, 'contacts.fields');
    await db.delete(contactFieldDefs).where(and(eq(contactFieldDefs.id, (req.params as { id: string }).id), eq(contactFieldDefs.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  app.post('/contact-fields/preset', async (req) => {
    const me = requirePerm(req, 'contacts.fields');
    const { groups } = z.object({ groups: z.array(z.enum(PRESET_GROUPS as [string, ...string[]])).min(1) }).parse(req.body);
    return { installed: await installPreset(me.workspaceId, groups) };
  });
  app.post('/contact-fields/reorder', async (req) => {
    const me = requirePerm(req, 'contacts.fields');
    const { ids } = z.object({ ids: z.array(z.string().uuid()).min(1).max(300) }).parse(req.body);
    for (const [i, id] of ids.entries()) await db.update(contactFieldDefs).set({ position: (i + 1) * 10 }).where(and(eq(contactFieldDefs.id, id), eq(contactFieldDefs.workspaceId, me.workspaceId)));
    return { ok: true };
  });
  /** Simpan nilai field kustom (dikonversi & divalidasi sesuai tipe). */
  app.patch('/contacts/:id/fields', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await ownContact(me, (req.params as { id: string }).id);
    const values = z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(100)).max(100), z.null()])).parse(req.body);
    const defs = await fieldDefs(me.workspaceId);
    const next: Record<string, unknown> = { ...c.customAttrs };
    // Bagian alamat divalidasi terhadap referensi wilayah, apa pun definisi field-nya (ADR-0029)
    const address: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (isMasked(v)) continue;
      if (isAddressKey(k)) {
        address[k] = v;
        continue;
      }
      const d = defs.find((x) => x.key === k);
      if (!d) throw new HttpError(400, `Field "${k}" tidak dikenal`);
      let val: unknown;
      try {
        val = coerceField(d, v);
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
      if (val === null) delete next[k];
      else next[k] = val;
    }
    const state = await patchAddress({ ...c, customAttrs: next }, address);
    await db.update(contacts).set(state).where(eq(contacts.id, c.id));
    return { customAttrs: state.customAttrs, countryCode: state.countryCode, regionCode: state.regionCode, postalCode: state.postalCode };
  });
  /** Simpan alamat utuh dari editor berjenjang. */
  app.put('/contacts/:id/address', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await ownContact(me, (req.params as { id: string }).id);
    const state = applyResolved(c, await resolveAddress(addressSchema.parse(req.body)));
    await db.update(contacts).set(state).where(eq(contacts.id, c.id));
    emitToWorkspace(me.workspaceId, 'contact:update', { id: c.id });
    return { customAttrs: state.customAttrs, countryCode: state.countryCode, regionCode: state.regionCode, postalCode: state.postalCode };
  });

  // ── Relasi antarkontak (ADR-0040) ──
  type RelRow = typeof contactRelationships.$inferSelect;
  const displayOf = (c: { name: string | null; channelDisplayName: string | null; phone: string | null; email: string | null }) => c.name ?? c.channelDisplayName ?? c.phone ?? c.email ?? 'Tanpa nama';

  async function liveContact(me: AuthUser, id: string) {
    const [c] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt)));
    if (!c) throw new HttpError(404, 'Kontak terkait tidak ditemukan');
    return c;
  }

  /** Hubungkan baris relasi ke kontak yang sudah ada + buat/cocokkan baris cermin (relasi balik) pada kontak itu. */
  async function attachRelated(me: AuthUser, rel: RelRow, relatedId: string) {
    if (relatedId === rel.contactId) throw new HttpError(400, 'Kontak tidak bisa berelasi dengan dirinya sendiri');
    const related = await liveContact(me, relatedId);
    await assertContactAccess(me, related.id);
    const [dup] = await db.select({ id: contactRelationships.id }).from(contactRelationships).where(and(eq(contactRelationships.contactId, rel.contactId), eq(contactRelationships.relatedContactId, related.id), eq(contactRelationships.relation, rel.relation), sql`${contactRelationships.id} <> ${rel.id}`));
    if (dup) throw new HttpError(409, 'Relasi ini sudah ada');
    const [owner] = await db.select().from(contacts).where(eq(contacts.id, rel.contactId));
    return db.transaction(async (tx) => {
      const [mine] = await tx.update(contactRelationships).set({ relatedContactId: related.id, name: displayOf(related) }).where(eq(contactRelationships.id, rel.id)).returning();
      const inv = inverseRelation(rel.relation);
      const [existing] = await tx.select().from(contactRelationships).where(and(eq(contactRelationships.contactId, related.id), eq(contactRelationships.relatedContactId, rel.contactId), eq(contactRelationships.relation, inv)));
      const mirror =
        existing ??
        (
          await tx
            .insert(contactRelationships)
            .values({ workspaceId: rel.workspaceId, contactId: related.id, relatedContactId: rel.contactId, name: displayOf(owner!), relation: inv, momentLabel: rel.momentLabel, momentDay: rel.momentDay, momentMonth: rel.momentMonth, momentYear: rel.momentYear, source: rel.source, inverseOfId: rel.id })
            .returning()
        )[0]!;
      await tx.update(contactRelationships).set({ inverseOfId: mirror.id }).where(eq(contactRelationships.id, mine!.id));
      if (existing) await tx.update(contactRelationships).set({ inverseOfId: mine!.id }).where(eq(contactRelationships.id, existing.id));
      return { ...mine!, inverseOfId: mirror.id };
    });
  }

  async function relationView(me: AuthUser, rows: RelRow[]) {
    const ids = [...new Set(rows.map((r) => r.relatedContactId).filter((x): x is string => !!x))];
    const scope = ids.length ? await contactScope(me) : undefined;
    const found = ids.length ? await db.select().from(contacts).where(and(inArray(contacts.id, ids), isNull(contacts.deletedAt))) : [];
    const visible = new Set(ids.length ? (await db.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, ids), scope))).map((r) => r.id) : []);
    const byId = new Map(found.map((c) => [c.id, c]));
    return rows.map((r) => {
      const c = r.relatedContactId ? byId.get(r.relatedContactId) : undefined;
      const accessible = !!c && visible.has(c.id);
      return {
        ...r,
        name: c ? displayOf(c) : r.name,
        related: c
          ? { id: c.id, accessible, verificationStatus: c.verificationStatus, phone: accessible && c.phone ? (me.masked.has('phone') ? '••••' : c.phone) : null, email: accessible && c.email ? (me.masked.has('email') ? '••••' : c.email) : null, hasChannel: !!(c.phone || c.email) }
          : null,
      };
    });
  }

  app.get('/contacts/:id/relationships', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await ownContact(me, (req.params as { id: string }).id);
    // Relasi ke diri sendiri (sisa gabung kontak) disembunyikan
    const rows = await db.select().from(contactRelationships).where(and(eq(contactRelationships.contactId, c.id), sql`${contactRelationships.relatedContactId} is distinct from ${c.id}`)).orderBy(asc(contactRelationships.createdAt));
    return relationView(me, rows);
  });

  const relationCreateBody = relationshipBody.partial({ name: true }).extend({ newContact: newContactSchema.optional() });
  app.post('/contacts/:id/relationships', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const c = await ownContact(me, (req.params as { id: string }).id);
    const { newContact, relatedContactId, name, ...rest } = relationCreateBody.parse(req.body);
    if (!newContact && !relatedContactId && !name?.trim()) throw new HttpError(400, 'Pilih kontak yang sudah ada, buat kontak baru, atau isi nama');
    let relatedId = relatedContactId ?? null;
    if (newContact) {
      if (!me.permissions.has('contacts.create')) throw new HttpError(403, 'Akses ditolak: peran Anda tidak punya izin membuat kontak');
      const created = await createVerifiedContact(me, { ...newContact, dob: newContact.dob ?? (rest.birthDay && rest.birthMonth ? { day: rest.birthDay, month: rest.birthMonth, year: rest.birthYear ?? null } : null) }, 'relasi');
      relatedId = created.id;
    }
    const label = name?.trim() || null;
    if (!relatedId) {
      const [dup] = await db.select({ id: contactRelationships.id }).from(contactRelationships).where(and(eq(contactRelationships.contactId, c.id), isNull(contactRelationships.relatedContactId), eq(contactRelationships.relation, rest.relation), sql`lower(${contactRelationships.name}) = lower(${label})`));
      if (dup) throw new HttpError(409, 'Relasi dengan nama dan hubungan yang sama sudah ada');
    }
    const [row] = await db.insert(contactRelationships).values({ ...rest, name: label ?? newContact?.name ?? 'Tanpa nama', contactId: c.id, workspaceId: me.workspaceId }).returning();
    const out = relatedId ? await attachRelated(me, row!, relatedId).catch(async (err) => (await db.delete(contactRelationships).where(eq(contactRelationships.id, row!.id)), Promise.reject(err))) : row!;
    emitToWorkspace(me.workspaceId, 'contact:update', { id: c.id });
    return (await relationView(me, [out]))[0];
  });

  app.patch('/relationships/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const b = relationshipBody.partial().parse(req.body);
    const rel = await ownRelationship(me, (req.params as { id: string }).id);
    // Baris yang tertaut ke kontak: nama mengikuti kontak; tautan hanya diubah lewat /link
    const { relatedContactId: _drop, name, ...patch } = b;
    const set = { ...patch, ...(rel.relatedContactId ? {} : name ? { name } : {}) };
    if (b.relation && rel.relatedContactId && b.relation !== rel.relation) {
      const [clash] = await db.select({ id: contactRelationships.id }).from(contactRelationships).where(and(eq(contactRelationships.contactId, rel.contactId), eq(contactRelationships.relatedContactId, rel.relatedContactId), eq(contactRelationships.relation, b.relation), sql`${contactRelationships.id} <> ${rel.id}`));
      if (clash) throw new HttpError(409, 'Relasi ini sudah ada');
    }
    const [r] = await db.update(contactRelationships).set(set).where(eq(contactRelationships.id, rel.id)).returning();
    if (!r) throw new HttpError(404, 'Relasi tidak ditemukan');
    if (b.relation && rel.inverseOfId) await db.update(contactRelationships).set({ relation: inverseRelation(b.relation) }).where(eq(contactRelationships.id, rel.inverseOfId));
    return (await relationView(me, [r]))[0];
  });

  app.delete('/relationships/:id', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const rel = await ownRelationship(me, (req.params as { id: string }).id);
    // Relasi dua arah: cermin ikut dihapus
    const ids = [rel.id, ...(rel.inverseOfId ? [rel.inverseOfId] : [])];
    await db.delete(contactRelationships).where(and(eq(contactRelationships.workspaceId, me.workspaceId), inArray(contactRelationships.id, ids)));
    return { ok: true };
  });

  // Tautkan baris yang masih berupa nama saja ke kontak yang sudah ada
  app.post('/relationships/:id/link', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { relatedContactId } = z.object({ relatedContactId: z.string().uuid() }).parse(req.body);
    const rel = await ownRelationship(me, (req.params as { id: string }).id);
    if (rel.relatedContactId) throw new HttpError(409, 'Relasi ini sudah tertaut ke kontak');
    return (await relationView(me, [await attachRelated(me, rel, relatedContactId)]))[0];
  });

  // "Jadikan kontak" — satu klik dari nama saja; detail (nomor, email, alamat, tag) opsional
  app.post('/relationships/:id/promote', async (req) => {
    const me = requirePerm(req, 'contacts.edit', 'contacts.create');
    const rel = await ownRelationship(me, (req.params as { id: string }).id);
    if (rel.relatedContactId) throw new HttpError(409, 'Relasi ini sudah tertaut ke kontak');
    const extra = newContactSchema.partial().extend({ name: z.string().trim().min(1).max(120).optional() }).parse(req.body ?? {});
    const created = await createVerifiedContact(me, { ...extra, name: extra.name ?? rel.name, dob: extra.dob ?? (rel.birthDay && rel.birthMonth ? { day: rel.birthDay, month: rel.birthMonth, year: rel.birthYear } : null) }, 'relasi');
    const out = await attachRelated(me, rel, created.id).catch(async (err) => (await db.delete(contacts).where(eq(contacts.id, created.id)), Promise.reject(err)));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.create', 'contact', created.id, null, { via: 'relation_promote' }, req.ip);
    return (await relationView(me, [out]))[0];
  });

  // ── Varian produk ──
  const variantBody = z.object({ name: z.string().trim().min(1).max(80), sku: z.string().max(60).nullable().optional(), price: z.number().int().min(0).nullable().optional(), stock: z.number().int().nullable().optional(), active: z.boolean().default(true) });
  const ownProduct = async (me: AuthUser, id: string) => {
    const [p] = await db.select().from(products).where(and(eq(products.id, id), eq(products.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Produk tidak ditemukan');
    return p;
  };
  app.get('/products/:id/variants', async (req) => {
    const me = requirePerm(req, 'catalog.view');
    const p = await ownProduct(me, (req.params as { id: string }).id);
    return db.select().from(productVariants).where(eq(productVariants.productId, p.id)).orderBy(asc(productVariants.createdAt));
  });
  app.post('/products/:id/variants', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const p = await ownProduct(me, (req.params as { id: string }).id);
    const [v] = await db.insert(productVariants).values({ ...variantBody.parse(req.body), productId: p.id }).returning();
    return v;
  });
  app.patch('/variants/:id', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const [v] = await db.select({ v: productVariants }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(productVariants.id, (req.params as { id: string }).id), eq(products.workspaceId, me.workspaceId)));
    if (!v) throw new HttpError(404, 'Varian tidak ditemukan');
    await db.update(productVariants).set(variantBody.partial().parse(req.body)).where(eq(productVariants.id, v.v.id));
    return { ok: true };
  });
  app.delete('/variants/:id', async (req) => {
    const me = requirePerm(req, 'catalog.manage');
    const [v] = await db.select({ v: productVariants }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(productVariants.id, (req.params as { id: string }).id), eq(products.workspaceId, me.workspaceId)));
    if (v) await db.delete(productVariants).where(eq(productVariants.id, v.v.id));
    return { ok: true };
  });

  // ── Pesanan & LTV ──
  app.get('/orders', async (req) => {
    const me = requirePerm(req, 'orders.view');
    const q = z.object({ contactId: z.string().uuid().optional(), status: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(req.query);
    const rows = await db
      .select({ o: orders, contactName: contacts.name, contactPhone: contacts.phone })
      .from(orders)
      .innerJoin(contacts, eq(contacts.id, orders.contactId))
      .where(and(eq(orders.workspaceId, me.workspaceId), q.contactId ? eq(orders.contactId, q.contactId) : undefined, q.status ? eq(orders.status, q.status) : undefined, await contactScope(me)))
      .orderBy(desc(orders.createdAt))
      .limit(q.limit);
    const items = rows.length ? await db.select().from(orderItems).where(inArray(orderItems.orderId, rows.map((r) => r.o.id))) : [];
    return rows.map((r) => ({ ...r.o, contact: { id: r.o.contactId, name: r.contactName, phone: r.contactPhone }, items: items.filter((i) => i.orderId === r.o.id) }));
  });
  app.post('/orders', async (req) => {
    const me = requirePerm(req, 'orders.create');
    const b = z
      .object({
        contactId: z.string().uuid(),
        conversationId: z.string().uuid().nullable().optional(),
        items: z.array(z.object({ productId: z.string().uuid().optional(), variantId: z.string().uuid().optional(), name: z.string().max(200).optional(), price: z.number().int().min(0).optional(), qty: z.number().int().min(1).max(10000) })).min(1).max(100),
        discount: z.number().int().min(0).default(0),
        shipping: z.number().int().min(0).default(0),
        notes: z.string().max(2000).nullable().optional(),
        status: z.enum(['draft', 'confirmed']).default('draft'),
        shippingAddress: addressSchema.nullable().optional(),
        dueDate: z.iso.date().nullable().optional(),
      })
      .parse(req.body);
    await ownContact(me, b.contactId);
    const o = await createOrder(me, b);
    if (b.dueDate) await db.update(orders).set({ dueDate: b.dueDate }).where(eq(orders.id, (o as { id: string }).id));
    emitToWorkspace(me.workspaceId, 'contact:update', { id: b.contactId });
    return o;
  });
  app.patch('/orders/:id', async (req) => {
    const me = requirePerm(req, 'orders.edit');
    const b = z.object({ status: z.enum(['draft', 'confirmed', 'paid', 'shipped', 'completed', 'cancelled']).optional(), notes: z.string().max(2000).nullable().optional(), discount: z.number().int().min(0).optional(), shipping: z.number().int().min(0).optional(), shippingAddress: addressSchema.nullable().optional(), dueDate: z.iso.date().nullable().optional() }).parse(req.body);
    const [o] = await db.select().from(orders).where(and(eq(orders.id, (req.params as { id: string }).id), eq(orders.workspaceId, me.workspaceId)));
    if (!o) throw new HttpError(404, 'Pesanan tidak ditemukan');
    await assertContactAccess(me, o.contactId);
    if (me.masked.has('deal_value')) {
      delete b.discount;
      delete b.shipping;
    }
    const set: Partial<typeof orders.$inferInsert> = { updatedAt: new Date(), ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.dueDate !== undefined ? { dueDate: b.dueDate } : {}) };
    if (b.shippingAddress !== undefined) {
      if (!['draft', 'confirmed', 'paid'].includes(o.status)) throw new HttpError(400, 'Alamat tidak bisa diubah setelah pesanan dikirim');
      Object.assign(set, await shippingColumns(o.contactId, b.shippingAddress));
    }
    if (b.discount !== undefined || b.shipping !== undefined) {
      if (o.status !== 'draft') throw new HttpError(400, 'Harga hanya bisa diubah saat draft');
      set.discount = b.discount ?? o.discount;
      set.shipping = b.shipping ?? o.shipping;
      set.total = Math.max(0, o.subtotal - set.discount + set.shipping);
    }
    if (b.status && b.status !== o.status) {
      if (!ORDER_FLOW[o.status]!.includes(b.status)) throw new HttpError(400, `Tidak bisa dari ${o.status} ke ${b.status}`);
      if (b.status === 'cancelled' && PAID_STATES.includes(o.status) && !can(me, 'orders.cancel_paid')) throw new HttpError(403, 'Pembatalan pesanan terbayar butuh izin khusus');
      set.status = b.status;
      if (b.status === 'paid') {
        set.paidAt = new Date();
        await adjustStock(o.id, -1);
      }
      if (b.status === 'completed') set.completedAt = new Date();
      if (b.status === 'cancelled' && PAID_STATES.includes(o.status)) await adjustStock(o.id, 1);
      if (b.status === 'cancelled' && PAID_STATES.includes(o.status)) await audit(me, 'order.cancel_paid', 'order', o.id, null, { number: o.number, total: o.total });
    }
    await markActor('orders', o.id, me.id);
    const [row] = await db.update(orders).set(set).where(eq(orders.id, o.id)).returning();
    emitToWorkspace(me.workspaceId, 'contact:update', { id: o.contactId });
    return row;
  });
  app.get('/contacts/:id/summary', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await ownContact(me, (req.params as { id: string }).id);
    return contactSummary(c.id);
  });

  // ── Multi-pipeline & deal ──
  app.get('/pipelines', async (req) => {
    const me = requirePerm(req, 'pipeline.view');
    await defaultPipeline(me.workspaceId);
    const [ps, st] = await Promise.all([
      db.select().from(pipelines).where(eq(pipelines.workspaceId, me.workspaceId)).orderBy(desc(pipelines.isDefault), asc(pipelines.position), asc(pipelines.createdAt)),
      db.select().from(pipelineStages).where(eq(pipelineStages.workspaceId, me.workspaceId)).orderBy(asc(pipelineStages.position)),
    ]);
    return ps.map((p) => ({ ...p, stages: st.filter((s) => s.pipelineId === p.id) }));
  });
  const stageInput = z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(40), kind: z.enum(['open', 'won', 'lost']).default('open'), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#64748b') });
  app.post('/pipelines', async (req) => {
    const me = requirePerm(req, 'pipeline.configure');
    const b = z.object({ name: z.string().trim().min(1).max(60), stages: z.array(stageInput).min(2).max(15) }).parse(req.body);
    const [p] = await db.insert(pipelines).values({ workspaceId: me.workspaceId, name: b.name, position: 10 }).returning();
    await db.insert(pipelineStages).values(b.stages.map((s, i) => ({ workspaceId: me.workspaceId, pipelineId: p!.id, name: s.name, kind: s.kind, color: s.color, position: i + 1 })));
    return p;
  });
  /** Ubah nama & susunan tahap (tahap yang masih punya deal tidak boleh dihapus). */
  app.put('/pipelines/:id', async (req) => {
    const me = requirePerm(req, 'pipeline.configure');
    const b = z.object({ name: z.string().trim().min(1).max(60), stages: z.array(stageInput).min(2).max(15) }).parse(req.body);
    const [p] = await db.select().from(pipelines).where(and(eq(pipelines.id, (req.params as { id: string }).id), eq(pipelines.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Pipeline tidak ditemukan');
    await db.update(pipelines).set({ name: b.name }).where(eq(pipelines.id, p.id));
    const current = await db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, p.id));
    const keep = new Set(b.stages.map((s) => s.id).filter(Boolean));
    for (const s of current.filter((x) => !keep.has(x.id))) {
      const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(deals).where(eq(deals.stageId, s.id));
      if (used!.n > 0) throw hintError(400, 'pipeline.stage_in_use', {}, `Tahap "${s.name}" masih berisi ${used!.n} deal — pindahkan dulu`);
      await db.delete(pipelineStages).where(eq(pipelineStages.id, s.id));
    }
    for (const [i, s] of b.stages.entries()) {
      if (s.id && current.some((c) => c.id === s.id)) await db.update(pipelineStages).set({ name: s.name, kind: s.kind, color: s.color, position: i + 1 }).where(eq(pipelineStages.id, s.id));
      else await db.insert(pipelineStages).values({ workspaceId: me.workspaceId, pipelineId: p.id, name: s.name, kind: s.kind, color: s.color, position: i + 1 });
    }
    return { ok: true };
  });
  app.delete('/pipelines/:id', async (req) => {
    const me = requirePerm(req, 'pipeline.delete_pipeline');
    const [p] = await db.select().from(pipelines).where(and(eq(pipelines.id, (req.params as { id: string }).id), eq(pipelines.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Pipeline tidak ditemukan');
    if (p.isDefault) throw new HttpError(400, 'Pipeline utama tidak dapat dihapus');
    const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(deals).where(eq(deals.pipelineId, p.id));
    if (used!.n > 0) throw new HttpError(400, `Masih ada ${used!.n} deal di pipeline ini`);
    await db.delete(pipelines).where(eq(pipelines.id, p.id));
    return { ok: true };
  });

  app.get('/pipelines/:id/board', async (req) => {
    const me = requirePerm(req, 'pipeline.view');
    const [p] = await db.select().from(pipelines).where(and(eq(pipelines.id, (req.params as { id: string }).id), eq(pipelines.workspaceId, me.workspaceId)));
    if (!p) throw new HttpError(404, 'Pipeline tidak ditemukan');
    const stages = await db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, p.id)).orderBy(asc(pipelineStages.position));
    const rows = await db
      .select({ d: deals, name: contacts.name, phone: contacts.phone, company: contacts.company, leadStatusId: contacts.leadStatusId, ownerName: users.name })
      .from(deals)
      .innerJoin(contacts, eq(contacts.id, deals.contactId))
      .leftJoin(users, eq(users.id, deals.ownerId))
      .where(and(eq(deals.pipelineId, p.id), isNull(contacts.deletedAt), await ownerScope(me, deals.ownerId)))
      .orderBy(desc(deals.updatedAt))
      .limit(2000);
    return stages.map((s) => {
      const cards = rows.filter((r) => r.d.stageId === s.id).map((r) => ({ ...r.d, contact: { id: r.d.contactId, name: r.name, phone: r.phone, company: r.company, leadStatusId: r.leadStatusId }, ownerName: r.ownerName }));
      return { ...s, total: cards.reduce((a, c) => a + (c.value ?? 0), 0), cards };
    });
  });

  app.get('/contacts/:id/deals', async (req) => {
    const me = requirePerm(req, 'pipeline.view');
    const c = await ownContact(me, (req.params as { id: string }).id);
    return db
      .select({ d: deals, pipelineName: pipelines.name, stageName: pipelineStages.name, stageColor: pipelineStages.color })
      .from(deals)
      .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
      .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
      .where(eq(deals.contactId, c.id))
      .orderBy(desc(deals.updatedAt))
      .then((r) => r.map((x) => ({ ...x.d, pipelineName: x.pipelineName, stageName: x.stageName, stageColor: x.stageColor })));
  });

  const stageOf = async (ws: string, stageId: string) => {
    const [s] = await db.select().from(pipelineStages).where(and(eq(pipelineStages.id, stageId), eq(pipelineStages.workspaceId, ws)));
    if (!s?.pipelineId) throw new HttpError(400, 'Tahap tidak valid');
    return s;
  };
  /** Pipeline default: cerminkan ke kontak (trigger DB menjaga arah sebaliknya). */
  const mirror = async (ws: string, dealId: string) => {
    const [d] = await db.select().from(deals).where(eq(deals.id, dealId));
    if (!d) return;
    const def = await defaultPipeline(ws);
    if (d.pipelineId !== def.id) return;
    const [latest] = await db.select({ id: deals.id }).from(deals).where(and(eq(deals.contactId, d.contactId), eq(deals.pipelineId, def.id))).orderBy(desc(deals.updatedAt)).limit(1);
    if (latest?.id === d.id) await db.update(contacts).set({ pipelineStageId: d.stageId, dealValue: d.value }).where(eq(contacts.id, d.contactId));
  };
  app.post('/deals', async (req) => {
    const me = requirePerm(req, 'pipeline.create');
    const b = z.object({ contactId: z.string().uuid(), stageId: z.string().uuid(), title: z.string().max(120).nullable().optional(), value: z.number().int().min(0).nullable().optional(), orderId: z.string().uuid().nullable().optional() }).parse(req.body);
    await ownContact(me, b.contactId);
    const s = await stageOf(me.workspaceId, b.stageId);
    const attribution = await findAttribution(b.contactId);
    const [d] = await db
      .insert(deals)
      .values({ workspaceId: me.workspaceId, pipelineId: s.pipelineId!, stageId: s.id, contactId: b.contactId, title: b.title ?? null, value: b.value ?? null, orderId: b.orderId ?? null, ownerId: me.id, status: s.kind === 'open' ? 'open' : s.kind, closedAt: s.kind === 'open' ? null : new Date(), attribution })
      .returning();
    await mirror(me.workspaceId, d!.id);
    return d;
  });
  app.patch('/deals/:id', async (req) => {
    const me = requirePerm(req, 'pipeline.edit');
    const b = z.object({ stageId: z.string().uuid().optional(), title: z.string().max(120).nullable().optional(), value: z.number().int().min(0).nullable().optional(), ownerId: z.string().uuid().nullable().optional() }).parse(req.body);
    const [d] = await db.select().from(deals).where(and(eq(deals.id, (req.params as { id: string }).id), eq(deals.workspaceId, me.workspaceId)));
    if (!d) throw new HttpError(404, 'Deal tidak ditemukan');
    await assertDealAccess(me, d);
    if (me.masked.has('deal_value')) delete b.value;
    const set: Partial<typeof deals.$inferInsert> = { updatedAt: new Date(), ...(b.title !== undefined ? { title: b.title } : {}), ...(b.value !== undefined ? { value: b.value } : {}), ...(b.ownerId !== undefined ? { ownerId: b.ownerId } : {}) };
    if (b.stageId) {
      const s = await stageOf(me.workspaceId, b.stageId);
      if (s.pipelineId !== d.pipelineId) throw new HttpError(400, 'Tahap dari pipeline lain');
      set.stageId = s.id;
      set.status = s.kind === 'open' ? 'open' : s.kind;
      set.closedAt = s.kind === 'open' ? null : (d.closedAt ?? new Date());
    }
    await markActor('deals', d.id, me.id);
    const [row] = await db.update(deals).set(set).where(eq(deals.id, d.id)).returning();
    await mirror(me.workspaceId, d.id);
    return row;
  });
  app.delete('/deals/:id', async (req) => {
    const me = requirePerm(req, 'pipeline.delete');
    const [found] = await db.select().from(deals).where(and(eq(deals.id, (req.params as { id: string }).id), eq(deals.workspaceId, me.workspaceId)));
    if (found) await assertDealAccess(me, found);
    const [d] = found ? await db.delete(deals).where(eq(deals.id, found.id)).returning() : [];
    if (d) await audit(me, 'deal.delete', 'deal', d.id, null, { contactId: d.contactId, value: d.value, status: d.status });
    return { ok: true };
  });
}

// ── Kartu ekstraksi AI (Fase 13, ADR-0021) ───────────────────────────────────
export async function extractionRoutes(app: FastifyInstance) {
  const { pendingExtractions, runExtraction } = await import('../services/extraction.ts');
  const { aiExtractions, tasks } = await import('@omni/db');

  app.get('/contacts/:id/extractions', async (req) => {
    const me = requirePerm(req, 'contacts.view');
    const c = await ownContact(me, (req.params as { id: string }).id);
    return pendingExtractions(c.id);
  });

  /** Paksa ekstraksi sekarang (tombol "Pindai percakapan"). */
  app.post('/conversations/:id/extract', async (req) => {
    const me = requirePerm(req, 'ai.use');
    const { loadAccessibleConversation } = await import('../auth.ts');
    const conv = await loadAccessibleConversation(me, (req.params as { id: string }).id);
    const { redis } = await import('../context.ts');
    await redis.del(`extract:last:${conv.id}`);
    return runExtraction(conv.id);
  });

  app.post('/extractions/:id/:action', async (req) => {
    const me = requirePerm(req, 'contacts.edit');
    const { id, action } = req.params as { id: string; action: string };
    const [x] = await db.select().from(aiExtractions).where(and(eq(aiExtractions.id, id), eq(aiExtractions.workspaceId, me.workspaceId)));
    if (!x) throw new HttpError(404, 'Kartu tidak ditemukan');
    await assertContactAccess(me, x.contactId);
    if (x.status !== 'pending') throw new HttpError(400, 'Kartu sudah diproses');
    if (action === 'dismiss') {
      await db.update(aiExtractions).set({ status: 'dismissed', resolvedBy: me.id, resolvedAt: new Date() }).where(eq(aiExtractions.id, x.id));
      return { ok: true };
    }
    if (action !== 'save') throw new HttpError(404, 'Aksi tidak dikenal');
    // Staf boleh mengoreksi isi kartu sebelum menyimpan
    const edit = z.object({ name: z.string().max(120).optional(), relation: z.string().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), title: z.string().max(200).optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(req.body ?? {});
    const p = { ...(x.payload as Record<string, string | null>), ...edit };
    let created: unknown = null;
    if (x.kind === 'followup') {
      const due = p.dueDate ? new Date(`${p.dueDate}T09:00:00+07:00`) : null;
      [created] = await db.insert(tasks).values({ workspaceId: me.workspaceId, contactId: x.contactId, conversationId: x.conversationId, assigneeId: me.id, createdBy: me.id, title: String(p.title ?? x.label), notes: x.evidence ? `Dari chat: "${x.evidence}"` : null, dueAt: due }).returning();
    } else {
      const [, m, d] = (p.date ?? '').split('-').map(Number);
      const isBirthday = /ulang tahun|ultah|lahir/i.test(x.label);
      const rel = p.relation && relationshipBody.shape.relation.safeParse(p.relation).success ? (p.relation as 'anak') : 'lainnya';
      const name = p.name || x.label;
      const [existing] = await db.select().from(contactRelationships).where(and(eq(contactRelationships.contactId, x.contactId), eq(contactRelationships.relation, rel), sql`lower(${contactRelationships.name}) = lower(${name})`));
      const dates = d && m ? (isBirthday ? { birthDay: d, birthMonth: m } /* tanggal dari chat = ulang tahun berikutnya, bukan tahun lahir */ : { momentLabel: x.label, momentDay: d, momentMonth: m }) : {};
      if (existing) [created] = await db.update(contactRelationships).set({ ...dates, notes: existing.notes ?? (x.kind === 'preference' ? x.label : null) }).where(eq(contactRelationships.id, existing.id)).returning();
      else [created] = await db.insert(contactRelationships).values({ workspaceId: me.workspaceId, contactId: x.contactId, name, relation: rel, source: 'ai', notes: x.kind === 'preference' ? x.label : null, ...dates }).returning();
    }
    await db.update(aiExtractions).set({ status: 'saved', resolvedBy: me.id, resolvedAt: new Date() }).where(eq(aiExtractions.id, x.id));
    return { ok: true, created };
  });
}

/** Tandai pesanan lunas (dipakai pembayaran QRIS otomatis): draft/confirmed → paid, kurangi stok sekali. Idempoten. */
export async function markOrderPaid(orderId: string): Promise<{ changed: boolean; order: typeof orders.$inferSelect | undefined }> {
  const [o] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!o || !['draft', 'confirmed'].includes(o.status)) return { changed: false, order: o };
  await adjustStock(o.id, -1);
  const [row] = await db.update(orders).set({ status: 'paid', paidAt: new Date(), updatedAt: new Date() }).where(and(eq(orders.id, o.id), inArray(orders.status, ['draft', 'confirmed']))).returning();
  if (row) emitToWorkspace(o.workspaceId, 'contact:update', { id: o.contactId });
  return { changed: !!row, order: row ?? o };
}
