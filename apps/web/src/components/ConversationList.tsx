import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Inbox, MessageSquarePlus, Search } from 'lucide-react';
import { NewConversationModal } from './NewConversation';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { InboxFilter } from '@omni/shared';
import { api, can, type Channel, type Conversation, type Me } from '../lib/api';
import { hint } from '@omni/shared';
import { toastError, useUi } from '../lib/store';
import { displayName, relativeTime } from '../lib/format';
import type { ConversationListKey } from '../lib/realtime';
import { Avatar, Empty, ListSkeleton } from './ui';

const FILTERS: { id: InboxFilter; label: string; countKey?: 'unassigned' | 'mine' | 'ai' }[] = [
  { id: 'mine', label: 'Milik Saya', countKey: 'mine' },
  { id: 'unassigned', label: 'Belum Diambil', countKey: 'unassigned' },
  { id: 'ai', label: 'AI', countKey: 'ai' },
  { id: 'all', label: 'Semua' },
  { id: 'resolved', label: 'Selesai' },
  { id: 'snoozed', label: '⏰ Ditunda' },
  { id: 'spam', label: '🛡 Spam' },
];

export function ConversationList({
  me,
  listKey,
  onChange,
  activeId,
  className = '',
}: {
  me: Me;
  listKey: ConversationListKey;
  onChange: (k: ConversationListKey) => void;
  activeId?: string;
  className?: string;
}) {
  const [search, setSearch] = useState(listKey.q ?? '');
  const [newOpen, setNewOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      if ((listKey.q ?? '') !== search) onChange({ ...listKey, q: search || undefined });
    }, 300);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const counts = useQuery({
    queryKey: ['counts'],
    queryFn: () => api<{ unassigned: number; mine: number; ai: number }>('/conversations/counts'),
  });
  const list = useQuery({
    queryKey: ['conversations', listKey],
    queryFn: () => {
      const p = new URLSearchParams({ filter: listKey.filter });
      if (listKey.channelId) p.set('channelId', listKey.channelId);
      if (listKey.q) p.set('q', listKey.q);
      return api<Conversation[]>(`/conversations?${p}`);
    },
  });

  const qc = useQueryClient();
  const canTake = can(me, 'inbox.update');
  const take = useMutation({
    mutationFn: (id: string) => api(`/conversations/${id}`, { method: 'PATCH', body: { assigneeId: me.id } }),
    onSuccess: () => {
      useUi.getState().toast('Percakapan Anda ambil', 'info');
      for (const key of ['conversations', 'conversation', 'counts']) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: toastError,
  });

  /** Daftar kosong: selalu tawarkan langkah berikutnya (ADR-0034). */
  const emptyList = () => {
    const icon = <Inbox size={36} />;
    if (channels.data && !channels.data.length) return <Empty icon={icon} title="Belum ada channel" hint="Pesan baru masuk setelah channel terhubung." actions={hint('channel.none').actions} />;
    if (listKey.q) return <Empty icon={icon} title="Tidak ada hasil" actions={[{ label: 'Hapus pencarian', onClick: () => (setSearch(''), onChange({ ...listKey, q: undefined })) }]} />;
    const waiting = counts.data?.unassigned ?? 0;
    return (
      <Empty
        icon={icon}
        title="Tidak ada percakapan"
        actions={[
          ...(listKey.filter === 'mine' && waiting ? [{ label: `Lihat ${waiting} yang belum diambil`, onClick: () => onChange({ ...listKey, filter: 'unassigned' as const }) }] : []),
          ...(listKey.filter !== 'all' && listKey.filter !== 'spam' ? [{ label: 'Lihat semua', onClick: () => onChange({ ...listKey, filter: 'all' as const }) }] : []),
          { label: 'Mulai percakapan', onClick: () => setNewOpen(true), perm: 'inbox.start' },
        ]}
      />
    );
  };

  return (
    <aside className={`pt-safe flex w-full min-w-0 shrink-0 flex-col border-r border-slate-200 bg-white md:w-72 lg:w-80 ${className}`}>
      <div className="space-y-3 border-b border-slate-100 p-3">
        {newOpen && <NewConversationModal onClose={() => setNewOpen(false)} />}
        <div className="flex gap-2">
        <div className="relative flex-1">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            className="input pl-9"
            placeholder="Cari nama, nomor, atau isi pesan…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button className="btn-primary px-2.5" title="Percakapan baru" onClick={() => setNewOpen(true)}>
          <MessageSquarePlus size={16} />
        </button>
        </div>
        <div className="no-scrollbar flex gap-1 overflow-x-auto md:flex-wrap md:overflow-visible">
          {FILTERS.map((f) => {
            const n = f.countKey ? counts.data?.[f.countKey] : undefined;
            const active = listKey.filter === f.id;
            return (
              <button
                key={f.id}
                onClick={() => onChange({ ...listKey, filter: f.id })}
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium transition max-md:min-h-10 max-md:px-3.5 ${
                  active ? 'chip-on' : 'chip-off'
                }`}
              >
                {f.id === 'ai' && <Bot size={12} />}
                {f.label}
                {!!n && <span className={`rounded-full px-1.5 text-[10px] ${active ? 'bg-white/25' : 'bg-white'}`}>{n}</span>}
              </button>
            );
          })}
        </div>
        {(channels.data?.length ?? 0) > 1 && (
          <select
            className="input py-1.5 text-xs"
            value={listKey.channelId ?? ''}
            onChange={(e) => onChange({ ...listKey, channelId: e.target.value || undefined })}
          >
            <option value="">Semua channel</option>
            {channels.data!.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.displayIdentifier ? ` (${c.displayIdentifier})` : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="scroll-thin flex-1 overflow-y-auto">
        {list.isLoading && <ListSkeleton rows={7} avatar />}
        {list.data?.length === 0 && emptyList()}
        {sortByPriority(list.data ?? [], listKey.filter).map((c) => {
          const name = displayName(c.contact);
          const active = c.id === activeId;
          const unassigned = canTake && !c.assignee && c.handledBy !== 'ai' && c.status !== 'resolved' && !c.quarantined;
          return (
            <div key={c.id} className="relative">
            <Link
              to={`/inbox/${c.id}`}
              className={`flex gap-3 border-l-2 px-3 py-3 transition ${
                active ? 'border-indigo-600 bg-indigo-50/70' : 'border-transparent hover:bg-slate-50'
              }`}
            >
              <Avatar name={name} badge={c.channel.type} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <span className={`truncate text-sm ${c.unreadCount ? 'font-semibold text-slate-900' : 'font-medium'}`}>{name}</span>
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-slate-400">
                    {c.priority && c.priority !== 'normal' && <span className={`rounded px-1 text-[9px] font-bold uppercase ${c.priority === 'urgent' ? 'tone-red' : 'tone-amber'}`}>{c.priority === 'urgent' ? 'Urgent' : 'VIP'}</span>}
                    {c.status !== 'resolved' && c.slaDueAt && <SlaPill due={c.slaDueAt} />}
                    {relativeTime(c.lastMessageAt)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <p className={`flex-1 truncate text-xs ${c.unreadCount ? 'text-slate-700' : 'text-slate-500'}`}>
                    {c.lastMessagePreview || '—'}
                  </p>
                  {c.unreadCount > 0 && (
                    <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
                      {c.unreadCount}
                    </span>
                  )}
                </div>
                <div className={`mt-1 flex items-center gap-1.5 text-[10px] text-slate-400 ${unassigned ? 'pr-16 max-md:min-h-6' : ''}`}>
                  <span className="truncate">{c.channel.name}</span>
                  <span>·</span>
                  {c.handledBy === 'ai' ? (
                    <span className="inline-flex items-center gap-0.5 text-violet-500">
                      <Bot size={10} /> AI
                    </span>
                  ) : (
                    <span className={c.assignee ? '' : 'text-amber-600'}>
                      {c.assignee ? (c.assignee.id === me.id ? 'Saya' : c.assignee.name) : 'Belum diambil'}
                    </span>
                  )}
                </div>
              </div>
            </Link>
            {/* Di luar <Link>: tombol tidak boleh bersarang di dalam tautan */}
            {unassigned && (
              <button
                type="button"
                className="absolute bottom-2 right-3 rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-medium text-indigo-700 hover:bg-indigo-50 max-md:min-h-8 max-md:px-3"
                aria-label={`Ambil percakapan ${name}`}
                disabled={take.isPending}
                onClick={() => take.mutate(c.id)}
              >
                Ambil
              </button>
            )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

const RANK = { urgent: 0, high: 1, normal: 2 } as const;
/** Antrean: prioritas (Urgent → VIP → normal) lalu yang paling lama menunggu SLA naik ke atas (ADR-0024 §6). */
function sortByPriority<T extends { priority?: keyof typeof RANK; slaDueAt?: string | null; lastMessageAt: string; status: string }>(list: T[], filter: string) {
  if (filter === 'resolved' || filter === 'spam') return list;
  return [...list].sort((a, b) => {
    const p = RANK[a.priority ?? 'normal'] - RANK[b.priority ?? 'normal'];
    if (p) return p;
    if (a.slaDueAt && b.slaDueAt) return new Date(a.slaDueAt).getTime() - new Date(b.slaDueAt).getTime();
    if (a.slaDueAt || b.slaDueAt) return a.slaDueAt ? -1 : 1;
    return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
  });
}

/** Hitung mundur SLA: hijau → kuning (≤ 25% sisa / ≤ 2 mnt) → merah (lewat). */
function SlaPill({ due }: { due: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const left = Math.round((new Date(due).getTime() - now) / 60_000);
  const cls = left < 0 ? 'tone-red' : left <= 2 ? 'tone-amber' : 'tone-emerald';
  const txt = left < 0 ? `-${Math.abs(left) >= 60 ? `${Math.floor(Math.abs(left) / 60)}j` : `${Math.abs(left)}m`}` : left >= 60 ? `${Math.floor(left / 60)}j` : `${left}m`;
  return <span className={`rounded px-1 text-[9px] font-semibold ${cls}`} title={`Tenggat respons ${new Date(due).toLocaleTimeString('id-ID')}`}>⏱{txt}</span>;
}
