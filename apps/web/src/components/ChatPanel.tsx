import { NewTicketModal } from '../pages/Tickets';
import { AiFeedbackButtons } from './AiFeedback';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShoppingCart, AlarmClock, AlertCircle, Archive, ArrowLeft, Bot, Building2, Check, CheckCheck, CheckCircle2, Clock, Copy, Download, Eraser, Eye, FileText, Forward, Info, LifeBuoy, ListPlus, Lock, MapPin, MoreHorizontal, PanelRightClose, Pencil, Pin, Reply, RotateCcw, SmilePlus, Star, Trash2, UserRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { menuItem, Popover, useElementWidth } from './layout';
import { TaskModal } from './TaskModals';
import { DecisionCard } from './ContactDecision';
import { QuickBar } from './QuickBar';
import { ForwardModal, PollResults, WaChatMenuItems, WaInfoModal, useContactPresence, useWaMessageAction } from './WhatsAppTools';
import { Bell, BellOff, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CALL_NEEDS_FOLLOWUP, CHANNEL_CAPABILITIES, WS, type AiMode, type CallOutcome } from '@omni/shared';
import { api, fileUrl, type Conversation, type Me, type Message, can } from '../lib/api';
import { EmojiPicker } from './EmojiPicker';
import { clockTime, dayLabel, displayName, formatBytes } from '../lib/format';
import { getSocket } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';
import { Composer } from './Composer';
import { CopilotBar } from './CopilotBar';
import { HandoverCardView, HandoverModal, HandoverPill, handoverCardOf, isHandoverPill } from './Handover';
import { Avatar, ChannelBadge, Modal } from './ui';

const AI_MODES: { id: AiMode; label: string }[] = [
  { id: 'auto', label: 'Auto-Pilot' },
  { id: 'copilot', label: 'Co-Pilot' },
  { id: 'off', label: 'Manual' },
];

export function ChatPanel({
  me,
  conversation,
  detailOpen,
  onToggleDetail,
  erpOpen,
  onToggleErp,
}: {
  me: Me;
  conversation: Conversation;
  detailOpen: boolean;
  onToggleDetail?: () => void;
  erpOpen?: boolean;
  onToggleErp?: () => void;
}) {
  const qc = useQueryClient();
  const id = conversation.id;
  const scroller = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [hasMore, setHasMore] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const messages = useQuery({
    queryKey: ['messages', id],
    queryFn: async () => {
      const rows = await api<Message[]>(`/conversations/${id}/messages`);
      setHasMore(rows.length >= 50);
      return rows;
    },
    staleTime: Infinity,
  });

  // Collision detection: umumkan bahwa saya sedang melihat chat ini
  useEffect(() => {
    const s = getSocket();
    const announce = () => s?.emit(WS.view, id);
    announce();
    s?.on('connect', announce);
    return () => {
      s?.off('connect', announce);
      s?.emit(WS.leave);
    };
  }, [id]);

  // Tandai sudah dibaca saat dibuka / ada pesan baru yang masuk ketika sedang dibuka
  useEffect(() => {
    if (conversation.unreadCount > 0 && document.visibilityState === 'visible') {
      api(`/conversations/${id}/read`, { method: 'POST' }).catch(() => undefined);
    }
  }, [id, conversation.unreadCount]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages.data?.length]);

  async function loadOlder() {
    const first = messages.data?.[0];
    if (!first) return;
    setLoadingOlder(true);
    const el = scroller.current!;
    const prevHeight = el.scrollHeight;
    try {
      const older = await api<Message[]>(`/conversations/${id}/messages?before=${encodeURIComponent(first.createdAt)}`);
      setHasMore(older.length >= 50);
      stickToBottom.current = false;
      qc.setQueryData<Message[]>(['messages', id], (prev) => [...older, ...(prev ?? [])]);
      requestAnimationFrame(() => (el.scrollTop = el.scrollHeight - prevHeight));
    } catch (err) {
      toastError(err);
    } finally {
      setLoadingOlder(false);
    }
  }

  const update = useMutation({
    mutationFn: (body: Partial<{ status: string; assigneeId: string | null; aiMode: AiMode }>) =>
      api<Conversation>(`/conversations/${id}`, { method: 'PATCH', body }),
    onSuccess: (conv) => qc.setQueryData(['conversation', id], conv),
    onError: toastError,
  });

  const viewers = (useUi((s) => s.viewers[id]) ?? []).filter((v) => v.userId !== me.id);
  const typing = viewers.filter((v) => v.typing);
  const presence = useContactPresence(id);

  return (
    <>
      <ChatHeader
        me={me}
        conversation={conversation}
        detailOpen={detailOpen}
        onToggleDetail={onToggleDetail}
        erpOpen={erpOpen}
        onToggleErp={onToggleErp}
        onUpdate={(body) => update.mutate(body)}
        busy={viewers.length > 0 || !!presence}
        subtitle={
          <>
            {presence && <span className={`truncate ${presence.tone}`}>· {presence.text}</span>}
            {conversation.meta?.waBlocked && <span className="text-red-600">· diblokir</span>}
            {(conversation.meta?.profanity as { level?: string; at?: string } | undefined)?.at && Date.now() - new Date((conversation.meta!.profanity as { at: string }).at).getTime() < 24 * 3600_000 && can(me, 'profanity.view') && <span className="text-orange-600" title="Filter kata kasar menandai pesan pelanggan dalam 24 jam terakhir">· kata kasar</span>}
            {typing.length > 0 ? (
              <span className="truncate text-amber-600">
                · ✍️ {typing.map((v) => v.name).join(', ')} sedang mengetik…
              </span>
            ) : viewers.length > 0 ? (
              <span className="inline-flex items-center gap-1 truncate text-slate-500">
                · <Eye size={12} /> {viewers.map((v) => v.name).join(', ')} juga melihat
              </span>
            ) : null}
          </>
        }
      />
      <QuickBar me={me} conversation={conversation} onAssign={(assigneeId) => update.mutate({ assigneeId })} />
      {/* Kontak baru dari chat masuk: keputusan tambah / gabung / abaikan (ADR-0040) */}
      {(conversation.contact.verificationStatus === 'pending' || conversation.contact.verificationStatus === 'needs_review') && can(me, 'contacts.edit') && !conversation.meta?.isGroup && (
        <div className="max-h-[45dvh] shrink-0 overflow-y-auto border-b border-amber-100 bg-white px-3 py-2 md:px-4">
          <DecisionCard contact={{ id: conversation.contact.id, name: conversation.contact.name, channelDisplayName: conversation.contact.channelDisplayName, phone: conversation.contact.phone, verificationStatus: conversation.contact.verificationStatus }} />
        </div>
      )}

      <div
        ref={scroller}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 md:px-6"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {hasMore && (messages.data?.length ?? 0) >= 50 && (
          <div className="mb-3 text-center">
            <button className="btn-ghost text-xs" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? 'Memuat…' : 'Muat pesan sebelumnya'}
            </button>
          </div>
        )}
        {messages.data?.map((m, i) => {
          const prev = messages.data![i - 1];
          const newDay = !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
          return (
            <Fragment key={m.id}>
              {newDay && (
                <div className="my-4 flex justify-center">
                  <span className="rounded-full bg-white px-3 py-1 text-[11px] text-slate-500 shadow-sm ring-1 ring-slate-100">
                    {dayLabel(m.createdAt)}
                  </span>
                </div>
              )}
              {m.kind === 'event' ? <EventLine m={m} /> : isHandoverPill(m) ? <HandoverPill m={m} /> : handoverCardOf(m) ? <HandoverCardView m={m} me={me} conversation={conversation} /> : <MessageBubble m={m} me={me} conversation={conversation} />}
            </Fragment>
          );
        })}
      </div>

      <CopilotBar conversation={conversation} />
      <Composer me={me} conversation={conversation} />
    </>
  );
}

