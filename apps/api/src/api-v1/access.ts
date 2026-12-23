/** Hak akses inbox & pencocokan kontak untuk /api/v1 (ADR-0050). Inbox di workspace sendiri yang tidak berhak = 403 (diaudit); di luar workspace = 404. */
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { channels, contacts, conversations } from '@omni/db';
import { can, loadAccessibleConversation, visibleChannelIds, type AuthUser } from '../auth.ts';
import { db } from '../context.ts';
import { contactScope } from '../services/scope.ts';
import { ApiError, notFound } from './core.ts';

const inboxDenied = (inboxId: string) => new ApiError(403, 'inbox_access_denied', 'User ini tidak berhak atas inbox tersebut', { inbox_id: inboxId });

export async function ownChannel(actor: AuthUser, id: string) {
  const [ch] = await db.select().from(channels).where(and(eq(channels.id, id), eq(channels.workspaceId, actor.workspaceId)));
  if (!ch) throw notFound('Channel');
  if (!(await visibleChannelIds(actor)).includes(id)) throw inboxDenied(id);
  return ch;
}
export async function loadConversation(actor: AuthUser, id: string) {
  const [cv] = await db.select({ channelId: conversations.channelId }).from(conversations).where(and(eq(conversations.id, id), eq(conversations.workspaceId, actor.workspaceId)));
  if (cv && !(await visibleChannelIds(actor)).includes(cv.channelId)) throw inboxDenied(cv.channelId);
  return loadAccessibleConversation(actor, id);
}

export const liveContact = (ws: string) => [eq(contacts.workspaceId, ws), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false)];
export interface ContactMatch { ids: string[]; match_count: number; ambiguous: boolean; candidates: { id: string; name: string | null; updated_at: Date }[] }
/** Semua kontak dengan nomor/email itu. Kandidat hanya memuat kontak yang boleh dilihat pelaku; jumlahnya tetap jumlah sebenarnya. */
export async function matchContacts(actor: AuthUser, by: { phone?: string; email?: string }): Promise<ContactMatch> {
  const field: SQL = by.phone ? eq(contacts.phone, by.phone) : sql`lower(${contacts.email}) = ${by.email!.toLowerCase()}`;
  const rows = await db.select({ id: contacts.id }).from(contacts).where(and(...liveContact(actor.workspaceId), field)).orderBy(asc(contacts.createdAt)).limit(100);
  const show = rows.length && can(actor, 'contacts.view') && !actor.masked.has(by.phone ? 'phone' : 'email');
  const seen = show ? await db.select().from(contacts).where(and(inArray(contacts.id, rows.map((r) => r.id)), await contactScope(actor))).orderBy(sql`coalesce(${contacts.updatedAt}, ${contacts.createdAt}) desc`).limit(20) : [];
  return { ids: rows.map((r) => r.id), match_count: rows.length, ambiguous: rows.length > 1, candidates: seen.map((r) => ({ id: r.id, name: r.name ?? r.channelDisplayName, updated_at: r.updatedAt ?? r.createdAt })) };
}
export const ambiguousDetails = ({ match_count, ambiguous, candidates }: ContactMatch) => ({ match_count, ambiguous, candidates });
export const contactAmbiguous = (m: ContactMatch) => new ApiError(409, 'contact_ambiguous', `${m.match_count} kontak memakai pengenal ini. Pilih salah satu dengan ID, atau gabungkan kontak gandanya di Omni CRM.`, ambiguousDetails(m));
