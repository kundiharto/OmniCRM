import { Worker } from 'bullmq';
import { markReplied } from './api-status.ts';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { channels, contactIdentities, contacts, conversations, messages, waLinks, type FirstTouch } from '@omni/db';
import { QUEUES, WS, type ChannelEvent, type DeliveryStatus, type NormalizedInbound } from '@omni/shared';
import { bullConnection, db, io, log, settings } from '../context.ts';
import { emitToChannel, emitToWorkspace, rooms } from '../realtime.ts';
import { conversationView, messageView, previewOf } from '../views.ts';
import { onCustomerMessage, routeConversation } from './orchestration.ts';
import { automationQueue } from './automation.ts';
import { stopSequencesOnReply } from './campaigns.ts';
import { noteInboundForExtraction } from './extraction.ts';
import { triggerCopilot } from './copilot-debounce.ts';
import { groupAction, moderateGroupMessage, takeActionSlot } from './groups.ts';
import { screenInbound } from './profanity.ts';
import { evaluate, gatekeeperOf, priorGroupViolations, recordEvent, type Verdict } from './gatekeeper.ts';
import { emitMessage } from './webhooks-v1.ts';
import { emitWebhook } from './webhooks.ts';
import { onInboundMessage, onNewContactNeedsDecision } from './notification-sources.ts';

type ChannelRow = typeof channels.$inferSelect;

const channelCache = new Map<string, { row: ChannelRow; at: number }>();
export async function getChannel(id: string): Promise<ChannelRow | undefined> {
  const hit = channelCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.row;
  const [row] = await db.select().from(channels).where(eq(channels.id, id)).limit(1);
  if (row) channelCache.set(id, { row, at: Date.now() });
  return row;
}
export function invalidateChannel(id: string) {
  channelCache.delete(id);
}

/** Cari/buat identitas + kontak. Kontak diunifikasi otomatis bila nomor telepon sama di workspace. */
export async function resolveIdentity(channel: ChannelRow, msg: NormalizedInbound) {
  const [existing] = await db
    .select()
    .from(contactIdentities)
    .where(and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.identifier, msg.identifier)))
    .limit(1);
  if (existing) {
    if (existing.replyAddress !== msg.replyAddress) {
      await db
        .update(contactIdentities)
        .set({ replyAddress: msg.replyAddress })
        .where(eq(contactIdentities.id, existing.id));
    }
    if (msg.group) {
      await db.update(contacts).set({ name: msg.group.subject }).where(and(eq(contacts.id, existing.contactId), sql`${contacts.name} IS DISTINCT FROM ${msg.group.subject}`));
    } else if (msg.displayName && !msg.fromMe) {
      // Nama profil channel disimpan TERPISAH dari nama resmi (ADR-0040): tidak pernah menimpa `name`
      await db
        .update(contacts)
        .set({ channelDisplayName: msg.displayName.slice(0, 200) })
        .where(and(eq(contacts.id, existing.contactId), sql`${contacts.channelDisplayName} IS DISTINCT FROM ${msg.displayName.slice(0, 200)}`));
      // Perilaku lama (mode "otomatis"): kontak yang masih tanpa nama diisi dari profil
      if ((await settings.get<string>(channel.workspaceId, 'contacts.newFromChat')) !== 'ask') {
        await db
          .update(contacts)
          .set({ name: msg.displayName })
          .where(and(eq(contacts.id, existing.contactId), sql`${contacts.name} IS NULL`, sql`${contacts.verificationStatus} in ('verified','needs_review')`));
      }
    }
    return existing;
  }

  let contactId: string | undefined;
  if (msg.email) {
    const [match] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, channel.workspaceId), isNull(contacts.mergedIntoId), sql`lower(${contacts.email}) = lower(${msg.email})`))
      .limit(1);
    contactId = match?.id;
  }
  if (!contactId && msg.phone) {
    const [match] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.workspaceId, channel.workspaceId), isNull(contacts.mergedIntoId), eq(contacts.phone, msg.phone)))
      .limit(1);
    contactId = match?.id;
  }
  let createdPending = false;
  if (!contactId) {
    // Kontak baru dari chat masuk (ADR-0040). Grup & chat yang dimulai staf dari ponselnya selalu terverifikasi;
    // pengirim asing mengikuti mode workspace: ask (calon kontak) | auto_review (tandai ditinjau) | auto (perilaku lama).
    const stranger = !msg.group && !msg.fromMe;
    const mode = stranger ? await settings.get<string>(channel.workspaceId, 'contacts.newFromChat') : 'auto';
    const verificationStatus = mode === 'ask' ? 'pending' : mode === 'auto_review' ? 'needs_review' : 'verified';
    const [created] = await db
      .insert(contacts)
      .values({
        workspaceId: channel.workspaceId,
        name: msg.group ? msg.group.subject : msg.fromMe || mode === 'ask' ? null : (msg.displayName ?? null),
        channelDisplayName: msg.group || msg.fromMe ? null : (msg.displayName?.slice(0, 200) ?? null),
        verificationStatus,
        phone: msg.phone ?? null,
        email: msg.email ?? null,
        isGroup: !!msg.group,
        source: msg.group ? 'wa_group' : null,
      })
      .returning({ id: contacts.id });
    contactId = created!.id;
    createdPending = verificationStatus !== 'verified';
  }

  const [identity] = await db
    .insert(contactIdentities)
    .values({
      workspaceId: channel.workspaceId,
      contactId,
      channelId: channel.id,
      identifier: msg.identifier,
      replyAddress: msg.replyAddress,
      meta: msg.meta ?? {},
    })
    .onConflictDoNothing()
    .returning();
  if (identity && createdPending) void onNewContactNeedsDecision(contactId, identity.id).catch((err) => log.error({ err }, 'notifikasi kontak baru gagal'));
  if (identity) return identity;
  // Kalah balapan dengan job lain: ambil yang sudah ada.
  const [again] = await db
    .select()
    .from(contactIdentities)
    .where(and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.identifier, msg.identifier)));
  return again!;
}

