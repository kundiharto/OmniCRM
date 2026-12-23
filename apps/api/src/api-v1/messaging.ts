/** /api/v1: channel, percakapan, catatan, dan pesan. */
import { createHmac } from 'node:crypto';
import { and, desc, eq, gt, gte, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { channels, contactTags, conversations, contacts, messageTemplates, messages, tags } from '@omni/db';
import { CHANNEL_CAPABILITIES, CHANNEL_TYPES, HANDOVER_REASON_CODES, WS, type Attachment, type AttachmentKind } from '@omni/shared';
import { DEFAULT_EGRESS_POLICY, egressRequest } from '@omni/server';
import { visibleChannelIds, type AuthUser } from '../auth.ts';
import { HttpError, db, storage } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { ensureConversation } from '../services/conversation-start.ts';
import { handoverRecords } from '../services/handover.ts';
import { getChannel, ingestInbound } from '../services/ingest.ts';
import { sendOtp } from '../services/otp.ts';
import { sendMessage } from '../services/outbound.ts';
import { conversationScope } from '../services/scope.ts';
import { webhookPolicy } from '../services/webhooks.ts';
import { conversationView } from '../views.ts';
import { ambiguousDetails, loadConversation, ownChannel } from './access.ts';
import { BLOCKERS, assess, phoneIn, resolveTarget, type Resolved } from './integration.ts';
import { ApiError, invalid, notFound, offsetOf, pageQuery, paged, route, type Ctx } from './core.ts';
import { Channel, Conversation, Handover, Message, Note, channelOut, conversationsOut, handoverOut, messageOut, noteOut, str, uuid } from './entities.ts';

const NONE = ['00000000-0000-0000-0000-000000000000'];
export { phoneIn };
const externalId = z.string().trim().min(1).max(128).meta({ example: 'MSG-2026-0001' });
export const like = (s: string) => `%${s.replace(/[%_\\]/g, '\\$&')}%`;

const one = async (c: Ctx, id: string) => (await conversationsOut([await loadConversation(c.actor, id)], c.mask))[0];

/** Unduh media dari URL klien lewat Egress Security Layer (anti-SSRF, ukuran & waktu dibatasi). */
export async function fetchMedia(m: { url: string; kind?: AttachmentKind; filename?: string }): Promise<Attachment> {
  let res;
  try {
    res = await egressRequest(m.url, { policy: { ...DEFAULT_EGRESS_POLICY, mode: webhookPolicy().mode, allowPlainHttp: 'private_only', maxResponseBytes: 25 * 1024 * 1024 }, timeoutMs: 20_000 });
  } catch (err) {
    throw invalid(`Media tidak dapat diunduh: ${(err as Error).message}`, 'media.url');
  }
  if (res.status !== 200) throw invalid(`Media tidak dapat diunduh: HTTP ${res.status}`, 'media.url');
  const mime = (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase();
  if (/html|javascript|svg/.test(mime)) throw invalid(`Jenis berkas ${mime} tidak didukung`, 'media.url');
  const kind: AttachmentKind = m.kind ?? (/^(image|video|audio)\//.exec(mime)?.[1] as AttachmentKind | undefined) ?? 'document';
  const name = (m.filename ?? decodeURIComponent(new URL(m.url).pathname.split('/').pop() ?? '')).slice(0, 120) || 'berkas';
  const { key, size } = await storage.put(res.body, { filename: name, mime });
  return { kind, key, mime, name, size };
}
const Media = z.strictObject({ url: z.url().max(2000).meta({ example: 'https://contoh.co.id/katalog.pdf' }), kind: z.enum(['image', 'video', 'audio', 'document']).optional().meta({ example: 'document' }), filename: z.string().max(120).optional().meta({ example: 'katalog.pdf' }) });

// ── Channel ──────────────────────────────────────────────────────────────────
route({
  method: 'GET', path: '/channels', operationId: 'listChannels', tag: 'Channel', scope: 'channels:read', summary: 'Daftar channel', description: 'Semua channel yang dapat diakses pembuat API key, beserta status koneksi dan kemampuannya.',
  query: z.strictObject({ ...pageQuery, type: z.enum(CHANNEL_TYPES).optional().describe('Saring menurut jenis') }), data: Channel, paginated: true,
  handler: async (c) => {
    const ids = await visibleChannelIds(c.actor);
    const where = and(eq(channels.workspaceId, c.ws), inArray(channels.id, ids.length ? ids : NONE), c.query.type ? eq(channels.type, c.query.type) : undefined);
    const [rows, [n]] = await Promise.all([db.select().from(channels).where(where).orderBy(channels.createdAt).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: sql<number>`count(*)::int` }).from(channels).where(where)]);
    return paged(rows.map((r) => channelOut(c.mask(r))), c.query, n!.n);
  },
});
route({ method: 'GET', path: '/channels/:id', operationId: 'getChannel', tag: 'Channel', scope: 'channels:read', summary: 'Detail channel', description: 'Satu channel beserta kemampuannya.', data: Channel, handler: async (c) => channelOut(c.mask(await ownChannel(c.actor, c.params.id!))) });
route({
  method: 'GET', path: '/channels/:id/status', operationId: 'getChannelStatus', tag: 'Channel', scope: 'channels:read', summary: 'Status koneksi channel', description: 'Status ringan untuk pemantauan berkala.',
  data: z.object({ id: uuid(), status: str('connected'), connected: z.boolean().meta({ example: true }), detail: z.string().nullable().meta({ example: null }) }),
  handler: async (c) => { const ch = await ownChannel(c.actor, c.params.id!); return { id: ch.id, status: ch.connStatus, connected: ch.connStatus === 'connected', detail: ch.connDetail }; },
});
route({
  method: 'POST', path: '/channels/custom/:id/inbound', operationId: 'receiveCustomInbound', tag: 'Channel', scope: 'channels:manage', status: 201, idempotent: true, summary: 'Kirim pesan masuk ke Channel Custom',
  description: 'Teruskan pesan pelanggan dari aplikasi Anda ke Channel Custom. Pesan diproses sama seperti channel lain (kontak, percakapan, otomasi, AI). Balasan staf dan AI Anda terima lewat webhook `message.sent`. `external_id` yang sama tidak diproses dua kali.',
  body: z.strictObject({
    external_id: externalId.describe('ID pesan di sistem Anda (unik per channel)'),
    from: z.strictObject({ identifier: z.string().trim().min(1).max(128).meta({ example: 'user-8812' }).describe('ID tetap pelanggan di sistem Anda'), name: z.string().max(80).optional().meta({ example: 'Budi Santoso' }), phone_e164: phoneIn.optional(), email: z.email().optional().meta({ example: 'budi@contoh.co.id' }) }),
    text: z.string().max(4096).optional().meta({ example: 'Halo, apakah kopi arabika 1 kg masih ada?' }), media: Media.optional(), timestamp: z.iso.datetime({ offset: true }).optional().meta({ example: '2026-12-23T10:32:00+07:00' }), reply_to_external_id: externalId.optional(),
  }).refine((b) => b.text?.trim() || b.media, { message: 'Isi text atau media', path: ['text'] }),
  example: { external_id: 'MSG-2026-0001', from: { identifier: 'user-8812', name: 'Budi Santoso', phone_e164: '+6281234567890' }, text: 'Halo, apakah kopi arabika 1 kg masih ada?' },
  data: z.object({ conversation_id: uuid().nullable(), message_id: uuid().nullable(), contact_id: uuid().nullable(), duplicate: z.boolean().meta({ example: false }), accepted: z.boolean().meta({ example: true, description: 'false bila pesan ditolak filter spam/daftar blokir' }) }),
  handler: async (c) => {
    const ch = await ownChannel(c.actor, c.params.id!);
    if (ch.type !== 'custom') throw invalid('Endpoint ini hanya untuk channel berjenis custom');
    if (!ch.active) throw new ApiError(409, 'conflict', 'Channel sedang nonaktif');
    const b = c.body;
    const find = async () => (await db.select({ id: messages.id, conv: messages.conversationId, contact: conversations.contactId }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(and(eq(messages.channelId, ch.id), eq(messages.externalId, b.external_id))))[0];
    const before = await find();
    if (!before) {
      const at = b.timestamp ? Date.parse(b.timestamp) : Date.now();
      await ingestInbound({
        channelId: ch.id, externalId: b.external_id, identifier: b.from.identifier, replyAddress: b.from.identifier, phone: b.from.phone_e164?.slice(1), email: b.from.email?.toLowerCase(), displayName: b.from.name, fromMe: false, text: b.text,
        // Jam sistem luar yang melenceng ke depan tidak boleh mengacaukan urutan percakapan
        timestamp: Math.min(at, Date.now()), ...(b.media ? { attachments: [await fetchMedia(b.media)] } : {}), ...(b.reply_to_external_id ? { quotedExternalId: b.reply_to_external_id } : {}), meta: { via: 'api' },
      });
    }
    const m = before ?? (await find());
    return { conversation_id: m?.conv ?? null, message_id: m?.id ?? null, contact_id: m?.contact ?? null, duplicate: !!before, accepted: !!m };
  },
});

// ── Percakapan ───────────────────────────────────────────────────────────────
route({
  method: 'GET', path: '/conversations', operationId: 'listConversations', tag: 'Percakapan', scope: 'conversations:read', summary: 'Daftar percakapan', description: 'Urut dari aktivitas terbaru. Gunakan `updated_since` untuk sinkron bertahap: hanya percakapan yang punya pesan baru sejak waktu itu.',
  query: z.strictObject({
    ...pageQuery, status: z.enum(['open', 'pending', 'resolved']).optional(), channel_id: z.uuid().optional(), contact_id: z.uuid().optional(), assignee_id: z.union([z.uuid(), z.literal('none')]).optional().describe('ID staf, atau `none` untuk yang belum ditugaskan'), label: z.string().max(40).optional().describe('Nama tag kontak'),
    unread: z.enum(['true', 'false']).optional(), handled_by: z.enum(['ai', 'human', 'none']).optional().describe('Siapa yang sedang menangani'), ai_mode: z.enum(['auto', 'copilot', 'off']).optional(), updated_since: z.iso.datetime({ offset: true }).optional(),
  }), data: Conversation, paginated: true,
  handler: async (c) => {
    c.need('inbox.view');
    const q = c.query;
    const ids = await visibleChannelIds(c.actor);
    if (q.channel_id) await ownChannel(c.actor, q.channel_id);
    const where = and(
      eq(conversations.workspaceId, c.ws), isNull(conversations.deletedAt), eq(conversations.quarantined, false), inArray(conversations.channelId, ids.length ? ids : NONE), await conversationScope(c.actor),
      q.status ? eq(conversations.status, q.status) : undefined, q.channel_id ? eq(conversations.channelId, q.channel_id) : undefined, q.contact_id ? eq(conversations.contactId, q.contact_id) : undefined,
      q.assignee_id === 'none' ? isNull(conversations.assigneeId) : q.assignee_id ? eq(conversations.assigneeId, q.assignee_id) : undefined, q.unread ? (q.unread === 'true' ? gt(conversations.unreadCount, 0) : eq(conversations.unreadCount, 0)) : undefined,
      q.handled_by ? eq(conversations.handledBy, q.handled_by) : undefined, q.ai_mode ? eq(conversations.aiMode, q.ai_mode) : undefined, q.updated_since ? gte(conversations.lastMessageAt, new Date(q.updated_since)) : undefined,
      q.label ? sql`exists (select 1 from ${contactTags} ct join ${tags} tg on tg.id = ct.tag_id where ct.contact_id = ${conversations.contactId} and lower(tg.name) = lower(${q.label}))` : undefined,
    );
    const [rows, [n]] = await Promise.all([db.select().from(conversations).where(where).orderBy(sql`${conversations.lastMessageAt} desc nulls last`, desc(conversations.id)).limit(q.limit).offset(offsetOf(q)), db.select({ n: sql<number>`count(*)::int` }).from(conversations).where(where)]);
    return paged(await conversationsOut(rows, c.mask), q, n!.n);
  },
});
route({ method: 'GET', path: '/conversations/:id', operationId: 'getConversation', tag: 'Percakapan', scope: 'conversations:read', summary: 'Detail percakapan', description: 'Satu percakapan beserta kontak, label, dan penanggung jawabnya.', data: Conversation, handler: (c) => one(c, c.params.id!) });
route({
  method: 'PATCH', path: '/conversations/:id', operationId: 'updateConversation', tag: 'Percakapan', scope: 'conversations:write', summary: 'Ubah percakapan', description: 'Ubah status, prioritas, atau label. `labels` mengganti seluruh label (tag kontak).',
  body: z.strictObject({ status: z.enum(['open', 'pending', 'resolved']).optional(), priority: z.enum(['normal', 'high', 'urgent']).optional(), labels: z.array(z.string().trim().min(1).max(40)).max(20).optional() }).refine((b) => Object.keys(b).length, 'Tidak ada perubahan'),
  example: { status: 'pending', priority: 'high', labels: ['Reseller', 'Butuh faktur'] }, data: Conversation,
  handler: async (c) => {
    c.need('inbox.update');
    const conv = await loadConversation(c.actor, c.params.id!);
    if (c.body.labels) { c.need('contacts.edit'); await setTags(c.ws, conv.contactId, c.body.labels); }
    if (c.body.priority) await db.update(conversations).set({ priority: c.body.priority }).where(eq(conversations.id, conv.id));
    if (c.body.status) await c.internal('PATCH', `/conversations/${conv.id}`, { status: c.body.status });
    else emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, await conversationView(conv.id));
    return one(c, conv.id);
  },
});
export async function setTags(ws: string, contactId: string, names: string[]) {
  const wanted = [...new Map(names.map((n) => [n.toLowerCase(), n])).values()];
  if (wanted.length) await db.insert(tags).values(wanted.map((name) => ({ workspaceId: ws, name }))).onConflictDoNothing();
  const rows = wanted.length ? await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, ws), inArray(tags.name, wanted))) : [];
  await db.transaction(async (tx) => {
    await tx.delete(contactTags).where(eq(contactTags.contactId, contactId));
    if (rows.length) await tx.insert(contactTags).values(rows.map((t) => ({ contactId, tagId: t.id }))).onConflictDoNothing();
  });
}
route({
  method: 'POST', path: '/conversations/:id/assign', operationId: 'assignConversation', tag: 'Percakapan', scope: 'conversations:write', summary: 'Tugaskan percakapan', description: 'Tugaskan ke staf, atau kirim `null` untuk melepas penugasan.',
  body: z.strictObject({ assignee_id: z.uuid().nullable().meta({ example: '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33' }) }), example: { assignee_id: '7f0c2a11-94b3-4b0e-8a55-0d9b6f1e2c33' }, data: Conversation,
  handler: async (c) => { await loadConversation(c.actor, c.params.id!); await c.internal('PATCH', `/conversations/${c.params.id}`, { assigneeId: c.body.assignee_id }); return one(c, c.params.id!); },
});
route({
  method: 'POST', path: '/conversations/:id/handover', operationId: 'handoverConversation', tag: 'Percakapan', scope: 'conversations:write', status: 201, summary: 'Serahkan dari AI ke manusia',
  description: 'AI berhenti membalas, percakapan ditugaskan ke staf atau tim, dan staf menerima kartu ringkasan internal. Ringkasan kebutuhan dan sentimen dilengkapi beberapa detik kemudian; hasil lengkap dikirim lewat webhook `conversation.handover_to_human`.',
  body: z.strictObject({ reason_code: z.enum(HANDOVER_REASON_CODES).default('manual').meta({ example: 'user_requested_human' }), reason_label: z.string().trim().min(3).max(300).optional().meta({ example: 'Pelanggan minta bicara dengan bagian penjualan' }), to_agent_id: z.uuid().optional(), to_team_id: z.uuid().optional(), metadata: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()])).optional().meta({ example: { produk: 'Seragam sekolah' } }) }).refine((b) => !(b.to_agent_id && b.to_team_id), 'Isi salah satu: to_agent_id atau to_team_id'),
  example: { reason_code: 'user_requested_human', reason_label: 'Pelanggan minta bicara dengan bagian penjualan', metadata: { produk: 'Seragam sekolah' } }, data: Handover,
  handler: async (c) => {
    await loadConversation(c.actor, c.params.id!);
    const r = await c.internal<{ id: string }>('POST', `/conversations/${c.params.id}/handover`, { reasonCode: c.body.reason_code, reasonLabel: c.body.reason_label, toUserId: c.body.to_agent_id, toTeamId: c.body.to_team_id, metadata: c.body.metadata });
    const { assignmentLog } = await import('@omni/db');
    return handoverOut((await handoverRecords(and(eq(assignmentLog.id, r.id)), 1))[0]!);
  },
});
route({ method: 'POST', path: '/conversations/:id/resolve', operationId: 'resolveConversation', tag: 'Percakapan', scope: 'conversations:write', summary: 'Selesaikan percakapan', description: 'Menandai percakapan selesai. Pesan pelanggan berikutnya membukanya kembali.', data: Conversation, handler: async (c) => { await loadConversation(c.actor, c.params.id!); await c.internal('PATCH', `/conversations/${c.params.id}`, { status: 'resolved' }); return one(c, c.params.id!); } });
route({
  method: 'POST', path: '/conversations/:id/ai-mode', operationId: 'setConversationAiMode', tag: 'Percakapan', scope: 'conversations:write', summary: 'Ubah mode AI', description: '`auto` = AI membalas sendiri, `copilot` = AI hanya memberi saran, `off` = tanpa AI. Mengaktifkan `auto` mengakhiri serah terima yang sedang berjalan.',
  body: z.strictObject({ ai_mode: z.enum(['auto', 'copilot', 'off']) }), example: { ai_mode: 'auto' }, data: Conversation,
  handler: async (c) => { await loadConversation(c.actor, c.params.id!); await c.internal('PATCH', `/conversations/${c.params.id}`, { aiMode: c.body.ai_mode }); return one(c, c.params.id!); },
});
route({
  method: 'GET', path: '/conversations/:id/notes', operationId: 'listConversationNotes', tag: 'Percakapan', scope: 'conversations:read', summary: 'Daftar catatan internal', description: 'Catatan staf dan sistem. Tidak pernah terlihat oleh pelanggan.', query: z.strictObject(pageQuery), data: Note, paginated: true,
  handler: async (c) => {
    const conv = await loadConversation(c.actor, c.params.id!);
    const where = and(eq(messages.conversationId, conv.id), eq(messages.isPrivateNote, true), isNull(messages.trashedAt));
    const [rows, [n]] = await Promise.all([db.select().from(messages).where(where).orderBy(desc(messages.createdAt)).limit(c.query.limit).offset(offsetOf(c.query)), db.select({ n: sql<number>`count(*)::int` }).from(messages).where(where)]);
    return paged(rows.map(noteOut), c.query, n!.n);
  },
});
route({
  method: 'POST', path: '/conversations/:id/notes', operationId: 'createConversationNote', tag: 'Percakapan', scope: 'conversations:write', status: 201, summary: 'Tulis catatan internal', description: 'Menambah catatan yang hanya dilihat tim. Sebut rekan dengan @nama untuk memberi notifikasi.',
  body: z.strictObject({ text: z.string().trim().min(1).max(4096) }), example: { text: 'Pelanggan minta dihubungi setelah jam 3 sore.' }, data: Note,
  handler: async (c) => {
    await loadConversation(c.actor, c.params.id!);
    const m = await c.internal<{ id: string }>('POST', `/conversations/${c.params.id}/messages`, { body: c.body.text, isPrivateNote: true });
    return noteOut((await db.select().from(messages).where(eq(messages.id, m.id)))[0]!);
  },
});

