import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Server, type Socket } from 'socket.io';
import { conversations } from '@omni/db';
import { WS, type ViewerInfo } from '@omni/shared';
import {
  SESSION_COOKIE,
  can,
  loadAccessibleConversation,
  loadUserAccess,
  userFromToken,
  visibleChannelIds,
  type AuthUser,
} from './auth.ts';
import { db, io, log, redis, setIo } from './context.ts';
import { maskPayload } from './services/masking.ts';
import { forwardTyping } from './services/presence.ts';
import { assigneeInScope } from './services/scope.ts';
import { markSeen } from './services/notifications.ts';

/**
 * Room Socket.IO:
 *  - user:{id}        → notifikasi pribadi
 *  - ws:{workspaceId} → event level workspace (status channel, QR)
 *  - ch:{channelId}   → percakapan & pesan di channel tsb. (peran tanpa batasan cakupan)
 *  - chr:{channelId}  → peran dengan cakupan data / penyamaran: event disaring per socket (ADR-0027)
 *  - wsadmin:{wsId}   → semua channel + bisikan (izin inbox.whisper tanpa batasan)
 *  - conv:{id}        → collision detection (siapa melihat/mengetik)
 */
export const rooms = {
  user: (id: string) => `user:${id}`,
  ws: (id: string) => `ws:${id}`,
  wsAdmin: (id: string) => `wsadmin:${id}`,
  channel: (id: string) => `ch:${id}`,
  restricted: (id: string) => `chr:${id}`,
  conv: (id: string) => `conv:${id}`,
};

const presenceKey = (userId: string) => `presence:${userId}`;
const viewersKey = (convId: string) => `viewers:${convId}`;

export function emitToChannel(workspaceId: string, channelId: string, event: string, data: unknown) {
  io().to([rooms.channel(channelId), rooms.wsAdmin(workspaceId)]).emit(event, data);
  if (io().sockets.adapter.rooms.get(rooms.restricted(channelId))?.size) {
    void emitRestricted(channelId, event, data).catch((err) => log.warn({ err }, 'emit terbatas gagal'));
  }
}

async function emitRestricted(channelId: string, event: string, data: unknown) {
  const d = data as { id?: string; conversationId?: string };
  const convId = d.conversationId ?? d.id;
  if (!convId) return;
  const [conv] = await db.select({ assigneeId: conversations.assigneeId }).from(conversations).where(eq(conversations.id, convId));
  if (!conv) return;
  for (const socketId of io().sockets.adapter.rooms.get(rooms.restricted(channelId)) ?? []) {
    const socket = io().sockets.sockets.get(socketId);
    const user = socket?.data.user as AuthUser | undefined;
    if (!socket || !user) continue;
    if (await assigneeInScope(user, conv.assigneeId)) socket.emit(event, maskPayload(data, user.masked));
    // Dialihkan keluar cakupan → hapus dari daftar di layar
    else if (event === WS.conversationUpsert) socket.emit('conversation:removed', { id: convId });
  }
}

const isRestricted = (u: AuthUser) => u.masked.size > 0 || u.dataScope !== 'workspace';

async function joinAccessRooms(socket: Socket, user: AuthUser) {
  for (const room of [...socket.rooms]) if (/^(ch|chr|wsadmin):/.test(room)) await socket.leave(room);
  if (!can(user, 'inbox.view') || user.pending) return;
  if (!isRestricted(user) && user.channelAccess === 'all' && can(user, 'inbox.whisper')) {
    await socket.join(rooms.wsAdmin(user.workspaceId));
    return;
  }
  const room = isRestricted(user) ? rooms.restricted : rooms.channel;
  await socket.join((await visibleChannelIds(user)).map(room));
}

/** Setelah peran, divisi, atau keanggotaan channel berubah: hitung ulang room socket yang sedang terhubung. */
export async function refreshAccess(workspaceId: string, userIds?: string[]) {
  for (const socket of io().sockets.sockets.values()) {
    const old = socket.data.user as AuthUser | undefined;
    if (!old || old.workspaceId !== workspaceId || (userIds && !userIds.includes(old.id))) continue;
    const user = await loadUserAccess(old.id, workspaceId);
    if (!user) {
      socket.disconnect(true);
      continue;
    }
    socket.data.user = user;
    await joinAccessRooms(socket, user);
    socket.emit('access:changed');
  }
}

export function disconnectUser(userId: string) {
  io().in(rooms.user(userId)).disconnectSockets(true);
}

export function emitToWorkspace(workspaceId: string, event: string, data: unknown) {
  io().to(rooms.ws(workspaceId)).emit(event, data);
}

export async function isUserOnline(userId: string) {
  return (await redis.scard(presenceKey(userId))) > 0;
}

