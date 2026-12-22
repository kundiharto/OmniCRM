/** Tiket & komplain (Fase 30, ADR-0038). Tidak pernah mengirim pesan ke pelanggan; hanya catatan internal + notifikasi staf. */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { TICKET_STATUSES, detectComplaint, isTicketOpen, ticketNumber, type TicketPriority } from '@omni/shared';
import { conversations, contacts, ticketEvents, tickets, users } from '@omni/db';
import { db, settings } from '../context.ts';
import { notifyLater } from './notifications.ts';

export interface NewTicket {
  workspaceId: string;
  conversationId?: string | null;
  contactId?: string | null;
  title: string;
  description?: string | null;
  category?: string;
  priority?: TicketPriority;
  assigneeId?: string | null;
  teamId?: string | null;
  source: 'auto' | 'manual';
  actor?: { id: string; name: string } | null;
}

export async function slaDueAt(workspaceId: string, priority: TicketPriority, from = new Date()) {
  const key = priority === 'urgent' ? 'ticket.slaHoursUrgent' : priority === 'high' ? 'ticket.slaHoursHigh' : 'ticket.slaHoursNormal';
  const hours = await settings.get<number>(workspaceId, key);
  return new Date(from.getTime() + hours * 3600_000);
}

export async function createTicket(n: NewTicket) {
  const priority = n.priority ?? 'normal';
  const dueAt = await slaDueAt(n.workspaceId, priority);
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const [t] = await db.transaction(async (tx) => {
        const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${tickets.seq}),0)::int + 1` }).from(tickets).where(eq(tickets.workspaceId, n.workspaceId));
        return tx
          .insert(tickets)
          .values({ workspaceId: n.workspaceId, seq: next!, conversationId: n.conversationId ?? null, contactId: n.contactId ?? null, title: n.title.slice(0, 200), description: n.description ?? null, category: n.category ?? 'komplain', priority, assigneeId: n.assigneeId ?? null, teamId: n.teamId ?? null, source: n.source, dueAt, createdBy: n.actor?.id ?? null })
          .returning();
      });
      await db.insert(ticketEvents).values({ ticketId: t!.id, actorId: n.actor?.id ?? null, actorName: n.actor?.name ?? (n.source === 'auto' ? 'Sistem' : null), type: 'created', data: { source: n.source, priority } });
      if (t!.assigneeId && t!.assigneeId !== n.actor?.id) {
        notifyLater({ workspaceId: n.workspaceId, type: 'ticket.assigned', userIds: [t!.assigneeId], actorId: n.actor?.id ?? null, title: `Tiket ${ticketNumber(t!.seq)}: ${t!.title}`, body: 'Ditugaskan kepada Anda', link: '/tickets', conversationId: t!.conversationId });
      }
      return t!;
    } catch (err) {
      if (String((err as { cause?: { code?: string } }).cause?.code) !== '23505') throw err; // bentrok nomor → ulangi
    }
  }
  throw new Error('Gagal membuat nomor tiket');
}

/** Dipanggil untuk tiap pesan masuk: buat tiket bila pesan tampak komplain dan belum ada tiket terbuka di percakapan ini. */
export async function maybeAutoTicket(conv: { id: string; workspaceId: string; contactId: string; assigneeId: string | null }, text: string | null | undefined) {
  const hit = detectComplaint(text);
  if (!hit) return null;
  const [c] = await db.select({ name: contacts.name, isGroup: contacts.isGroup }).from(contacts).where(eq(contacts.id, conv.contactId));
  if (c?.isGroup) return null;
  if (!(await settings.get<boolean>(conv.workspaceId, 'ticket.autoCreate'))) return null;
  const open = await db.select({ id: tickets.id, priority: tickets.priority }).from(tickets).where(and(eq(tickets.conversationId, conv.id), inArray(tickets.status, ['open', 'in_progress', 'waiting'])));
  if (open.length) {
    // Eskalasi bila pesan baru lebih mendesak dari tiket yang ada
    const rank = { normal: 0, high: 1, urgent: 2 } as const;
    const cur = open[0]!;
    if (rank[hit.priority] > rank[cur.priority as TicketPriority]) {
      await db.update(tickets).set({ priority: hit.priority, dueAt: await slaDueAt(conv.workspaceId, hit.priority), updatedAt: new Date() }).where(eq(tickets.id, cur.id));
      await db.insert(ticketEvents).values({ ticketId: cur.id, actorName: 'Sistem', type: 'priority', data: { from: cur.priority, to: hit.priority, matched: hit.matched } });
    }
    return null;
  }
  return createTicket({ workspaceId: conv.workspaceId, conversationId: conv.id, contactId: conv.contactId, title: `${hit.priority === 'urgent' ? 'Mendesak: ' : ''}Komplain dari ${c?.name ?? 'pelanggan'}`, description: (text ?? '').slice(0, 1000), category: hit.category, priority: hit.priority, assigneeId: conv.assigneeId, source: 'auto' });
}

export const validStatus = (s: string): s is (typeof TICKET_STATUSES)[number] => (TICKET_STATUSES as readonly string[]).includes(s);
export { isTicketOpen };