/** Calon kontak tidak dilayani AI bila workspace menonaktifkannya (contacts.pendingAllowAi); percakapan tetap tercatat. */
async function pendingAiOff(workspaceId: string, contactId: string) {
  const [c] = await db.select({ v: contacts.verificationStatus }).from(contacts).where(eq(contacts.id, contactId));
  if (!c || c.v === 'verified') return false;
  return !(await settings.get<boolean>(workspaceId, 'contacts.pendingAllowAi'));
}

/** Mode AI awal percakapan pribadi baru. */
export const startingAiMode = async (channel: ChannelRow, contactId: string) => ((await pendingAiOff(channel.workspaceId, contactId)) ? 'off' as const : channel.aiDefaultMode);

export async function ingestInbound(msg: NormalizedInbound) {
  const channel = await getChannel(msg.channelId);
  if (!channel) return log.warn({ channelId: msg.channelId }, 'pesan untuk channel tak dikenal');

  // Anti-Spam Gatekeeper (ADR-0019): deterministik, sebelum kontak/percakapan/otomasi/AI
  const gk = gatekeeperOf(channel);
  let verdict: Verdict | null = null;
  if (gk.enabled && !msg.fromMe && (!msg.group || gk.groupProtection)) {
    verdict = await evaluate(channel, msg).catch((err) => (log.error({ err }, 'gatekeeper gagal — pesan diteruskan'), null));
  }

  // Grup WhatsApp (ADR-0018): anti-spam dulu; tampil di Inbox hanya bila diaktifkan di channel
  if (msg.group) {
    if (verdict?.spam) return enforceGroupSpam(channel, msg, verdict); // ditangani Gatekeeper, pesan tidak disimpan
    await moderateGroupMessage(channel, msg).catch((err) => log.error({ err, group: msg.group?.jid }, 'moderasi grup gagal'));
    if (!msg.group.inbox) return;
  }
  const isGroup = !!msg.group;
  let quarantine = !!verdict?.spam;

  const identity = await resolveIdentity(channel, msg);
  if (!isGroup && !msg.fromMe) {
    if (msg.text) await applyRefSource(channel.workspaceId, identity.contactId, msg.text);
    await applyFirstTouch(channel.workspaceId, identity.contactId, msg.meta?.referral as CtwaReferral | undefined);
  }

  await db
    .insert(conversations)
    .values({
      workspaceId: channel.workspaceId,
      channelId: channel.id,
      contactId: identity.contactId,
      identityId: identity.id,
      // Grup tidak pernah dibalas AI/otomasi
      aiMode: isGroup ? 'off' : await startingAiMode(channel, identity.contactId),
      meta: isGroup ? { isGroup: true } : {},
      quarantined: quarantine,
      ...(quarantine ? { status: 'resolved' as const } : {}),
    })
    .onConflictDoNothing();
  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.channelId, channel.id), eq(conversations.identityId, identity.id)));
  if (!conv) throw new Error('Percakapan gagal dibuat');
  // Pengirim yang sudah dikarantina tetap di karantina sampai dipulihkan staf
  if (!msg.fromMe && conv.quarantined) quarantine = true;

  const createdAt = new Date(msg.timestamp);
  const [inserted] = await db
    .insert(messages)
    .values({
      workspaceId: channel.workspaceId,
      conversationId: conv.id,
      channelId: channel.id,
      direction: msg.fromMe ? 'out' : 'in',
      senderType: msg.fromMe ? 'external' : 'contact',
      kind: msg.attachments?.length ? 'media' : 'text',
      body: msg.text ?? null,
      attachments: msg.attachments ?? [],
      externalId: msg.externalId,
      deliveryStatus: msg.fromMe ? 'sent' : 'delivered',
      replyToMessageId: msg.quotedExternalId
        ? ((await db.select({ id: messages.id }).from(messages).where(and(eq(messages.channelId, channel.id), eq(messages.externalId, msg.quotedExternalId))).limit(1))[0]?.id ?? null)
        : null,
      meta: {
        ...(msg.meta?.subject ? { subject: msg.meta.subject } : {}),
        ...(msg.meta?.waOrder ? { waOrder: msg.meta.waOrder } : {}),
        ...(msg.meta?.waProduct ? { waProduct: msg.meta.waProduct } : {}),
        ...(msg.interactiveReplyId ? { interactiveReplyId: msg.interactiveReplyId } : {}),
        ...(msg.group ? { sender: { jid: msg.group.participant, phone: msg.group.participantPhone ?? null, name: msg.group.participantName ?? null } } : {}),
      },
      createdAt,
    })
    .onConflictDoNothing()
    .returning({ id: messages.id, quotedId: messages.replyToMessageId });
  if (!inserted) return; // duplikat (webhook/event terkirim ulang)

  const preview = (msg.group ? `${msg.group.participantName ?? msg.group.participantPhone ?? 'Anggota'}: ` : '') + previewOf(msg.text, msg.attachments);
  if (msg.conversationMeta) {
    await db
      .update(conversations)
      .set({ meta: sql`${conversations.meta} || ${JSON.stringify(msg.conversationMeta)}::jsonb` })
      .where(eq(conversations.id, conv.id));
  }
  if (msg.fromMe) {
    await db
      .update(conversations)
      .set({ lastMessageAt: createdAt, lastMessagePreview: preview })
      .where(eq(conversations.id, conv.id));
  } else if (quarantine) {
    // Karantina: tidak masuk antrean staf, tidak dihitung SLA (ADR-0019 §5)
    await db
      .update(conversations)
      .set({ lastMessageAt: createdAt, lastMessagePreview: preview, quarantined: true, status: 'resolved' })
      .where(eq(conversations.id, conv.id));
  } else {
    if (!isGroup) await markReplied(conv.id, { id: inserted.id, at: createdAt, quotedId: inserted.quotedId }).catch((err) => log.error({ err }, 'penanda balasan pesan API gagal'));
    await db
      .update(conversations)
      .set({
        lastMessageAt: createdAt,
        lastMessagePreview: preview,
        lastCustomerMessageAt: createdAt,
        unreadCount: sql`${conversations.unreadCount} + 1`,
        status: 'open', // pesan baru membuka kembali percakapan yang sudah resolved
      })
      .where(eq(conversations.id, conv.id));

    if (!isGroup) {
      // SLA & prioritas (ADR-0024 §6): giliran pelanggan dimulai bila pesan sebelumnya bukan dari pelanggan
      const [prev] = await db.select({ d: messages.direction }).from(messages).where(and(eq(messages.conversationId, conv.id), sql`${messages.id} <> ${inserted.id}`, eq(messages.isPrivateNote, false))).orderBy(desc(messages.createdAt)).limit(1);
      await onCustomerMessage({ id: conv.id, workspaceId: conv.workspaceId, contactId: conv.contactId, sentiment: conv.sentiment }, prev?.d ?? null);
    }
    // Filter kata kasar (ADR-0042): hanya menandai/memberi tahu; tidak menahan pesan, tanpa AI
    if (!isGroup) void screenInbound({ workspaceId: channel.workspaceId, channelId: channel.id, conversationId: conv.id, messageId: inserted.id, contactId: conv.contactId }, msg.text).catch((err) => log.error({ err }, 'filter kata kasar gagal'));
    const alertStaff = () => void onInboundMessage(conv.id, preview).catch((err) => log.error({ err }, 'notifikasi pesan masuk gagal'));
    if (!isGroup && !conv.assigneeId && channel.settings.autoAssign !== false) {
      // Sticky → niat/keahlian → round-robin; klasifikasi AI tidak menahan antrean ingest
      void routeConversation({ id: conv.id, workspaceId: conv.workspaceId, channelId: channel.id, contactId: conv.contactId, intent: conv.intent }, msg.text ?? null)
        .then(async (r) => {
          // Berhasil dirutekan → penerima diberi tahu lewat peristiwa penugasan (ADR-0030)
          if (r) emitToChannel(channel.workspaceId, channel.id, WS.conversationUpsert, await conversationView(conv.id));
          else alertStaff();
        })
        .catch((err) => (log.error({ err }, 'routing percakapan gagal'), alertStaff()));
    } else alertStaff();
  }

  const [convView, msgView] = await Promise.all([conversationView(conv.id), messageView(inserted.id)]);
  emitToChannel(channel.workspaceId, channel.id, WS.messageNew, msgView);
  emitToChannel(channel.workspaceId, channel.id, WS.conversationUpsert, convView);

  if (quarantine) {
    const actions: { action: string; status: string; error?: string }[] = [{ action: 'quarantine', status: 'done' }];
    if (verdict?.spam && gk.dmAction === 'quarantine_block' && channel.type === 'wa_baileys') {
      try {
        const { waOp } = await import('../routes/whatsapp.ts');
        await waOp(channel.id, 'blockStatus', { jid: msg.replyAddress, block: true });
        actions.push({ action: 'block', status: 'done' });
      } catch (err) {
        actions.push({ action: 'block', status: 'failed', error: (err as Error).message });
      }
    }
    if (verdict?.spam) await recordEvent(channel, msg, verdict, { conversationId: conv.id, messageId: inserted.id, actions });
    return; // tanpa webhook/otomasi/AI/sequence
  }

  await emitWebhook(channel.workspaceId, 'message.received', {
    messageId: inserted.id,
    conversationId: conv.id,
    contactId: identity.contactId,
    channelId: channel.id,
    channelType: channel.type,
    direction: msg.fromMe ? 'out' : 'in',
    text: msg.text ?? null,
    attachments: (msg.attachments ?? []).map((a) => ({ kind: a.kind, mime: a.mime, name: a.name ?? null })),
    from: msg.group ? { group: msg.group.jid, participant: msg.group.participantPhone ?? msg.group.participant, name: msg.group.participantName ?? null } : { identifier: msg.identifier, name: msg.displayName ?? null },
    timestamp: createdAt.toISOString(),
  });
  void emitMessage(channel.workspaceId, msg.fromMe ? 'message.sent' : 'message.received', inserted.id);
  if (isGroup) return; // tanpa sequence/otomasi/Co-Pilot otomatis di grup

  // Pelanggan membalas → follow-up sequence berhenti (ADR-0015 §3)
  if (!msg.fromMe) await stopSequencesOnReply(identity.contactId);
  // Ekstraksi fakta & janji follow-up — batch (resolved / kelipatan N pesan), bukan tiap pesan (ADR-0021, ADR-0035)
  if (!msg.fromMe) await noteInboundForExtraction(conv.id, channel.workspaceId);
  // Otomasi (STOP, alur, auto-reply, Auto-Pilot) — berurutan per percakapan (Fase 6)
  if (!msg.fromMe) await automationQueue.add('inbound', { conversationId: conv.id, messageId: inserted.id }, { jobId: inserted.id });

  // Co-Pilot otomatis: saran untuk assignee saat pelanggan mengirim pesan (phase-5-ai.md §9);
  // pesan beruntun digabung oleh Message Debouncer sebelum AI dipicu (ADR-0035)
  if (!msg.fromMe && convView?.aiMode === 'copilot' && convView.assignee) {
    await triggerCopilot(conv.id, channel.workspaceId).catch((err) => log.info({ err: (err as Error).message, conv: conv.id }, 'pemicu Co-Pilot gagal'));
  }
}