async function broadcastViewers(convId: string) {
  const raw = await redis.hgetall(viewersKey(convId));
  const viewers: ViewerInfo[] = Object.entries(raw).map(([userId, v]) => {
    const parsed = JSON.parse(v) as { name: string; typing: boolean };
    return { userId, name: parsed.name, typing: parsed.typing };
  });
  io().to(rooms.conv(convId)).emit(WS.viewers, { conversationId: convId, viewers });
}

async function leaveConversation(socket: Socket, user: AuthUser) {
  const current = socket.data.viewing as string | undefined;
  if (!current) return;
  socket.data.viewing = undefined;
  await socket.leave(rooms.conv(current));
  // User yang sama bisa membuka chat yang sama di dua tab: hapus hanya bila tidak ada socket lain.
  const others = (await io().in(rooms.conv(current)).fetchSockets()).some((s) => s.data.userId === user.id);
  if (!others) await redis.hdel(viewersKey(current), user.id);
  await broadcastViewers(current);
}

export async function setupRealtime(app: FastifyInstance) {
  const server = new Server(app.server, { path: '/socket.io', serveClient: false });
  setIo(server);

  // Server tunggal di MVP: bersihkan sisa presence/viewers dari proses sebelumnya.
  for (const pattern of ['presence:*', 'viewers:*']) {
    const keys = await redis.keys(pattern);
    if (keys.length) await redis.del(...keys);
  }

  server.use(async (socket, next) => {
    try {
      const cookies = app.parseCookie(socket.handshake.headers.cookie ?? '');
      const user = await userFromToken(cookies[SESSION_COOKIE]);
      if (!user || user.pending) return next(new Error('unauthorized'));
      socket.data.user = user;
      socket.data.userId = user.id;
      next();
    } catch (err) {
      next(err as Error);
    }
  });

  server.on('connection', (socket) => {
    socket.data.visible = socket.handshake.auth?.visible !== false;
    const user = socket.data.user as AuthUser;

    // Semua handler didaftarkan secara sinkron (agar event yang dikirim tepat saat connect tidak hilang)
    // lalu dijalankan berurutan per socket lewat satu antrian promise (agar view A→B cepat tidak balapan).
    let chain: Promise<unknown> = Promise.resolve();
    const serial = (fn: () => Promise<unknown>) => {
      chain = chain.then(fn).catch((err) => log.error({ err }, 'handler socket gagal'));
    };

    serial(async () => {
      await socket.join([rooms.user(user.id), rooms.ws(user.workspaceId)]);
      await joinAccessRooms(socket, user);
      await redis.sadd(presenceKey(user.id), socket.id);
      server.to(rooms.ws(user.workspaceId)).emit(WS.presence, { userId: user.id, online: true });
    });

    socket.on(WS.view, (convId: unknown) =>
      serial(async () => {
        if (typeof convId !== 'string') return;
        try {
          await loadAccessibleConversation(socket.data.user as AuthUser, convId); // hanya yang berhak boleh masuk room percakapan
        } catch {
          return;
        }
        await leaveConversation(socket, user);
        socket.data.viewing = convId;
        await socket.join(rooms.conv(convId));
        if (socket.data.visible !== false) await markSeen(user.id, convId);
        await redis.hset(viewersKey(convId), user.id, JSON.stringify({ name: user.name, typing: false }));
        void import('./routes/whatsapp.ts').then((m) => m.subscribePresence(convId)).catch(() => undefined);
        await redis.expire(viewersKey(convId), 3600);
        await broadcastViewers(convId);
      }),
    );

    socket.on(WS.leave, () => serial(() => leaveConversation(socket, user)));

    // Tab tersembunyi tidak dianggap "sedang melihat" → notifikasi tetap dikirim (ADR-0030)
    socket.on(WS.visibility, (visible: unknown) =>
      serial(async () => {
        socket.data.visible = visible !== false;
        if (socket.data.visible && socket.data.viewing) await markSeen(user.id, socket.data.viewing as string);
      }),
    );

    socket.on(WS.typingSet, (payload: { conversationId: string; typing: boolean }) =>
      serial(async () => {
        if (!payload || socket.data.viewing !== payload.conversationId) return;
        await redis.hset(
          viewersKey(payload.conversationId),
          user.id,
          JSON.stringify({ name: user.name, typing: !!payload.typing }),
        );
        await broadcastViewers(payload.conversationId);
        await forwardTyping(payload.conversationId, !!payload.typing).catch(() => undefined);
      }),
    );

    socket.on('disconnect', () =>
      serial(async () => {
        await leaveConversation(socket, user);
        await redis.srem(presenceKey(user.id), socket.id);
        if (!(await isUserOnline(user.id))) {
          server.to(rooms.ws(user.workspaceId)).emit(WS.presence, { userId: user.id, online: false });
        }
      }),
    );
  });

  return server;
}