// ── Pesan ────────────────────────────────────────────────────────────────────
route({
  method: 'GET', path: '/conversations/:id/messages', operationId: 'listMessages', tag: 'Pesan', scope: 'messages:read', summary: 'Riwayat pesan', description: 'Pesan pelanggan dan balasan, dari yang terbaru. Catatan internal tidak ikut (pakai `/notes`).',
  query: z.strictObject({ ...pageQuery, direction: z.enum(['in', 'out']).optional(), since: z.iso.datetime({ offset: true }).optional(), external_message_id: z.string().max(200).optional() }), data: Message, paginated: true,
  handler: async (c) => {
    const conv = await loadConversation(c.actor, c.params.id!);
    const q = c.query;
    const where = and(eq(messages.conversationId, conv.id), eq(messages.isPrivateNote, false), isNull(messages.trashedAt), q.direction ? eq(messages.direction, q.direction) : undefined, q.since ? gte(messages.createdAt, new Date(q.since)) : undefined, q.external_message_id ? eq(messages.externalId, q.external_message_id) : undefined);
    const [rows, [n]] = await Promise.all([db.select().from(messages).where(where).orderBy(desc(messages.createdAt), desc(messages.id)).limit(q.limit).offset(offsetOf(q)), db.select({ n: sql<number>`count(*)::int` }).from(messages).where(where)]);
    return paged(rows.map(messageOut), q, n!.n);
  },
});
route({
  method: 'GET', path: '/messages/:id', operationId: 'getMessage', tag: 'Pesan', scope: 'messages:read', summary: 'Detail & status pesan', description: 'Status kirim terakhir beserta `external_message_id` dari channel.', data: Message,
  handler: async (c) => {
    const [m] = await db.select().from(messages).where(and(eq(messages.id, c.params.id!), eq(messages.workspaceId, c.ws), eq(messages.isPrivateNote, false), isNull(messages.trashedAt)));
    if (!m) throw notFound('Pesan');
    await loadConversation(c.actor, m.conversationId);
    return messageOut(m);
  },
});