/** Gatekeeper di grup: hapus / peringatan (terhapus sendiri) / keluarkan — hanya bila nomor kita admin. */
async function enforceGroupSpam(channel: ChannelRow, msg: NormalizedInbound, v: Verdict) {
  const g = msg.group!;
  const gk = gatekeeperOf(channel);
  const actions: { action: string; status: string; error?: string }[] = [];
  if (!g.botIsAdmin) {
    actions.push({ action: 'logged', status: 'skipped', error: 'Nomor ini bukan admin grup' });
  } else {
    const sender = g.participantPhone ?? g.participant;
    const prior = await priorGroupViolations(channel, g.jid, sender);
    const plan: ('delete' | 'warn' | 'remove')[] = [];
    if (gk.groupActions.includes('delete')) plan.push('delete');
    if (gk.groupActions.includes('warn')) plan.push('warn');
    if (gk.groupActions.includes('kick') && (v.hard || prior >= 1)) plan.push('remove');
    for (const a of plan) {
      if (!(await takeActionSlot(channel.id, channel.workspaceId))) {
        actions.push({ action: a, status: 'skipped', error: 'Batas tindakan per menit' });
        continue;
      }
      try {
        await groupAction(channel.id, { jid: g.jid, action: a, participant: g.participant, externalId: msg.externalId, text: gk.warnText, ...(a === 'warn' ? { deleteAfterSec: gk.warnDeleteAfterSec } : {}) });
        actions.push({ action: a === 'remove' ? 'kick' : a, status: 'done' });
      } catch (err) {
        actions.push({ action: a === 'remove' ? 'kick' : a, status: 'failed', error: (err as Error).message });
      }
    }
  }
  await recordEvent(channel, msg, v, { actions });
}

