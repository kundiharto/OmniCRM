import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { conversations, messages, type Attribution } from '@omni/db';
import { db } from '../context.ts';

const WINDOW_DAYS = 14;

/** Last-touch: pesan kampanye/lifecycle terakhir yang dikirim ke kontak ≤14 hari (ADR-0020 §6). */
export async function findAttribution(contactId: string): Promise<Attribution | null> {
  const [m] = await db
    .select({ id: messages.id, meta: messages.meta, at: messages.createdAt })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        eq(conversations.contactId, contactId),
        eq(messages.direction, 'out'),
        gte(messages.createdAt, new Date(Date.now() - WINDOW_DAYS * 86400_000)),
        sql`(${messages.meta} ? 'campaignId' or ${messages.meta} ? 'lifecycleRuleId')`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!m) return null;
  const meta = m.meta as { campaignId?: string; lifecycleRuleId?: string };
  return meta.lifecycleRuleId
    ? { type: 'lifecycle', id: meta.lifecycleRuleId, messageId: m.id, at: m.at.toISOString() }
    : { type: 'campaign', id: meta.campaignId!, messageId: m.id, at: m.at.toISOString() };
}
