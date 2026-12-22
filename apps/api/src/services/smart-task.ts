/** Smart Task (ADR-0031): pengulangan, pemicu Kontak/Transaksi → Tugas. Hanya membuat tugas internal, tidak pernah mengirim pesan ke pelanggan. */
import { and, eq, sql } from 'drizzle-orm';
import { contacts, tasks, workspaces } from '@omni/db';
import { nextOccurrence, salutationOf } from '@omni/shared';
import { db, log, redis } from '../context.ts';
import { todayIn, workspaceTz } from './extraction.ts';
import { notify } from './notifications.ts';
import { activeStatusIds, linkCompanies, occasionSql, smartSettings } from './smart-contact.ts';

type NewTask = typeof tasks.$inferInsert;
/** Sisipkan sekali saja per dedupeKey. */
export async function createOnce(values: NewTask) {
  const [row] = await db.insert(tasks).values(values).onConflictDoNothing().returning();
  return row ?? null;
}

/** Pemilik kontak → pemegang percakapan terakhir → admin aktif pertama (tugas tanpa pemilik tak terlihat di cakupan sempit). */
export async function pickAssignee(workspaceId: string, contactId: string): Promise<string | null> {
  const [r] = await db.execute<{ id: string | null }>(sql`
    select coalesce(
      (select u.id from contacts c join users u on u.id = c.owner_user_id and u.active where c.id = ${contactId}),
      (select u.id from conversations v join users u on u.id = v.assignee_id and u.active where v.contact_id = ${contactId} order by v.last_message_at desc nulls last limit 1),
      (select id from users where workspace_id = ${workspaceId} and active and role = 'admin' order by created_at limit 1)
    ) as id`);
  return r?.id ?? null;
}

export async function spawnRecurrence(taskId: string) {
  const [t] = await db.select().from(tasks).where(eq(tasks.id, taskId));
  if (!t?.recurrence || t.status !== 'done') return null;
  const dueAt = nextOccurrence(t.recurrence, t.dueAt, t.doneAt ?? new Date());
  return createOnce({
    workspaceId: t.workspaceId,
    contactId: t.contactId,
    conversationId: t.conversationId,
    assigneeId: t.assigneeId,
    createdBy: t.createdBy,
    title: t.title,
    notes: t.notes,
    type: t.type,
    priority: t.priority,
    tags: t.tags,
    recurrence: t.recurrence,
    dueAt,
    sourceKind: 'recurrence',
    sourceId: t.id,
    dedupeKey: `recur:${t.id}`,
  });
}

/** Kontak Finance/Purchasing di perusahaan yang sama; bila tidak ada, kontak aslinya. */
async function financeContact(contactId: string): Promise<string> {
  const [r] = await db.execute<{ id: string }>(sql`
    select f.id from contacts c join contacts f on f.company_id = c.company_id and f.decision_role = 'finance' and f.merged_into_id is null and f.deleted_at is null
    where c.id = ${contactId} order by f.created_at limit 1`);
  return r?.id ?? contactId;
}

async function transactionTask(workspaceId: string, contactId: string, values: Pick<NewTask, 'title' | 'sourceKind' | 'sourceId' | 'dedupeKey'>) {
  const target = await financeContact(contactId);
  return createOnce({ workspaceId, contactId: target, assigneeId: await pickAssignee(workspaceId, target), type: 'followup', priority: 'high', dueAt: new Date(), ...values });
}

