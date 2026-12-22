/**
 * Pesan ke pelanggan seputar booking (ADR-0032): konfirmasi, perubahan, pembatalan, pengingat H-24 & H-1.
 * Teks deterministik; satu jalur kirim (`sendMessage`) sehingga jendela 24 jam & channel Simulator berlaku sama.
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import { bookings, channels, contacts, conversations, eventTypes, messageTemplates } from '@omni/db';
import { CHANNEL_CAPABILITIES, formatWhen, mapsLinks, salutationOf } from '@omni/shared';
import { db, log, settings } from '../context.ts';
import { manageUrl } from './booking-token.ts';
import { ensureConversation } from './conversation-start.ts';
import { replyWindow, sendMessage } from './outbound.ts';

export type BookingMessageKind = 'confirm' | 'changed' | 'cancelled' | 'h24' | 'h1';
export type SendOutcome = { sent: true; conversationId: string } | { sent: false; reason: 'opt_out' | 'no_channel' | 'no_contact' };

type Booking = typeof bookings.$inferSelect;

const HEADLINE: Record<BookingMessageKind, string> = {
  confirm: 'jadwal Anda sudah terkonfirmasi ✅',
  changed: 'jadwal Anda berubah. Berikut yang terbaru:',
  cancelled: 'jadwal berikut sudah dibatalkan:',
  h24: 'mengingatkan jadwal Anda besok:',
  h1: 'jadwal Anda sekitar 1 jam lagi:',
};

export function bookingText(kind: BookingMessageKind, b: Booking, contact: { name: string | null; salutation: string | null; customAttrs: Record<string, unknown> }, headlines: Record<BookingMessageKind, string> = HEADLINE) {
  // Halaman umum tanpa verifikasi: pesan atas nama bisnis tidak boleh memuat teks ketikan pengunjung (nama/alamat)
  const untrusted = b.source === 'public';
  const hello = untrusted ? 'Halo' : `Halo ${salutationOf(contact)} ${contact.name ?? ''}`.trim();
  const lines = [`${hello}, ${headlines[kind]}`, '', `*${b.title}*`, formatWhen(b.startsAt.getTime(), b.timezone)];
  if (kind === 'cancelled') return lines.join('\n');
  if (b.meetingUrl) lines.push(`Tautan rapat: ${b.meetingUrl}`);
  if (!untrusted && b.kind !== 'online' && b.locationText) {
    lines.push(`Lokasi: ${b.locationText}`);
    const maps = mapsLinks({ latitude: b.latitude, longitude: b.longitude, address: b.locationText });
    if (maps) lines.push(maps.google);
  }
  lines.push('', `Ubah jadwal atau batalkan: ${manageUrl(b)}`);
  return lines.join('\n');
}

/**
 * Urutan: percakapan booking → percakapan terakhir lain → email. Di luar jendela 24 jam dipakai template
 * (bila jenis acara punya), selain itu lanjut ke kandidat berikutnya. Chat WA baru tidak pernah dibuat otomatis.
 */
export async function sendBookingMessage(bookingId: string, kind: BookingMessageKind): Promise<SendOutcome> {
  const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  if (!b?.contactId) return { sent: false, reason: 'no_contact' };
  const [contact] = await db.select().from(contacts).where(and(eq(contacts.id, b.contactId), isNull(contacts.deletedAt), isNull(contacts.anonymizedAt)));
  if (!contact || contact.isGroup) return { sent: false, reason: 'no_contact' };
  if (contact.consentStatus === 'opted_out') return { sent: false, reason: 'opt_out' };
  const [type] = b.eventTypeId ? await db.select().from(eventTypes).where(eq(eventTypes.id, b.eventTypeId)) : [];
  const [template] = type?.reminderTemplateId ? await db.select().from(messageTemplates).where(eq(messageTemplates.id, type.reminderTemplateId)) : [];

  const rows = await db
    .select({ conv: conversations, type: channels.type })
    .from(conversations)
    .innerJoin(channels, eq(channels.id, conversations.channelId))
    .where(and(eq(conversations.contactId, contact.id), eq(conversations.workspaceId, b.workspaceId), eq(conversations.quarantined, false), isNull(conversations.deletedAt), eq(channels.active, true)))
    .orderBy(desc(conversations.lastMessageAt))
    .limit(10);
  rows.sort((x, y) => Number(y.conv.id === b.conversationId) - Number(x.conv.id === b.conversationId));

  const headlines = {
    confirm: await settings.get<string>(b.workspaceId, 'booking.msgConfirm'),
    changed: await settings.get<string>(b.workspaceId, 'booking.msgChanged'),
    cancelled: await settings.get<string>(b.workspaceId, 'booking.msgCancelled'),
    h24: await settings.get<string>(b.workspaceId, 'booking.msgH24'),
    h1: await settings.get<string>(b.workspaceId, 'booking.msgH1'),
  } satisfies Record<BookingMessageKind, string>;
  const text = bookingText(kind, b, contact, headlines);
  const meta = { meta: { booking: { id: b.id, kind } } };
  const deliver = async (conv: typeof conversations.$inferSelect, channelType: (typeof rows)[number]['type']): Promise<boolean> => {
    try {
      if (replyWindow(conv, channelType).open) await sendMessage({ type: 'system' }, conv, { body: text }, meta);
      else if (CHANNEL_CAPABILITIES[channelType].templates && template?.channelId === conv.channelId && template.status === 'APPROVED' && kind !== 'cancelled') {
        await sendMessage({ type: 'system' }, conv, { template: { id: template.id, params: [b.source === 'public' ? 'Pelanggan' : (contact.name ?? 'Pelanggan'), b.title, formatWhen(b.startsAt.getTime(), b.timezone)] } }, meta);
      } else return false;
      return true;
    } catch (err) {
      log.warn({ err, booking: b.id }, 'pesan booking gagal di satu channel');
      return false;
    }
  };
  for (const r of rows) if (await deliver(r.conv, r.type)) return { sent: true, conversationId: r.conv.id };

  if (contact.email) {
    const [mail] = await db.select().from(channels).where(and(eq(channels.workspaceId, b.workspaceId), eq(channels.type, 'email'), eq(channels.active, true))).limit(1);
    if (mail) {
      const { conv } = await ensureConversation(b.workspaceId, mail, { contactId: contact.id }, { assigneeId: b.hostUserId, source: 'booking' });
      if (await deliver(conv, 'email')) return { sent: true, conversationId: conv.id };
    }
  }
  return { sent: false, reason: 'no_channel' };
}