type ConversationPatch = Partial<{ status: string; assigneeId: string | null; aiMode: AiMode }>;

/**
 * Header menyesuaikan lebar yang benar-benar tersedia (daftar & panel samping ikut memakan ruang):
 * aksi yang tidak muat pindah ke menu "⋯"; Selesai/Buka lagi, info, dan "⋯" selalu terlihat.
 */
function ChatHeader({
  me,
  conversation,
  detailOpen,
  onToggleDetail,
  erpOpen,
  onToggleErp,
  onUpdate,
  subtitle,
  busy,
}: {
  me: Me;
  conversation: Conversation;
  detailOpen: boolean;
  onToggleDetail?: () => void;
  erpOpen?: boolean;
  onToggleErp?: () => void;
  onUpdate: (body: ConversationPatch) => void;
  subtitle: ReactNode;
  busy: boolean;
}) {
  const [ref, width] = useElementWidth<HTMLElement>();
  const [waInfo, setWaInfo] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [ticketOpen, setTicketOpen] = useState(false);
  const tickets = useQuery({ queryKey: ['conv-tickets', conversation.id], queryFn: () => api<{ id: string; number: string; status: string }[]>(`/conversations/${conversation.id}/tickets`), enabled: can(me, 'tickets.view'), staleTime: 30_000 });
  const openTickets = tickets.data?.filter((t) => t.status !== 'resolved' && t.status !== 'closed') ?? [];
  const showAi = width >= 680;
  const showSnooze = width >= 520;
  const showDoneLabel = width >= 460;
  const showErp = width >= 400;
  const resolved = conversation.status === 'resolved';
  const snoozed = isSnoozed(conversation);
  const toggleSpam = useSpamToggle(conversation);
  const compact = busy && width < 460; // ruang sempit: utamakan siapa yang sedang mengetik/melihat
  const name = displayName(conversation.contact);
  const phone = conversation.contact.phone;
  const icon = 'btn-ghost h-10 w-10 shrink-0 p-0';
  const canUpdate = can(me, 'inbox.update');

  return (
    <header ref={ref} className="pt-safe flex shrink-0 items-center gap-1 border-b border-slate-200 bg-white px-2 py-1.5 md:px-3">
      <Link to="/inbox" className={`${icon} md:hidden`} aria-label="Kembali ke daftar percakapan">
        <ArrowLeft size={20} />
      </Link>
      <button
        type="button"
        onClick={onToggleDetail}
        disabled={!onToggleDetail}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 py-0.5 text-left enabled:hover:bg-slate-50"
        title={onToggleDetail ? 'Lihat detail kontak' : undefined}
      >
        <span className="max-sm:hidden">
          <Avatar name={name} size={36} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{name}</span>
          <span className="flex h-4 items-center gap-1.5 overflow-hidden whitespace-nowrap text-xs text-slate-400">
            <ChannelBadge type={conversation.channel.type} />
            {!compact && phone && !name.includes(phone) && <span>+{phone.replace(/^\+/, '')} ·</span>}
            {!compact && <span className="truncate">{conversation.channel.name}</span>}
            {subtitle}
          </span>
        </span>
      </button>

      {showAi && (
        <div className="flex shrink-0 items-center rounded-lg bg-slate-100 p-0.5" title="Mode AI untuk percakapan ini">
          <Bot size={14} className="mx-1.5 text-violet-500" />
          {AI_MODES.map((m) => (
            <button
              key={m.id}
              disabled={!canUpdate}
              onClick={() => onUpdate({ aiMode: m.id })}
              className={`rounded-md px-2 py-1 text-xs font-medium transition max-md:min-h-9 ${
                conversation.aiMode === m.id ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}

      {showSnooze && can(me, 'tickets.manage') && (
        <button type="button" className={`${icon} relative ${openTickets.length ? 'text-red-600' : 'text-slate-500'}`} title={openTickets.length ? `Tiket terbuka: ${openTickets.map((t) => t.number).join(', ')}` : 'Buat tiket dari percakapan ini'} aria-label="Tiket" onClick={() => setTicketOpen(true)}>
          <LifeBuoy size={18} />
          {openTickets.length > 0 && <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-red-500" />}
        </button>
      )}
      {ticketOpen && <NewTicketModal me={me} conversationId={conversation.id} onClose={() => setTicketOpen(false)} onDone={() => (setTicketOpen(false), void tickets.refetch())} />}

      {showSnooze && canUpdate && (
        <Popover title={snoozed ? 'Sedang ditunda' : 'Tunda percakapan'} className={`${icon} ${snoozed ? 'text-indigo-600' : 'text-slate-500'}`} trigger={<AlarmClock size={18} />}>
          {(close) => <SnoozeItems conversation={conversation} close={close} />}
        </Popover>
      )}

      {canUpdate &&
        (resolved ? (
          <button className={`btn-outline h-10 shrink-0 text-xs ${showDoneLabel ? '' : 'w-10 p-0'}`} onClick={() => onUpdate({ status: 'open' })} aria-label="Buka lagi" title="Buka lagi">
            <RotateCcw size={16} /> {showDoneLabel && 'Buka lagi'}
          </button>
        ) : (
          <button
            className={`btn-success h-10 shrink-0 text-xs ${showDoneLabel ? '' : 'w-10 p-0'}`}
            onClick={() => onUpdate({ status: 'resolved' })}
            aria-label="Selesai"
            title="Tandai selesai"
          >
            <CheckCircle2 size={16} /> {showDoneLabel && 'Selesai'}
          </button>
        ))}

      {onToggleErp && showErp && (
        <button className={`${icon} ${erpOpen ? 'bg-indigo-50 text-indigo-700' : 'text-slate-500'}`} onClick={onToggleErp} aria-pressed={erpOpen} aria-label="ClickERP" title={erpOpen ? 'Tutup panel ClickERP' : 'Tagihan & penawaran di ClickERP'}>
          <Building2 size={18} />
        </button>
      )}

      {onToggleDetail && (
        <button className={`${icon} ${detailOpen ? 'bg-indigo-50 text-indigo-700' : 'text-slate-500'}`} onClick={onToggleDetail} aria-pressed={detailOpen} aria-label="Detail kontak" title={detailOpen ? 'Tutup detail kontak' : 'Detail kontak'}>
          {detailOpen ? <PanelRightClose size={18} /> : <Info size={18} />}
        </button>
      )}

      <Popover title="Aksi lainnya" className={`${icon} text-slate-500`} trigger={<MoreHorizontal size={18} />}>
        {(close) => (
          <>
            {!showAi && canUpdate && (
              <div className="border-b border-slate-100 pb-1">
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Mode AI</p>
                {AI_MODES.map((m) => (
                  <button key={m.id} className={menuItem} onClick={() => (onUpdate({ aiMode: m.id }), close())}>
                    <Bot size={14} className="text-violet-500" />
                    <span className="flex-1">{m.label}</span>
                    {conversation.aiMode === m.id && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
            {!showSnooze && canUpdate && (
              <div className="border-b border-slate-100 pb-1">
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Tunda</p>
                <SnoozeItems conversation={conversation} close={close} />
              </div>
            )}
            {canUpdate && conversation.aiMode === 'auto' && !conversation.meta?.isGroup && (
              <button className={menuItem} onClick={() => (setHandoverOpen(true), close())}>
                <UserRound size={14} /> Serahkan ke manusia
              </button>
            )}
            {can(me, 'tasks.create') && (
              <button className={menuItem} onClick={() => (setTaskOpen(true), close())}>
                <ListPlus size={14} /> Buat tugas
              </button>
            )}
            {onToggleErp && (
              <button className={menuItem} onClick={() => (onToggleErp(), close())}>
                <Building2 size={14} /> {erpOpen ? 'Tutup panel ClickERP' : 'Panel ClickERP'}
              </button>
            )}
            {onToggleDetail && (
              <button className={menuItem} onClick={() => (onToggleDetail(), close())}>
                <Info size={14} /> {detailOpen ? 'Tutup detail kontak' : 'Detail kontak'}
              </button>
            )}
            <MuteItem conversationId={conversation.id} close={close} />
            {!conversation.meta?.isGroup && (
              <button className={`${menuItem} ${conversation.quarantined ? 'text-emerald-700' : ''}`} onClick={() => (close(), toggleSpam())}>
                {conversation.quarantined ? <ShieldCheck size={14} /> : <ShieldAlert size={14} />}
                {conversation.quarantined ? 'Bukan spam — pulihkan' : 'Tandai spam'}
              </button>
            )}
            {can(me, 'inbox.trash') && <TrashItem conversation={conversation} close={close} />}
            {conversation.channel.type === 'wa_baileys' && (
              <div className="border-t border-slate-100 pt-1">
                <WaChatMenuItems conversation={conversation} close={close} onInfo={() => (setWaInfo(true), close())} />
              </div>
            )}
          </>
        )}
      </Popover>
      {handoverOpen && <HandoverModal me={me} conversation={conversation} onClose={() => setHandoverOpen(false)} />}
      {waInfo && <WaInfoModal conversation={conversation} onClose={() => setWaInfo(false)} />}
      {taskOpen && <TaskModal defaults={{ contactId: conversation.contact.id, contactName: displayName(conversation.contact), conversationId: conversation.id, type: 'followup' }} onClose={() => setTaskOpen(false)} />}
    </header>
  );
}

function TrashItem({ conversation, close }: { conversation: Conversation; close: () => void }) {
  const qc = useQueryClient();
  return (
    <button
      className={`${menuItem} text-red-600`}
      onClick={() => {
        close();
        const reason = prompt('Alasan memindahkan percakapan ke Sampah (wajib, tercatat di audit log):');
        if (reason && reason.trim().length >= 5) void api(`/conversations/${conversation.id}/trash`, { body: { reason } }).then(() => (useUi.getState().toast('Dipindahkan ke Sampah', 'info'), qc.invalidateQueries({ queryKey: ['conversations'] }), history.back())).catch(toastError);
        else if (reason !== null) toastError(new Error('Alasan minimal 5 karakter'));
      }}
    >
      <Archive size={14} /> Pindahkan ke Sampah
    </button>
  );
}

function StatusIcon({ m }: { m: Message }) {
  if (m.isPrivateNote) return null;
  switch (m.deliveryStatus) {
    case 'pending':
      return <Clock size={12} />;
    case 'sent':
      return <Check size={13} />;
    case 'delivered':
      return <CheckCheck size={13} />;
    case 'read':
      return <CheckCheck size={13} className="text-sky-500" />;
    case 'failed':
      return <AlertCircle size={13} className="text-red-500" />;
  }
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

function MessageActions({ m, me, conversation, onEdit, active }: { m: Message; me: Me; conversation: Conversation; onEdit: () => void; active: boolean }) {
  const caps = CHANNEL_CAPABILITIES[conversation.channel.type];
  const setReplyTo = useUi((s) => s.setReplyTo);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [fullPicker, setFullPicker] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const wa = useWaMessageAction(m);
  const isWa = conversation.channel.type === 'wa_baileys';
  const sent = m.deliveryStatus !== 'pending' && m.deliveryStatus !== 'failed';
  const flags = m.meta as { pinned?: boolean; starred?: boolean; deletedForMe?: boolean };
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: (p: { kind: 'react'; emoji: string } | { kind: 'delete' }) =>
      p.kind === 'react' ? api<Message>(`/messages/${m.id}/react`, { body: { emoji: p.emoji } }) : api<Message>(`/messages/${m.id}`, { method: 'DELETE' }),
    onSuccess: (msg) => qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => prev?.map((x) => (x.id === msg.id ? msg : x))),
    onError: toastError,
  });
  if (m.deletedAt) return null;
  const out = m.direction === 'out';
  const mine = m.senderId === me.id;
  const ageMin = (Date.now() - new Date(m.createdAt).getTime()) / 60_000;
  const canEdit = m.isPrivateNote ? mine : out && m.senderType === 'user' && !!m.body && !m.attachments.length && caps.edit && ageMin < 15;
  // RBAC (ADR-0023): agent menarik pesan miliknya sendiri; supervisor/admin pesan keluar mana pun
  const canDelete = m.isPrivateNote ? mine || can(me, 'inbox.moderate_notes') : out && m.senderType !== 'external' && caps.deleteForEveryone && ageMin < 2880 && (can(me, 'inbox.revoke_any') || mine);
  const canTrash = can(me, 'inbox.trash');
  const myReaction = m.reactions.find((r) => r.by === me.id)?.emoji;
  const btn = 'rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 max-md:p-3';
  return (
    <div
      className={`absolute z-10 flex w-max max-w-[calc(100vw-2rem)] flex-wrap items-center gap-0.5 rounded-lg bg-white px-1 py-0.5 shadow-md ring-1 ring-slate-200 transition focus-within:visible focus-within:opacity-100 md:-top-4 md:group-hover:visible md:group-hover:opacity-100 max-md:top-full ${out ? 'right-0' : 'left-0'} ${active || emojiOpen || fullPicker || forwarding ? 'visible opacity-100' : 'invisible opacity-0'}`}
    >
      {!m.isPrivateNote && caps.replies && m.deliveryStatus !== 'pending' && m.deliveryStatus !== 'failed' && (
        <button className={btn} title="Balas" onClick={() => setReplyTo({ conversationId: m.conversationId, id: m.id, body: m.body ?? '📎 Lampiran', direction: m.direction })}>
          <Reply size={14} />
        </button>
      )}
      {!m.isPrivateNote && caps.reactions && (
        <button className={btn} title="Reaksi" onClick={() => setEmojiOpen((v) => !v)}>
          <SmilePlus size={14} />
        </button>
      )}
      {out && m.senderType === 'ai' && !m.isPrivateNote && <AiFeedbackButtons m={m} btn={btn} />}
      {m.body && (
        <button className={btn} title="Salin" onClick={() => void navigator.clipboard.writeText(m.body!)}>
          <Copy size={14} />
        </button>
      )}
      {!m.isPrivateNote && (m.body || m.attachments.length > 0) && (
        <button className={btn} title="Teruskan" onClick={() => setForwarding(true)}>
          <Forward size={14} />
        </button>
      )}
      {isWa && !m.isPrivateNote && sent && (
        <>
          <button className={`${btn} ${flags.pinned ? 'text-indigo-600' : ''}`} title={flags.pinned ? 'Lepas sematan' : 'Sematkan pesan (7 hari)'} onClick={() => wa.mutate({ op: 'pinMessage', pin: !flags.pinned, days: 7 })}>
            <Pin size={14} />
          </button>
          <button className={`${btn} ${flags.starred ? 'text-amber-500' : ''}`} title={flags.starred ? 'Hapus bintang' : 'Bintangi'} onClick={() => wa.mutate({ op: 'starMessage', star: !flags.starred })}>
            <Star size={14} />
          </button>
          {!flags.deletedForMe && (
            <button className={btn} title="Hapus untuk saya (hanya di HP, riwayat CRM tetap)" onClick={() => confirm('Hapus pesan ini dari WhatsApp di HP Anda saja? Pelanggan tetap melihatnya; riwayat CRM tetap tersimpan.') && wa.mutate({ op: 'deleteForMe' })}>
              <Eraser size={14} />
            </button>
          )}
        </>
      )}
      {canTrash && (
        <button
          className={`${btn} hover:text-red-600`}
          title="Pindahkan ke Sampah (disembunyikan dari CRM, alasan wajib)"
          onClick={() => {
            const reason = prompt('Alasan memindahkan pesan ke Sampah (wajib, tercatat di audit log):');
            if (reason && reason.trim().length >= 5) void api(`/messages/${m.id}/trash`, { body: { reason } }).then(() => qc.setQueryData<Message[]>(['messages', m.conversationId], (prev) => prev?.filter((x) => x.id !== m.id))).catch(toastError);
            else if (reason !== null) toastError(new Error('Alasan minimal 5 karakter'));
          }}
        >
          <Archive size={14} />
        </button>
      )}
      {forwarding && <ForwardModal m={m} onClose={() => setForwarding(false)} />}
      {canEdit && (
        <button className={btn} title="Edit" onClick={onEdit}>
          <Pencil size={14} />
        </button>
      )}
      {canDelete && (
        <button className={`${btn} hover:text-red-600`} title={m.isPrivateNote ? 'Hapus catatan' : 'Tarik pesan (hapus untuk semua)'} onClick={() => confirm(m.isPrivateNote ? 'Hapus catatan ini?' : 'Tarik pesan ini? Pesan hilang dari HP pelanggan; di CRM tetap tercatat sebagai "ditarik".') && act.mutate({ kind: 'delete' })}>
          <Trash2 size={14} />
        </button>
      )}
      {emojiOpen && (
        <div className={`absolute bottom-full z-20 mb-1 flex gap-0.5 rounded-full bg-white px-1.5 py-1 shadow-lg ring-1 ring-slate-200 ${out ? 'right-0' : 'left-0'}`}>
          {QUICK_REACTIONS.map((e) => (
            <button key={e} className={`rounded-full px-1 text-lg hover:scale-125 ${myReaction === e ? 'bg-indigo-100' : ''}`} onClick={() => (act.mutate({ kind: 'react', emoji: myReaction === e ? '' : e }), setEmojiOpen(false))}>
              {e}
            </button>
          ))}
          <button className="rounded-full px-1.5 text-sm text-slate-500 hover:bg-slate-100" title="Emoji lain" onClick={() => (setEmojiOpen(false), setFullPicker(true))}>
            +
          </button>
        </div>
      )}
      {fullPicker && (
        <EmojiPicker
          className={`absolute bottom-full mb-1 ${out ? 'right-0' : 'left-0'}`}
          onClose={() => setFullPicker(false)}
          onPick={(e) => (act.mutate({ kind: 'react', emoji: e }), setFullPicker(false))}
        />
      )}
    </div>
  );
}

function EditModal({ m, onClose }: { m: Message; onClose: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(m.body ?? '');
  const save = useMutation({
    mutationFn: () => api<Message>(`/messages/${m.id}`, { method: 'PATCH', body: { body: text } }),
    onSuccess: (msg) => (qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => prev?.map((x) => (x.id === msg.id ? msg : x))), onClose()),
    onError: toastError,
  });
  return (
    <Modal title={m.isPrivateNote ? 'Edit catatan' : 'Edit pesan'} onClose={onClose}>
      <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
      {!m.isPrivateNote && <p className="mt-2 text-xs text-slate-500">Perubahan juga terlihat di HP pelanggan dengan label "Diedit".</p>}
      <button className="btn-primary mt-3 w-full" disabled={!text.trim() || text === m.body || save.isPending} onClick={() => save.mutate()}>
        Simpan
      </button>
    </Modal>
  );
}

/** Kejadian di thread (mis. panggilan WhatsApp, ADR-0047): baris tengah tanpa menu balas/reaksi. */
function EventLine({ m }: { m: Message }) {
  const outcome = (m.meta as { call?: { outcome: CallOutcome } }).call?.outcome;
  const tone = outcome && CALL_NEEDS_FOLLOWUP.includes(outcome) ? 'bg-red-50 text-red-700 ring-red-100' : 'bg-white text-slate-500 ring-slate-100';
  return (
    <div className="mb-2 flex justify-center">
      <span className={`rounded-full px-3 py-1 text-center text-xs ring-1 ${tone}`}>
        {m.body} · {new Date(m.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
      </span>
    </div>
  );
}

function MessageBubble({ m, me, conversation }: { m: Message; me: Me; conversation: Conversation }) {
  const [editing, setEditing] = useState(false);
  const [active, setActive] = useState(false); // layar sentuh: ketuk pesan untuk memunculkan aksinya
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const h = (e: PointerEvent) => !row.current?.contains(e.target as Node) && setActive(false);
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [active]);
  const out = m.direction === 'out';
  const note = m.isPrivateNote;
  const bubble = (m.meta as { whisper?: boolean }).whisper
    ? 'bg-violet-50 text-violet-950 ring-1 ring-violet-200'
    : note
    ? 'bg-amber-50 text-amber-950 ring-1 ring-amber-200'
    : out
      ? 'bg-indigo-50 text-slate-900 ring-1 ring-indigo-100'
      : 'bg-white text-slate-900 ring-1 ring-slate-200';
  const whisper = (m.meta as { whisper?: boolean; whisperToName?: string }).whisper ? (m.meta as { whisperToName?: string }) : null;
  const author = whisper
    ? `🤫 Bisikan ${m.senderName ?? 'Supervisor'} → ${whisper.whisperToName ?? 'staf'} (tidak terlihat pelanggan)`
    : note
    ? `Catatan internal · ${m.senderName ?? 'Tim'}`
    : out
      ? m.senderType === 'external'
        ? 'Dari HP'
        : m.senderType === 'ai'
          ? 'AI'
          : m.senderType === 'system'
            ? 'Otomasi'
            : (m.senderName ?? undefined)
      : groupSender(m);

  return (
    <div ref={row} className={`mb-2 flex ${out ? 'justify-end' : 'justify-start'}`}>
      {editing && <EditModal m={m} onClose={() => setEditing(false)} />}
      <div className="group relative min-w-0 max-w-[85%] md:max-w-[75%]">
      <div
        onClick={(e) => matchMedia('(hover: none), (max-width: 767px)').matches && !(e.target as HTMLElement).closest('a,button,audio,video') && setActive((v) => !v)}
        className={`relative rounded-2xl px-3.5 py-2 [overflow-wrap:anywhere] ${bubble} ${out ? 'rounded-br-md' : 'rounded-bl-md'} ${m.deletedAt ? 'opacity-60' : ''}`}>
        {author && (
          <div className={`mb-0.5 flex items-center gap-1 text-[11px] font-medium ${note ? 'text-amber-700' : out ? 'text-indigo-600' : 'text-slate-400'}`}>
            {note && <Lock size={10} />}
            {author}
          </div>
        )}
        {m.attachments.map((a) => (
          <div key={a.key} className="mb-1.5">
            {a.kind === 'image' || a.kind === 'sticker' ? (
              <a href={fileUrl(a.key)} target="_blank" rel="noreferrer">
                <img src={fileUrl(a.key)} alt={a.name ?? ''} className={`rounded-lg ${a.kind === 'sticker' ? 'max-h-32' : 'max-h-72'}`} />
              </a>
            ) : a.kind === 'video' ? (
              <video src={fileUrl(a.key)} controls className="max-h-72 max-w-full rounded-lg" />
            ) : a.kind === 'audio' ? (
              <audio src={fileUrl(a.key)} controls className="w-64 max-w-full" />
            ) : (
              <a
                href={fileUrl(a.key)}
                target="_blank"
                rel="noreferrer"
                className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm ${out && !note ? 'bg-white ring-1 ring-indigo-100' : 'bg-slate-100'}`}
              >
                <FileText size={18} />
                <span className="flex-1 truncate">{a.name ?? 'Dokumen'}</span>
                <span className="text-xs opacity-70">{formatBytes(a.size)}</span>
                <Download size={14} />
              </a>
            )}
          </div>
        ))}
        {m.replyTo && (
          <div className={`mb-1.5 rounded-lg border-l-4 px-2 py-1 text-xs ${out && !note ? 'border-indigo-300 bg-white/70 text-slate-600' : 'border-indigo-400 bg-slate-100 text-slate-600'}`}>
            <div className="font-semibold">{m.replyTo.direction === 'in' ? 'Pelanggan' : 'Anda'}</div>
            <div className="line-clamp-2">{m.replyTo.body}</div>
          </div>
        )}
        {m.deletedAt && <p className={`mb-0.5 text-[11px] font-semibold ${out ? 'text-red-600' : 'text-red-500'}`}>🚫 {m.direction === 'in' ? 'Dihapus oleh pelanggan' : 'Dihapus untuk semua'} — isi tetap terlihat oleh tim</p>}
        {m.meta?.subject && <p className={`mb-1 text-xs font-semibold ${out && !note ? 'text-indigo-700' : 'text-slate-500'}`}>✉️ {m.meta.subject}</p>}
        {m.kind === 'template' && (
          <p className={`mb-1 text-[10px] font-semibold uppercase tracking-wide ${out ? 'text-indigo-600' : 'text-slate-400'}`}>
            Template · {m.meta?.template?.name}
          </p>
        )}
        {(m.meta as { wa?: { forwarded?: boolean } }).wa?.forwarded && <p className="mb-0.5 text-[10px] italic opacity-70">↪ Diteruskan</p>}
        {m.deletedAt && !m.isPrivateNote && (
          <p className="mb-0.5 text-[11px] italic opacity-80">🚫 {out ? `Pesan ditarik${(m as Message & { revokedByName?: string | null }).revokedByName ? ` oleh ${(m as Message & { revokedByName?: string | null }).revokedByName}` : ''}` : 'Dihapus oleh pelanggan'} — isi asli tersimpan untuk tim</p>
        )}
        {m.body && <p className={`whitespace-pre-wrap break-words text-sm leading-relaxed ${m.deletedAt ? 'line-through' : ''}`}>{linkify(m.body)}</p>}
        {(m.meta as { wa?: { location?: { lat: number; lng: number } } }).wa?.location && (
          <a className="mt-1 inline-flex items-center gap-1 text-xs underline" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${(m.meta as { wa: { location: { lat: number; lng: number } } }).wa.location.lat},${(m.meta as { wa: { location: { lat: number; lng: number } } }).wa.location.lng}`}>
            <MapPin size={12} /> Buka di peta
          </a>
        )}
        <WaOrderAction m={m} me={me} />
        <PollResults m={m} />
        {m.approvalStatus === 'pending' && <ApprovalBar m={m} me={me} />}
        {m.approvalStatus === 'rejected' && <p className="mt-1 text-[11px] font-medium text-red-600">✖ Ditolak supervisor — tidak terkirim</p>}
        {m.meta?.interactive?.options && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {m.meta.interactive.options.map((o, i) => (
              <span key={i} className={`rounded-md px-2 py-0.5 text-xs ${out ? 'chip-on' : 'bg-slate-100'}`}>
                {o.title}
              </span>
            ))}
          </div>
        )}
        <div
          className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${note ? 'text-amber-600' : out ? 'text-indigo-600' : 'text-slate-400'}`}
          title={m.error ?? undefined}
        >
          {m.deliveryStatus === 'failed' && <span className="font-medium text-red-600">Gagal terkirim</span>}
          {(m.meta as { pinned?: boolean }).pinned && <Pin size={10} />}
          {(m.meta as { starred?: boolean }).starred && <Star size={10} />}
          {(m.meta as { wa?: { viewOnce?: boolean } }).wa?.viewOnce && <span title="Sekali lihat">①</span>}
          {m.editedAt && <span title={m.meta?.originalBody ? `Sebelumnya: ${m.meta.originalBody}` : undefined}>diedit ·</span>}
          {clockTime(m.createdAt)}
          {out && <StatusIcon m={m} />}
        </div>
        {m.reactions.length > 0 && (
          <div className={`absolute -bottom-3 flex gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-xs shadow ring-1 ring-slate-100 ${out ? 'right-2' : 'left-2'}`} title={m.reactions.map((r) => `${r.name ?? r.by}: ${r.emoji}`).join('\n')}>
            {[...new Set(m.reactions.map((r) => r.emoji))].join('')}
            {m.reactions.length > 1 && <span className="text-slate-500">{m.reactions.length}</span>}
          </div>
        )}
      </div>
      <MessageActions m={m} me={me} conversation={conversation} onEdit={() => setEditing(true)} active={active} />
      </div>
    </div>
  );
}

/** Keranjang WhatsApp dari pelanggan → pesanan draft di CRM (ADR-0048) */
function WaOrderAction({ m, me }: { m: Message; me: Me }) {
  const wo = (m.meta as { waOrder?: { crmOrderNumber?: string } }).waOrder;
  const make = useMutation({
    mutationFn: () => api<{ number: string }>(`/messages/${m.id}/wa-order`, { method: 'POST' }),
    onSuccess: (r) => useUi.getState().toast(`Pesanan ${r.number} dibuat sebagai draft`, 'info'),
    onError: toastError,
  });
  if (!wo || m.direction !== 'in') return null;
  const number = wo.crmOrderNumber ?? make.data?.number;
  if (number) return <p className="mt-1.5 text-xs text-emerald-700">Sudah menjadi pesanan {number}</p>;
  if (!can(me, 'orders.create')) return null;
  return <button className="btn-outline mt-2 text-xs" disabled={make.isPending} onClick={() => make.mutate()}><ShoppingCart size={14} /> {make.isPending ? 'Membuat…' : 'Buat pesanan'}</button>;
}

/** Pengirim pesan grup WhatsApp (nama + nomor) */
function groupSender(m: Message) {
  const s = m.meta.sender as { name?: string | null; phone?: string | null } | undefined;
  if (!s) return undefined;
  return [s.name, s.phone ? `+${s.phone}` : null].filter(Boolean).join(' · ') || 'Anggota grup';
}

/** Tautan di teks pesan dapat diklik (termasuk lokasi Google Maps dari pelanggan) */
function linkify(text: string) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((p, i) =>
    /^https?:\/\//.test(p) ? (
      <a key={i} href={p} target="_blank" rel="noreferrer" className="underline">
        {p}
      </a>
    ) : (
      p
    ),
  );
}

