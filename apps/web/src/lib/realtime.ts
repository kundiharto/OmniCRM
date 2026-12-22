import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io, type Socket } from 'socket.io-client';
import { WS, type InboxFilter, type NotificationEvent, type ViewerInfo } from '@omni/shared';
import type { Channel, Conversation, Me, Message } from './api';
import { browserPopup, playSound } from './notifications';
import { useUi } from './store';

let socket: Socket | undefined;
export const getSocket = () => socket;

export interface ConversationListKey {
  filter: InboxFilter;
  channelId?: string;
  q?: string;
}

export function matchesFilter(c: Conversation, key: ConversationListKey, meId: string) {
  if (key.channelId && c.channel.id !== key.channelId) return false;
  if (key.filter === 'spam') return !!c.quarantined;
  if (c.quarantined) return false;
  const snoozed = (c.snoozedUntil && new Date(c.snoozedUntil).getTime() > Date.now()) || !!c.snoozeUntilReply;
  if (key.filter === 'snoozed') return snoozed;
  if (snoozed && key.filter !== 'resolved') return false;
  switch (key.filter) {
    case 'unassigned':
      return !c.assignee && c.status !== 'resolved';
    case 'mine':
      return c.assignee?.id === meId && c.status !== 'resolved';
    case 'ai':
      return c.handledBy === 'ai' && c.status !== 'resolved';
    case 'resolved':
      return c.status === 'resolved';
    default:
      return c.status !== 'resolved';
  }
}

function upsertConversation(qc: QueryClient, conv: Conversation, meId: string) {
  for (const [queryKey, list] of qc.getQueriesData<Conversation[]>({ queryKey: ['conversations'] })) {
    const key = queryKey[1] as ConversationListKey | undefined;
    if (!list || !key) continue;
    if (key.q) {
      void qc.invalidateQueries({ queryKey });
      continue;
    }
    const rest = list.filter((c) => c.id !== conv.id);
    const next = matchesFilter(conv, key, meId) ? [conv, ...rest] : rest;
    next.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    qc.setQueryData(queryKey, next);
  }
  qc.setQueryData(['conversation', conv.id], conv);
}

let countsTimer: ReturnType<typeof setTimeout> | undefined;
function refreshCounts(qc: QueryClient) {
  clearTimeout(countsTimer);
  countsTimer = setTimeout(() => qc.invalidateQueries({ queryKey: ['counts'] }), 400);
}

export function appendMessage(qc: QueryClient, msg: Message) {
  qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => {
    if (!prev) return prev;
    if (prev.some((m) => m.id === msg.id)) return prev;
    return [...prev, msg];
  });
}

/** Satu koneksi Socket.IO per sesi login; event diterjemahkan ke cache React Query. */
export function useRealtime(me: Me | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!me) return;
    const s = io({ path: '/socket.io', withCredentials: true, transports: ['websocket', 'polling'], auth: (cb) => cb({ visible: document.visibilityState === 'visible' }) });
    socket = s;
    const ui = useUi.getState();

    s.on(WS.conversationUpsert, (conv: Conversation) => {
      upsertConversation(qc, conv, me.id);
      refreshCounts(qc);
    });
    s.on(WS.messageNew, (msg: Message) => appendMessage(qc, msg));
    s.on(WS.messageUpdate, (u: Pick<Message, 'id' | 'conversationId' | 'deliveryStatus' | 'error'>) => {
      qc.setQueryData<Message[]>(['messages', u.conversationId], (prev) =>
        prev?.map((m) => (m.id === u.id ? { ...m, deliveryStatus: u.deliveryStatus, error: u.error } : m)),
      );
    });
    s.on('message:removed', (p: { id: string; conversationId: string }) => qc.setQueryData<Message[]>(['messages', p.conversationId], (prev) => prev?.filter((x) => x.id !== p.id)));
    s.on('conversation:removed', () => void qc.invalidateQueries({ queryKey: ['conversations'] }));
    s.on(WS.messageChanged, (msg: Message) => {
      qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => prev?.map((m) => (m.id === msg.id ? msg : m)));
    });
    s.on(WS.viewers, (p: { conversationId: string; viewers: ViewerInfo[] }) => ui.setViewers(p.conversationId, p.viewers));
    s.on(WS.channelLive, (p: Partial<Channel> & { channelId: string; qr?: string | null; status?: string; detail?: string | null }) => {
      if ('qr' in p) ui.setQr(p.channelId, p.qr ?? null);
      if (p.status) {
        qc.setQueryData<Channel[]>(['channels'], (prev) =>
          prev?.map((c) =>
            c.id === p.channelId
              ? { ...c, connStatus: p.status!, connDetail: p.detail ?? null, displayIdentifier: p.displayIdentifier ?? c.displayIdentifier }
              : c,
          ),
        );
      }
    });
    s.on(WS.presence, () => qc.invalidateQueries({ queryKey: ['users'] }));
    s.on(WS.aiSuggestions, (p: { conversationId: string }) => {
      qc.setQueryData(['ai-suggestions', p.conversationId], p);
    });
    const syncNotifications = () => void qc.invalidateQueries({ queryKey: ['notifications'] });
    s.on(WS.notification, (e: NotificationEvent) => {
      syncNotifications();
      void qc.invalidateQueries({ queryKey: ['tasks'] });
      if (!e.alert) return;
      const n = e.notification;
      ui.toast(n.body ? `${n.title} — ${n.body.slice(0, 120)}` : n.title, 'info', n.link ?? undefined);
      if (e.sound) playSound(n.priority === 'urgent');
      void browserPopup(e);
    });
    s.on(WS.notificationSync, syncNotifications);
    const reportVisibility = () => s.emit(WS.visibility, document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', reportVisibility);
    // Peran/divisi/channel berubah → muat ulang izin & data yang terlihat
    s.on('access:changed', () => void qc.invalidateQueries());
    s.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') void qc.invalidateQueries({ queryKey: ['me'] });
    });
    s.on('contact:update', (p: { id: string }) => qc.invalidateQueries({ queryKey: ['contact', p.id] }));
    s.on('connect', () => {
      reportVisibility();
      syncNotifications();
      // Setelah reconnect, sinkronkan ulang data yang mungkin terlewat
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      void qc.invalidateQueries({ queryKey: ['messages'] });
    });

    return () => {
      document.removeEventListener('visibilitychange', reportVisibility);
      s.disconnect();
      socket = undefined;
    };
  }, [me?.id, qc]);
}
