/** /api/v1 untuk integrasi ERP (ADR-0050): direktori user & inbox, pencocokan kontak, pemeriksaan sebelum kirim, dan rekonsiliasi status. */
import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { channels, contacts, contactIdentities, conversations, messages, roles, users } from '@omni/db';
import { CHANNEL_CAPABILITIES, CHANNEL_TYPES } from '@omni/shared';
import { visibleChannelIds, type AuthUser } from '../auth.ts';
import { db } from '../context.ts';
import { REPLY_ONLY } from '../services/conversation-start.ts';
import { conversationUrl, statusOut } from '../services/api-status.ts';
import { effectiveConsent } from '../services/campaigns.ts';
import { activeHandover } from '../services/handover.ts';
import { optOutState } from '../services/opt-out.ts';
import { replyWindow } from '../services/outbound.ts';
import { assertContactAccess, assigneeInScope, conversationScope } from '../services/scope.ts';
import { ambiguousDetails, liveContact, loadConversation, matchContacts, ownChannel, type ContactMatch } from './access.ts';
import { ApiError, invalid, notFound, offsetOf, pageQuery, paged, route } from './core.ts';
import { ContactMatchOut, Inbox, MessageStatus, e164, int, str, ts, uuid } from './entities.ts';

export const phoneIn = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Gunakan format E.164, mis. +6281234567890').meta({ example: '+6281234567890' });
const NONE = ['00000000-0000-0000-0000-000000000000'];
const total = sql<number>`count(*)::int`;
const bool = (example: boolean, description?: string) => z.boolean().meta({ example, ...(description ? { description } : {}) });

// ── Direktori (baca saja) ────────────────────────────────────────────────────
route({
  method: 'GET', path: '/users', operationId: 'listUsers', tag: 'Direktori', scope: 'directory:read', service: true, summary: 'Daftar user', description: 'Staf di workspace, untuk memetakan user sistem Anda ke user Omni CRM. Pakai `id` sebagai `sub` pada bukti user.',
  query: z.strictObject({ ...pageQuery, email: z.email().optional(), active: z.enum(['true', 'false']).optional() }), paginated: true,
  data: z.object({ id: uuid(), name: str('Rina Wulandari'), email: str('rina@contoh.co.id'), role: str('agent', 'admin | supervisor | agent'), role_name: str('CS Penjualan'), is_active: bool(true) }),
  handler: async (c) => {
    c.need('users.view');
    const where = and(eq(users.workspaceId, c.ws), c.query.email ? sql`lower(${users.email}) = ${c.query.email.toLowerCase()}` : undefined, c.query.active ? eq(users.active, c.query.active === 'true') : undefined);
    const [rows, [n]] = await Promise.all([db.select({ u: users, role: roles.name }).from(users).leftJoin(roles, eq(roles.id, users.roleId)).where(where).orderBy(asc(users.createdAt), asc(users.id)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(users).where(where)]);
    return paged(rows.map(({ u, role }) => ({ id: u.id, name: u.name, email: u.email, role: u.role, role_name: role ?? u.role, is_active: u.active })), c.query, n!.n);
  },
});
route({
  method: 'GET', path: '/inboxes', operationId: 'listInboxes', tag: 'Direktori', scope: 'directory:read', service: true, summary: 'Daftar inbox', description: 'Nomor dan kanal sebagai inbox. Dengan bukti user, hanya inbox yang boleh diakses user itu; tanpa bukti user, semua inbox untuk pemetaan admin. `department_tag` selalu null karena Omni CRM belum menyimpan bagian per channel.',
  query: z.strictObject(pageQuery), data: Inbox, paginated: true,
  handler: async (c) => {
    const ids = await visibleChannelIds(c.actor);
    const where = and(eq(channels.workspaceId, c.ws), inArray(channels.id, ids.length ? ids : NONE));
    const [rows, [n]] = await Promise.all([db.select().from(channels).where(where).orderBy(asc(channels.createdAt), asc(channels.id)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: total }).from(channels).where(where)]);
    return paged(rows.map((r) => ({ id: r.id, name: r.name, phone_e164: r.type.startsWith('wa_') ? e164(r.displayIdentifier?.replace(/^\+/, '')) : null, channel_type: r.type, department_tag: null, is_active: r.active, connected: r.connStatus === 'connected' })), c.query, n!.n);
  },
});

