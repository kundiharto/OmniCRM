import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { assignmentLog, contactIdentities, contacts, conversations } from '@omni/db';
import { QUEUES, WS } from '@omni/shared';
import { visibleChannelIds, requirePerm, loadAccessibleConversation } from '../auth.ts';
import { HttpError, bullConnection, db } from '../context.ts';
import { emitToChannel } from '../realtime.ts';
import { getChannel } from '../services/ingest.ts';
import { sendFromAgent } from '../services/outbound.ts';
import { conversationView } from '../views.ts';
import { ensureConversation } from '../services/conversation-start.ts';
import { markActor } from '../services/notifications.ts';

export async function startConversationRoutes(app: FastifyInstance) {
  app.post('/conversations/start', async (req) => {
    const me = requirePerm(req, 'inbox.start');
    const body = z
      .object({
        channelId: z.string(),
        contactId: z.string().optional(),
        phone: z.string().max(30).optional(),
        email: z.email().optional(),
        name: z.string().max(120).optional(),
        subject: z.string().max(200).optional(),
        message: z.string().max(4096).optional(),
        template: z.object({ id: z.string(), params: z.array(z.string().max(1024)).max(20).optional() }).optional(),
        force: z.boolean().default(false),
      })
      .parse(req.body);
    if (!(await visibleChannelIds(me)).includes(body.channelId)) throw new HttpError(403, 'Anda bukan anggota channel ini');
    const channel = await getChannel(body.channelId);
    if (!channel) throw new HttpError(404, 'Channel tidak ditemukan');

    const { conv: found, contact } = await ensureConversation(me.workspaceId, channel, body, { assigneeId: me.id });
    await markActor('conversations', found.id, me.id);
    if (contact?.consentStatus === 'opted_out' && body.message && !body.force) {
      throw new HttpError(409, 'Kontak ini sudah berhenti berlangganan (STOP). Kirim hanya bila ini pesan layanan yang diminta pelanggan — centang "tetap kirim".');
    }

    const conv = found;
    if (conv.assigneeId && conv.assigneeId !== me.id) await loadAccessibleConversation(me, conv.id);
    if (conv.status === 'resolved' || !conv.assigneeId) {
      await db.update(conversations).set({ status: 'open', assigneeId: sql`coalesce(${conversations.assigneeId}, ${me.id}::uuid)` }).where(eq(conversations.id, conv.id));
      if (!conv.assigneeId) await db.insert(assignmentLog).values({ conversationId: conv.id, toUserId: me.id, reason: 'manual', actorId: me.id });
    }
    if (body.subject && channel.type === 'email') {
      await db.update(conversations).set({ meta: sql`${conversations.meta} || ${JSON.stringify({ subject: body.subject })}::jsonb` }).where(eq(conversations.id, conv.id));
    }

    const [fresh] = await db.select().from(conversations).where(eq(conversations.id, conv.id));
    if (body.template || body.message?.trim()) {
      await sendFromAgent(me, fresh!, body.template ? { template: body.template } : { body: body.message });
    }
    const view = await conversationView(conv.id);
    emitToChannel(me.workspaceId, channel.id, WS.conversationUpsert, view);
    return { conversationId: conv.id };
  });
}
