import { and, eq, sql } from 'drizzle-orm';
import { assignmentLog, contactIdentities, conversations, governanceSettings, messageTemplates, messages } from '@omni/db';
import {
  CHANNEL_CAPABILITIES,
  WS,
  type Attachment,
  type ChannelType,
  type InteractivePayload,
  type OutboundJob,
  type TemplatePayload,
  type WaSendExtras,
} from '@omni/shared';
import { can, type AuthUser } from '../auth.ts';
import { audit } from './audit.ts';
import { approvalReason } from './approval.ts';
import { onAgentReply } from './orchestration.ts';
import { HttpError, channelOutQueue, db, io, waOutboundQueue, hintError } from '../context.ts';
import { emitToChannel, rooms } from '../realtime.ts';
import { conversationView, messageView, previewOf } from '../views.ts';
import { applyMessageStatus, getChannel } from './ingest.ts';
import { markActor, notifyLater, resolveGroup } from './notifications.ts';
import { usersWithPerm } from './notification-sources.ts';
import { optOutState } from './opt-out.ts';
import { noteStaffMessageSent } from './style.ts';
import { screenOutbound, type OutboundScreen } from './profanity.ts';

type ConversationRow = typeof conversations.$inferSelect;

export interface SendInput {
  body?: string;
  attachments?: Attachment[];
  isPrivateNote?: boolean;
  /** Template WhatsApp Cloud API: id baris message_templates + parameter body {{1}}, {{2}}, … */
  template?: { id: string; params?: string[]; /** Parameter tombol URL/salin kode (template autentikasi) */ buttonParams?: string[] };
  /** Teks yang disimpan di CRM menggantikan isi asli (mis. OTP tidak disimpan) */
  storedBody?: string;
  interactive?: InteractivePayload;
  /** Pesan khusus WhatsApp Baileys: lokasi, kontak, polling, mention, sekali lihat, terusan, voice note */
  wa?: WaSendExtras;
  /** Balas/kutip pesan tertentu di percakapan ini */
  replyToMessageId?: string;
  /** Agen menegaskan tetap kirim walau terdeteksi kata kasar (filter kata kasar mode blokir, ADR-0042) */
  confirmProfanity?: boolean;
}

export interface SendActor {
  type: 'user' | 'ai' | 'system';
  user?: AuthUser;
}

export const HARD_DNC_MESSAGE = 'Kontak meminta berhenti dari semua pesan otomatis (STOP). Hanya staf yang boleh membalasnya dari Inbox.';

/** Status jendela balasan (24 jam untuk Cloud API / Meta). */
export function replyWindow(conv: Pick<ConversationRow, 'lastCustomerMessageAt'>, type: ChannelType) {
  const hours = CHANNEL_CAPABILITIES[type]?.replyWindowHours;
  if (!hours) return { open: true, closesAt: null as Date | null };
  const last = conv.lastCustomerMessageAt;
  const closesAt = last ? new Date(last.getTime() + hours * 3600_000) : null;
  return { open: !!closesAt && closesAt.getTime() > Date.now(), closesAt };
}

function renderTemplateText(components: unknown[], params: string[]) {
  const body = (components as { type?: string; text?: string }[]).find((c) => c.type === 'BODY')?.text ?? '';
  return body.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] ?? `{{${n}}}`);
}

export async function sendFromAgent(user: AuthUser, conv: ConversationRow, input: SendInput) {
  return sendMessage({ type: 'user', user }, conv, input);
}

