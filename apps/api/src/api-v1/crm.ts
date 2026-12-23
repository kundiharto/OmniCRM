/** /api/v1: kontak, pipeline, deal, tiket, pesanan, ongkir, template, dan broadcast. */
import { and, asc, desc, eq, gte, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { campaignRecipients, campaigns, contactTags, contacts, conversations, deals, messageTemplates, messages, orders, pipelineStages, pipelines, tags, tickets } from '@omni/db';
import { RELATION_TYPES, SALUTATIONS, TICKET_CATEGORIES, TICKET_PRIORITIES, TICKET_STATUSES } from '@omni/shared';
import { visibleChannelIds } from '../auth.ts';
import { db } from '../context.ts';
import { emitToWorkspace } from '../realtime.ts';
import { markOrderPaid } from '../routes/crm-plus.ts';
import { writeAttrs } from '../services/address.ts';
import { normalizeChannels } from '../services/contact-create.ts';
import { fieldDefs } from '../services/contact-fields.ts';
import { markActor } from '../services/notifications.ts';
import { calculateCost, rajaongkirCfg, resolveDestination } from '../services/rajaongkir.ts';
import { assertContactAccess, contactScope, conversationScope, ownerScope } from '../services/scope.ts';
import { createTicket } from '../services/tickets.ts';
import { contactAmbiguous, liveContact, loadConversation, matchContacts, ownChannel } from './access.ts';
import { ApiError, invalid, notFound, offsetOf, pageQuery, paged, route, type Ctx } from './core.ts';
import { Broadcast, Contact, Deal, Ok, Order, Pipeline, Stage, Template, Ticket, broadcastOut, contactsOut, dealOut, int, ordersOut, pipelineOut, stageOut, str, templateOut, ticketOut, ts, uuid } from './entities.ts';
import { phoneIn, search, setTags } from './messaging.ts';

const NONE = ['00000000-0000-0000-0000-000000000000'];
const total = sql<number>`count(*)::int`;
const extId = z.string().trim().min(1).max(128).describe('ID di sistem Anda (unik per workspace)').meta({ example: 'CUST-0091' });
const rupiah = z.number().int().min(0).max(2_000_000_000).describe('Rupiah penuh, tanpa desimal');

// ── Kontak ───────────────────────────────────────────────────────────────────
async function ownContact(c: Ctx<any, any, any>, id: string) {
  const [row] = await db.select().from(contacts).where(and(eq(contacts.id, id), ...liveContact(c.ws), await contactScope(c.actor)));
  if (!row) throw notFound('Kontak');
  return row;
}
const contactOne = async (c: Ctx<any, any, any>, id: string) => (await contactsOut([c.mask(await ownContact(c, id))]))[0];

const line = (example: string) => z.string().trim().max(500).optional().meta({ example });
/** Kode wilayah Kemendagri diutamakan; nama wilayah bebas dipakai untuk alamat luar negeri. */
const AddressIn = z.strictObject({ country_code: z.string().length(2).optional().meta({ example: 'ID' }), region_code: z.string().regex(/^\d{2}(\.\d{2}(\.\d{2}(\.\d{4})?)?)?$/, 'Kode wilayah Kemendagri, mis. 32.73.02.1004').optional().meta({ example: '32.73.02.1004' }), postal_code: z.string().max(12).optional().meta({ example: '40135' }), street: line('Jl. Ir. H. Juanda No. 120'), landmark: line('Seberang minimarket'), province: line('Jawa Barat'), city: line('Kota Bandung'), district: line('Coblong'), village: line('Dago') });
const addressOf = ({ country_code, region_code, postal_code, ...a }: z.output<typeof AddressIn>) => ({ ...a, ...(country_code ? { country: country_code } : {}), ...(region_code ? { regionCode: region_code } : {}), ...(postal_code ? { postalCode: postal_code } : {}) });

const contactFields = {
  external_id: extId.nullable().optional(), name: z.string().trim().min(1).max(120).optional().meta({ example: 'Budi Santoso' }), phone_e164: phoneIn.nullable().optional(), email: z.email().nullable().optional().meta({ example: 'budi@contoh.co.id' }), company: z.string().trim().max(120).nullable().optional().meta({ example: 'Toko Maju Jaya' }),
  salutation: z.enum(SALUTATIONS).nullable().optional(), source: z.string().trim().max(60).optional().meta({ example: 'form-web' }), consent: z.enum(['opted_in', 'opted_out']).optional().describe('Isi `opted_in` hanya bila Anda punya bukti persetujuan'), transactional_opt_out: z.boolean().optional().describe('true = berhenti total (semua pesan otomatis & ERP). `consent: opted_in` tidak membatalkannya; kirim false secara tegas'), tags: z.array(z.string().trim().min(1).max(40)).max(20).optional().describe('Mengganti seluruh tag'),
  custom_fields: z.record(z.string().max(60), z.unknown()).optional().describe('Kunci dari GET /contact-fields'), address: AddressIn.optional().describe('Alamat terstruktur Indonesia'),
};
const ContactBody = z.strictObject(contactFields);
type ContactIn = z.output<typeof ContactBody>;
const consentCols = (v?: 'opted_in' | 'opted_out') => (v ? { consentStatus: v, consentSource: 'api', consentAt: new Date(), optedOutAt: v === 'opted_out' ? new Date() : null } : {});

async function createContact(c: Ctx<any, any, any>, b: ContactIn) {
  c.need('contacts.create');
  const ch = normalizeChannels({ phone: b.phone_e164, email: b.email });
  if (!ch.phone && !ch.email && !b.external_id) throw invalid('Isi minimal satu pengenal: phone_e164, email, atau external_id');
  const dup = await matchContact(c, b);
  if (dup) throw new ApiError(409, 'conflict', 'Kontak dengan pengenal ini sudah ada. Gunakan POST /contacts/upsert untuk memperbaruinya.', { contact_id: dup.id });
  const attrs = await writeAttrs({ customAttrs: {}, countryCode: null, regionCode: null, postalCode: null }, b.custom_fields, b.address && addressOf(b.address));
  const [row] = await db.insert(contacts).values({ workspaceId: c.ws, externalId: b.external_id ?? null, name: b.name ?? null, ...ch, company: b.company ?? null, salutation: b.salutation ?? null, source: b.source ?? 'api', ownerUserId: c.actor.dataScope === 'workspace' ? null : c.actor.id, verificationStatus: 'verified', ...attrs, ...consentCols(b.consent), ...(b.transactional_opt_out !== undefined ? { transactionalOptOut: b.transactional_opt_out } : {}) }).returning();
  if (b.tags) await setTags(c.ws, row!.id, b.tags);
  return row!.id;
}
async function updateContact(c: Ctx<any, any, any>, cur: typeof contacts.$inferSelect, b: ContactIn) {
  c.need('contacts.edit');
  const ch = normalizeChannels({ phone: b.phone_e164, email: b.email });
  const attrs = b.custom_fields || b.address ? await writeAttrs(cur, b.custom_fields, b.address && addressOf(b.address)) : {};
  const set = {
    ...(b.external_id !== undefined ? { externalId: b.external_id } : {}), ...(b.name !== undefined ? { name: b.name } : {}), ...(b.phone_e164 !== undefined ? { phone: ch.phone } : {}), ...(b.email !== undefined ? { email: ch.email } : {}), ...(b.company !== undefined ? { company: b.company } : {}),
    ...(b.salutation !== undefined ? { salutation: b.salutation } : {}), ...(b.source !== undefined ? { source: b.source } : {}), ...attrs, ...consentCols(b.consent), ...(b.transactional_opt_out !== undefined ? { transactionalOptOut: b.transactional_opt_out } : {}),
  };
  if (Object.keys(set).length) await db.update(contacts).set(set).where(eq(contacts.id, cur.id));
  if (b.tags) await setTags(c.ws, cur.id, b.tags);
  emitToWorkspace(c.ws, 'contact:update', { id: cur.id });
}
/** Urutan kepercayaan: external_id → nomor → email. Lebih dari satu kontak = ditolak, bukan ditebak (ADR-0050). */
async function matchContact(c: Ctx<any, any, any>, b: Pick<ContactIn, 'external_id' | 'phone_e164' | 'email'>) {
  const load = async (cond: SQL) => (await db.select().from(contacts).where(and(...liveContact(c.ws), cond)).limit(1))[0];
  const byExternal = b.external_id ? await load(eq(contacts.externalId, b.external_id)) : undefined;
  if (byExternal) return byExternal;
  for (const by of [b.phone_e164 ? { phone: b.phone_e164.slice(1) } : null, b.email ? { email: b.email } : null]) {
    if (!by) continue;
    const m = await matchContacts(c.actor, by);
    if (m.ambiguous) throw contactAmbiguous(m);
    if (m.ids[0]) return (await load(eq(contacts.id, m.ids[0]))) ?? null;
  }
  return null;
}

route({
  method: 'GET', path: '/contacts', operationId: 'listContacts', tag: 'Kontak', scope: 'contacts:read', summary: 'Daftar kontak', description: 'Cari dan saring kontak. Hanya kontak dalam cakupan data pembuat API key.',
  query: z.strictObject({ ...pageQuery, q: z.string().max(100).optional().describe('Nama, nomor, email, atau perusahaan'), phone_e164: phoneIn.optional(), email: z.email().optional(), external_id: extId.optional(), tag: z.string().max(40).optional(), created_since: z.iso.datetime({ offset: true }).optional() }), data: Contact, paginated: true,
  handler: async (c) => {
    c.need('contacts.view');
    const q = c.query;
    const where = and(...liveContact(c.ws), await contactScope(c.actor), q.phone_e164 ? eq(contacts.phone, q.phone_e164.slice(1)) : undefined, q.email ? sql`lower(${contacts.email}) = ${q.email.toLowerCase()}` : undefined, q.external_id ? eq(contacts.externalId, q.external_id) : undefined, q.created_since ? gte(contacts.createdAt, new Date(q.created_since)) : undefined,
      // Bidang yang disamarkan tidak ikut dicari agar isinya tidak bisa ditebak
      q.q ? search(q.q.replace(/^\+/, ''), contacts.name, contacts.company, ...(c.actor.masked.has('phone') ? [] : [contacts.phone]), ...(c.actor.masked.has('email') ? [] : [contacts.email])) : undefined,
      q.tag ? sql`exists (select 1 from ${contactTags} ct join ${tags} tg on tg.id = ct.tag_id where ct.contact_id = ${contacts.id} and lower(tg.name) = lower(${q.tag}))` : undefined);
    if ((q.phone_e164 && c.actor.masked.has('phone')) || (q.email && c.actor.masked.has('email'))) throw new ApiError(403, 'forbidden', 'Peran pembuat API key tidak boleh mencari berdasarkan bidang yang disamarkan');
    const [rows, [n]] = await Promise.all([db.select().from(contacts).where(where).orderBy(desc(contacts.createdAt), desc(contacts.id)).limit(q.limit).offset(offsetOf(q)), db.select({ n: total }).from(contacts).where(where)]);
    return paged(await contactsOut(rows.map(c.mask)), q, n!.n);
  },
});
route({ method: 'POST', path: '/contacts', operationId: 'createContact', tag: 'Kontak', scope: 'contacts:write', status: 201, idempotent: true, summary: 'Buat kontak', description: 'Isi minimal satu pengenal: `phone_e164`, `email`, atau `external_id`. Bila sudah ada, respons 409 menyertakan `contact_id`.', body: ContactBody, example: { external_id: 'CUST-0091', name: 'Budi Santoso', phone_e164: '+6281234567890', email: 'budi@contoh.co.id', company: 'Toko Maju Jaya', tags: ['Reseller'] }, data: Contact, handler: async (c) => contactOne(c, await createContact(c, c.body)) });
route({
  method: 'POST', path: '/contacts/upsert', operationId: 'upsertContact', tag: 'Kontak', scope: 'contacts:write', idempotent: true, summary: 'Buat atau perbarui kontak', description: 'Mencocokkan berurutan: `external_id`, `phone_e164`, lalu `email`. Bila ditemukan, hanya field yang dikirim yang diperbarui. Bila nomor/email dipakai lebih dari satu kontak: 409 `contact_ambiguous` beserta kandidatnya.', body: ContactBody,
  example: { phone_e164: '+6281234567890', name: 'Budi Santoso', source: 'form-web', custom_fields: { kota: 'Bandung' }, consent: 'opted_in' }, data: z.object({ created: z.boolean().meta({ example: false }), contact: Contact }),
  handler: async (c) => {
    const found = await matchContact(c, c.body);
    if (!found) return { created: true, contact: await contactOne(c, await createContact(c, c.body)) };
    await assertContactAccess(c.actor, found.id);
    await updateContact(c, found, c.body);
    return { created: false, contact: await contactOne(c, found.id) };
  },
});
route({ method: 'GET', path: '/contacts/:id', operationId: 'getContact', tag: 'Kontak', scope: 'contacts:read', summary: 'Detail kontak', description: 'Satu kontak beserta tag, field kustom, dan tautan ke aplikasi (`deep_link`).', data: Contact, handler: async (c) => { c.need('contacts.view'); return contactOne(c, c.params.id!); } });
route({ method: 'PATCH', path: '/contacts/:id', operationId: 'updateContact', tag: 'Kontak', scope: 'contacts:write', summary: 'Ubah kontak', description: 'Hanya field yang dikirim yang berubah. `null` mengosongkan field.', body: ContactBody.refine((b) => Object.keys(b).length, 'Tidak ada perubahan'), example: { company: 'PT Maju Jaya Abadi', custom_fields: { kota: 'Cimahi' } }, data: Contact, handler: async (c) => { await updateContact(c, await ownContact(c, c.params.id!), c.body); return contactOne(c, c.params.id!); } });
route({ method: 'DELETE', path: '/contacts/:id', operationId: 'deleteContact', tag: 'Kontak', scope: 'contacts:write', summary: 'Hapus kontak', description: 'Memindahkan kontak dan percakapannya ke Sampah; dapat dipulihkan dari aplikasi sampai masa retensi habis.', body: z.strictObject({ reason: z.string().trim().min(5).max(300).default('Dihapus lewat API') }), example: { reason: 'Permintaan penghapusan dari pelanggan' }, data: Ok, handler: async (c) => { await ownContact(c, c.params.id!); await c.internal('POST', `/contacts/${c.params.id}/trash`, { reason: c.body.reason }); return { ok: true }; } });
route({ method: 'GET', path: '/contacts/:id/timeline', operationId: 'getContactTimeline', tag: 'Kontak', scope: 'contacts:read', summary: 'Riwayat kontak', description: '60 kejadian terbaru: pesan, tugas, pesanan, deal, dan catatan.', data: z.array(z.object({ kind: str('order', 'message | task | order | deal | note'), id: uuid(), title: str('Pesanan ORD-2026-0042 · paid'), at: ts() })), handler: (c) => c.internal('GET', `/contacts/${c.params.id}/timeline`) });
const Relationship = z.object({ id: uuid(), name: str('Siti Aminah'), relation: str('pasangan'), related_contact_id: uuid().nullable(), notes: str('PIC pembelian').nullable() });
const relOut = (r: { id: string; name: string; relation: string; relatedContactId: string | null; notes: string | null }) => ({ id: r.id, name: r.name, relation: r.relation, related_contact_id: r.relatedContactId, notes: r.notes });
route({ method: 'GET', path: '/contacts/:id/relationships', operationId: 'listContactRelationships', tag: 'Kontak', scope: 'contacts:read', summary: 'Relasi kontak', description: 'Keluarga atau orang terkait kontak ini.', data: z.array(Relationship), handler: async (c) => { await ownContact(c, c.params.id!); const { contactRelationships } = await import('@omni/db'); return (await db.select().from(contactRelationships).where(eq(contactRelationships.contactId, c.params.id!))).map((r) => relOut(c.mask(r))); } });
route({ method: 'POST', path: '/contacts/:id/relationships', operationId: 'createContactRelationship', tag: 'Kontak', scope: 'contacts:write', status: 201, summary: 'Tambah relasi', description: 'Hubungkan dengan kontak lain (`related_contact_id`) atau cukup isi nama.', body: z.strictObject({ relation: z.enum(RELATION_TYPES), name: z.string().trim().min(1).max(120).optional(), related_contact_id: z.uuid().optional(), notes: z.string().max(500).optional() }).refine((b) => b.name || b.related_contact_id, 'Isi name atau related_contact_id'), example: { relation: 'pasangan', name: 'Siti Aminah' }, data: Relationship, handler: async (c) => relOut(await c.internal('POST', `/contacts/${c.params.id}/relationships`, { relation: c.body.relation, name: c.body.name, relatedContactId: c.body.related_contact_id, notes: c.body.notes })) });
route({ method: 'GET', path: '/contact-fields', operationId: 'listContactFields', tag: 'Kontak', scope: 'contacts:read', summary: 'Definisi field kustom', description: 'Kunci dan jenis field yang boleh dipakai pada `custom_fields`.', data: z.array(z.object({ key: str('instagram'), label: str('Instagram'), type: str('social'), options: z.array(z.string()).meta({ example: [] }) })), handler: async (c) => (await fieldDefs(c.ws)).map((d) => ({ key: d.key, label: d.label, type: d.type, options: (d.options as string[] | null) ?? [] })) });

// ── Pipeline & deal ──────────────────────────────────────────────────────────
route({ method: 'GET', path: '/pipelines', operationId: 'listPipelines', tag: 'Deal', scope: 'deals:read', summary: 'Daftar pipeline', description: 'Semua pipeline beserta tahapnya.', data: z.array(Pipeline), handler: async (c) => { c.need('pipeline.view'); const [p, s] = await Promise.all([db.select().from(pipelines).where(eq(pipelines.workspaceId, c.ws)).orderBy(desc(pipelines.isDefault), asc(pipelines.position)), db.select().from(pipelineStages).where(eq(pipelineStages.workspaceId, c.ws)).orderBy(asc(pipelineStages.position))]); return p.map((x) => pipelineOut(x, s)); } });
route({ method: 'GET', path: '/pipelines/:id/stages', operationId: 'listPipelineStages', tag: 'Deal', scope: 'deals:read', summary: 'Tahap pipeline', description: 'Tahap satu pipeline, berurutan.', data: z.array(Stage), handler: async (c) => { c.need('pipeline.view'); const rows = await db.select().from(pipelineStages).where(and(eq(pipelineStages.pipelineId, c.params.id!), eq(pipelineStages.workspaceId, c.ws))).orderBy(asc(pipelineStages.position)); if (!rows.length) throw notFound('Pipeline'); return rows.map(stageOut); } });
async function dealOne(c: Ctx<any, any, any>, id: string) {
  const [d] = await db.select().from(deals).where(and(eq(deals.id, id), eq(deals.workspaceId, c.ws), await ownerScope(c.actor, deals.ownerId)));
  if (!d) throw notFound('Deal');
  return dealOut(c.mask(d));
}
route({
  method: 'GET', path: '/deals', operationId: 'listDeals', tag: 'Deal', scope: 'deals:read', summary: 'Daftar deal', description: 'Saring menurut status, tahap, kontak, atau `external_id`.', query: z.strictObject({ ...pageQuery, status: z.enum(['open', 'won', 'lost']).optional(), pipeline_id: z.uuid().optional(), stage_id: z.uuid().optional(), contact_id: z.uuid().optional(), external_id: extId.optional(), updated_since: z.iso.datetime({ offset: true }).optional() }), data: Deal, paginated: true,
  handler: async (c) => {
    c.need('pipeline.view'); const q = c.query;
    const where = and(eq(deals.workspaceId, c.ws), await ownerScope(c.actor, deals.ownerId), q.status ? eq(deals.status, q.status) : undefined, q.pipeline_id ? eq(deals.pipelineId, q.pipeline_id) : undefined, q.stage_id ? eq(deals.stageId, q.stage_id) : undefined, q.contact_id ? eq(deals.contactId, q.contact_id) : undefined, q.external_id ? eq(deals.externalId, q.external_id) : undefined, q.updated_since ? gte(deals.updatedAt, new Date(q.updated_since)) : undefined);
    const [rows, [n]] = await Promise.all([db.select().from(deals).where(where).orderBy(desc(deals.createdAt), desc(deals.id)).limit(q.limit).offset(offsetOf(q)), db.select({ n: total }).from(deals).where(where)]);
    return paged(rows.map((d) => dealOut(c.mask(d))), q, n!.n);
  },
});
async function freeExternal(c: Ctx<any, any, any>, table: typeof deals | typeof tickets | typeof orders, id?: string | null) {
  if (!id) return;
  const [dup] = await db.select({ id: table.id }).from(table as typeof deals).where(and(eq((table as typeof deals).workspaceId, c.ws), eq((table as typeof deals).externalId, id)));
  if (dup) throw new ApiError(409, 'conflict', `external_id "${id}" sudah dipakai`, { id: dup.id });
}
route({ method: 'POST', path: '/deals', operationId: 'createDeal', tag: 'Deal', scope: 'deals:write', status: 201, idempotent: true, summary: 'Buat deal', description: 'Buat deal untuk satu kontak pada tahap tertentu.', body: z.strictObject({ contact_id: z.uuid(), stage_id: z.uuid(), title: z.string().trim().max(120).optional(), value: rupiah.optional(), order_id: z.uuid().optional(), external_id: extId.optional() }), example: { contact_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', stage_id: '5a0d7b1e-2f43-4c1b-b0c7-88f1f2a9d001', title: 'Pengadaan 50 seragam', value: 7500000, external_id: 'OPP-771' }, data: Deal, handler: async (c) => { await freeExternal(c, deals, c.body.external_id); await ownContact(c, c.body.contact_id); const d = await c.internal<{ id: string }>('POST', '/deals', { contactId: c.body.contact_id, stageId: c.body.stage_id, title: c.body.title, value: c.body.value, orderId: c.body.order_id }); if (c.body.external_id) await db.update(deals).set({ externalId: c.body.external_id }).where(eq(deals.id, d.id)); return dealOne(c, d.id); } });
route({ method: 'GET', path: '/deals/:id', operationId: 'getDeal', tag: 'Deal', scope: 'deals:read', summary: 'Detail deal', description: 'Satu deal.', data: Deal, handler: async (c) => { c.need('pipeline.view'); return dealOne(c, c.params.id!); } });
route({ method: 'PATCH', path: '/deals/:id', operationId: 'updateDeal', tag: 'Deal', scope: 'deals:write', summary: 'Ubah deal', description: 'Ubah judul, nilai, pemilik, atau `external_id`. Untuk memindahkan tahap gunakan `/move-stage`.', body: z.strictObject({ title: z.string().trim().max(120).nullable().optional(), value: rupiah.nullable().optional(), owner_id: z.uuid().nullable().optional(), external_id: extId.nullable().optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'), example: { value: 8250000 }, data: Deal, handler: async (c) => { await dealOne(c, c.params.id!); await freeExternalFor(c, deals, c.params.id!, c.body.external_id); await c.internal('PATCH', `/deals/${c.params.id}`, { title: c.body.title, value: c.body.value, ownerId: c.body.owner_id }); if (c.body.external_id !== undefined) await db.update(deals).set({ externalId: c.body.external_id }).where(eq(deals.id, c.params.id!)); return dealOne(c, c.params.id!); } });
route({ method: 'POST', path: '/deals/:id/move-stage', operationId: 'moveDealStage', tag: 'Deal', scope: 'deals:write', summary: 'Pindahkan tahap deal', description: 'Tahap berjenis `won`/`lost` otomatis menutup deal dan mengirim webhook `deal.won`/`deal.lost`.', body: z.strictObject({ stage_id: z.uuid() }), example: { stage_id: '5a0d7b1e-2f43-4c1b-b0c7-88f1f2a9d001' }, data: Deal, handler: async (c) => { await dealOne(c, c.params.id!); await c.internal('PATCH', `/deals/${c.params.id}`, { stageId: c.body.stage_id }); return dealOne(c, c.params.id!); } });
async function freeExternalFor(c: Ctx<any, any, any>, table: typeof deals | typeof tickets | typeof orders, id: string, ext?: string | null) {
  if (!ext) return;
  const [dup] = await db.select({ id: table.id }).from(table as typeof deals).where(and(eq((table as typeof deals).workspaceId, c.ws), eq((table as typeof deals).externalId, ext)));
  if (dup && dup.id !== id) throw new ApiError(409, 'conflict', `external_id "${ext}" sudah dipakai`, { id: dup.id });
}

// ── Tiket ────────────────────────────────────────────────────────────────────
async function ticketVisible(c: Ctx<any, any, any>): Promise<SQL | undefined> {
  const ids = await visibleChannelIds(c.actor);
  return or(isNull(tickets.conversationId), sql`exists (select 1 from ${conversations} where ${and(eq(conversations.id, tickets.conversationId), inArray(conversations.channelId, ids.length ? ids : NONE), await conversationScope(c.actor))})`);
}
async function ticketOne(c: Ctx<any, any, any>, id: string) {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, id), eq(tickets.workspaceId, c.ws), await ticketVisible(c)));
  if (!t) throw notFound('Tiket');
  return ticketOut(t);
}
route({
  method: 'GET', path: '/tickets', operationId: 'listTickets', tag: 'Tiket', scope: 'tickets:read', summary: 'Daftar tiket', description: 'Saring menurut status, prioritas, kontak, penanggung jawab, atau `external_id`.', query: z.strictObject({ ...pageQuery, status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(TICKET_PRIORITIES).optional(), contact_id: z.uuid().optional(), assignee_id: z.uuid().optional(), external_id: extId.optional() }), data: Ticket, paginated: true,
  handler: async (c) => { c.need('tickets.view'); const q = c.query; const where = and(eq(tickets.workspaceId, c.ws), await ticketVisible(c), q.status ? eq(tickets.status, q.status) : undefined, q.priority ? eq(tickets.priority, q.priority) : undefined, q.contact_id ? eq(tickets.contactId, q.contact_id) : undefined, q.assignee_id ? eq(tickets.assigneeId, q.assignee_id) : undefined, q.external_id ? eq(tickets.externalId, q.external_id) : undefined); const [rows, [n]] = await Promise.all([db.select().from(tickets).where(where).orderBy(desc(tickets.createdAt)).limit(q.limit).offset(offsetOf(q)), db.select({ n: total }).from(tickets).where(where)]); return paged(rows.map(ticketOut), q, n!.n); },
});
route({
  method: 'POST', path: '/tickets', operationId: 'createTicket', tag: 'Tiket', scope: 'tickets:write', status: 201, idempotent: true, summary: 'Buat tiket', description: 'Kaitkan dengan percakapan atau kontak bila ada. Tenggat dihitung dari aturan SLA workspace.', body: z.strictObject({ title: z.string().trim().min(3).max(200), description: z.string().max(2000).optional(), category: z.enum(TICKET_CATEGORIES).default('lainnya'), priority: z.enum(TICKET_PRIORITIES).default('normal'), conversation_id: z.uuid().optional(), contact_id: z.uuid().optional(), assignee_id: z.uuid().optional(), external_id: extId.optional() }), example: { title: 'Barang diterima rusak', description: 'Kardus penyok, 1 gelas pecah.', category: 'komplain', priority: 'high', external_id: 'HD-5521' }, data: Ticket,
  handler: async (c) => {
    c.need('tickets.manage'); const b = c.body;
    await freeExternal(c, tickets, b.external_id);
    const contactId = b.conversation_id ? (await loadConversation(c.actor, b.conversation_id)).contactId : b.contact_id ? (await ownContact(c, b.contact_id)).id : null;
    if (b.conversation_id && b.contact_id && b.contact_id !== contactId) throw invalid('contact_id bukan kontak percakapan ini', 'contact_id');
    if (b.assignee_id) await ownUser(c.ws, b.assignee_id);
    const t = await createTicket({ workspaceId: c.ws, conversationId: b.conversation_id, contactId, title: b.title, description: b.description, category: b.category, priority: b.priority, assigneeId: b.assignee_id ?? null, source: 'manual', actor: { id: c.actor.id, name: c.actor.name } });
    if (b.external_id) await db.update(tickets).set({ externalId: b.external_id }).where(eq(tickets.id, t.id));
    return ticketOne(c, t.id);
  },
});
export async function ownUser(ws: string, id: string) {
  const { users } = await import('@omni/db');
  const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, id), eq(users.workspaceId, ws)));
  if (!u) throw invalid('Staf tidak ditemukan', 'assignee_id');
}
route({ method: 'GET', path: '/tickets/:id', operationId: 'getTicket', tag: 'Tiket', scope: 'tickets:read', summary: 'Detail tiket', description: 'Satu tiket.', data: Ticket, handler: async (c) => { c.need('tickets.view'); return ticketOne(c, c.params.id!); } });
route({ method: 'PATCH', path: '/tickets/:id', operationId: 'updateTicket', tag: 'Tiket', scope: 'tickets:write', summary: 'Ubah tiket', description: 'Ubah status, prioritas, kategori, judul, atau penanggung jawab.', body: z.strictObject({ status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(TICKET_PRIORITIES).optional(), category: z.enum(TICKET_CATEGORIES).optional(), title: z.string().trim().min(3).max(200).optional(), assignee_id: z.uuid().nullable().optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'), example: { status: 'in_progress', priority: 'urgent' }, data: Ticket, handler: async (c) => { await ticketOne(c, c.params.id!); await c.internal('PATCH', `/tickets/${c.params.id}`, { status: c.body.status, priority: c.body.priority, category: c.body.category, title: c.body.title, assigneeId: c.body.assignee_id }); return ticketOne(c, c.params.id!); } });
route({ method: 'POST', path: '/tickets/:id/resolve', operationId: 'resolveTicket', tag: 'Tiket', scope: 'tickets:write', summary: 'Selesaikan tiket', description: 'Aman dipanggil ulang: tiket yang sudah selesai dikembalikan apa adanya.', data: Ticket, handler: async (c) => { const t = await ticketOne(c, c.params.id!); if (t.status !== 'resolved') await c.internal('PATCH', `/tickets/${c.params.id}`, { status: 'resolved' }); return ticketOne(c, c.params.id!); } });

// ── Pesanan & ongkir ─────────────────────────────────────────────────────────
async function orderOne(c: Ctx<any, any, any>, id: string) {
  const [o] = await db.select({ o: orders }).from(orders).innerJoin(contacts, eq(contacts.id, orders.contactId)).where(and(eq(orders.id, id), eq(orders.workspaceId, c.ws), await contactScope(c.actor)));
  if (!o) throw notFound('Pesanan');
  return (await ordersOut([o.o], c.mask))[0]!;
}
const OrderStatus = z.enum(['draft', 'confirmed', 'paid', 'shipped', 'completed', 'cancelled']);
route({
  method: 'GET', path: '/orders', operationId: 'listOrders', tag: 'Pesanan', scope: 'orders:read', summary: 'Daftar pesanan', description: 'Saring menurut status, kontak, nomor, atau `external_id`.', query: z.strictObject({ ...pageQuery, status: OrderStatus.optional(), contact_id: z.uuid().optional(), number: z.string().max(60).optional(), external_id: extId.optional(), updated_since: z.iso.datetime({ offset: true }).optional() }), data: Order, paginated: true,
  handler: async (c) => { c.need('orders.view'); const q = c.query; const where = and(eq(orders.workspaceId, c.ws), await contactScope(c.actor), q.status ? eq(orders.status, q.status) : undefined, q.contact_id ? eq(orders.contactId, q.contact_id) : undefined, q.number ? eq(orders.number, q.number) : undefined, q.external_id ? eq(orders.externalId, q.external_id) : undefined, q.updated_since ? gte(orders.updatedAt, new Date(q.updated_since)) : undefined); const base = () => db.select({ o: orders }).from(orders).innerJoin(contacts, eq(contacts.id, orders.contactId)).where(where); const [rows, [n]] = await Promise.all([base().orderBy(desc(orders.createdAt)).limit(q.limit).offset(offsetOf(q)), db.select({ n: total }).from(orders).innerJoin(contacts, eq(contacts.id, orders.contactId)).where(where)]); return paged(await ordersOut(rows.map((r) => r.o), c.mask), q, n!.n); },
});
route({
  method: 'POST', path: '/orders', operationId: 'createOrder', tag: 'Pesanan', scope: 'orders:write', status: 201, idempotent: true, summary: 'Buat pesanan', description: 'Item bisa merujuk produk (`product_id`/`variant_id`, harga dari katalog) atau ditulis bebas (`name` + `price`).',
  body: z.strictObject({ contact_id: z.uuid(), conversation_id: z.uuid().optional(), items: z.array(z.strictObject({ product_id: z.uuid().optional(), variant_id: z.uuid().optional(), name: z.string().trim().min(1).max(200).optional(), price: rupiah.optional(), quantity: z.number().int().min(1).max(10_000) }).refine((i) => i.product_id || i.variant_id || (i.name && i.price !== undefined), 'Isi product_id/variant_id, atau name dan price')).min(1).max(100), discount: rupiah.default(0), shipping: rupiah.default(0), notes: z.string().max(2000).optional(), status: z.enum(['draft', 'confirmed']).default('draft'), due_date: z.iso.date().optional(), shipping_address: AddressIn.optional(), external_id: extId.optional() }),
  example: { contact_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', items: [{ name: 'Kopi Arabika 1 kg', price: 150000, quantity: 2 }], shipping: 18000, status: 'confirmed', external_id: 'SO-10021' }, data: Order,
  handler: async (c) => { const b = c.body; await freeExternal(c, orders, b.external_id); await ownContact(c, b.contact_id); if (b.conversation_id) await loadConversation(c.actor, b.conversation_id); const o = await c.internal<{ id: string }>('POST', '/orders', { contactId: b.contact_id, conversationId: b.conversation_id, items: b.items.map((i) => ({ productId: i.product_id, variantId: i.variant_id, name: i.name, price: i.price, qty: i.quantity })), discount: b.discount, shipping: b.shipping, notes: b.notes, status: b.status, dueDate: b.due_date, shippingAddress: b.shipping_address && addressOf(b.shipping_address) }); if (b.external_id) await db.update(orders).set({ externalId: b.external_id }).where(eq(orders.id, o.id)); return orderOne(c, o.id); },
});
route({ method: 'GET', path: '/orders/:id', operationId: 'getOrder', tag: 'Pesanan', scope: 'orders:read', summary: 'Detail pesanan', description: 'Satu pesanan beserta itemnya.', data: Order, handler: async (c) => { c.need('orders.view'); return orderOne(c, c.params.id!); } });
route({ method: 'PATCH', path: '/orders/:id', operationId: 'updateOrder', tag: 'Pesanan', scope: 'orders:write', summary: 'Ubah pesanan', description: 'Status mengikuti alur pesanan (mis. `confirmed` → `cancelled`). Diskon dan ongkir hanya bisa diubah saat draft. Untuk pembayaran gunakan `/confirm-payment`.', body: z.strictObject({ status: z.enum(['confirmed', 'shipped', 'completed', 'cancelled']).optional(), notes: z.string().max(2000).nullable().optional(), discount: rupiah.optional(), shipping: rupiah.optional(), due_date: z.iso.date().nullable().optional(), external_id: extId.nullable().optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'), example: { status: 'shipped', notes: 'Resi JNE 0123456789' }, data: Order, handler: async (c) => { const b = c.body; await orderOne(c, c.params.id!); await freeExternalFor(c, orders, c.params.id!, b.external_id); await c.internal('PATCH', `/orders/${c.params.id}`, { status: b.status, notes: b.notes, discount: b.discount, shipping: b.shipping, dueDate: b.due_date }); if (b.external_id !== undefined) await db.update(orders).set({ externalId: b.external_id }).where(eq(orders.id, c.params.id!)); return orderOne(c, c.params.id!); } });
route({
  method: 'POST', path: '/orders/:id/confirm-payment', operationId: 'confirmOrderPayment', tag: 'Pesanan', scope: 'orders:write', summary: 'Konfirmasi pembayaran', description: 'Menandai pesanan dibayar dan mengurangi stok. Aman dipanggil ulang: pesanan yang sudah dibayar dikembalikan apa adanya. Endpoint ini mencatat status, tidak memindahkan uang.', data: Order,
  handler: async (c) => { c.need('orders.edit'); const o = await orderOne(c, c.params.id!); if (['paid', 'shipped', 'completed'].includes(o.status)) return o; if (o.status === 'cancelled') throw new ApiError(409, 'conflict', 'Pesanan sudah dibatalkan'); await markActor('orders', o.id, c.actor.id); await markOrderPaid(o.id); return orderOne(c, o.id); },
});
route({
  method: 'POST', path: '/shipping/quote', operationId: 'quoteShipping', tag: 'Pesanan', scope: 'orders:read', ratePerMinute: 30, summary: 'Cek ongkir', description: 'Tarif dari asal pengiriman toko ke tujuan. Tujuan ditulis bebas (kelurahan/kecamatan/kota/kode pos) atau memakai `destination_id`.', body: z.strictObject({ destination: z.string().trim().min(3).max(300).optional(), destination_id: z.number().int().positive().optional(), weight_gram: z.number().int().min(1).max(1_000_000), couriers: z.array(z.string().max(20)).max(12).optional() }).refine((b) => b.destination || b.destination_id, 'Isi destination atau destination_id'), example: { destination: 'Coblong, Bandung', weight_gram: 3000, couriers: ['jne', 'sicepat'] },
  data: z.object({ destination_id: int(4821), destination_label: str('Dago, Coblong, Kota Bandung').nullable(), weight_gram: int(3000), options: z.array(z.object({ courier: str('jne'), courier_name: str('JNE'), service: str('REG'), description: str('Layanan Reguler'), cost: int(33000), etd: str('2-3 hari') })) }),
  handler: async (c) => {
    c.need('orders.view'); const cfg = await rajaongkirCfg(c.ws); let id = c.body.destination_id; let label: string | null = null;
    if (!id) {
      const r = await resolveDestination(cfg, c.body.destination!);
      if (!r.ok) throw new ApiError(422, 'validation_error', r.reason === 'ambiguous' ? 'Tujuan ada di beberapa kota. Sebutkan kecamatan dan kotanya.' : 'Tujuan tidak ditemukan. Sebutkan kelurahan/kecamatan dan kota.', { options: r.options });
      id = r.dest.id; label = r.dest.label;
    }
    const opts = await calculateCost(cfg, { destinationId: id, weightGram: c.body.weight_gram, couriers: c.body.couriers });
    return { destination_id: id, destination_label: label, weight_gram: c.body.weight_gram, options: opts.map((o) => ({ courier: o.courier, courier_name: o.courierName, service: o.service, description: o.description, cost: o.cost, etd: o.etd })) };
  },
});

// ── Template & broadcast ─────────────────────────────────────────────────────
route({ method: 'GET', path: '/templates', operationId: 'listTemplates', tag: 'Broadcast', scope: 'broadcasts:read', summary: 'Daftar template WhatsApp', description: 'Template resmi WhatsApp Cloud API yang sudah disinkronkan.', query: z.strictObject({ ...pageQuery, channel_id: z.uuid().optional(), status: z.string().max(30).optional() }), data: Template, paginated: true, handler: async (c) => { const ids = await visibleChannelIds(c.actor); const where = and(eq(messageTemplates.workspaceId, c.ws), inArray(messageTemplates.channelId, ids.length ? ids : NONE), c.query.channel_id ? eq(messageTemplates.channelId, c.query.channel_id) : undefined, c.query.status ? eq(messageTemplates.status, c.query.status) : undefined); const [rows, [n]] = await Promise.all([db.select().from(messageTemplates).where(where).orderBy(asc(messageTemplates.name)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(messageTemplates).where(where)]); return paged(rows.map(templateOut), c.query, n!.n); } });
async function ownBroadcast(c: Ctx<any, any, any>) {
  c.need('campaigns.view');
  const [b] = await db.select().from(campaigns).where(and(eq(campaigns.id, c.params.id!), eq(campaigns.workspaceId, c.ws)));
  if (!b) throw notFound('Broadcast');
  await ownChannel(c.actor, b.channelId);
  return b;
}
route({ method: 'GET', path: '/broadcasts', operationId: 'listBroadcasts', tag: 'Broadcast', scope: 'broadcasts:read', summary: 'Daftar broadcast', description: 'Broadcast terbaru lebih dulu.', query: z.strictObject({ ...pageQuery, status: z.enum(['draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled']).optional() }), data: Broadcast, paginated: true, handler: async (c) => { c.need('campaigns.view'); const ids = await visibleChannelIds(c.actor); const where = and(eq(campaigns.workspaceId, c.ws), inArray(campaigns.channelId, ids.length ? ids : NONE), c.query.status ? eq(campaigns.status, c.query.status) : undefined); const [rows, [n]] = await Promise.all([db.select().from(campaigns).where(where).orderBy(desc(campaigns.createdAt)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(campaigns).where(where)]); return paged(rows.map(broadcastOut), c.query, n!.n); } });
const Audience = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('contacts'), tag_ids: z.array(z.uuid()).default([]), lead_status_ids: z.array(z.uuid()).default([]), stage_ids: z.array(z.uuid()).default([]) }),
  z.strictObject({ type: z.literal('segment'), segment_id: z.uuid() }),
  z.strictObject({ type: z.literal('recipients'), recipients: z.array(z.strictObject({ phone_e164: phoneIn, name: z.string().max(120).optional(), variables: z.record(z.string().max(40), z.string().max(500)).default({}) })).min(1).max(5000), consent_attestation: z.boolean().default(false).describe('true bila Anda punya bukti persetujuan untuk semua penerima') }),
]);
route({
  method: 'POST', path: '/broadcasts', operationId: 'createBroadcast', tag: 'Broadcast', scope: 'broadcasts:write', status: 201, idempotent: true, summary: 'Buat broadcast (draft)', description: 'Selalu dibuat sebagai draft; kirim lewat `/schedule`. Aturan persetujuan, jam tenang, jeda, dan batas harian sama dengan aplikasi.',
  body: z.strictObject({ name: z.string().trim().min(1).max(120), channel_id: z.uuid(), category: z.enum(['marketing', 'transactional']).default('marketing'), text: z.string().max(4096).default(''), template: z.strictObject({ id: z.uuid(), params: z.array(z.string().max(500)).max(20).default([]) }).optional(), daily_cap: z.number().int().min(1).max(10_000).default(200), respect_quiet_hours: z.boolean().default(true), audience: Audience }),
  example: { name: 'Promo Akhir Tahun', channel_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', text: 'Halo {{nama}}, ada diskon 20% sampai 31 Desember.', audience: { type: 'recipients', recipients: [{ phone_e164: '+6281234567890', name: 'Budi Santoso' }], consent_attestation: true } }, data: Broadcast.extend({ recipients: int(1) }),
  authorize: async (c) => { await ownChannel(c.actor, c.body.channel_id); },
  handler: async (c) => { const b = c.body; const a = b.audience; const r = await c.internal<typeof campaigns.$inferSelect & { recipients: number }>('POST', '/campaigns', { name: b.name, channelId: b.channel_id, category: b.category, body: b.text, template: b.template ?? null, dailyCap: b.daily_cap, respectQuietHours: b.respect_quiet_hours, audience: a.type === 'contacts' ? { type: 'contacts', tagIds: a.tag_ids, leadStatusIds: a.lead_status_ids, stageIds: a.stage_ids } : a.type === 'segment' ? { type: 'segment', segmentId: a.segment_id } : { type: 'rows', addressColumn: 'telepon', nameColumn: 'nama', consentAttestation: a.consent_attestation, rows: a.recipients.map((x) => ({ ...x.variables, telepon: x.phone_e164, nama: x.name ?? '' })) } }); return { ...broadcastOut(r), recipients: r.recipients }; },
});
route({ method: 'GET', path: '/broadcasts/:id', operationId: 'getBroadcast', tag: 'Broadcast', scope: 'broadcasts:read', summary: 'Detail broadcast', description: 'Satu broadcast.', data: Broadcast, handler: async (c) => broadcastOut(await ownBroadcast(c)) });
route({ method: 'GET', path: '/broadcasts/:id/stats', operationId: 'getBroadcastStats', tag: 'Broadcast', scope: 'broadcasts:read', summary: 'Hasil broadcast', description: 'Jumlah penerima menurut status kirim.', data: z.object({ total: int(120), pending: int(0), sent: int(118), delivered: int(110), read: int(74), failed: int(2), skipped: int(0) }), handler: async (c) => { await ownBroadcast(c); const r = await c.internal<{ stats: Record<string, number> }>('GET', `/campaigns/${c.params.id}`); const n = (k: string) => Number(r.stats[k] ?? 0); return { total: n('total'), pending: n('pending'), sent: n('sent'), delivered: n('delivered'), read: n('read'), failed: n('failed'), skipped: n('skipped') }; } });
route({ method: 'GET', path: '/broadcasts/:id/recipients', operationId: 'listBroadcastRecipients', tag: 'Broadcast', scope: 'broadcasts:read', summary: 'Penerima broadcast', description: 'Status tiap penerima.', query: z.strictObject({ ...pageQuery, status: z.enum(['pending', 'queued', 'sent', 'failed', 'skipped']).optional() }), data: z.object({ id: uuid(), phone_e164: str('+6281234567890').nullable(), name: str('Budi Santoso').nullable(), contact_id: uuid().nullable(), status: str('sent'), delivery_status: str('delivered').nullable(), skip_reason: z.string().nullable().meta({ example: null }), error: z.string().nullable().meta({ example: null }), message_id: uuid().nullable(), sent_at: ts().nullable() }), paginated: true, handler: async (c) => { await ownBroadcast(c); const where = and(eq(campaignRecipients.campaignId, c.params.id!), c.query.status ? eq(campaignRecipients.status, c.query.status) : undefined); const [rows, [n]] = await Promise.all([db.select({ r: campaignRecipients, d: messages.deliveryStatus }).from(campaignRecipients).leftJoin(messages, eq(messages.id, campaignRecipients.messageId)).where(where).orderBy(asc(campaignRecipients.id)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(campaignRecipients).where(where)]); return paged(rows.map(({ r, d }) => { const m = c.mask({ phone: r.address, name: r.name }); return { id: r.id, phone_e164: /^\d+$/.test(m.phone) ? `+${m.phone}` : m.phone, name: m.name, contact_id: r.contactId, status: r.status, delivery_status: d, skip_reason: r.skipReason, error: r.error, message_id: r.messageId && /^[0-9a-f-]{36}$/.test(r.messageId) ? r.messageId : null, sent_at: r.sentAt }; }), c.query, n!.n); } });
route({ method: 'POST', path: '/broadcasts/:id/schedule', operationId: 'scheduleBroadcast', tag: 'Broadcast', scope: 'broadcasts:write', summary: 'Jadwalkan broadcast', description: 'Kosongkan `scheduled_at` untuk mengirim sekarang.', body: z.strictObject({ scheduled_at: z.iso.datetime({ offset: true }).nullable().optional() }), example: { scheduled_at: '2026-12-24T09:00:00+07:00' }, data: Broadcast, handler: async (c) => { await ownBroadcast(c); await c.internal('POST', `/campaigns/${c.params.id}/schedule`, { scheduledAt: c.body.scheduled_at ?? null }); return broadcastOut(await ownBroadcast(c)); } });
route({ method: 'POST', path: '/broadcasts/:id/cancel', operationId: 'cancelBroadcast', tag: 'Broadcast', scope: 'broadcasts:write', summary: 'Batalkan broadcast', description: 'Pesan yang sudah terkirim tidak ditarik; sisanya tidak dikirim.', data: Broadcast, handler: async (c) => { const b = await ownBroadcast(c); if (['completed', 'cancelled'].includes(b.status)) throw new ApiError(409, 'conflict', `Broadcast sudah berstatus ${b.status}`); await c.internal('POST', `/campaigns/${c.params.id}/cancel`, {}); return broadcastOut(await ownBroadcast(c)); } });