// ── Pencocokan kontak ────────────────────────────────────────────────────────
route({
  method: 'POST', path: '/contacts/lookup', operationId: 'lookupContact', tag: 'Kontak', scope: 'contacts:read', summary: 'Cari kontak menurut nomor', description: 'Tidak memilih diam-diam: bila lebih dari satu kontak memakai nomor itu, `ambiguous` bernilai true dan `contact_id` null. Memakai POST agar nomor pelanggan tidak tercatat di URL.',
  body: z.strictObject({ phone_e164: phoneIn }), example: { phone_e164: '+6281234567890' }, data: ContactMatchOut.extend({ contact_id: z.string().nullable().meta({ format: 'uuid', example: null, description: 'Terisi hanya bila tepat satu kontak yang cocok' }) }),
  handler: async (c) => {
    c.need('contacts.view');
    if (c.actor.masked.has('phone')) throw new ApiError(403, 'forbidden', 'Peran user ini tidak boleh mencari berdasarkan nomor yang disamarkan');
    const m = await matchContacts(c.actor, { phone: c.body.phone_e164.slice(1) });
    return { ...ambiguousDetails(m), contact_id: m.match_count === 1 ? (m.candidates[0]?.id ?? null) : null };
  },
});

// ── Pemeriksaan sebelum kirim ────────────────────────────────────────────────
export interface Target { conversation_id?: string; channel_id?: string; phone_e164?: string; email?: string; contact_id?: string }
export const BLOCKERS = {
  inbox_inactive: 'Inbox sedang nonaktif', contact_ambiguous: 'Lebih dari satu kontak memakai pengenal ini; kirim dengan contact_id', hard_dnc: 'Kontak meminta berhenti dari semua pesan otomatis (STOP)', marketing_opt_out: 'Kontak berhenti berlangganan (STOP)', marketing_not_opted_in: 'Pesan promosi hanya untuk kontak yang setuju (opt-in)',
  reply_window_closed: 'Di luar jendela 24 jam: gunakan template pesan resmi atau tunggu pelanggan membalas', customer_must_start: 'Channel ini tidak mengizinkan bisnis memulai chat', human_handover_active: 'Staf sedang menangani serah terima di percakapan ini',
} as const;
export type Blocker = keyof typeof BLOCKERS;

/** Selesaikan tujuan tanpa membuat data apa pun, sekaligus menegakkan hak akses. Urutannya sama dengan `ensureConversation`. */
export async function resolveTarget(actor: AuthUser, b: Target) {
  if (b.conversation_id) {
    const conv = await loadConversation(actor, b.conversation_id);
    if (b.channel_id && b.channel_id !== conv.channelId) throw invalid('Percakapan ini bukan di channel tersebut', 'channel_id');
    return { channel: await ownChannel(actor, conv.channelId), conv, contactId: conv.contactId as string | null, identityId: conv.identityId as string | null, phone: null as string | null, match: null as ContactMatch | null };
  }
  const channel = await ownChannel(actor, b.channel_id!);
  const phone = b.phone_e164?.slice(1) ?? null;
  const identifier = channel.type === 'email' ? b.email?.toLowerCase() : phone;
  let contactId: string | null = null;
  let match: ContactMatch | null = null;
  let identity: typeof contactIdentities.$inferSelect | undefined;
  if (b.contact_id) {
    const [row] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, b.contact_id), ...liveContact(actor.workspaceId)));
    if (!row) throw notFound('Kontak');
    contactId = row.id;
    [identity] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.contactId, row.id), eq(contactIdentities.channelId, channel.id)));
  } else {
    if (identifier) [identity] = await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.identifier, identifier)));
    match = await matchContacts(actor, phone ? { phone } : { email: b.email! });
    // Nomor yang sudah punya identitas di inbox ini pasti menuju kontak itu, jadi bukan tebakan
    contactId = identity?.contactId ?? (match.match_count === 1 ? match.ids[0]! : null);
  }
  if (contactId) await assertContactAccess(actor, contactId);
  const [conv] = identity ? await db.select().from(conversations).where(and(eq(conversations.channelId, channel.id), eq(conversations.identityId, identity.id))) : [];
  if (conv) await loadConversation(actor, conv.id);
  else if (!(await assigneeInScope(actor, null))) throw new ApiError(403, 'forbidden', 'User ini hanya boleh menangani percakapan yang ditugaskan kepadanya', { inbox_id: channel.id });
  return { channel, conv: conv ?? null, contactId, identityId: identity?.id ?? null, phone, match };
}
export type Resolved = Awaited<ReturnType<typeof resolveTarget>>;