/** Kode sumber dari link/widget WhatsApp, mis. "#ref:promo-desember" (ADR-0017). */
interface CtwaReferral { sourceType?: string; sourceId?: string; sourceUrl?: string; headline?: string; ctwaClid?: string }

/** Sentuhan pertama (Fase 29): iklan CTWA > tautan bersumber (sudah diisi applyRefSource) > organik. Hanya mengisi bila kosong. */
async function applyFirstTouch(workspaceId: string, contactId: string, ref?: CtwaReferral) {
  if (ref && (ref.sourceId || ref.sourceUrl)) {
    const ft: FirstTouch = { type: 'ctwa', sourceId: ref.sourceId, headline: ref.headline?.slice(0, 200), url: ref.sourceUrl, ctwaClid: ref.ctwaClid, at: new Date().toISOString() };
    const set = await db
      .update(contacts)
      .set({ firstTouch: ft, source: sql`coalesce(${contacts.source}, 'ctwa')` })
      .where(and(eq(contacts.id, contactId), sql`(${contacts.firstTouch} is null or ${contacts.firstTouch}->>'type' = 'organic')`))
      .returning({ id: contacts.id });
    // Lead dari iklan → platform iklan (opt-in; tidak pernah menggagalkan ingest)
    if (set.length) void import('./ad-conversions.ts').then((m) => m.sendConversion(workspaceId, 'lead', { contactId })).catch(() => undefined);
    return;
  }
  await db
    .update(contacts)
    .set({ firstTouch: { type: 'organic', at: new Date().toISOString() } satisfies FirstTouch })
    .where(and(eq(contacts.id, contactId), sql`${contacts.firstTouch} is null`));
}