const SendBody = z.strictObject({
  conversation_id: z.uuid().optional().describe('Balas di percakapan yang sudah ada'), channel_id: z.uuid().optional().describe('Wajib bila memakai phone_e164, email, atau contact_id'), phone_e164: phoneIn.optional(), email: z.email().optional().describe('Khusus channel email'), contact_id: z.uuid().optional(), contact_name: z.string().trim().max(120).optional().describe('Nama bila kontak baru dibuat'),
  text: z.string().max(4096).optional(), media: Media.optional().describe('Diunduh dari URL publik (maks. 25 MB)'),
  template: z.strictObject({ id: z.uuid().optional(), name: z.string().max(200).optional(), language: z.string().max(20).optional(), params: z.array(z.string().max(1024)).max(20).default([]) }).refine((t) => t.id || t.name, 'Isi template.id atau template.name').optional().describe('Template resmi WhatsApp Cloud API'),
  interactive: z.strictObject({ type: z.enum(['buttons', 'list']).default('buttons'), button_label: z.string().max(20).optional(), options: z.array(z.strictObject({ id: z.string().min(1).max(200), title: z.string().min(1).max(24), description: z.string().max(72).optional() })).min(1).max(10) }).optional().describe('Tombol/daftar pilihan. Channel tanpa tombol menerima daftar bernomor.'),
  location: z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), name: z.string().max(120).optional(), address: z.string().max(200).optional() }).optional(),
  reply_to_message_id: z.uuid().optional(), category: z.enum(['transactional', 'marketing']).default('transactional').describe('`marketing` hanya untuk kontak yang sudah opt-in'),
  allow_during_handover: z.boolean().default(false).describe('Khusus kunci integrasi: tetap kirim walau staf sedang menangani serah terima'),
}).superRefine((b, x) => {
  if (!b.conversation_id && !b.channel_id) x.addIssue({ code: 'custom', path: ['channel_id'], message: 'Isi conversation_id, atau channel_id bersama phone_e164/email/contact_id' });
  if (!b.conversation_id && b.channel_id && !b.phone_e164 && !b.email && !b.contact_id) x.addIssue({ code: 'custom', path: ['phone_e164'], message: 'Isi tujuan: phone_e164, email, atau contact_id' });
  if (!b.text?.trim() && !b.media && !b.template && !b.location) x.addIssue({ code: 'custom', path: ['text'], message: 'Isi salah satu: text, media, template, atau location' });
  if (b.interactive && !b.text?.trim()) x.addIssue({ code: 'custom', path: ['text'], message: 'Pesan interaktif butuh text sebagai isi' });
  if (b.interactive?.type === 'buttons' && b.interactive.options.length > 3) x.addIssue({ code: 'custom', path: ['interactive', 'options'], message: 'Tombol maksimal 3; gunakan type "list" untuk pilihan lebih banyak' });
  if ([b.template, b.interactive, b.location].filter(Boolean).length > 1 || (b.media && (b.template || b.interactive || b.location))) x.addIssue({ code: 'custom', path: [], message: 'Kirim satu jenis isi saja: media, template, interactive, atau location' });
});
/** Deduplikasi permanen: Redis hanya mengingat 24 jam, sedangkan ERP bisa mencoba ulang berhari-hari kemudian. */
async function sentBefore(c: Ctx<any, any, any>, fingerprint = c.idempotency!.fingerprint) {
  const idem = c.idempotency!;
  const [prev] = await db.select().from(messages).where(and(eq(messages.workspaceId, c.ws), eq(messages.apiClientId, c.key.clientId), eq(messages.idempotencyKey, idem.key)));
  if (!prev) return null;
  if ((prev.meta as { apiFingerprint?: string }).apiFingerprint !== fingerprint) throw new ApiError(409, 'idempotency_conflict', 'Idempotency-Key ini sudah dipakai untuk isi permintaan yang berbeda');
  c.replayed();
  return messageOut(prev);
}
async function assertSendable(c: Ctx<any, any, any>, target: Resolved, o: Parameters<typeof assess>[2], duringHandover: boolean) {
  const { blockers } = await assess(c.ws, target, o);
  // Kunci biasa tidak ditahan oleh serah terima (perilaku lama); integrasi harus menyatakannya dengan sadar
  const [stop] = blockers.filter((x) => x !== 'human_handover_active' || (c.acting && !duringHandover));
  if (!stop) return;
  const details = { blockers: blockers.map((code) => ({ code, message: BLOCKERS[code] })), ...(target.match ? ambiguousDetails(target.match) : {}) };
  if (stop === 'contact_ambiguous') throw new ApiError(409, 'contact_ambiguous', BLOCKERS[stop], details);
  if (!c.acting && stop.startsWith('marketing_')) throw invalid(BLOCKERS[stop], 'category');
  throw new ApiError(409, c.acting ? 'send_blocked' : 'conflict', BLOCKERS[stop], details);
}
const apiMeta = (c: Ctx<any, any, any>) => ({ apiKey: c.key.name, apiFingerprint: c.idempotency!.fingerprint, ...(c.acting ? { actingUser: { id: c.actor.id, name: c.actor.name } } : {}) });
route({
  method: 'POST', path: '/messages', operationId: 'sendMessage', tag: 'Pesan', scope: 'messages:send', status: 201, idempotent: true, idempotencyRequired: true, summary: 'Kirim pesan', description: 'Teks, media, template, tombol, atau lokasi. Tujuan: `conversation_id`, atau `channel_id` + `phone_e164`. Pesan masuk antrean nomor pengirim dengan batas kecepatan yang sama seperti pengiriman dari aplikasi; pantau hasilnya lewat `GET /messages/{id}` atau webhook. `Idempotency-Key` wajib: kunci yang sama mengembalikan pesan pertama, juga setelah 24 jam. Pelaku harus berhak membalas di inbox itu.',
  body: SendBody, example: { channel_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', phone_e164: '+6281234567890', text: 'Halo Pak Budi, pesanan ORD-2026-0042 senilai Rp318.000 sudah kami kirim.' }, data: Message,
  // Hak atas inbox diperiksa sebelum hasil idempotensi lama dikembalikan, jadi akses yang dicabut langsung berlaku
  authorize: async (c) => {
    c.need('inbox.reply');
    if (c.body.conversation_id) await loadConversation(c.actor, c.body.conversation_id);
    else await ownChannel(c.actor, c.body.channel_id!);
  },
  handler: async (c) => {
    const b = c.body;
    const idem = c.idempotency!;
    const prev = await sentBefore(c);
    if (prev) return prev;
    const target = await resolveTarget(c.actor, b);
    await assertSendable(c, target, { category: b.category, template: !!b.template }, b.allow_during_handover);
    const conv = target.conv ?? (await loadConversation(c.actor, (await ensureConversation(c.ws, target.channel, { contactId: b.contact_id, phone: b.phone_e164?.slice(1), email: b.email?.toLowerCase(), name: b.contact_name }, { source: 'api' })).conv.id));
    const ch = (await getChannel(conv.channelId))!;
    if (b.reply_to_message_id) {
      const [q] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, b.reply_to_message_id), eq(messages.conversationId, conv.id), eq(messages.isPrivateNote, false)));
      if (!q) throw invalid('Pesan yang dibalas tidak ada di percakapan ini', 'reply_to_message_id');
    }
    let template;
    if (b.template) {
      const [t] = await db.select({ id: messageTemplates.id }).from(messageTemplates).where(and(eq(messageTemplates.channelId, ch.id), b.template.id ? eq(messageTemplates.id, b.template.id) : eq(messageTemplates.name, b.template.name!), b.template.language ? eq(messageTemplates.language, b.template.language) : undefined)).limit(1);
      if (!t) throw notFound('Template');
      template = { id: t.id, params: b.template.params };
    }
    const meta: Record<string, unknown> = { via: 'api', category: b.category, ...apiMeta(c) };
    let text = b.text?.trim() || undefined;
    let wa;
    if (b.location) {
      const loc = { lat: b.location.latitude, lng: b.location.longitude, name: b.location.name, address: b.location.address };
      if (ch.type === 'wa_baileys') wa = { location: loc };
      else { meta.location = loc; text = `${text ? `${text}\n` : ''}📍 ${b.location.name ?? 'Lokasi'}: https://maps.google.com/?q=${loc.lat},${loc.lng}`; }
    }
    const it = b.interactive ? { type: b.interactive.type, body: text!, buttonLabel: b.interactive.button_label, options: b.interactive.options } : undefined;
    const native = !!it && CHANNEL_CAPABILITIES[ch.type].interactiveButtons;
    if (it && !native) text = `${it.body}\n\n${it.options.map((o, i) => `${i + 1}. ${o.title}`).join('\n')}\n\nBalas dengan angka pilihan Anda.`;
    // Pengirim = sistem (bukan staf): kunci mesin tidak mengambil alih penugasan percakapan
    const m = await sendMessage({ type: 'system', user: { id: c.actor.id } as AuthUser }, conv, { ...(template ? { template } : { body: text }), ...(b.media ? { attachments: [await fetchMedia(b.media)] } : {}), ...(native ? { interactive: it } : {}), ...(wa ? { wa } : {}), replyToMessageId: b.reply_to_message_id }, { meta, api: { clientId: c.key.clientId, idempotencyKey: idem.key }, ...(c.acting ? { reviewAs: c.actor } : {}) });
    return messageOut((await db.select().from(messages).where(eq(messages.id, m!.id)))[0]!);
  },
});