/** Satu penilaian untuk preflight dan pengiriman, sehingga keduanya tidak bisa berbeda. */
export async function assess(ws: string, t: Resolved, o: { category: 'transactional' | 'marketing'; template: boolean; /** Kode verifikasi: satu-satunya yang tidak ditahan STOP; syaratnya di services/otp.ts */ otp?: boolean }) {
  const ambiguous = !!t.match?.ambiguous && !t.contactId;
  const hours = CHANNEL_CAPABILITIES[t.channel.type].replyWindowHours;
  const win = t.conv ? replyWindow(t.conv, t.channel.type) : { open: !hours, closesAt: null };
  const [opt, handover, consent] = await Promise.all([
    optOutState(ws, { contactId: t.contactId, identityId: t.identityId, phone: t.phone }),
    t.conv ? activeHandover(t.conv.id) : null,
    o.category === 'marketing' && t.contactId ? effectiveConsent(t.contactId, t.identityId ?? undefined) : null,
  ]);
  const blockers: Blocker[] = [];
  if (!t.channel.active) blockers.push('inbox_inactive');
  if (ambiguous) blockers.push('contact_ambiguous');
  if (opt.transactional) { if (!o.otp) blockers.push('hard_dnc'); }
  else if (o.category === 'marketing' && opt.marketing) blockers.push('marketing_opt_out');
  else if (o.category === 'marketing' && consent !== 'opted_in') blockers.push('marketing_not_opted_in');
  if (!t.conv && REPLY_ONLY.has(t.channel.type)) blockers.push('customer_must_start');
  else if (!win.open && !o.template) blockers.push('reply_window_closed');
  if (handover) blockers.push('human_handover_active');
  return { blockers, opt, handover: !!handover, window: { applies: !!hours, open: win.open, closes_at: win.closesAt } };
}

