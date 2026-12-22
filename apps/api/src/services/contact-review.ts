/** Kartu keputusan kontak baru dari chat (ADR-0040): saran kecocokan & keputusan. */
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { channels, contactIdentities, contacts, conversations, messages } from '@omni/db';
import { WS } from '@omni/shared';
import type { AuthUser } from '../auth.ts';
import { db } from '../context.ts';
import { emitToChannel, emitToWorkspace } from '../realtime.ts';
import { conversationView } from '../views.ts';
import { maskPayload } from './masking.ts';
import { contactScope } from './scope.ts';

export interface MatchSuggestion {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  reason: 'nomor sama' | 'email sama' | 'nama mirip';
  score: number;
}

/** Kontak terverifikasi/ditinjau yang kemungkinan orang yang sama. Hanya yang masuk cakupan data `me`. */
export async function matchSuggestions(me: AuthUser, c: typeof contacts.$inferSelect, limit = 5): Promise<MatchSuggestion[]> {
  const probe = (c.channelDisplayName ?? c.name ?? '').trim();
  const scope = await contactScope(me);
  const base: (SQL | undefined)[] = [eq(contacts.workspaceId, c.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), sql`${contacts.id} <> ${c.id}`, inArray(contacts.verificationStatus, ['verified', 'needs_review']), scope];
  const rows = await db
    .select({
      id: contacts.id,
      name: contacts.name,
      phone: contacts.phone,
      email: contacts.email,
      byPhone: sql<boolean>`${c.phone ? sql`${contacts.phone} = ${c.phone}` : sql`false`}`,
      byEmail: sql<boolean>`${c.email ? sql`lower(${contacts.email}) = lower(${c.email})` : sql`false`}`,
      sim: sql<number>`${probe.length >= 3 ? sql`greatest(similarity(coalesce(${contacts.name}, ''), ${probe}), similarity(coalesce(${contacts.channelDisplayName}, ''), ${probe}))` : sql`0`}`,
    })
    .from(contacts)
    .where(and(...base, sql`(${c.phone ? sql`${contacts.phone} = ${c.phone}` : sql`false`} or ${c.email ? sql`lower(${contacts.email}) = lower(${c.email})` : sql`false`} or ${probe.length >= 3 ? sql`(similarity(coalesce(${contacts.name}, ''), ${probe}) > 0.35 or similarity(coalesce(${contacts.channelDisplayName}, ''), ${probe}) > 0.5)` : sql`false`})`))
    .limit(30);
  return rows
    .map((r) => {
      const reason: MatchSuggestion['reason'] = r.byPhone ? 'nomor sama' : r.byEmail ? 'email sama' : 'nama mirip';
      return { ...maskPayload({ id: r.id, name: r.name, phone: r.phone, email: r.email }, me.masked), reason, score: r.byPhone || r.byEmail ? 1 : Number(r.sim) } as MatchSuggestion;
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Setelah keputusan: segarkan Inbox (tiap percakapan kontak) & daftar kontak. */
export async function refreshAfterDecision(workspaceId: string, contactId: string) {
  const convs = await db.select({ id: conversations.id, channelId: conversations.channelId }).from(conversations).where(eq(conversations.contactId, contactId));
  for (const cv of convs) {
    const view = await conversationView(cv.id);
    if (view) emitToChannel(workspaceId, cv.channelId, WS.conversationUpsert, view);
  }
  emitToWorkspace(workspaceId, 'contact:update', { id: contactId });
}

/** Ringkasan satu calon kontak untuk antrean peninjauan. */
export async function reviewRow(c: typeof contacts.$inferSelect) {
  const [first] = await db
    .select({ conversationId: conversations.id, channelType: channels.type, channelName: channels.name, preview: conversations.lastMessagePreview, at: conversations.lastMessageAt })
    .from(conversations)
    .innerJoin(channels, eq(channels.id, conversations.channelId))
    .where(eq(conversations.contactId, c.id))
    .orderBy(desc(conversations.lastMessageAt))
    .limit(1);
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId)).where(and(eq(conversations.contactId, c.id), eq(messages.direction, 'in')));
  const ids = await db.select({ identifier: contactIdentities.identifier }).from(contactIdentities).where(eq(contactIdentities.contactId, c.id)).limit(3);
  return { first, inboundCount: n, identifiers: ids.map((i) => i.identifier) };
}
