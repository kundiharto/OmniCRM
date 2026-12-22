import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { CalendarDays, AlarmClock, Bell, BellOff, CheckCheck, CircleAlert, ListTodo, Mail, MailOpen, Megaphone, MessageSquare, MoreHorizontal, Server, Settings, ShieldCheck, ShoppingBag, TriangleAlert, Trash2 } from 'lucide-react';
import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { NOTIFICATION_GROUPS, notificationType, type NotificationGroup } from '@omni/shared';
import { api } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useRefreshNotifications, useUnreadCount, type NotificationItem } from '../lib/notifications';
import { toastError, useUi } from '../lib/store';
import { menuItem, Popover, SidePanel } from './layout';
import { Empty, ListSkeleton } from './ui';

/** Pusat notifikasi (ADR-0030): lonceng + badge, daftar dengan filter, aksi per item. */
const GROUP_ICON: Record<NotificationGroup, typeof Bell> = { chat: MessageSquare, sla: CircleAlert, task: ListTodo, calendar: CalendarDays, sales: ShoppingBag, campaign: Megaphone, decision: ShieldCheck, exception: TriangleAlert, system: Server };

export function BellButton({ className, size = 20, label }: { className: string; size?: number; label?: boolean }) {
  const unread = useUnreadCount();
  const open = useUi((s) => s.notificationsOpen);
  const setOpen = useUi((s) => s.setNotificationsOpen);
  return (
    <button type="button" className={className} onClick={() => setOpen(true)} aria-label={unread ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'} aria-expanded={open} title="Notifikasi">
      <span className="relative">
        <Bell size={size} />
        {unread > 0 && (
          <span data-testid="bell-badge" className="absolute -right-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-bold leading-none text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </span>
      {label && <span className="max-w-full truncate">Notifikasi</span>}
    </button>
  );
}

export function NotificationDrawer() {
  const open = useUi((s) => s.notificationsOpen);
  const setOpen = useUi((s) => s.setNotificationsOpen);
  const close = useCallback(() => setOpen(false), [setOpen]);
  if (!open) return null;
  return (
    <SidePanel docked={false} onClose={close} title="Notifikasi">
      <NotificationList onNavigate={close} />
    </SidePanel>
  );
}

export function NotificationsPage() {
  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col border-x border-slate-200 bg-white">
      <h1 className="pt-safe px-4 py-3 text-xl font-semibold">Notifikasi</h1>
      <div className="min-h-0 flex-1">
        <NotificationList />
      </div>
    </div>
  );
}

type Filter = 'unread' | 'all' | 'snoozed';
const FILTERS: [Filter, string][] = [['unread', 'Belum dibaca'], ['all', 'Semua'], ['snoozed', 'Ditunda']];

export function NotificationList({ onNavigate }: { onNavigate?: () => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [group, setGroup] = useState('');
  const navigate = useNavigate();
  const refresh = useRefreshNotifications();
  const unread = useUnreadCount();
  const list = useInfiniteQuery({
    queryKey: ['notifications', 'list', filter, group],
    queryFn: ({ pageParam }) => api<{ items: NotificationItem[]; next: string | null }>(`/notifications?filter=${filter}${group ? `&group=${group}` : ''}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 0,
  });
  const act = useMutation({
    mutationFn: (p: { path: string; method?: string; body?: unknown; done?: string }) => api(p.path, { method: p.method ?? 'POST', body: p.body }),
    onSuccess: (_r, p) => {
      refresh();
      if (p.done) useUi.getState().toast(p.done, 'info');
    },
    onError: toastError,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const openItem = (n: NotificationItem) => {
    if (!n.readAt) act.mutate({ path: '/notifications/read', body: { ids: [n.id] } });
    if (n.link) {
      navigate(n.link);
      onNavigate?.();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2">
        <div role="tablist" aria-label="Saring notifikasi" className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
          {FILTERS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} className={`rounded-md px-2.5 py-1 max-md:min-h-9 ${filter === k ? 'bg-white font-medium shadow-sm' : 'text-slate-500'}`}>
              {l}
              {k === 'unread' && unread > 0 && ` (${unread})`}
            </button>
          ))}
        </div>
        <select className="input w-auto flex-1 basis-28 py-1 text-xs" aria-label="Jenis notifikasi" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">Semua jenis</option>
          {Object.entries(NOTIFICATION_GROUPS).map(([k, l]) => (
            <option key={k} value={k}>{l}</option>
          ))}
        </select>
        <div className="ml-auto flex">
          <button className="btn-ghost p-2" aria-label="Tandai semua dibaca" title="Tandai semua dibaca" disabled={!unread} onClick={() => act.mutate({ path: '/notifications/read', body: { all: true, ...(group ? { group } : {}) } })}>
            <CheckCheck size={18} />
          </button>
          <Link to="/settings/notifications" onClick={onNavigate} className="btn-ghost p-2" aria-label="Pengaturan notifikasi" title="Pengaturan notifikasi">
            <Settings size={18} />
          </Link>
        </div>
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        {list.isLoading && <ListSkeleton rows={6} avatar />}
        {list.isSuccess && !items.length && <Empty icon={<Bell size={36} />} title={filter === 'unread' ? 'Semua sudah dibaca' : 'Belum ada notifikasi'} />}
        {list.isError && <p className="p-4 text-sm text-red-600">Gagal memuat notifikasi.</p>}
        <ul className="divide-y divide-slate-100">
          {items.map((n) => {
            const def = notificationType(n.type);
            const Icon = GROUP_ICON[def.group];
            const urgent = n.priority === 'urgent';
            return (
              <li key={n.id} className={`flex items-start ${n.readAt ? '' : 'bg-indigo-50/60'}`}>
                <button type="button" className="flex min-w-0 flex-1 gap-3 py-3 pl-3 text-left hover:bg-slate-50" onClick={() => openItem(n)}>
                  <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${urgent ? 'bg-red-100 text-red-600' : n.priority === 'low' ? 'bg-slate-100 text-slate-400' : 'bg-indigo-100 text-indigo-600'}`}>
                    <Icon size={15} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block break-words text-sm ${n.readAt ? 'text-slate-600' : 'font-semibold text-slate-900'}`}>
                      {n.title}
                      {n.count > 1 && <span className="ml-1.5 rounded-full bg-slate-200 px-1.5 text-[10px] font-bold text-slate-700">{n.count}×</span>}
                    </span>
                    {n.body && <span className="line-clamp-2 block break-words text-xs text-slate-500">{n.body}</span>}
                    <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-slate-400">
                      <span>{relativeTime(n.updatedAt)}</span>
                      <span>{def.label}</span>
                      {urgent && <span className="font-medium text-red-600">Mendesak</span>}
                      {n.snoozedUntil && new Date(n.snoozedUntil) > new Date() && <span>Ditunda s.d. {new Date(n.snoozedUntil).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' })}</span>}
                    </span>
                  </span>
                </button>
                <Popover title="Aksi notifikasi" className="m-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100" trigger={<MoreHorizontal size={16} />}>
                  {(done) => {
                    const run = (p: Parameters<typeof act.mutate>[0]) => (done(), act.mutate(p));
                    const mute = (kind: string, targetId: string, what: string) => (
                      <button className={menuItem} onClick={() => run({ path: '/notifications/mutes', body: { kind, targetId }, done: `${what} dibisukan. Buka lagi di Pengaturan → Notifikasi.` })}>
                        <BellOff size={14} /> Bisukan {what.toLowerCase()}
                      </button>
                    );
                    return (
                      <>
                        {n.readAt ? (
                          <button className={menuItem} onClick={() => run({ path: `/notifications/${n.id}/unread` })}>
                            <Mail size={14} /> Tandai belum dibaca
                          </button>
                        ) : (
                          <>
                            <button className={menuItem} onClick={() => run({ path: '/notifications/read', body: { ids: [n.id] } })}>
                              <MailOpen size={14} /> Tandai dibaca
                            </button>
                            {n.snoozedUntil ? (
                              <button className={menuItem} onClick={() => run({ path: `/notifications/${n.id}/snooze`, body: { minutes: 0 } })}>
                                <AlarmClock size={14} /> Batalkan tunda
                              </button>
                            ) : (
                              ([[60, '1 jam'], [180, '3 jam'], [1440, 'besok']] as const).map(([minutes, l]) => (
                                <button key={minutes} className={menuItem} onClick={() => run({ path: `/notifications/${n.id}/snooze`, body: { minutes } })}>
                                  <AlarmClock size={14} /> Tunda {l}
                                </button>
                              ))
                            )}
                          </>
                        )}
                        {n.conversationId && mute('conversation', n.conversationId, 'Percakapan')}
                        {n.contactId && mute('contact', n.contactId, 'Kontak')}
                        {n.channelId && mute('channel', n.channelId, 'Channel')}
                        <button className={`${menuItem} text-red-600`} onClick={() => run({ path: `/notifications/${n.id}`, method: 'DELETE' })}>
                          <Trash2 size={14} /> Hapus
                        </button>
                      </>
                    );
                  }}
                </Popover>
              </li>
            );
          })}
        </ul>
        {list.hasNextPage && (
          <div className="p-3 text-center">
            <button className="btn-outline text-xs" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? 'Memuat…' : 'Muat lebih lama'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