/** Tandai / batalkan spam (ADR-0019): karantina + blacklist bersama semua nomor workspace */
function useSpamToggle(conversation: Conversation) {
  const q = conversation.quarantined;
  const act = useMutation({
    mutationFn: (block: boolean) => api(`/conversations/${conversation.id}/spam`, { body: { spam: !q, block } }),
    onSuccess: () => useUi.getState().toast(q ? 'Dipulihkan & pengirim di-whitelist' : 'Ditandai spam — pengirim diblokir untuk semua nomor', 'info'),
    onError: toastError,
  });
  return () => {
    if (q) return act.mutate(false);
    if (!confirm('Tandai percakapan ini sebagai spam? Pengirim & domain tautannya masuk blacklist untuk semua nomor di workspace.')) return;
    act.mutate(conversation.channel.type === 'wa_baileys' && confirm('Blokir juga nomor ini di WhatsApp?'));
  };
}

/** Gerbang persetujuan: penanda menunggu & tombol 1-klik untuk supervisor (ADR-0024 §9). */
function ApprovalBar({ m, me }: { m: Message; me: Me }) {
  const qc = useQueryClient();
  const reason = (m.meta as { approval?: { reason?: string } }).approval?.reason;
  const act = useMutation({
    mutationFn: (action: 'approve' | 'reject') => api<Message>(`/messages/${m.id}/approval`, { body: { action } }),
    onSuccess: (msg) => qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => prev?.map((x) => (x.id === msg.id ? msg : x))),
    onError: toastError,
  });
  return (
    <div className="tone-amber mt-1.5 rounded-lg p-1.5 text-[11px]">
      ⏳ Menunggu persetujuan supervisor{reason ? ` — ${reason}` : ''}
      {can(me, 'inbox.approve') && (
        <div className="mt-1 flex gap-1">
          <button className="rounded border border-emerald-200 bg-white px-2 py-0.5 font-medium text-emerald-700" disabled={act.isPending} onClick={() => act.mutate('approve')}>Setujui & kirim</button>
          <button className="rounded border border-red-200/60 bg-white px-2 py-0.5 text-red-700" disabled={act.isPending} onClick={() => act.mutate('reject')}>Tolak</button>
        </div>
      )}
    </div>
  );
}

