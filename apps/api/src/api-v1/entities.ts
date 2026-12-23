/** Bentuk data keluaran /api/v1 (snake_case). Dipakai respons API DAN payload webhook, sehingga keduanya selalu sama. */
import { inArray, eq } from 'drizzle-orm';
import { z } from 'zod';
import { aiAgents, campaigns, channels, contactTags, contacts, conversations, deals, kbDocuments, messages, messageTemplates, orderItems, orders, pipelineStages, pipelines, tags, tickets, users, waLinks } from '@omni/db';
import { signedFileUrl } from '@omni/server';
import { CHANNEL_CAPABILITIES, CHANNEL_TYPES, HANDOVER_ACTORS, HANDOVER_REASON_CODES, SENTIMENTS, ticketNumber } from '@omni/shared';
import { db } from '../context.ts';
import { webBaseUrl } from '../services/booking-token.ts';
import type { HandoverRow } from '../services/handover.ts';

const ID = '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10';
export const uuid = () => z.string().meta({ format: 'uuid', example: ID });
export const ts = (example = '2026-12-23T03:32:10.000Z') => z.string().meta({ format: 'date-time', example });
export const str = (example: string, description?: string) => z.string().meta({ example, ...(description ? { description } : {}) });
export const int = (example: number, description?: string) => z.number().meta({ type: 'integer', example, ...(description ? { description } : {}) });
const bool = (example: boolean) => z.boolean().meta({ example });
const record = (example: Record<string, unknown>) => z.record(z.string(), z.unknown()).meta({ example });
export const e164 = (d: string | null | undefined) => (d ? (/^\d+$/.test(d) ? `+${d}` : d) : null);
const link = (path: string) => `${webBaseUrl()}${path}`;

export const Channel = z.object({
  id: uuid(), type: z.enum(CHANNEL_TYPES).meta({ example: 'wa_baileys' }), name: str('WhatsApp Toko'), status: str('connected', 'connected | connecting | disconnected | logged_out | …'), identifier: str('628123456789').nullable(), active: bool(true),
  ai_default_mode: z.enum(['auto', 'copilot', 'off']).meta({ example: 'copilot' }),
  capabilities: z.object({ templates: bool(false), interactive_buttons: bool(false), media: bool(true), groups: bool(true), reply_window_hours: int(24, 'Jendela balasan dalam jam; null = tanpa batas').nullable() }),
  created_at: ts(),
});
export const channelOut = (c: typeof channels.$inferSelect) => {
  const k = CHANNEL_CAPABILITIES[c.type];
  return { id: c.id, type: c.type, name: c.name, status: c.connStatus, identifier: c.displayIdentifier, active: c.active, ai_default_mode: c.aiDefaultMode, capabilities: { templates: k.templates, interactive_buttons: k.interactiveButtons, media: k.media, groups: k.groups, reply_window_hours: k.replyWindowHours }, created_at: c.createdAt };
};

