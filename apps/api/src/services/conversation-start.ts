import { Queue, QueueEvents } from 'bullmq';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { contactIdentities, contacts, conversations, channels } from '@omni/db';
import { QUEUES } from '@omni/shared';
import { HttpError, bullConnection, db } from '../context.ts';
import { normalizePhone } from '../routes/contacts.ts';

const rpcQueue = new Queue(QUEUES.waRpc, { connection: bullConnection, defaultJobOptions: { removeOnComplete: true, removeOnFail: true } });
const rpcEvents = new QueueEvents(QUEUES.waRpc, { connection: bullConnection.duplicate() });

/** RPC API → gateway WhatsApp (cek nomor, daftar grup). */
export async function waRpc<T>(data: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  const job = await rpcQueue.add(String(data.type), data);
  try {
    return (await job.waitUntilFinished(rpcEvents, timeoutMs)) as T;
  } catch (err) {
    throw new HttpError(503, `Gateway WhatsApp: ${(err as Error).message}`);
  }
}

export const checkWhatsApp = (channelId: string, phone: string) => waRpc<{ exists: boolean; jid?: string }>({ type: 'check', channelId, phone });

/** Saluran yang tidak mengizinkan bisnis memulai chat ke pengguna baru (aturan platform). */
export const REPLY_ONLY = new Set(['telegram', 'messenger', 'instagram']);

type ChannelRow = typeof channels.$inferSelect;

/**
 * Cari/buat kontak + identitas + percakapan untuk mengirim ke seseorang lewat channel tertentu.
 * Dipakai oleh "percakapan baru", kampanye, dan sequence (satu jalur, aturan sama).
 */
export async function ensureConversation(
  workspaceId: string,
  channel: Pick<ChannelRow, 'id' | 'type' | 'name' | 'aiDefaultMode'>,
  body: { contactId?: string; phone?: string; email?: string; name?: string },
  opts: { assigneeId?: string | null; source?: string } = {},
) {
    let contact = body.contactId
      ? (await db.select().from(contacts).where(and(eq(contacts.id, body.contactId), eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId))))[0]
      : undefined;
    if (body.contactId && !contact) throw new HttpError(404, 'Kontak tidak ditemukan');

    // Identitas yang sudah ada di channel ini → cukup buka percakapannya
    let identity = contact
      ? (await db.select().from(contactIdentities).where(and(eq(contactIdentities.contactId, contact.id), eq(contactIdentities.channelId, channel.id))))[0]
      : undefined;

    if (!identity) {
      if (REPLY_ONLY.has(channel.type)) {
        throw new HttpError(400, `${channel.name}: platform ini tidak mengizinkan bisnis memulai chat ke orang yang belum pernah menghubungi lebih dulu.`);
      }
      let identifier: string;
      let replyAddress: string;
      let phone: string | null = null;
      let email: string | null = null;
      if (channel.type === 'email') {
        email = (body.email ?? contact?.email ?? '').toLowerCase();
        if (!email) throw new HttpError(400, 'Alamat email wajib diisi');
        identifier = replyAddress = email;
      } else {
        phone = normalizePhone(body.phone ?? contact?.phone);
        if (!phone) throw new HttpError(400, 'Nomor telepon tidak valid (contoh: 0812… atau 62812…)');
        identifier = phone;
        replyAddress = phone;
        if (channel.type === 'wa_baileys') {
          const r = await checkWhatsApp(channel.id, phone);
          // Simpan hasil cek untuk saluran cadangan (ADR-0031)
          if (contact) await db.execute(sql`insert into contact_insights (contact_id, workspace_id, wa_status) values (${contact.id}, ${workspaceId}, ${r.exists ? 'ok' : 'none'}) on conflict (contact_id) do update set wa_status = excluded.wa_status`);
          if (!r.exists) throw new HttpError(400, `Nomor +${phone} tidak terdaftar di WhatsApp`);
          replyAddress = r.jid!;
        }
      }
      if (!contact) {
        // Unifikasi: pakai kontak yang sudah ada dengan nomor/email sama (ADR-0006)
        [contact] = await db
          .select()
          .from(contacts)
          .where(and(eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), phone ? eq(contacts.phone, phone) : sql`lower(${contacts.email}) = ${email}`))
          .orderBy(sql`${contacts.deletedAt} is not null`, contacts.createdAt)
          .limit(1);
        if (!contact) {
          [contact] = await db.insert(contacts).values({ workspaceId: workspaceId, name: body.name || null, phone, email, source: opts.source ?? 'outbound' }).returning();
        }
      }
      // Identitas mungkin sudah ada untuk nomor ini (mis. kontak lain) — pakai yang ada
      [identity] = await db
        .insert(contactIdentities)
        .values({ workspaceId: workspaceId, contactId: contact!.id, channelId: channel.id, identifier, replyAddress })
        .onConflictDoNothing()
        .returning();
      identity ??= (await db.select().from(contactIdentities).where(and(eq(contactIdentities.channelId, channel.id), eq(contactIdentities.identifier, identifier))))[0];
    }


  await db
    .insert(conversations)
    .values({ workspaceId, channelId: channel.id, contactId: identity!.contactId, identityId: identity!.id, aiMode: channel.aiDefaultMode, assigneeId: opts.assigneeId ?? null, handledBy: opts.assigneeId ? 'human' : 'none' })
    .onConflictDoNothing();
  const [conv] = await db.select().from(conversations).where(and(eq(conversations.channelId, channel.id), eq(conversations.identityId, identity!.id)));
  if (!conv) throw new Error('Percakapan gagal dibuat');
  const [c] = await db.select().from(contacts).where(eq(contacts.id, identity!.contactId));
  return { conv, contact: c!, identity: identity! };
}