export async function runSmartAutomations(workspaceId: string) {
  const result = { linked: await linkCompanies(workspaceId), occasion: 0, orders: 0, deals: 0 };
  const s = await smartSettings(workspaceId);
  if (!s.autoTasks) return result;
  const today = todayIn(await workspaceTz(workspaceId));

  // Kontak VIP memasuki H-7 ulang tahun / anniversary
  const ids = await activeStatusIds(workspaceId, s);
  const vips = await db.execute<{ id: string; name: string | null; salutation: string | null; custom_attrs: Record<string, unknown>; dob_month: number | null; dob_day: number | null }>(sql`
    select contacts.id, contacts.name, contacts.salutation, contacts.custom_attrs, contacts.dob_month, contacts.dob_day from contacts
    where contacts.workspace_id = ${workspaceId} and contacts.merged_into_id is null and contacts.deleted_at is null and contacts.anonymized_at is null and not contacts.is_group
      and ${occasionSql(ids, s, today)}
      and (contacts.is_vip ${s.vipMinSpend == null ? sql`` : sql`or (select coalesce(sum(o.total), 0) from orders o where o.contact_id = contacts.id and o.status in ('paid','shipped','completed')) >= ${s.vipMinSpend}`})
    limit 500`);
  for (const c of vips) {
    const made = await createOnce({
      workspaceId,
      contactId: c.id,
      assigneeId: await pickAssignee(workspaceId, c.id),
      title: `Siapkan apresiasi untuk ${salutationOf({ salutation: c.salutation, customAttrs: c.custom_attrs })} ${c.name ?? ''} (ulang tahun/anniversary)`.slice(0, 200),
      type: 'chat',
      priority: 'high',
      dueAt: new Date(),
      sourceKind: 'occasion',
      sourceId: c.id,
      // Satu kali per kontak per musim (7 hari) tiap tahun
      dedupeKey: `occasion:${c.id}:${today.slice(0, 4)}:${c.dob_month ?? 'a'}-${c.dob_day ?? 'a'}`,
    });
    if (made) result.occasion++;
  }

  // Tagihan lewat jatuh tempo (pesanan dikonfirmasi, belum dibayar). Dibatasi 60 hari agar data lama tidak membanjiri.
  const due = await db.execute<{ id: string; number: string; contact_id: string }>(sql`
    select id, number, contact_id from orders
    where workspace_id = ${workspaceId} and status = 'confirmed' and due_date < ${today}::date and due_date > ${today}::date - 60 limit 500`);
  for (const o of due) if (await transactionTask(workspaceId, o.contact_id, { title: `Tindak lanjut tagihan ${o.number} (lewat jatuh tempo)`, sourceKind: 'order', sourceId: o.id, dedupeKey: `order:${o.id}:due` })) result.orders++;

  // Penawaran (deal pada tahap "Penawaran/Quotation/Proposal") tanpa perubahan > N hari
  const quotes = await db.execute<{ id: string; title: string | null; contact_id: string; stamp: string }>(sql`
    select d.id, d.title, d.contact_id, d.updated_at::date::text as stamp from deals d join pipeline_stages ps on ps.id = d.stage_id
    where d.workspace_id = ${workspaceId} and d.status = 'open' and ps.name ~* '(penawaran|quotation|proposal)'
      and d.updated_at < now() - make_interval(days => ${s.quoteStaleDays}) and d.updated_at > now() - interval '60 days' limit 500`);
  for (const d of quotes) if (await transactionTask(workspaceId, d.contact_id, { title: `Follow-up penawaran${d.title ? ` "${d.title}"` : ''} belum direspons`.slice(0, 200), sourceKind: 'deal', sourceId: d.id, dedupeKey: `deal:${d.id}:${d.stamp}` })) result.deals++;
  return result;
}

/** Pengulangan dari jalur tulis selain PATCH /tasks (mis. Aksi Otomatis) & batas menunggu yang terlewat. */
async function sweepTasks() {
  const done = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.status, 'done'), sql`${tasks.recurrence} is not null and ${tasks.doneAt} > now() - interval '1 day' and not exists (select 1 from tasks n where n.dedupe_key = 'recur:' || ${tasks.id}::text)`)).limit(200);
  for (const t of done) await spawnRecurrence(t.id);
  const expired = await db
    .select({ t: tasks, contactName: contacts.name })
    .from(tasks)
    .leftJoin(contacts, eq(contacts.id, tasks.waitingOnContactId))
    .where(sql`${tasks.status} = 'open' and ${tasks.assigneeId} is not null and ${tasks.waitingUntil} <= now() and ${tasks.waitingUntil} > now() - interval '7 days'`)
    .limit(300);
  for (const { t, contactName } of expired) {
    if (!(await redis.set(`smart:waitexpired:${t.id}:${t.waitingUntil!.getTime()}`, '1', 'EX', 8 * 86400, 'NX'))) continue;
    await notify({ workspaceId: t.workspaceId, type: 'task.waiting_expired', userIds: [t.assigneeId], title: `Belum ada kabar: ${t.title}`, body: `Menunggu ${t.waitingOnLabel ?? contactName ?? 'pihak lain'} melewati batas waktu`, link: `/tasks?id=${t.id}`, groupKey: `taskdue:${t.id}` });
  }
}

export function startSmartCrm() {
  const guard = (key: string, ttl: number, fn: () => Promise<unknown>) => async () => {
    try {
      if (!(await redis.set(`lock:smart:${key}`, '1', 'EX', ttl, 'NX'))) return;
      await fn();
    } catch (err) {
      log.error({ err, job: key }, 'pekerjaan Smart CRM gagal');
    }
  };
  setInterval(guard('tasks', 55, sweepTasks), 60_000);
  setInterval(
    guard('automations', 9 * 60, async () => {
      for (const w of await db.select({ id: workspaces.id }).from(workspaces)) await runSmartAutomations(w.id).catch((err) => log.error({ err, workspace: w.id }, 'otomatisasi Smart CRM gagal'));
    }),
    10 * 60_000,
  );
}