/** Satu jalur kirim untuk staf, AI, dan otomasi. */
export async function sendMessage(actor: SendActor, conv: ConversationRow, input: SendInput, opts: {
  priority?: number;
  meta?: Record<string, unknown>;
  skipApproval?: boolean;
  /** Jawaban langsung atas pesan pelanggan: boleh walau pelanggan berhenti dari pesan otomatis (ADR-0050) */
  reply?: boolean;
  /** Kode verifikasi yang diminta pelanggan: boleh walau STOP, hanya bila isinya benar-benar template AUTHENTICATION berisi satu kode angka (ADR-0050) */
  otp?: boolean;
  /** Kunci integrasi mengirim atas nama staf ini: gerbang persetujuan & filter kata kasarnya ikut berlaku */
  reviewAs?: AuthUser;
  /** Asal /api/v1, untuk deduplikasi permanen & rekonsiliasi status */
  api?: { clientId: string; idempotencyKey: string | null };
} = {}) {
  let body = input.body?.trim() || null;
  const attachments = input.attachments ?? [];
  const channel = await getChannel(conv.channelId);
  if (!channel) throw new HttpError(404, 'Channel tidak ditemukan');
  const isNote = !!input.isPrivateNote;
  const caps = CHANNEL_CAPABILITIES[channel.type];
  let template: TemplatePayload | undefined;
  let otp = false;
  const meta: Record<string, unknown> = {};
  if (input.template && !isNote) {
    if (!caps.templates) throw new HttpError(400, 'Channel ini tidak mendukung template');
    const [tpl] = await db
      .select()
      .from(messageTemplates)
      .where(and(eq(messageTemplates.id, input.template.id), eq(messageTemplates.channelId, channel.id)));
    if (!tpl) throw new HttpError(404, 'Template tidak ditemukan');
    if (tpl.status !== 'APPROVED') throw hintError(400, 'channel.no_templates', { id: channel.id }, 'Template belum disetujui Meta');
    const params = input.template.params ?? [];
    otp = !!opts.otp && tpl.category === 'AUTHENTICATION' && params.length === 1 && /^\d{4,8}$/.test(params[0]!) && !attachments.length && !input.interactive && !input.wa;
    template = {
      name: tpl.name,
      language: tpl.language,
      components: [
        ...(params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : []),
        ...(input.template.buttonParams ?? []).map((text, i) => ({ type: 'button', sub_type: 'url', index: String(i), parameters: [{ type: 'text', text }] })),
      ],
    };
    body = renderTemplateText(tpl.components, params);
    // Isi yang sengaja tidak disimpan (OTP) juga tidak boleh tersisa di metadata
    meta.template = { name: tpl.name, language: tpl.language, params: input.storedBody ? [] : params };
  }
  // Satu gerbang untuk semua jalur otomatis (kampanye, aturan, booking, API): pelanggan yang berhenti total tidak dikirimi
  if (!isNote && actor.type === 'system' && !opts.reply && !otp && (await optOutState(conv.workspaceId, { contactId: conv.contactId, identityId: conv.identityId })).transactional) {
    throw new HttpError(409, HARD_DNC_MESSAGE);
  }
  if (input.interactive) meta.interactive = input.interactive;
  if (input.wa && !isNote) {
    if (channel.type !== 'wa_baileys') throw new HttpError(400, 'Fitur ini hanya untuk WhatsApp (scan QR)');
    meta.wa = input.wa;
    if (input.wa.location) body = body ?? `📍 ${input.wa.location.name ?? 'Lokasi'} (${input.wa.location.lat}, ${input.wa.location.lng})`;
    if (input.wa.contacts) body = body ?? `👤 Kontak: ${input.wa.contacts.displayName}`;
    if (input.wa.poll) body = `📊 ${input.wa.poll.name}\n${input.wa.poll.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`;
  }
  Object.assign(meta, opts.meta ?? {});
  if (!body && !attachments.length && !template) throw new HttpError(400, 'Pesan kosong');

  if (!isNote && !template) {
    const win = replyWindow(conv, channel.type);
    if (!win.open) {
      throw new HttpError(
        409,
        caps.templates
          ? 'Di luar jendela 24 jam WhatsApp: gunakan template pesan resmi.'
          : 'Di luar jendela 24 jam: channel ini tidak mengizinkan pesan bebas sampai pelanggan membalas.',
      );
    }
  }

  // Gerbang persetujuan (ADR-0024 §9): balasan agent junior / berisi penawaran sensitif ditahan dulu
  const reviewer = actor.type === 'user' ? actor.user : opts.reviewAs;
  let hold = !isNote && reviewer && !opts.skipApproval ? await approvalReason(reviewer, body ?? '') : null;
  // Filter kata kasar (ADR-0042): hanya teks bebas dari agen/AI; template/kampanye/sistem tidak diperiksa di sini
  let profanity: OutboundScreen = {};
  if (!isNote && !template && body && (reviewer || actor.type === 'user' || actor.type === 'ai')) {
    profanity = await screenOutbound({ type: actor.type === 'ai' ? 'ai' : 'user', user: reviewer }, { workspaceId: conv.workspaceId, channelId: conv.channelId, conversationId: conv.id, contactId: conv.contactId }, body, input.confirmProfanity);
    if (profanity.hold && !hold) hold = profanity.hold;
  }
  if (hold) meta.approval = { reason: hold, requestedBy: actor.user?.id ?? null };

  const [msg] = await db
    .insert(messages)
    .values({
      approvalStatus: hold ? 'pending' : null,
      workspaceId: conv.workspaceId,
      conversationId: conv.id,
      channelId: conv.channelId,
      direction: 'out',
      senderType: actor.type === 'user' ? 'user' : actor.type === 'ai' ? 'ai' : 'system',
      senderId: actor.user?.id ?? null,
      kind: isNote ? 'note' : template ? 'template' : attachments.length ? 'media' : 'text',
      body: input.storedBody ?? body,
      attachments,
      isPrivateNote: isNote,
      deliveryStatus: isNote ? 'sent' : 'pending',
      meta,
      ...(opts.api ? { apiClientId: opts.api.clientId, idempotencyKey: opts.api.idempotencyKey } : {}),
      replyToMessageId: input.replyToMessageId && !isNote ? input.replyToMessageId : null,
    })
    .returning();
  if (!msg) throw new Error('Gagal menyimpan pesan');

  if (!isNote) {
    const takeOver = actor.type === 'user' && !conv.assigneeId;
    if (takeOver) await markActor('conversations', conv.id, actor.user!.id);
    await db
      .update(conversations)
      .set({
        lastMessageAt: msg.createdAt,
        lastMessagePreview: previewOf(input.storedBody ?? body, attachments),
        ...(actor.type === 'user'
          ? {
              unreadCount: 0,
              handledBy: 'human' as const,
              assigneeId: sql`COALESCE(${conversations.assigneeId}, ${actor.user!.id}::uuid)`,
            }
          : {}),
      })
      .where(eq(conversations.id, conv.id));
    if (actor.type === 'user' && !hold) void noteStaffMessageSent(actor.user!.id, conv.workspaceId).catch(() => undefined); // ringkasan gaya tiap 25 pesan (ADR-0035)
    if (takeOver) {
      await db.insert(assignmentLog).values({ conversationId: conv.id, toUserId: actor.user!.id, reason: 'manual', actorId: actor.user!.id });
    }
  }

  const [msgView, convView] = await Promise.all([messageView(msg.id), conversationView(conv.id)]);
  emitToChannel(conv.workspaceId, conv.channelId, WS.messageNew, msgView);
  emitToChannel(conv.workspaceId, conv.channelId, WS.conversationUpsert, convView);

  let quoted: OutboundJob['quoted'];
  if (input.replyToMessageId && !isNote) {
    const [q] = await db.select().from(messages).where(and(eq(messages.id, input.replyToMessageId), eq(messages.conversationId, conv.id)));
    if (q?.externalId) quoted = { externalId: q.externalId, fromMe: q.direction === 'out', text: q.body ?? undefined };
  }
  if (hold) {
    // Disimpan, belum dikirim: tunggu supervisor (snapshot isi kirim di meta)
    await db.update(messages).set({ meta: { ...meta, approval: { ...(meta.approval as object), job: { text: body ?? undefined, template, interactive: input.interactive, quoted, wa: input.wa, priority: opts.priority } } } }).where(eq(messages.id, msg.id));
    notifyLater({ workspaceId: conv.workspaceId, type: 'approval.requested', userIds: await usersWithPerm(conv.workspaceId, 'inbox.approve'), actorId: actor.user?.id ?? null, title: `Balasan ${actor.user?.name ?? 'AI'} menunggu persetujuan`, body: `${hold} — ${(body ?? '').slice(0, 100)}`, link: `/inbox/${conv.id}?m=${msg.id}`, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, groupKey: `approval:${msg.id}` });
    return profanity.info ? { ...msgView, profanity: profanity.info } : msgView;
  }
  if (!isNote) await dispatch(channel.type, msg.id, conv, { text: body ?? undefined, attachments, template, interactive: input.interactive, quoted, wa: input.wa }, opts.priority);
  if (!isNote && actor.type === 'user') await onAgentReply(conv.id);
  return profanity.info ? { ...msgView, profanity: profanity.info } : msgView;
}