export const Contact = z.object({
  id: uuid(), external_id: str('CUST-0091').nullable(), name: str('Budi Santoso').nullable(), phone_e164: str('+6281234567890').nullable(), email: str('budi@contoh.co.id').nullable(),
  company: str('Toko Maju Jaya').nullable(), salutation: str('Bapak').nullable(), is_vip: bool(false), source: str('api').nullable(), consent: z.enum(['unknown', 'opted_in', 'opted_out']).meta({ example: 'opted_in' }), marketing_opt_out: bool(false), transactional_opt_out: bool(false).meta({ description: 'hard DNC: semua pesan otomatis & ERP diblokir', example: false }),
  lead_status_id: uuid().nullable(), owner_id: uuid().nullable(), tags: z.array(z.string()).meta({ example: ['Reseller'] }), custom_fields: record({ kota: 'Bandung', instagram: '@tokomaju' }),
  address: z.object({ country_code: str('ID').nullable(), region_code: str('32.73.02.1001', 'Kode wilayah Kemendagri').nullable(), postal_code: str('40135').nullable() }),
  deep_link: str('https://crm.contoh.co.id/contacts?id=…', 'Tautan ke kontak di aplikasi'), created_at: ts(), updated_at: ts(),
});
export async function contactsOut(rows: (typeof contacts.$inferSelect)[]) {
  const t = rows.length ? await db.select({ c: contactTags.contactId, n: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(inArray(contactTags.contactId, rows.map((r) => r.id))) : [];
  return rows.map((c) => ({
    id: c.id, external_id: c.externalId, name: c.name ?? c.channelDisplayName, phone_e164: e164(c.phone), email: c.email, company: c.company, salutation: c.salutation, is_vip: c.isVip, source: c.source, consent: c.consentStatus, marketing_opt_out: c.consentStatus === 'opted_out', transactional_opt_out: c.transactionalOptOut,
    lead_status_id: c.leadStatusId, owner_id: c.ownerUserId, tags: t.filter((x) => x.c === c.id).map((x) => x.n), custom_fields: c.customAttrs, address: { country_code: c.countryCode, region_code: c.regionCode, postal_code: c.postalCode },
    deep_link: link(`/contacts?id=${c.id}`), created_at: c.createdAt, updated_at: c.updatedAt ?? c.createdAt,
  }));
}

export const Conversation = z.object({
  id: uuid(), channel_id: uuid(), channel_type: z.enum(CHANNEL_TYPES).meta({ example: 'wa_baileys' }), status: z.enum(['open', 'pending', 'resolved']).meta({ example: 'open' }), priority: z.enum(['normal', 'high', 'urgent']).meta({ example: 'normal' }),
  ai_mode: z.enum(['auto', 'copilot', 'off']).meta({ example: 'auto' }), handled_by: z.enum(['ai', 'human', 'none']).meta({ example: 'ai' }), assignee: z.object({ id: uuid(), name: str('Rina Wulandari') }).nullable(),
  contact: z.object({ id: uuid(), name: str('Budi Santoso').nullable(), phone_e164: str('+6281234567890').nullable(), external_id: str('CUST-0091').nullable() }), labels: z.array(z.string()).meta({ example: ['Reseller'], description: 'Label = tag pada kontak percakapan' }),
  unread_count: int(2), last_message_preview: str('Ongkir ke Bandung berapa, Kak?').nullable(), last_message_at: ts().nullable(), last_customer_message_at: ts().nullable(), intent: str('produk').nullable(), sentiment: str('netral').nullable(), is_group: bool(false),
  deep_link: str('https://crm.contoh.co.id/inbox/…'), created_at: ts(), resolved_at: ts().nullable(),
});
export async function conversationsOut(rows: (typeof conversations.$inferSelect)[], mask: <T>(v: T) => T = (v) => v) {
  if (!rows.length) return [];
  const uniq = (l: (string | null)[]) => [...new Set(l.filter(Boolean) as string[])];
  const none = ['00000000-0000-0000-0000-000000000000'];
  const pick = (l: string[]) => (l.length ? l : none);
  const [cs, us, ch, tg] = await Promise.all([
    db.select({ id: contacts.id, name: contacts.name, displayName: contacts.channelDisplayName, phone: contacts.phone, externalId: contacts.externalId, isGroup: contacts.isGroup }).from(contacts).where(inArray(contacts.id, pick(uniq(rows.map((r) => r.contactId))))),
    db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, pick(uniq(rows.map((r) => r.assigneeId))))),
    db.select({ id: channels.id, type: channels.type }).from(channels).where(inArray(channels.id, pick(uniq(rows.map((r) => r.channelId))))),
    db.select({ c: contactTags.contactId, n: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(inArray(contactTags.contactId, pick(uniq(rows.map((r) => r.contactId))))),
  ]);
  return rows.map((r) => {
    const raw = cs.find((x) => x.id === r.contactId);
    const c = raw ? mask(raw) : undefined;
    const u = us.find((x) => x.id === r.assigneeId);
    return {
      id: r.id, channel_id: r.channelId, channel_type: ch.find((x) => x.id === r.channelId)?.type ?? 'custom', status: r.status, priority: r.priority, ai_mode: r.aiMode, handled_by: r.handledBy, assignee: u ? { id: u.id, name: u.name } : null,
      contact: { id: r.contactId, name: c?.name ?? c?.displayName ?? null, phone_e164: e164(c?.phone), external_id: c?.externalId ?? null }, labels: tg.filter((x) => x.c === r.contactId).map((x) => x.n),
      unread_count: r.unreadCount, last_message_preview: r.lastMessagePreview, last_message_at: r.lastMessageAt, last_customer_message_at: r.lastCustomerMessageAt, intent: r.intent, sentiment: r.sentiment, is_group: !!raw?.isGroup,
      deep_link: link(`/inbox/${r.id}`), created_at: r.createdAt, resolved_at: r.resolvedAt,
    };
  });
}

export const Message = z.object({
  id: uuid(), conversation_id: uuid(), channel_id: uuid(), external_message_id: str('3EB0C431C26A1916E07A').nullable(), direction: z.enum(['in', 'out']).meta({ example: 'out' }), sender_type: z.enum(['contact', 'user', 'ai', 'system', 'external']).meta({ example: 'system' }), sender_id: uuid().nullable(),
  type: z.enum(['text', 'media', 'note', 'event', 'template']).meta({ example: 'text' }), text: str('Halo Pak Budi, pesanan Anda sudah dikirim.').nullable(),
  attachments: z.array(z.object({ kind: str('image'), mime: str('image/jpeg'), name: str('foto.jpg').nullable(), size: int(20480).nullable(), url: str('https://crm.contoh.co.id/api/public-files/…', 'Tautan unduh berlaku 24 jam; null bila PUBLIC_BASE_URL belum diatur').nullable() })), interactive: record({ type: 'buttons', options: [{ id: 'ya', title: 'Ya' }] }).nullable(), location: z.object({ latitude: z.number().meta({ example: -6.9175 }), longitude: z.number().meta({ example: 107.6191 }), name: str('Gudang Bandung').nullable() }).nullable(),
  status: z.enum(['pending', 'sent', 'delivered', 'read', 'failed']).meta({ example: 'sent' }), awaiting_approval: bool(false), error: z.string().nullable().meta({ example: null }), reply_to_message_id: uuid().nullable(), created_at: ts(),
});
export const messageOut = (m: typeof messages.$inferSelect) => {
  const meta = m.meta as { interactive?: Record<string, unknown>; location?: { lat: number; lng: number; name?: string }; wa?: { location?: { lat: number; lng: number; name?: string } } };
  const loc = meta.wa?.location ?? meta.location;
  return {
    id: m.id, conversation_id: m.conversationId, channel_id: m.channelId, external_message_id: m.externalId, direction: m.direction, sender_type: m.senderType, sender_id: m.senderId, type: m.kind, text: m.body,
    attachments: m.attachments.map((a) => ({ kind: a.kind, mime: a.mime, name: a.name ?? null, size: a.size ?? null, url: signedFileUrl(a.key, 86_400) ?? null })), interactive: meta.interactive ?? null, location: loc ? { latitude: loc.lat, longitude: loc.lng, name: loc.name ?? null } : null,
    status: m.deliveryStatus, awaiting_approval: m.approvalStatus === 'pending', error: m.error, reply_to_message_id: m.replyToMessageId, created_at: m.createdAt,
  };
};

/** Status pesan tanpa isi chat: rekonsiliasi & webhook message_status.* (ADR-0050) */
export const MessageStatus = z.object({
  message_id: uuid(), idempotency_key: str('INV-2026-0042-kirim').nullable(), inbox_id: uuid(), conversation_id: uuid(), conversation_url: str('https://crm.contoh.co.id/inbox/…'), status: z.enum(['pending', 'sent', 'delivered', 'read', 'failed']).meta({ example: 'read' }), awaiting_approval: bool(false), error_code: z.string().nullable().meta({ example: null }),
  sent_at: ts().nullable(), delivered_at: ts('2026-12-23T03:32:12.000Z').nullable(), read_at: ts('2026-12-23T03:35:40.000Z').nullable(), failed_at: ts().nullable().meta({ format: 'date-time', example: null }), replied_at: ts().nullable().meta({ format: 'date-time', example: null }), created_at: ts(), updated_at: ts('2026-12-23T03:35:40.000Z'),
});
export const Inbox = z.object({ id: uuid(), name: str('WhatsApp Toko'), phone_e164: str('+628123456789').nullable(), channel_type: z.enum(CHANNEL_TYPES).meta({ example: 'wa_baileys' }), department_tag: z.string().nullable().meta({ example: null, description: 'Selalu null; disediakan untuk masa depan' }), is_active: bool(true), connected: bool(true) });
export const ContactMatchOut = z.object({ match_count: int(2), ambiguous: bool(true), candidates: z.array(z.object({ id: uuid(), name: str('Budi Santoso').nullable(), updated_at: ts() })).meta({ example: [{ id: ID, name: 'Budi Santoso', updated_at: '2026-12-23T03:32:10.000Z' }, { id: '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33', name: 'Pak Budi', updated_at: '2026-11-02T07:10:00.000Z' }] }) });

export const Note = z.object({ id: uuid(), conversation_id: uuid(), text: str('Pelanggan minta dihubungi setelah jam 3 sore.').nullable(), author_id: uuid().nullable(), author_type: str('user'), created_at: ts() });
export const noteOut = (m: typeof messages.$inferSelect) => ({ id: m.id, conversation_id: m.conversationId, text: m.body, author_id: m.senderId, author_type: m.senderType, created_at: m.createdAt });

export const Handover = z.object({
  id: uuid(), conversation_id: uuid(), contact_id: uuid(), channel_id: uuid(), reason_code: z.enum(HANDOVER_REASON_CODES).meta({ example: 'out_of_kb' }), reason_label: str('Pertanyaan harga/stok tanpa data pendukung di katalog/pengetahuan'), from_actor_type: z.enum(HANDOVER_ACTORS).meta({ example: 'ai' }),
  to_agent_id: uuid().nullable(), to_agent_name: str('Rina Wulandari').nullable(), to_team_id: uuid().nullable(), to_team_name: str('Tim Penjualan').nullable(), need_summary: str('Menanyakan ongkir 3 kg ke Coblong, Bandung').nullable(), last_status_summary: str('Balasan terakhir: Baik Kak, kami cek dulu ya').nullable(),
  sentiment: z.enum(SENTIMENTS).meta({ example: 'netral' }), metadata: record({ berat: '3 kg', lokasi: 'Bandung' }), active: bool(true).meta({ description: 'true selama AI masih berhenti membalas percakapan ini', example: true }), released_at: ts().nullable(), created_at: ts(),
});
export const handoverOut = ({ h, conv, toName, teamName }: HandoverRow) => ({
  id: h.id, conversation_id: h.conversationId, contact_id: conv.contactId, channel_id: conv.channelId, reason_code: h.reasonCode ?? 'ai_decision', reason_label: h.reasonLabel ?? '', from_actor_type: h.fromActorType ?? 'ai', to_agent_id: h.toUserId, to_agent_name: toName, to_team_id: h.toTeamId, to_team_name: teamName,
  need_summary: h.needSummary, last_status_summary: h.lastStatusSummary, sentiment: h.sentiment ?? 'tidak_diketahui', metadata: h.metadata, active: !h.releasedAt, released_at: h.releasedAt, created_at: h.createdAt,
});

export const Stage = z.object({ id: uuid(), pipeline_id: uuid().nullable(), name: str('Negosiasi'), kind: z.enum(['open', 'won', 'lost']).meta({ example: 'open' }), position: int(2) });
export const stageOut = (s: typeof pipelineStages.$inferSelect) => ({ id: s.id, pipeline_id: s.pipelineId, name: s.name, kind: s.kind, position: s.position });
export const Pipeline = z.object({ id: uuid(), name: str('Penjualan'), is_default: bool(true), stages: z.array(Stage) });
export const pipelineOut = (p: typeof pipelines.$inferSelect, stages: (typeof pipelineStages.$inferSelect)[]) => ({ id: p.id, name: p.name, is_default: p.isDefault, stages: stages.filter((s) => s.pipelineId === p.id).map(stageOut) });

export const Deal = z.object({
  id: uuid(), external_id: str('OPP-771').nullable(), title: str('Pengadaan 50 seragam').nullable(), contact_id: uuid(), pipeline_id: uuid(), stage_id: uuid(), status: z.enum(['open', 'won', 'lost']).meta({ example: 'open' }), value: int(7_500_000, 'Nilai dalam rupiah penuh').nullable(), currency: str('IDR'), owner_id: uuid().nullable(), order_id: uuid().nullable(), closed_at: ts().nullable(), created_at: ts(), updated_at: ts(),
});
export const dealOut = (d: typeof deals.$inferSelect) => ({ id: d.id, external_id: d.externalId, title: d.title, contact_id: d.contactId, pipeline_id: d.pipelineId, stage_id: d.stageId, status: d.status, value: d.value, currency: 'IDR', owner_id: d.ownerId, order_id: d.orderId, closed_at: d.closedAt, created_at: d.createdAt, updated_at: d.updatedAt });

export const Ticket = z.object({
  id: uuid(), number: str('TKT-0012'), external_id: str('HD-5521').nullable(), title: str('Barang diterima rusak'), description: str('Kardus penyok, 1 gelas pecah.').nullable(), category: z.enum(['komplain', 'permintaan', 'pertanyaan', 'lainnya']).meta({ example: 'komplain' }), priority: z.enum(['normal', 'high', 'urgent']).meta({ example: 'high' }),
  status: z.enum(['open', 'in_progress', 'waiting', 'resolved', 'closed']).meta({ example: 'open' }), contact_id: uuid().nullable(), conversation_id: uuid().nullable(), assignee_id: uuid().nullable(), team_id: uuid().nullable(), due_at: ts().nullable(), resolved_at: ts().nullable(), created_at: ts(), updated_at: ts(),
});
export const ticketOut = (t: typeof tickets.$inferSelect) => ({ id: t.id, number: ticketNumber(t.seq), external_id: t.externalId, title: t.title, description: t.description, category: t.category, priority: t.priority, status: t.status, contact_id: t.contactId, conversation_id: t.conversationId, assignee_id: t.assigneeId, team_id: t.teamId, due_at: t.dueAt, resolved_at: t.resolvedAt, created_at: t.createdAt, updated_at: t.updatedAt });

export const Order = z.object({
  id: uuid(), number: str('ORD-2026-0042'), external_id: str('SO-10021').nullable(), status: z.enum(['draft', 'confirmed', 'paid', 'shipped', 'completed', 'cancelled']).meta({ example: 'confirmed' }), contact_id: uuid(), conversation_id: uuid().nullable(), currency: str('IDR'),
  items: z.array(z.object({ product_id: uuid().nullable(), variant_id: uuid().nullable(), name: str('Kopi Arabika 1 kg'), sku: str('KOPI-1KG').nullable(), quantity: int(2), price: int(150_000).nullable(), total: int(300_000).nullable() })),
  subtotal: int(300_000).nullable(), discount: int(0).nullable(), shipping: int(18_000).nullable(), total: int(318_000).nullable(), notes: str('Kirim sebelum Jumat').nullable(), due_date: z.string().nullable().meta({ format: 'date', example: '2026-12-31' }), paid_at: ts().nullable(), completed_at: ts().nullable(), created_at: ts(), updated_at: ts(),
});
export async function ordersOut(rows: (typeof orders.$inferSelect)[], mask: <T>(v: T) => T = (v) => v) {
  const it = rows.length ? await db.select().from(orderItems).where(inArray(orderItems.orderId, rows.map((r) => r.id))) : [];
  return rows.map((raw) => {
    const o = mask(raw);
    return {
      id: o.id, number: o.number, external_id: o.externalId, status: o.status, contact_id: o.contactId, conversation_id: o.conversationId, currency: o.currency,
      items: it.filter((i) => i.orderId === o.id).map(mask).map((i) => ({ product_id: i.productId, variant_id: i.variantId, name: i.name, sku: i.sku, quantity: i.qty, price: i.price, total: i.total })),
      subtotal: o.subtotal, discount: o.discount, shipping: o.shipping, total: o.total, notes: o.notes, due_date: o.dueDate, paid_at: o.paidAt, completed_at: o.completedAt, created_at: o.createdAt, updated_at: o.updatedAt,
    };
  });
}

export const Template = z.object({ id: uuid(), channel_id: uuid(), name: str('konfirmasi_pesanan'), language: str('id'), category: str('UTILITY').nullable(), status: str('APPROVED'), components: z.array(z.unknown()).meta({ example: [{ type: 'BODY', text: 'Halo {{1}}, pesanan {{2}} sudah kami terima.' }] }) });
export const templateOut = (t: typeof messageTemplates.$inferSelect) => ({ id: t.id, channel_id: t.channelId, name: t.name, language: t.language, category: t.category, status: t.status, components: t.components });

export const Broadcast = z.object({ id: uuid(), name: str('Promo Akhir Tahun'), channel_id: uuid(), category: z.enum(['marketing', 'transactional']).meta({ example: 'marketing' }), status: str('scheduled', 'draft | scheduled | running | paused | completed | cancelled'), status_reason: z.string().nullable().meta({ example: null }), text: str('Halo {{nama}}, ada diskon 20% sampai 31 Desember.'), scheduled_at: ts('2026-12-24T02:00:00.000Z').nullable(), started_at: ts().nullable(), completed_at: ts().nullable(), created_at: ts() });
export const broadcastOut = (c: typeof campaigns.$inferSelect) => ({ id: c.id, name: c.name, channel_id: c.channelId, category: c.category, status: c.status, status_reason: c.statusReason, text: c.body, scheduled_at: c.scheduledAt, started_at: c.startedAt, completed_at: c.completedAt, created_at: c.createdAt });

export const AiAgent = z.object({ id: uuid(), name: str('Agen Penjualan'), role: str('sales'), persona: str('Ramah dan solutif'), tone: str('ramah, sopan, ringkas'), reply_length: str('short'), instructions: str('Selalu tawarkan produk terkait.'), forbidden_topics: str('politik'), handover_rules: str('Serahkan bila pelanggan minta diskon di atas 10%.'), intents: z.array(z.string()).meta({ example: ['produk'] }), keywords: z.array(z.string()).meta({ example: ['harga', 'stok'] }), kb_document_ids: z.array(z.string()).meta({ example: [] }), channel_ids: z.array(z.string()).meta({ example: [] }), priority: int(100), active: bool(true), updated_at: ts() });
export const agentOut = (a: typeof aiAgents.$inferSelect) => ({ id: a.id, name: a.name, role: a.role, persona: a.persona, tone: a.tone, reply_length: a.replyLength, instructions: a.instructions, forbidden_topics: a.forbiddenTopics, handover_rules: a.handoverRules, intents: a.intents, keywords: a.keywords, kb_document_ids: a.kbDocumentIds, channel_ids: a.channelIds, priority: a.priority, active: a.active, updated_at: a.updatedAt });

export const KbDocument = z.object({ id: uuid(), kind: str('faq'), title: str('Jam operasional toko'), body: str('Kami buka Senin–Sabtu pukul 08.00–17.00 WIB.'), source_ref: str('https://contoh.co.id/faq').nullable(), status: str('published', 'draft | in_review | published | archived. Hanya published yang dipakai AI'), version: int(1), published_at: ts().nullable(), updated_at: ts() });
export const kbOut = (d: typeof kbDocuments.$inferSelect) => ({ id: d.id, kind: d.kind, title: d.title, body: d.body, source_ref: d.sourceRef, status: d.status, version: d.version, published_at: d.publishedAt, updated_at: d.updatedAt });

export const TrackingLink = z.object({ id: uuid(), label: str('Bio Instagram'), code: str('bio-ig'), url: str('https://wa.me/628123456789?text=Halo%20%23ref%3Abio-ig'), phone_e164: str('+628123456789'), text: str('Halo'), channel_id: uuid().nullable(), utm: record({ source: 'instagram', medium: 'bio' }), leads: int(12), created_at: ts() });
export const linkOut = (l: typeof waLinks.$inferSelect & { url: string }) => ({ id: l.id, label: l.label, code: l.code, url: l.url, phone_e164: e164(l.phone)!, text: l.text, channel_id: l.channelId, utm: l.utm, leads: l.leads, created_at: l.createdAt });

export const Ok = z.object({ ok: z.boolean().meta({ example: true }) });
/** Nama skema di OpenAPI components */
export const ENTITIES = { MessageStatus, Inbox, ContactMatch: ContactMatchOut, Channel, Contact, Conversation, Message, Note, Handover, Stage, Pipeline, Deal, Ticket, Order, Template, Broadcast, AiAgent, KbDocument, TrackingLink, Ok };