/** Sidik jari tersimpan di metadata pesan yang terlihat staf. Kode 4–8 angka mudah ditebak balik dari hash biasa, jadi dikunci rahasia server. */
const otpFingerprint = (c: Ctx<any, any, any>) => createHmac('sha256', Buffer.from(process.env.APP_ENCRYPTION_KEY ?? '', 'base64')).update(`otp-fingerprint:${c.idempotency!.fingerprint}`).digest('hex');
const OtpBody = z.strictObject({
  channel_id: z.uuid().describe('Harus channel WhatsApp Cloud API'), phone_e164: phoneIn.optional(), contact_id: z.uuid().optional().describe('Pakai bila nomornya dimiliki beberapa kontak'),
  code: z.string().regex(/^\d{4,8}$/, 'Kode 4–8 angka').meta({ example: '482915' }).describe('Tidak disimpan di Omni CRM'),
  template: z.strictObject({ id: z.uuid().optional(), name: z.string().max(200).optional(), language: z.string().max(20).optional() }).refine((t) => t.id || t.name, 'Isi template.id atau template.name').describe('Template kategori AUTHENTICATION yang sudah disetujui Meta'),
  allow_during_handover: z.boolean().default(false).describe('Khusus kunci integrasi: tetap kirim walau staf sedang menangani serah terima'),
}).refine((b) => !!b.phone_e164 !== !!b.contact_id, { path: ['phone_e164'], message: 'Isi salah satu: phone_e164 atau contact_id' });
route({
  method: 'POST', path: '/messages/otp', operationId: 'sendOtp', tag: 'Pesan', scope: 'otp:send', status: 201, idempotent: true, idempotencyRequired: true, summary: 'Kirim kode OTP', description: 'Hanya untuk kode verifikasi yang **diminta pelanggan sendiri**. Ini satu-satunya pesan otomatis yang tetap terkirim setelah pelanggan membalas STOP, sehingga syaratnya ketat: WhatsApp Cloud API, template kategori AUTHENTICATION, kode 4–8 angka, dan batas jumlah per nomor per jam. Kalimatnya berasal dari template, bukan dari permintaan. Hak inbox dan `Idempotency-Key` tetap berlaku, dan setiap pemakaian tercatat di log audit.',
  body: OtpBody, example: { channel_id: '0b1f7c52-6d0e-4b7a-9a34-2f1c8e5d7a10', phone_e164: '+6281234567890', code: '482915', template: { name: 'kode_verifikasi', language: 'id' } }, data: Message,
  authorize: async (c) => { c.need('inbox.reply'); await ownChannel(c.actor, c.body.channel_id); },
  handler: async (c) => {
    const b = c.body;
    const prev = await sentBefore(c, otpFingerprint(c));
    if (prev) return prev;
    const target = await resolveTarget(c.actor, b);
    await assertSendable(c, target, { category: 'transactional', template: true, otp: true }, b.allow_during_handover);
    const phone = target.phone ?? (await db.select({ phone: contacts.phone }).from(contacts).where(eq(contacts.id, target.contactId!)))[0]?.phone;
    if (!phone) throw invalid('Kontak ini tidak punya nomor', 'contact_id');
    try {
      const m = await sendOtp({
        channel: target.channel, phone, code: b.code, template: b.template, by: c.actor, key: { id: c.key.id, name: c.key.name }, exempt: true, meta: { ...apiMeta(c), apiFingerprint: otpFingerprint(c) }, api: { clientId: c.key.clientId, idempotencyKey: c.idempotency!.key },
        conversation: async () => target.conv ?? (await loadConversation(c.actor, (await ensureConversation(c.ws, target.channel, { contactId: b.contact_id, phone: b.phone_e164?.slice(1) }, { source: 'api_otp' })).conv.id)),
      });
      return messageOut((await db.select().from(messages).where(eq(messages.id, m.id)))[0]!);
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 429) throw new ApiError(429, 'rate_limited', err.message, undefined, { 'Retry-After': String(3600 - (Math.floor(Date.now() / 1000) % 3600)) });
      throw err;
    }
  },
});
export const search = (q: string, ...cols: Parameters<typeof ilike>[0][]): SQL | undefined => or(...cols.map((x) => ilike(x, like(q))));