/** Supervisor menyetujui balasan yang ditahan → kirim ke channel. */
export async function releaseHeld(user: AuthUser, messageId: string, decision: 'approve' | 'reject') {
  const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.workspaceId, user.workspaceId)));
  if (!m || m.approvalStatus !== 'pending') throw new HttpError(404, 'Tidak ada balasan yang menunggu persetujuan');
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, m.conversationId));
  const channel = await getChannel(m.channelId);
  if (!conv || !channel) throw new HttpError(404, 'Percakapan tidak ditemukan');
  // Pelanggan bisa meminta berhenti selama pesan menunggu persetujuan
  if (decision === 'approve' && m.senderType === 'system' && (await optOutState(conv.workspaceId, { contactId: conv.contactId, identityId: conv.identityId })).transactional) throw new HttpError(409, `${HARD_DNC_MESSAGE} Tolak pesan ini.`);
  const approval = (m.meta as { approval?: { job?: Record<string, unknown> } }).approval ?? {};
  await db.update(messages).set({ approvalStatus: decision === 'approve' ? 'approved' : 'rejected', deliveryStatus: decision === 'approve' ? 'pending' : 'failed', error: decision === 'reject' ? `Ditolak oleh ${user.name}` : null, meta: { ...(m.meta as object), approval: { ...approval, decidedBy: user.id, decidedByName: user.name, decision } } }).where(eq(messages.id, m.id));
  if (decision === 'approve') {
    const job = (approval.job ?? {}) as Pick<OutboundJob, 'text' | 'template' | 'interactive' | 'quoted' | 'wa'> & { priority?: number };
    await dispatch(channel.type, m.id, conv, { text: job.text, attachments: m.attachments, template: job.template, interactive: job.interactive, quoted: job.quoted, wa: job.wa }, job.priority);
    await onAgentReply(conv.id);
  }
  await audit(user, decision === 'approve' ? 'message.approve' : 'message.reject', 'message', m.id, null, { requestedBy: m.senderId });
  const view = await messageView(m.id);
  emitToChannel(conv.workspaceId, conv.channelId, WS.messageChanged, view);
  await resolveGroup(`approval:${m.id}`);
  notifyLater({ workspaceId: conv.workspaceId, type: 'approval.decided', userIds: [m.senderId], actorId: user.id, title: decision === 'approve' ? 'Balasan Anda disetujui & terkirim' : 'Balasan Anda ditolak supervisor', link: `/inbox/${conv.id}`, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, priority: decision === 'reject' ? 'urgent' : 'normal', groupKey: `approved:${m.id}` });
  return view;
}