const REF_RE = /#ref[:=]([a-z0-9][a-z0-9_-]{1,39})/i;
async function applyRefSource(workspaceId: string, contactId: string, text: string) {
  const code = REF_RE.exec(text)?.[1]?.toLowerCase();
  if (!code) return;
  const [link] = await db.select({ utm: waLinks.utm }).from(waLinks).where(and(eq(waLinks.workspaceId, workspaceId), eq(waLinks.code, code)));
  const [c] = await db
    .update(contacts)
    .set({ source: `ref:${code}`, firstTouch: { type: 'link', sourceId: code, utm: link?.utm ?? {}, at: new Date().toISOString() } satisfies FirstTouch })
    .where(and(eq(contacts.id, contactId), sql`(${contacts.source} is null or ${contacts.source} in ('outbound'))`))
    .returning({ id: contacts.id });
  if (c) await db.update(waLinks).set({ leads: sql`${waLinks.leads} + 1` }).where(and(eq(waLinks.workspaceId, workspaceId), eq(waLinks.code, code)));
}

const STATUS_RANK: Record<DeliveryStatus, number> = { pending: 0, failed: 0, sent: 1, delivered: 2, read: 3 };

export async function applyMessageStatus(p: Extract<ChannelEvent, { type: 'message.status' }>['payload']) {
  if (p.messageId && !/^[0-9a-f-]{36}$/i.test(p.messageId)) {
    const { applySpecialStatus } = await import('./campaigns.ts');
    await applySpecialStatus(p.messageId, p.status, p.error);
    return;
  }
  const where = p.messageId
    ? eq(messages.id, p.messageId)
    : and(eq(messages.channelId, p.channelId), eq(messages.externalId, p.externalId));
  const [current] = await db
    .select({ id: messages.id, status: messages.deliveryStatus, conversationId: messages.conversationId, workspaceId: messages.workspaceId })
    .from(messages)
    .where(where)
    .limit(1);
  if (!current) return;
  // Jangan turunkan status (mis. "read" lalu datang ack "delivered" yang telat)
  if (p.status !== 'failed' && STATUS_RANK[p.status] < STATUS_RANK[current.status]) return;

  await db
    .update(messages)
    .set({
      deliveryStatus: p.status,
      error: p.error ?? null,
      ...(p.externalId ? { externalId: p.externalId } : {}),
    })
    .where(eq(messages.id, current.id));
  emitToChannel(current.workspaceId, p.channelId, WS.messageUpdate, {
    id: current.id,
    conversationId: current.conversationId,
    deliveryStatus: p.status,
    error: p.error ?? null,
  });
  await emitWebhook(current.workspaceId, 'message.status', { messageId: current.id, conversationId: current.conversationId, status: p.status, error: p.error ?? null });
  // Laporan status yang sama bisa datang berulang; webhook hanya dikirim saat benar-benar berubah
  if (p.status !== current.status && p.status !== 'pending') void emitMessage(current.workspaceId, p.status === 'sent' ? 'message.sent' : p.status === 'failed' ? 'message.failed' : 'message.status_updated', current.id);
}

