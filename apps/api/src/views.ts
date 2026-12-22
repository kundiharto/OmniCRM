import { desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { channels, contacts, conversations, messages, users } from '@omni/db';
import { db } from './context.ts';

/** Bentuk data percakapan untuk daftar (kolom kiri) — dipakai REST & realtime. */
export async function conversationViews(where: SQL | undefined, limit = 50) {
  const rows = await db
    .select({
      id: conversations.id,
      status: conversations.status,
      aiMode: conversations.aiMode,
      handledBy: conversations.handledBy,
      unreadCount: conversations.unreadCount,
      lastMessageAt: conversations.lastMessageAt,
      lastMessagePreview: conversations.lastMessagePreview,
      lastCustomerMessageAt: conversations.lastCustomerMessageAt,
      createdAt: conversations.createdAt,
      channelId: channels.id,
      channelType: channels.type,
      channelName: channels.name,
      contactId: contacts.id,
      contactName: contacts.name,
      contactPhone: contacts.phone,
      contactChannelName: contacts.channelDisplayName,
      contactVerification: contacts.verificationStatus,
      contactAvatar: contacts.avatarKey,
      meta: conversations.meta,
      quarantined: conversations.quarantined,
      priority: conversations.priority,
      slaDueAt: conversations.slaDueAt,
      snoozedUntil: conversations.snoozedUntil,
      snoozeUntilReply: conversations.snoozeUntilReply,
      intent: conversations.intent,
      sentiment: conversations.sentiment,
      assigneeId: users.id,
      assigneeName: users.name,
    })
    .from(conversations)
    .innerJoin(channels, eq(channels.id, conversations.channelId))
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .leftJoin(users, eq(users.id, conversations.assigneeId))
    .where(where)
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    aiMode: r.aiMode,
    handledBy: r.handledBy,
    unreadCount: r.unreadCount,
    lastMessageAt: r.lastMessageAt,
    lastMessagePreview: r.lastMessagePreview,
    lastCustomerMessageAt: r.lastCustomerMessageAt,
    createdAt: r.createdAt,
    channel: { id: r.channelId, type: r.channelType, name: r.channelName },
    contact: { id: r.contactId, name: r.contactName ?? r.contactChannelName, phone: r.contactPhone, avatarKey: r.contactAvatar, verificationStatus: r.contactVerification, channelDisplayName: r.contactChannelName },
    meta: r.meta,
    quarantined: r.quarantined,
    priority: r.priority,
    slaDueAt: r.slaDueAt,
    snoozedUntil: r.snoozedUntil,
    snoozeUntilReply: r.snoozeUntilReply,
    intent: r.intent,
    sentiment: r.sentiment,
    assignee: r.assigneeId ? { id: r.assigneeId, name: r.assigneeName } : null,
  }));
}

export type ConversationView = Awaited<ReturnType<typeof conversationViews>>[number];

export async function conversationView(id: string) {
  const [view] = await conversationViews(eq(conversations.id, id), 1);
  return view;
}

export async function messageViews(where: SQL | undefined, limit = 50) {
  const rows = await db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      direction: messages.direction,
      senderType: messages.senderType,
      senderId: messages.senderId,
      senderName: users.name,
      kind: messages.kind,
      body: messages.body,
      attachments: messages.attachments,
      isPrivateNote: messages.isPrivateNote,
      deliveryStatus: messages.deliveryStatus,
      error: messages.error,
      meta: messages.meta,
      replyToMessageId: messages.replyToMessageId,
      reactions: messages.reactions,
      editedAt: messages.editedAt,
      deletedAt: messages.deletedAt,
      revokedByName: sql<string | null>`(select name from users ru where ru.id = ${messages.revokedBy})`,
      trashedAt: messages.trashedAt,
      approvalStatus: messages.approvalStatus,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.senderId))
    .where(where)
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit);
  // Ringkasan pesan yang dikutip (satu query untuk semua)
  const ids = [...new Set(rows.map((r) => r.replyToMessageId).filter(Boolean) as string[])];
  const quoted = ids.length
    ? await db.select({ id: messages.id, body: messages.body, direction: messages.direction, attachments: messages.attachments }).from(messages).where(inArray(messages.id, ids))
    : [];
  return rows.reverse().map((r) => {
    const q = quoted.find((x) => x.id === r.replyToMessageId);
    return { ...r, replyTo: q ? { id: q.id, body: q.body ?? previewOf(null, q.attachments), direction: q.direction } : null };
  });
}

export type MessageView = Awaited<ReturnType<typeof messageViews>>[number];

export async function messageView(id: string) {
  const [view] = await messageViews(inArray(messages.id, [id]), 1);
  return view;
}

export function previewOf(body: string | null | undefined, attachments: { kind: string }[] = []) {
  if (body && body.trim()) return body.trim().slice(0, 140);
  const a = attachments[0];
  if (!a) return '';
  const label: Record<string, string> = {
    image: '📷 Foto',
    video: '🎬 Video',
    audio: '🎵 Audio',
    document: '📄 Dokumen',
    sticker: '🏷️ Stiker',
  };
  return label[a.kind] ?? '📎 Lampiran';
}