const isSnoozed = (c: Conversation) => !!((c.snoozedUntil && new Date(c.snoozedUntil).getTime() > Date.now()) || c.snoozeUntilReply);

/** Tunda percakapan: waktu tertentu atau sampai pelanggan membalas (Inbox Zero). */
function SnoozeItems({ conversation, close }: { conversation: Conversation; close: () => void }) {
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: (b: { until?: string | null; untilReply?: boolean }) => api(`/conversations/${conversation.id}/snooze`, { body: b }),
    onSuccess: (_, b) => {
      close();
      void qc.invalidateQueries({ queryKey: ['conversation', conversation.id] });
      useUi.getState().toast(b.until || b.untilReply ? 'Ditunda — muncul lagi di antrean saat waktunya' : 'Tidak lagi ditunda', 'info');
    },
    onError: toastError,
  });
  const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
  const tomorrow9 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.toISOString(); };
  return (
    <>
      {isSnoozed(conversation) && <button className={`${menuItem} text-indigo-600`} onClick={() => act.mutate({ until: null, untilReply: false })}>Batalkan tunda</button>}
      <button className={menuItem} onClick={() => act.mutate({ until: at(1) })}>1 jam</button>
      <button className={menuItem} onClick={() => act.mutate({ until: at(3) })}>3 jam</button>
      <button className={menuItem} onClick={() => act.mutate({ until: tomorrow9() })}>Besok 09.00</button>
      <button className={menuItem} onClick={() => act.mutate({ until: at(24 * 7) })}>1 minggu</button>
      <button className={menuItem} onClick={() => act.mutate({ untilReply: true })}>Sampai pelanggan membalas</button>
    </>
  );
}