/** Reaksi / edit / hapus dari sisi pelanggan (atau dari HP pemilik nomor). */
async function applyMessageChange(ev: Extract<ChannelEvent, { type: 'message.reaction' | 'message.edit' | 'message.delete' | 'message.poll' }>) {
  const [target] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.channelId, ev.payload.channelId), eq(messages.externalId, ev.payload.targetExternalId)))
    .limit(1);
  if (!target) return;
  if (ev.type === 'message.reaction') {
    const by = ev.payload.fromMe ? 'me' : 'contact';
    const rest = target.reactions.filter((r) => r.by !== by);
    const reactions = ev.payload.emoji ? [...rest, { by, emoji: ev.payload.emoji, name: by === 'contact' ? 'Pelanggan' : 'HP' }] : rest;
    await db.update(messages).set({ reactions }).where(eq(messages.id, target.id));
  } else if (ev.type === 'message.poll') {
    await db.update(messages).set({ meta: { ...target.meta, pollResults: ev.payload.results } }).where(eq(messages.id, target.id));
  } else if (ev.type === 'message.edit') {
    if (ev.payload.text === target.body) return;
    await db
      .update(messages)
      .set({ body: ev.payload.text, editedAt: new Date(), meta: { ...target.meta, originalBody: (target.meta as { originalBody?: string }).originalBody ?? target.body } })
      .where(eq(messages.id, target.id));
  } else {
    // Isi asli tetap disimpan untuk audit tim; UI menandainya "dihapus"
    await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, target.id));
  }
  const view = await messageView(target.id);
  emitToChannel(target.workspaceId, target.channelId, WS.messageChanged, view);
}