async function dispatch(
  type: ChannelType,
  messageId: string,
  conv: ConversationRow,
  content: Pick<OutboundJob, 'text' | 'attachments' | 'template' | 'interactive' | 'quoted' | 'wa'>,
  priority?: number,
) {
  const [identity] = await db
    .select({ replyAddress: contactIdentities.replyAddress })
    .from(contactIdentities)
    .where(eq(contactIdentities.id, conv.identityId));
  const job: OutboundJob = { messageId, channelId: conv.channelId, to: identity!.replyAddress, ...content };
  if (type === 'instagram') {
    // Komentar IG belum membuka jendela DM: balasan pertama harus "private reply" ke komentar (sekali, ≤7 hari)
    const ic = (conv.meta as { igComment?: { id: string; at: string; replied?: boolean } }).igComment;
    if (ic && !ic.replied && Date.now() - new Date(ic.at).getTime() < 7 * 86400_000 && !content.attachments?.length && content.text) {
      job.igCommentId = ic.id;
      await db.update(conversations).set({ meta: { ...(conv.meta as object), igComment: { ...ic, replied: true } } }).where(eq(conversations.id, conv.id));
    }
  }

  if (type === 'wa_baileys') {
    await waOutboundQueue(conv.channelId).add('send', job, { jobId: messageId, ...(priority ? { priority } : {}) });
    return;
  }
  if (type === 'simulator' || type === 'web' || type === 'custom') {
    // web: pengunjung mengambil pesan lewat polling widget — tidak ada pengiriman keluar
    await applyMessageStatus({ channelId: conv.channelId, messageId, externalId: `${type === 'simulator' ? 'sim' : type}-${messageId}`, status: 'sent' });
    return;
  }
  if (type === 'email') {
    const m = conv.meta as { subject?: string; lastMessageId?: string; references?: string[] };
    const subject = m.subject ? (m.lastMessageId && !/^re:/i.test(m.subject) ? `Re: ${m.subject}` : m.subject) : 'Pesan dari kami';
    job.email = { subject, inReplyTo: m.lastMessageId, references: m.references ?? (m.lastMessageId ? [m.lastMessageId] : []) };
  }
  await channelOutQueue.add(type, job, { jobId: messageId, ...(priority ? { priority } : {}) });
}

