/** CSAT (Fase 29, ADR-0037): kirim survei saat percakapan diselesaikan, tangkap balasan skor 1–5. */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { parseCsatReply } from '@omni/shared';
import { contacts, conversations, csatResponses, messages } from '@omni/db';
import { db, settings } from '../context.ts';
import { optOutState } from './opt-out.ts';
import { sendMessage } from './outbound.ts';

type Conv = typeof conversations.$inferSelect;
export async function maybeSendCsat(conversationId: string): Promise<boolean> {
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return false;
  if (!(await settings.get<boolean>(conv.workspaceId, 'csat.enabled'))) return false;
  const [c] = await db.select({ isGroup: contacts.isGroup }).from(contacts).where(eq(contacts.id, conv.contactId));
  if (c?.isGroup) return false;
  if ((await optOutState(conv.workspaceId, { contactId: conv.contactId, identityId: conv.identityId })).transactional) return false;
  const [[had], [prev]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(messages).where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in'))),
    db.select({ id: csatResponses.id }).from(csatResponses).where(eq(csatResponses.conversationId, conv.id)).limit(1),
  ]);
  if (!had?.n || prev) return false; // belum pernah dibalas pelanggan, atau survei sudah pernah dikirim
  await db.insert(csatResponses).values({ workspaceId: conv.workspaceId, conversationId: conv.id, contactId: conv.contactId, channelId: conv.channelId, agentId: conv.assigneeId, handledBy: conv.handledBy });
  const text = await settings.get<string>(conv.workspaceId, 'csat.promptText');
  await sendMessage({ type: 'system' }, conv, { body: text });
  return true;
}

/** Dipanggil untuk pesan masuk: true bila pesan adalah jawaban survei (tidak diproses lebih lanjut). */
export async function handleCsatReply(conv: Conv, text: string): Promise<boolean> {
  const parsed = parseCsatReply(text);
  const hours = await settings.get<number>(conv.workspaceId, 'csat.expireHours');
  const [pending] = await db
    .select()
    .from(csatResponses)
    .where(and(eq(csatResponses.conversationId, conv.id), eq(csatResponses.status, 'sent')))
    .orderBy(desc(csatResponses.sentAt))
    .limit(1);
  if (!pending) return false;
  if (pending.sentAt.getTime() < Date.now() - hours * 3600_000) {
    await db.update(csatResponses).set({ status: 'expired' }).where(eq(csatResponses.id, pending.id));
    return false;
  }
  if (!parsed) return false;
  await db.update(csatResponses).set({ status: 'answered', score: parsed.score, comment: parsed.comment, answeredAt: new Date() }).where(eq(csatResponses.id, pending.id));
  // Jawaban survei tidak boleh membuka kembali percakapan yang sudah selesai
  await db.update(conversations).set({ status: 'resolved', unreadCount: 0 }).where(eq(conversations.id, conv.id));
  await sendMessage({ type: 'system' }, conv, { body: await settings.get<string>(conv.workspaceId, 'csat.thanksText') }, { reply: true });
  return true;
}