async function applyChannelStatus(p: Extract<ChannelEvent, { type: 'channel.status' }>['payload']) {
  const [row] = await db
    .update(channels)
    .set({
      connStatus: p.status,
      connDetail: p.detail ?? null,
      ...(p.identity ? { displayIdentifier: p.identity } : {}),
    })
    .where(eq(channels.id, p.channelId))
    .returning();
  if (!row) return;
  invalidateChannel(row.id);
  emitToWorkspace(row.workspaceId, WS.channelLive, {
    channelId: row.id,
    status: row.connStatus,
    detail: row.connDetail,
    displayIdentifier: row.displayIdentifier,
  });
}

export function startIngestWorker() {
  const worker = new Worker<ChannelEvent>(
    QUEUES.channelEvents,
    async (job) => {
      const ev = job.data;
      if (ev.type === 'message.inbound') await ingestInbound(ev.payload);
      else if (ev.type === 'message.reaction' || ev.type === 'message.edit' || ev.type === 'message.delete' || ev.type === 'message.poll') await applyMessageChange(ev);
      else if (ev.type === 'message.status') await applyMessageStatus(ev.payload);
      else if (ev.type === 'channel.status') await applyChannelStatus(ev.payload);
      else if (ev.type === 'channel.limits') await (await import('./wa-business.ts')).applyLimits(ev.payload);
      else if (ev.type === 'label.edit') await (await import('./wa-business.ts')).applyLabelEdit(ev.payload);
      else if (ev.type === 'label.chat') await (await import('./wa-business.ts')).applyLabelChat(ev.payload);
      else if (ev.type === 'call.event') await (await import('./calls.ts')).handleCallEvent(ev.payload);
    },
    { connection: bullConnection, concurrency: 8 },
  );
  worker.on('failed', (job, err) => log.error({ err, jobId: job?.id }, 'ingest gagal'));
  return worker;
}