route({
  method: 'POST', path: '/messages/preflight', operationId: 'preflightMessage', tag: 'Pesan', scope: 'messages:send', summary: 'Periksa sebelum kirim', description: 'Menilai tujuan tanpa mengirim atau membuat data: hak akses inbox, kontak ganda, status berhenti (STOP; `POST /messages/otp` dikecualikan), jendela 24 jam (hanya channel berjendela seperti WhatsApp Cloud API), dan serah terima yang sedang ditangani staf. Aturan yang sama ditegakkan lagi saat `POST /messages`.',
  body: z.strictObject({ conversation_id: z.uuid().optional(), channel_id: z.uuid().optional(), phone_e164: phoneIn.optional(), email: z.email().optional(), contact_id: z.uuid().optional(), category: z.enum(['transactional', 'marketing']).default('transactional'), uses_template: z.boolean().default(false).describe('true bila akan mengirim template resmi') }).superRefine((b, x) => {
    if (!b.conversation_id && !(b.channel_id && (b.phone_e164 || b.email || b.contact_id))) x.addIssue({ code: 'custom', path: ['channel_id'], message: 'Isi conversation_id, atau channel_id bersama phone_e164/email/contact_id' });
  }),
  example: { channel_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', phone_e164: '+6281234567890', category: 'transactional' },
  data: z.object({
    can_send: bool(true), blockers: z.array(z.object({ code: z.enum(Object.keys(BLOCKERS) as [Blocker, ...Blocker[]]), message: z.string() })).meta({ example: [] }), inbox_id: uuid(), contact_id: uuid().nullable(), conversation_id: uuid().nullable(), conversation_url: str('https://crm.contoh.co.id/inbox/…').nullable(),
    contact_match: ContactMatchOut.nullable().meta({ example: { match_count: 1, ambiguous: false, candidates: [{ id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', name: 'Budi Santoso', updated_at: '2026-12-23T03:32:10.000Z' }] } }), marketing_opt_out: bool(false), transactional_opt_out: bool(false, 'hard DNC: semua pesan otomatis & ERP diblokir'),
    reply_window: z.object({ applies: bool(false, 'false = channel tanpa jendela, mis. WhatsApp lewat perangkat tertaut'), open: bool(true), closes_at: ts().nullable().meta({ format: 'date-time', example: null }) }), human_handover_active: bool(false),
  }),
  handler: async (c) => {
    c.need('inbox.reply');
    const t = await resolveTarget(c.actor, c.body);
    const a = await assess(c.ws, t, { category: c.body.category, template: c.body.uses_template });
    return {
      can_send: !a.blockers.length, blockers: a.blockers.map((code) => ({ code, message: BLOCKERS[code] })), inbox_id: t.channel.id, contact_id: t.contactId, conversation_id: t.conv?.id ?? null, conversation_url: t.conv ? conversationUrl(t.conv.id) : null,
      contact_match: t.match ? ambiguousDetails(t.match) : null, marketing_opt_out: a.opt.marketing, transactional_opt_out: a.opt.transactional, reply_window: a.window, human_handover_active: a.handover,
    };
  },
});

// ── Rekonsiliasi ─────────────────────────────────────────────────────────────
const at = sql<string>`to_char(${messages.statusUpdatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const keyList = z.array(z.string().regex(/^[\w.:-]{8,128}$/)).min(1).max(100);
function readCursor(raw: string) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|([0-9a-f-]{36})$/.exec(Buffer.from(raw, 'base64url').toString());
  if (!m || Number.isNaN(Date.parse(m[1]!)) || !z.uuid().safeParse(m[2]).success) throw invalid('Cursor tidak valid', 'cursor');
  return { at: m[1]!, id: m[2]! };
}
route({
  method: 'POST', path: '/messages/status', operationId: 'reconcileMessageStatus', tag: 'Pesan', scope: 'messages:send', service: true, summary: 'Rekonsiliasi status pesan', description: 'Status terakhir pesan yang dikirim lewat API key atau integrasi yang sama, tanpa isi chat. Isi salah satu cara: `message_ids` dan/atau `idempotency_keys`, atau `updated_since` (urut dari perubahan terlama; lanjutkan dengan `next_cursor`). Dengan bukti user, hanya inbox yang boleh diakses user itu.',
  body: z.strictObject({ message_ids: z.array(z.uuid()).min(1).max(100).optional(), idempotency_keys: keyList.optional(), updated_since: z.iso.datetime({ offset: true }).optional(), cursor: z.string().max(200).optional(), limit: z.number().int().min(1).max(200).default(100) }).superRefine((b, x) => {
    const byId = !!(b.message_ids || b.idempotency_keys);
    if (byId === !!(b.updated_since || b.cursor)) x.addIssue({ code: 'custom', path: ['message_ids'], message: 'Isi message_ids/idempotency_keys, atau updated_since/cursor' });
  }),
  example: { idempotency_keys: ['INV-2026-0042-kirim'] },
  data: z.object({ items: z.array(MessageStatus), not_found: z.object({ message_ids: z.array(z.string()).meta({ example: [] }), idempotency_keys: z.array(z.string()).meta({ example: [] }) }), next_cursor: z.string().nullable().meta({ example: null }) }),
  handler: async (c) => {
    const b = c.body;
    const ids = await visibleChannelIds(c.actor);
    // Hanya milik klien ini: integrasi lain di workspace yang sama tidak ikut terbaca
    const mine = and(eq(messages.workspaceId, c.ws), eq(messages.apiClientId, c.key.clientId), inArray(messages.channelId, ids.length ? ids : NONE), await conversationScope(c.actor));
    const base = () => db.select({ m: messages, at }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId));
    if (b.message_ids || b.idempotency_keys) {
      const rows = await base().where(and(mine, sql`(${b.message_ids ? inArray(messages.id, b.message_ids) : sql`false`} or ${b.idempotency_keys ? inArray(messages.idempotencyKey, b.idempotency_keys) : sql`false`})`));
      return { items: rows.map((r) => statusOut(r.m)), next_cursor: null, not_found: { message_ids: (b.message_ids ?? []).filter((id) => !rows.some((r) => r.m.id === id.toLowerCase())), idempotency_keys: (b.idempotency_keys ?? []).filter((k) => !rows.some((r) => r.m.idempotencyKey === k)) } };
    }
    const cur = b.cursor ? readCursor(b.cursor) : null;
    const rows = await base().where(and(mine, cur ? sql`(${messages.statusUpdatedAt}, ${messages.id}) > (${cur.at}::timestamptz, ${cur.id}::uuid)` : gte(messages.statusUpdatedAt, new Date(b.updated_since!)))).orderBy(asc(messages.statusUpdatedAt), asc(messages.id)).limit(b.limit + 1);
    const page = rows.slice(0, b.limit);
    const last = page.at(-1);
    return { items: page.map((r) => statusOut(r.m)), not_found: { message_ids: [], idempotency_keys: [] }, next_cursor: rows.length > b.limit && last ? Buffer.from(`${last.at}|${last.m.id}`).toString('base64url') : null };
  },
});