/** Bisukan notifikasi percakapan ini untuk diri sendiri (ADR-0030). */
function MuteItem({ conversationId, close }: { conversationId: string; close: () => void }) {
  const mutes = useQuery({ queryKey: ['notification-mutes'], queryFn: () => api<{ kind: string; targetId: string }[]>('/notifications/mutes') });
  const qc = useQueryClient();
  const muted = !!mutes.data?.some((m) => m.kind === 'conversation' && m.targetId === conversationId);
  const toggle = async () => {
    close();
    try {
      if (muted) await api(`/notifications/mutes?kind=conversation&targetId=${conversationId}`, { method: 'DELETE' });
      else await api('/notifications/mutes', { body: { kind: 'conversation', targetId: conversationId } });
      await qc.invalidateQueries({ queryKey: ['notification-mutes'] });
      useUi.getState().toast(muted ? 'Notifikasi percakapan dinyalakan lagi' : 'Notifikasi percakapan dibisukan', 'info');
    } catch (err) {
      toastError(err);
    }
  };
  return (
    <button className={menuItem} onClick={() => void toggle()}>
      {muted ? <Bell size={14} /> : <BellOff size={14} />} {muted ? 'Nyalakan notifikasi' : 'Bisukan notifikasi'}
    </button>
  );
}
