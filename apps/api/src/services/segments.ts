import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { contactRelationships, contactTags, contacts, conversations, orders, type SegmentFilters } from '@omni/db';
import { db } from '../context.ts';
import { inRegions } from './address.ts';

/** Kondisi SQL segmen dinamis (ADR-0022 §1) — dievaluasi saat dipakai, bukan disalin. */
export function segmentConditions(workspaceId: string, f: SegmentFilters): SQL[] {
  const c: SQL[] = [eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), eq(contacts.verificationStatus, 'verified')];
  if (f.tagIds?.length) c.push(sql`exists (select 1 from ${contactTags} where contact_id = ${contacts.id} and tag_id in ${f.tagIds})`);
  if (f.leadStatusIds?.length) c.push(inArray(contacts.leadStatusId, f.leadStatusIds));
  if (f.regionCodes?.length) c.push(inRegions(contacts.regionCode, f.regionCodes));
  if (f.birthdayMonth?.fieldKey && f.birthdayMonth.month) {
    c.push(sql`substr(${contacts.customAttrs} ->> ${f.birthdayMonth.fieldKey}, 6, 2) = ${String(f.birthdayMonth.month).padStart(2, '0')}`);
  }
  if (f.hasRelation?.length) c.push(sql`exists (select 1 from ${contactRelationships} r where r.contact_id = ${contacts.id} and r.relation in ${f.hasRelation})`);
  if (f.relationBirthdayMonth) c.push(sql`exists (select 1 from ${contactRelationships} r where r.contact_id = ${contacts.id} and r.birth_month = ${f.relationBirthdayMonth})`);
  const paid = sql`o.status in ('paid','shipped','completed')`;
  if (f.recencyDaysMin != null) c.push(sql`(select max(o.created_at) from ${orders} o where o.contact_id = ${contacts.id} and ${paid}) <= now() - make_interval(days => ${f.recencyDaysMin})`);
  if (f.recencyDaysMax != null) c.push(sql`(select max(o.created_at) from ${orders} o where o.contact_id = ${contacts.id} and ${paid}) >= now() - make_interval(days => ${f.recencyDaysMax})`);
  if (f.frequencyMin != null) c.push(sql`(select count(*) from ${orders} o where o.contact_id = ${contacts.id} and ${paid}) >= ${f.frequencyMin}`);
  if (f.monetaryMin != null) c.push(sql`(select coalesce(sum(o.total),0) from ${orders} o where o.contact_id = ${contacts.id} and ${paid}) >= ${f.monetaryMin}`);
  if (f.inactiveDaysMin != null) c.push(sql`coalesce((select max(v.last_customer_message_at) from ${conversations} v where v.contact_id = ${contacts.id}), ${contacts.createdAt}) <= now() - make_interval(days => ${f.inactiveDaysMin})`);
  if (f.bookedWithinDays != null) c.push(sql`exists (select 1 from bookings b where b.contact_id = ${contacts.id} and b.status <> 'cancelled' and b.starts_at >= now() - make_interval(days => ${f.bookedWithinDays}))`);
  if (f.neverBooked) c.push(sql`not exists (select 1 from bookings b where b.contact_id = ${contacts.id} and b.status <> 'cancelled')`);
  if (f.consent === 'opted_in') c.push(eq(contacts.consentStatus, 'opted_in'));
  if (f.consent === 'not_opted_out') c.push(sql`${contacts.consentStatus} <> 'opted_out'`);
  return c;
}

export async function segmentContacts(workspaceId: string, f: SegmentFilters, limit = 50_000) {
  return db.select().from(contacts).where(and(...segmentConditions(workspaceId, f))).limit(limit);
}

export async function segmentCount(workspaceId: string, f: SegmentFilters) {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(contacts).where(and(...segmentConditions(workspaceId, f)));
  return r?.n ?? 0;
}

export async function inSegment(workspaceId: string, f: SegmentFilters, contactId: string) {
  const [r] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), ...segmentConditions(workspaceId, f))).limit(1);
  return !!r;
}