/** Aksi atas pesan yang sudah terkirim/diterima: reaksi, edit, hapus untuk semua (ADR-0016: sesuai kemampuan channel). */
export async function messageAction(
  user: AuthUser,
  messageId: string,
  action: { type: 'react'; emoji: string } | { type: 'edit'; text: string } | { type: 'delete' },
) {
  const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.workspaceId, user.workspaceId)));
  if (!m) throw new HttpError(404, 'Pesan tidak ditemukan');
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, m.conversationId));
  const channel = await getChannel(m.channelId);
  if (!conv || !channel) throw new HttpError(404, 'Percakapan tidak ditemukan');
  const caps = CHANNEL_CAPABILITIES[channel.type];

  if (m.isPrivateNote) {
    // Catatan internal: hanya penulis (atau admin) yang dapat mengubah/menghapus
    if (m.senderId !== user.id && !can(user, 'inbox.moderate_notes')) throw new HttpError(403, 'Hanya penulis catatan yang dapat mengubahnya');
    if (action.type === 'edit') await db.update(messages).set({ body: action.text, editedAt: new Date() }).where(eq(messages.id, m.id));
    else if (action.type === 'delete') await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, m.id));
    else throw new HttpError(400, 'Catatan internal tidak dapat diberi reaksi');
  } else {
    if (action.type === 'react' && !caps.reactions) throw new HttpError(400, 'Channel ini tidak mendukung reaksi');
    if (action.type === 'edit') {
      if (!caps.edit) throw new HttpError(400, 'Channel ini tidak mendukung edit pesan');
      if (m.direction !== 'out' || m.senderType === 'external' || !m.body) throw new HttpError(400, 'Hanya pesan teks yang dikirim dari CRM yang dapat diedit');
      if (Date.now() - m.createdAt.getTime() > 15 * 60_000) throw new HttpError(400, 'Batas edit WhatsApp 15 menit sudah lewat');
    }
    if (action.type === 'delete') {
      if (!caps.deleteForEveryone) throw new HttpError(400, 'Channel ini tidak mendukung tarik pesan');
      if (m.direction !== 'out') throw new HttpError(400, 'Hanya pesan keluar yang dapat ditarik');
      if (Date.now() - m.createdAt.getTime() > 2 * 86400_000) throw new HttpError(400, 'Batas tarik pesan (2 hari) sudah lewat');
      // RBAC (ADR-0023): agent hanya menarik pesan miliknya dalam batas waktu kebijakan
      if (!can(user, 'inbox.revoke_any')) {
        if (m.senderId !== user.id) throw new HttpError(403, 'Agent hanya dapat menarik pesan yang ia kirim sendiri');
        const [g] = await db.select().from(governanceSettings).where(eq(governanceSettings.workspaceId, user.workspaceId));
        const limit = g?.agentRevokeMinutes ?? 60;
        if (Date.now() - m.createdAt.getTime() > limit * 60_000) throw new HttpError(403, `Agent hanya dapat menarik pesan ≤ ${limit} menit setelah dikirim`);
      }
    }
    if (!m.externalId) throw new HttpError(409, 'Pesan belum terkirim ke channel');

    if (action.type === 'react') {
      const rest = m.reactions.filter((r) => r.by !== user.id);
      await db.update(messages).set({ reactions: action.emoji ? [...rest, { by: user.id, name: user.name, emoji: action.emoji }] : rest }).where(eq(messages.id, m.id));
    } else if (action.type === 'edit') {
      await db.update(messages).set({ body: action.text, editedAt: new Date(), meta: { ...m.meta, originalBody: (m.meta as { originalBody?: string }).originalBody ?? m.body } }).where(eq(messages.id, m.id));
    } else {
      await db.update(messages).set({ deletedAt: new Date(), revokedBy: user.id }).where(eq(messages.id, m.id));
      await audit(user, 'message.revoke', 'message', m.id, null, { conversationId: m.conversationId, channelType: channel.type, ageMinutes: Math.round((Date.now() - m.createdAt.getTime()) / 60_000) });
    }

    const [identity] = await db.select({ replyAddress: contactIdentities.replyAddress }).from(contactIdentities).where(eq(contactIdentities.id, conv.identityId));
    const job: OutboundJob = {
      messageId: `${m.id}:${action.type}:${Date.now()}`,
      channelId: m.channelId,
      to: identity!.replyAddress,
      action:
        action.type === 'react'
          ? { type: 'react', targetExternalId: m.externalId, targetFromMe: m.direction === 'out', emoji: action.emoji }
          : action.type === 'edit'
            ? { type: 'edit', targetExternalId: m.externalId, text: action.text }
            : { type: 'delete', targetExternalId: m.externalId, targetFromMe: true },
    };
    if (channel.type === 'wa_baileys') await waOutboundQueue(m.channelId).add('action', job, { jobId: job.messageId });
    else if (channel.type !== 'simulator' && channel.type !== 'web' && channel.type !== 'custom') await channelOutQueue.add('action', job, { jobId: job.messageId });
  }
  const view = await messageView(m.id);
  emitToChannel(m.workspaceId, m.channelId, WS.messageChanged, view);
  return view;
}
