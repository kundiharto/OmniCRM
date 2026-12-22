import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { channels, contactIdentities, conversations, messages } from '@omni/db';
import { getAdapter } from '@omni/channels';
import { db, redis, waControlQueue } from '../context.ts';
import { runtimeFor } from './channel-runtime.ts';
import { getChannel } from './ingest.ts';

type Conv = typeof conversations.$inferSelect;

async function jidOf(conv: Conv) {
  const [i] = await db.select({ replyAddress: contactIdentities.replyAddress }).from(contactIdentities).where(eq(contactIdentities.id, conv.identityId));
  return i?.replyAddress;
}

/** Tanda dibaca (centang biru) ke pelanggan saat staf membuka percakapan. Dapat dimatikan per channel. */
export async function sendReadReceipts(conv: Conv) {
  const channel = await getChannel(conv.channelId);
  if (!channel || channel.settings.sendReadReceipts === false) return;
  const unread = await db
    .select({ externalId: messages.externalId })
    .from(messages)
    .where(and(eq(messages.conversationId, conv.id), eq(messages.direction, 'in'), isNotNull(messages.externalId)))
    .orderBy(desc(messages.createdAt))
    .limit(10);
  const ids = unread.map((u) => u.externalId!).filter(Boolean);
  if (!ids.length) return;
  // Hindari mengirim ulang untuk pesan yang sama
  const key = `read:last:${conv.id}`;
  if ((await redis.get(key)) === ids[0]) return;
  await redis.set(key, ids[0]!, 'EX', 86400);
  if (channel.type === 'wa_baileys') {
    const jid = await jidOf(conv);
    if (jid) await waControlQueue.add('read', { type: 'read', channelId: channel.id, jid, ids });
  } else if (channel.type === 'wa_cloud') {
    const [row] = await db.select().from(channels).where(eq(channels.id, channel.id));
    const adapter = getAdapter(channel.type);
    if (row && adapter?.markRead) await adapter.markRead(ids[0]!, runtimeFor(row).rt);
  }
}

/** Teruskan "sedang mengetik" staf ke pelanggan (WhatsApp Baileys), dibatasi 1×/4 dtk. */
export async function forwardTyping(conversationId: string, typing: boolean) {
  const [conv] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
  if (!conv) return;
  const channel = await getChannel(conv.channelId);
  if (channel?.type !== 'wa_baileys' || channel.settings.forwardTyping === false) return;
  if (typing && !(await redis.set(`typing:fw:${conv.id}`, '1', 'PX', 4000, 'NX'))) return;
  const jid = await jidOf(conv);
  if (jid) await waControlQueue.add('presence', { type: 'presence', channelId: channel.id, jid, state: typing ? 'composing' : 'paused' }, { removeOnComplete: true, removeOnFail: true });
}
