import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { contacts, conversations, tasks } from '@omni/db';
import type { AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';

/**
 * Cakupan data (ADR-0027): id staf yang datanya boleh dilihat `user`.
 * null = tanpa batas (seluruh workspace).
 */
export async function scopeUserIds(user: AuthUser): Promise<string[] | null> {
  if (user.dataScope === 'workspace') return null;
  if (user.dataScope === 'own') return [user.id];
  if (user.dataScope === 'division') {
    const rows = user.divisionId
      ? await db.execute<{ id: string }>(sql`select id from users where workspace_id = ${user.workspaceId} and division_id = ${user.divisionId}`)
      : [];
    return [...new Set([user.id, ...rows.map((r) => r.id)])];
  }
  // division_tree: divisi sendiri + yang dipimpin beserta turunannya, ditambah seluruh bawahan pada garis pelaporan
  const rows = await db.execute<{ id: string }>(sql`
    with recursive div(id) as (
      select id from divisions where workspace_id = ${user.workspaceId} and (id = ${user.divisionId} or head_user_id = ${user.id})
      union
      select d.id from divisions d join div on d.parent_id = div.id
    ), reports(id) as (
      select id from users where workspace_id = ${user.workspaceId} and manager_id = ${user.id}
      union
      select u.id from users u join reports r on u.manager_id = r.id
    )
    select id from users where workspace_id = ${user.workspaceId} and division_id in (select id from div)
    union select id from reports`);
  return [...new Set([user.id, ...rows.map((r) => r.id)])];
}

export async function assigneeInScope(user: AuthUser, assigneeId: string | null) {
  const ids = await scopeUserIds(user);
  if (!ids) return true;
  return assigneeId ? ids.includes(assigneeId) : user.includeUnassigned;
}

/** Syarat SQL untuk kolom "penanggung jawab"; undefined = tanpa batas. */
export async function ownerScope(user: AuthUser, column: AnyPgColumn): Promise<SQL | undefined> {
  const ids = await scopeUserIds(user);
  if (!ids) return undefined;
  return user.includeUnassigned ? or(inArray(column, ids), isNull(column)) : inArray(column, ids);
}

export const conversationScope = (user: AuthUser) => ownerScope(user, conversations.assigneeId);

/**
 * Kontak terlihat bila pemiliknya dalam cakupan, atau ada percakapannya yang dipegang staf dalam cakupan,
 * atau (bila diizinkan) belum dipegang siapa pun.
 */
export async function contactScope(user: AuthUser): Promise<SQL | undefined> {
  const ids = await scopeUserIds(user);
  if (!ids) return undefined;
  const list = sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `);
  const mine = sql`${contacts.ownerUserId} in (${list}) or exists (select 1 from ${conversations} where ${conversations.contactId} = ${contacts.id} and ${conversations.assigneeId} in (${list}))`;
  // Chat antrean yang terlihat → kontaknya ikut terlihat, walau pemilik kontaknya orang lain
  const queued = sql`exists (select 1 from ${conversations} where ${conversations.contactId} = ${contacts.id} and ${conversations.assigneeId} is null and ${conversations.status} <> 'resolved' and ${conversations.deletedAt} is null)`;
  const free = sql`(${contacts.ownerUserId} is null and not exists (select 1 from ${conversations} where ${conversations.contactId} = ${contacts.id} and ${conversations.assigneeId} is not null))`;
  return user.includeUnassigned ? sql`(${mine} or ${queued} or ${free})` : sql`(${mine})`;
}

export async function assertContactAccess(user: AuthUser, contactId: string) {
  const scope = await contactScope(user);
  if (!scope) return;
  const [row] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), scope));
  if (!row) throw new HttpError(403, 'Kontak ini di luar cakupan data Anda');
}

/** Tugas: tanpa izin view_all hanya milik sendiri; dengan izin mengikuti cakupan data. */
export async function taskScope(user: AuthUser): Promise<SQL | undefined> {
  const ids = user.permissions.has('tasks.view_all') ? await scopeUserIds(user) : [user.id];
  if (!ids) return undefined;
  return or(inArray(tasks.assigneeId, ids), inArray(tasks.createdBy, ids));
}
