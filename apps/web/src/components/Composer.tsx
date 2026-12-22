import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CalendarSearch, Clock, Eye, FileCheck2, FileText, Loader2, Lock, Package, Paperclip, Plus, Send, Smile, X, Zap } from 'lucide-react';
import type { WaSendExtras } from '@omni/shared';
import { VoiceRecorder, WaAttachMenu } from './WhatsAppTools';
import { EmojiPicker } from './EmojiPicker';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { PROFANITY_CONFIRM_CODE, WS, type Attachment } from '@omni/shared';
import { ApiError, api, fileUrl, rupiah, uploadFile, type Canned, type ComposeInfo, type Conversation, type Me, type Message, type MessageTemplate, type Product, can } from '../lib/api';
import { Modal } from './ui';
import { ActionHint } from './ActionHint';
import { BookingLinkModal, SuggestSlotsModal } from './calendar/BookingModals';
import { useIsPhone, useMediaQuery } from './layout';
import { appendMessage, getSocket } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';

export function Composer({ conversation }: { me: Me; conversation: Conversation }) {
  const qc = useQueryClient();
  const id = conversation.id;
  const [mode, setMode] = useState<'reply' | 'note' | 'whisper'>('reply');
  const meUser = qc.getQueryData<Me>(['me']);
  const isManager = can(meUser, 'inbox.whisper');
  const phone = useIsPhone();
  const touch = useMediaQuery('(hover: none)'); // keyboard layar: Enter = baris baru, kirim lewat tombol
  const [pendingMacro, setPendingMacro] = useState<{ id: string; title: string; actions: { type: string }[] } | null>(null);
  const macroList = useQuery({ queryKey: ['macros'], queryFn: () => api<{ id: string; shortcode: string; title: string; body: string; actions: { type: string }[] }[]>('/macros'), staleTime: 60_000 });
  const mentionTargets = useQuery({ queryKey: ['mention-targets'], queryFn: () => api<{ users: { id: string; name: string; handle: string }[]; teams: { id: string; name: string; handle: string }[] }>('/mention-targets'), staleTime: 300_000, enabled: mode !== 'reply' });
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState(false);
  const [cannedIndex, setCannedIndex] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isTyping = useRef(false);

  const canned = useQuery({ queryKey: ['canned'], queryFn: () => api<Canned[]>('/canned') });
  const info = useQuery({
    queryKey: ['compose-info', id, conversation.lastCustomerMessageAt],
    queryFn: () => api<ComposeInfo>(`/conversations/${id}/compose-info`),
  });
  const [templateOpen, setTemplateOpen] = useState(false);
  const [bookingOpen, setBookingOpen] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [productOpen, setProductOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [waMenu, setWaMenu] = useState(false);
  const [recording, setRecording] = useState(false);
  const [viewOnce, setViewOnce] = useState(false);
  const isWa = conversation.channel.type === 'wa_baileys';
  const isGroup = isWa && !!conversation.meta?.isGroup;
  // Mention anggota grup: @nomor
  const group = useQuery({
    queryKey: ['wa-group', id],
    queryFn: () => api<{ participants: { id: string; phone: string | null; admin: string | null }[] }>(`/conversations/${id}/wa-group`),
    enabled: isGroup,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const mentionQ = isGroup ? /(?:^|\s)@([\w]*)$/.exec(text.slice(0, area.current?.selectionStart ?? text.length))?.[1] : undefined;
  const knownNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of qc.getQueryData<Message[]>(['messages', id]) ?? []) {
      const s = m.meta.sender as { jid?: string; name?: string | null } | undefined;
      if (s?.jid && s.name) map.set(s.jid, s.name);
    }
    return map;
  }, [id, qc, text]); // eslint-disable-line react-hooks/exhaustive-deps
  const mentionList = mentionQ === undefined ? [] : (group.data?.participants ?? []).filter((p) => {
    const label = `${knownNames.get(p.id) ?? ''} ${p.phone ?? ''}`.toLowerCase();
    return !mentionQ || label.includes(mentionQ.toLowerCase());
  }).slice(0, 6);
  const mentionUser = (p: { id: string; phone: string | null }) => p.id.split('@')[0]!.split(':')[0]!;
  function pickMention(p: { id: string; phone: string | null }) {
    const pos = area.current?.selectionStart ?? text.length;
    const before = text.slice(0, pos).replace(/@[\w]*$/, `@${mentionUser(p)} `);
    onChange(before + text.slice(pos));
    area.current?.focus();
  }
  function mentionsIn(t: string) {
    return (group.data?.participants ?? []).filter((p) => t.includes(`@${mentionUser(p)}`)).map((p) => p.id);
  }
  async function sendExtra(wa: WaSendExtras, extra: { body?: string; attachments?: unknown[] } = {}) {
    try {
      const msg = await api<Message>(`/conversations/${id}/messages`, { body: { body: extra.body ?? '', attachments: extra.attachments ?? [], wa } });
      appendMessage(qc, msg);
    } catch (err) {
      toastError(err);
      throw err;
    }
  }
  const windowClosed = info.data && !info.data.windowOpen;

  const canBook = mode === 'reply' && can(meUser, 'calendar.book') && !conversation.meta?.isGroup;
  const openBooking = () => {
    if (text.startsWith('/')) setText('');
    setBookingOpen(true);
  };

  // "/" di awal kolom → saran canned response
  const slash = text.startsWith('/') && !text.includes('\n') ? text.slice(1).toLowerCase() : null;
  const suggestions = useMemo(
    () =>
      slash === null
        ? []
        : [
            ...(canBook && 'booking'.includes(slash) ? [{ id: '__booking', shortcode: 'booking', body: '📅 Sisipkan tautan booking untuk pelanggan ini' }] : []),
            ...(macroList.data ?? []).filter((m) => m.shortcode.toLowerCase().includes(slash)).map((m) => ({ id: m.id, shortcode: m.shortcode, body: `⚡ ${m.title}${m.actions.length ? ` · ${m.actions.length} aksi` : ''}`, macro: m })),
            ...(canned.data ?? []).filter((c) => c.shortcode.toLowerCase().includes(slash)),
          ].slice(0, 8) as (Canned & { macro?: { id: string; title: string; actions: { type: string }[] } })[],
    [slash, canned.data, macroList.data, canBook],
  );

  useEffect(() => setCannedIndex(0), [slash]);
  // Kartu Co-Pilot "Edit" → isi kolom ketik
  const pending = useUi((s) => s.pendingSuggestion);
  useEffect(() => {
    if (pending?.conversationId === id) {
      setText(pending.text);
      setMode('reply');
      area.current?.focus();
    }
  }, [pending, id]);
  useEffect(() => () => setTypingState(false), []); // eslint-disable-line react-hooks/exhaustive-deps

  function setTypingState(typing: boolean) {
    if (isTyping.current === typing) return;
    isTyping.current = typing;
    getSocket()?.emit(WS.typingSet, { conversationId: id, typing });
  }

  function onChange(v: string) {
    setText(v);
    setTypingState(v.length > 0);
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTypingState(false), 3000);
  }

  function applyCanned(c: Canned & { macro?: { id: string; title: string; actions: { type: string }[] } }) {
    if (c.id === '__booking') return openBooking();
    if (c.macro) {
      const mac = c.macro;
      void api<{ text: string }>(`/conversations/${id}/macros/${mac.id}`, { body: { preview: true } }).then((r) => (setText(r.text), setPendingMacro(mac), setMode('reply'), area.current?.focus())).catch(toastError);
      return;
    }
    setText(c.body);
    if (c.attachments?.length) setFiles((prev) => [...prev, ...c.attachments!.filter((a) => !prev.some((x) => x.key === a.key))]);
    area.current?.focus();
  }

  async function onFiles(list: FileList | null) {
    if (!list) return;
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try {
        const att = await uploadFile(f);
        setFiles((prev) => [...prev, att]);
      } catch (err) {
        toastError(err);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function send() {
    if (sending || uploading || (!text.trim() && !files.length && !pendingMacro)) return;
    setSending(true);
    try {
      if (pendingMacro && mode === 'reply') {
        const r = await api<{ done: string[] }>(`/conversations/${id}/macros/${pendingMacro.id}`, { body: { body: text } });
        useUi.getState().toast(`Macro "${pendingMacro.title}" dijalankan${r.done.length ? `: ${r.done.join(', ')}` : ''}`, 'info');
        setPendingMacro(null);
        setText('');
        void qc.invalidateQueries({ queryKey: ['messages', id] });
        return;
      }
      if (mode === 'whisper') {
        await api(`/conversations/${id}/whisper`, { body: { text } });
        setText('');
        return;
      }
      const payload = {
        body: text,
        attachments: mode !== 'reply' ? [] : files,
        isPrivateNote: mode === 'note',
        ...(isWa && mode === 'reply' && ((viewOnce && files.length) || mentionsIn(text).length)
          ? { wa: { ...(viewOnce && files.length ? { viewOnce: true } : {}), ...(mentionsIn(text).length ? { mentions: mentionsIn(text) } : {}) } }
          : {}),
        ...(mode === 'reply' && useUi.getState().replyTo?.conversationId === id ? { replyToMessageId: useUi.getState().replyTo!.id } : {}),
      };
      let msg: Message & { profanity?: { level: string; count: number } };
      try {
        msg = await api(`/conversations/${id}/messages`, { body: payload });
      } catch (err) {
        // Filter kata kasar mode blokir (ADR-0042): agen menegaskan, atau mengubah kalimat
        if (!(err instanceof ApiError && err.status === 409 && err.data?.code === PROFANITY_CONFIRM_CODE)) throw err;
        if (!confirm(`${err.message}\n\nTetap kirim?`)) return;
        msg = await api(`/conversations/${id}/messages`, { body: { ...payload, confirmProfanity: true } });
      }
      if (msg.profanity && !msg.isPrivateNote) useUi.getState().toast(`Perhatian: pesan terkirim mengandung kata kasar/terlarang (${msg.profanity.level}). Jaga bahasa yang sopan.`, 'info');
      appendMessage(qc, msg);
      const p = useUi.getState().pendingSuggestion;
      if (p?.conversationId === id && mode === 'reply') {
        void api(`/ai/suggestions/${p.suggestionId}/feedback`, { body: { action: 'picked', finalText: text } }).catch(() => undefined);
        useUi.getState().setPendingSuggestion(null);
        qc.setQueryData(['ai-suggestions', id], null);
      }
      setText('');
      setFiles([]);
      setViewOnce(false);
      setTypingState(false);
      if (useUi.getState().replyTo?.conversationId === id) useUi.getState().setReplyTo(null);
    } catch (err) {
      toastError(err);
    } finally {
      setSending(false);
      area.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionList.length && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      return pickMention(mentionList[0]!);
    }
    if (suggestions.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        return setCannedIndex((i) => (i + 1) % suggestions.length);
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        return setCannedIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        return applyCanned(suggestions[cannedIndex]!);
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !touch) {
      e.preventDefault();
      void send();
    }
  }

  const note = mode !== 'reply';
  // @mention di catatan/bisikan
  const atQ = note ? /(?:^|\s)@([\p{L}\p{N}_.-]*)$/u.exec(text.slice(0, area.current?.selectionStart ?? text.length))?.[1] : undefined;
  const atList = atQ === undefined ? [] : [...(mentionTargets.data?.teams ?? []).map((t) => ({ key: `t${t.id}`, handle: t.handle, label: `👥 ${t.name}` })), ...(mentionTargets.data?.users ?? []).map((u) => ({ key: u.id, handle: u.handle, label: u.name }))].filter((x) => !atQ || x.handle.includes(atQ.toLowerCase()) || x.label.toLowerCase().includes(atQ.toLowerCase())).slice(0, 6);
  function pickAt(handle: string) {
    const pos = area.current?.selectionStart ?? text.length;
    onChange(text.slice(0, pos).replace(/@[\p{L}\p{N}_.-]*$/u, `@${handle} `) + text.slice(pos));
    area.current?.focus();
  }
  const replyTo = useUi((s) => (s.replyTo?.conversationId === id ? s.replyTo : null));

  return (
    <div className="pb-safe shrink-0 border-t border-slate-200 bg-white">
      <div className="px-2 pb-2 pt-1.5 md:px-4 md:pb-4 md:pt-2">
      {windowClosed && !note && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200">
          <Clock size={14} />
          {info.data!.capabilities.templates
            ? 'Jendela 24 jam sudah lewat. Pesan bebas tidak bisa dikirim — gunakan template resmi.'
            : 'Jendela 24 jam sudah lewat. Balasan bisa dikirim lagi setelah pelanggan mengirim pesan.'}
          {info.data!.capabilities.templates && (
            <button className="ml-auto font-semibold underline" onClick={() => setTemplateOpen(true)}>
              Pilih template
            </button>
          )}
        </div>
      )}
      {suggestOpen && <SuggestSlotsModal contactId={conversation.contact.id} conversationId={id} onInsert={(t) => (onChange(t), area.current?.focus())} onClose={() => setSuggestOpen(false)} />}
      {bookingOpen && <BookingLinkModal contactId={conversation.contact.id} conversationId={id} onInsert={(t) => (onChange(t), area.current?.focus())} onClose={() => setBookingOpen(false)} />}
      {templateOpen && <TemplatePicker conversation={conversation} onClose={() => setTemplateOpen(false)} />}
      {productOpen && (
        <ProductPicker
          onClose={() => setProductOpen(false)}
          onPick={(p) => {
            onChange(`*${p.name}*\nHarga: ${rupiah(p.price, p.currency)}${p.stock != null ? `\nStok: ${p.stock}` : ''}${p.description ? `\n\n${p.description}` : ''}`);
            setFiles(p.images.slice(0, 1));
            setMode('reply');
            setProductOpen(false);
            area.current?.focus();
          }}
        />
      )}
      <div className="mb-1.5 flex items-center gap-1 md:mb-2">
        <button
          onClick={() => setMode('reply')}
          className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium max-md:min-h-9 ${!note ? 'bg-indigo-50 text-indigo-700' : 'text-slate-500 hover:bg-slate-100'}`}
        >
          Balas
        </button>
        <button
          onClick={() => setMode('note')}
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium max-md:min-h-9 ${mode === 'note' ? 'tone-amber' : 'text-slate-500 hover:bg-slate-100'}`}
        >
          <Lock size={11} /> Catatan Internal
        </button>
        {isManager && conversation.assignee && (
          <button
            onClick={() => setMode('whisper')}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium max-md:min-h-9 ${mode === 'whisper' ? 'tone-violet' : 'text-slate-500 hover:bg-slate-100'}`}
            title={`Bisikan hanya untuk ${conversation.assignee.name}`}
          >
            🤫 Bisikan
          </button>
        )}
        <span className="ml-auto min-w-0 truncate text-[11px] text-slate-400 max-lg:hidden">
          Ketik <kbd className="rounded bg-slate-100 px-1">/</kbd> untuk template · Enter kirim · Shift+Enter baris baru
        </span>
      </div>

      {replyTo && !note && (
        <div className="mb-2 flex items-start gap-2 rounded-lg border-l-4 border-indigo-400 bg-indigo-50 px-3 py-1.5 text-xs">
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-indigo-700">Membalas {replyTo.direction === 'in' ? 'pelanggan' : 'pesan Anda'}</div>
            <div className="truncate text-slate-600">{replyTo.body}</div>
          </div>
          <button className="text-slate-400 hover:text-slate-700" onClick={() => useUi.getState().setReplyTo(null)}>
            <X size={14} />
          </button>
        </div>
      )}
      <div className={`relative rounded-xl ring-1 ${note ? 'bg-amber-50 ring-amber-200' : 'bg-white ring-slate-200 focus-within:ring-indigo-300'}`}>
        {pendingMacro && (
          <div className="flex items-center gap-2 border-b border-indigo-100 bg-indigo-50 px-3 py-1 text-xs text-indigo-800">
            ⚡ Macro <b>{pendingMacro.title}</b>{pendingMacro.actions.length ? ` — juga menjalankan ${pendingMacro.actions.map((a) => a.type).join(', ')}` : ''}
            <button className="ml-auto" onClick={() => (setPendingMacro(null), setText(''))}><X size={12} /></button>
          </div>
        )}
        {atList.length > 0 && (
          <div className="absolute bottom-full left-0 mb-2 w-72 overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
            {atList.map((x) => (
              <button key={x.key} onMouseDown={(e) => (e.preventDefault(), pickAt(x.handle))} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50">
                <span className="font-medium">@{x.handle}</span> <span className="truncate text-xs text-slate-500">{x.label}</span>
              </button>
            ))}
          </div>
        )}
        {suggestions.length > 0 && (
          <div className="absolute bottom-full left-0 mb-2 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
            {suggestions.map((c, i) => (
              <button
                key={c.id}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCanned(c);
                }}
                className={`flex w-full items-start gap-2 px-3 py-2 text-left text-sm ${i === cannedIndex ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
              >
                <Zap size={14} className="mt-0.5 shrink-0 text-indigo-500" />
                <span className="shrink-0 font-medium">/{c.shortcode}</span>
                <span className="truncate text-slate-500">{c.body}</span>
              </button>
            ))}
          </div>
        )}

        {files.length > 0 && !note && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {files.map((f) => (
              <div key={f.key} className="relative flex items-center gap-2 rounded-lg bg-slate-100 py-1 pl-1 pr-7 text-xs">
                {f.kind === 'image' ? (
                  <img src={fileUrl(f.key)} className="h-9 w-9 rounded object-cover" alt="" />
                ) : (
                  <FileText size={18} className="m-2 text-slate-500" />
                )}
                <span className="max-w-40 truncate">{f.name}</span>
                <button className="absolute right-1.5 text-slate-400 hover:text-slate-700" onClick={() => setFiles((p) => p.filter((x) => x.key !== f.key))}>
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {mentionList.length > 0 && (
          <div className="border-b border-slate-100 py-1">
            {mentionList.map((p) => (
              <button key={p.id} onClick={() => pickMention(p)} className="flex w-full items-center gap-2 px-3 py-1 text-left text-sm hover:bg-slate-50">
                @{mentionUser(p)} <span className="text-xs text-slate-400">{knownNames.get(p.id) ?? ''}{p.admin ? ' · admin' : ''}</span>
              </button>
            ))}
          </div>
        )}
        {recording && (
          <div className="p-2">
            <VoiceRecorder onSend={sendExtra} onCancel={() => setRecording(false)} />
          </div>
        )}
        <textarea
          ref={area}
          rows={phone ? 2 : 3}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            if (!note && e.clipboardData.files.length) {
              e.preventDefault();
              void onFiles(e.clipboardData.files);
            }
          }}
          placeholder={mode === 'whisper' ? `Bisikan untuk ${conversation.assignee?.name ?? 'penangani'} (tidak terlihat pelanggan)…` : note ? 'Catatan untuk tim — ketik @nama atau @tim untuk menandai rekan…' : 'Tulis balasan…'}
          className="block max-h-48 w-full resize-none bg-transparent px-3 py-2.5 text-sm outline-none"
        />

        <div className="flex items-center justify-between gap-1 px-1 pb-1 md:px-2 md:pb-2">
          <div className="relative flex min-w-0 flex-wrap items-center md:gap-1">
            <button className="btn-ghost p-2" title="Emoji" onClick={() => setEmojiOpen((v) => !v)}>
              <Smile size={16} />
            </button>
            {emojiOpen && (
              <EmojiPicker
                className="absolute bottom-11 left-0"
                onClose={() => setEmojiOpen(false)}
                onPick={(e) => {
                  const el = area.current;
                  const s = el?.selectionStart ?? text.length;
                  const en = el?.selectionEnd ?? text.length;
                  onChange(text.slice(0, s) + e + text.slice(en));
                  requestAnimationFrame(() => {
                    el?.focus();
                    el?.setSelectionRange(s + e.length, s + e.length);
                  });
                }}
              />
            )}
            {!note && (
              <>
                <input ref={fileInput} type="file" multiple hidden onChange={(e) => (void onFiles(e.target.files), (e.target.value = ''))} />
                <button className="btn-ghost p-2" title="Lampirkan file" onClick={() => fileInput.current?.click()}>
                  {uploading ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
                </button>
              </>
            )}
            {isWa && !note && (
              <>
                <button className="btn-ghost p-2" title="Lokasi, kontak, polling, pesan suara" onClick={() => setWaMenu((v) => !v)}>
                  <Plus size={16} />
                </button>
                {waMenu && <WaAttachMenu onSend={sendExtra} onVoice={() => setRecording(true)} onClose={() => setWaMenu(false)} />}
                {files.some((f) => f.kind === 'image' || f.kind === 'video') && (
                  <button className={`btn-ghost p-2 ${viewOnce ? 'bg-indigo-50 text-indigo-700' : ''}`} title="Sekali lihat (view once)" onClick={() => setViewOnce((v) => !v)}>
                    <Eye size={16} />
                  </button>
                )}
              </>
            )}
            <button className="btn-ghost p-2" title="Template balasan" onClick={() => (onChange('/'), area.current?.focus())}>
              <Zap size={16} />
            </button>
            {canBook && (
              <button className="btn-ghost p-2" title="Booking (/booking)" aria-label="Booking" onClick={openBooking}>
                <CalendarPlus size={16} />
              </button>
            )}
            {canBook && can(meUser, 'ai.use') && (
              <button className="btn-ghost p-2 text-violet-600" title="Sarankan slot kosong (AI)" aria-label="Sarankan slot kosong" onClick={() => setSuggestOpen(true)}>
                <CalendarSearch size={16} />
              </button>
            )}
            {!note && (
              <button className="btn-ghost p-2" title="Kirim info produk" onClick={() => setProductOpen(true)}>
                <Package size={16} />
              </button>
            )}
            {info.data?.capabilities.templates && !note && (
              <button className="btn-ghost p-2" title="Template resmi WhatsApp" onClick={() => setTemplateOpen(true)}>
                <FileCheck2 size={16} />
              </button>
            )}
          </div>
          <button
            onClick={send}
            disabled={sending || !!uploading || (!text.trim() && !files.length && !pendingMacro) || (!!windowClosed && !note)}
            className={`shrink-0 ${note ? 'btn-warning' : 'btn-primary'}`}
            aria-label="Kirim"
          >
            {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            <span className="max-sm:hidden">{mode === 'whisper' ? 'Bisikkan' : note ? 'Simpan catatan' : pendingMacro ? 'Jalankan macro' : 'Kirim'}</span>
          </button>
        </div>
      </div>
      </div>
    </div>
  );
}

function TemplatePicker({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const qc = useQueryClient();
  const templates = useQuery({
    queryKey: ['templates', conversation.channel.id],
    queryFn: () => api<MessageTemplate[]>(`/channels/${conversation.channel.id}/templates`),
  });
  const [selected, setSelected] = useState<MessageTemplate | null>(null);
  const [params, setParams] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const bodyText = selected?.components.find((c) => c.type === 'BODY')?.text ?? '';
  const count = Math.max(0, ...Array.from(bodyText.matchAll(/\{\{(\d+)\}\}/g)).map((m) => Number(m[1])));
  const preview = bodyText.replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] || `{{${n}}}`);

  async function send() {
    if (!selected) return;
    setSending(true);
    try {
      const msg = await api<Message>(`/conversations/${conversation.id}/messages`, {
        body: { template: { id: selected.id, params: params.slice(0, count) } },
      });
      appendMessage(qc, msg);
      onClose();
    } catch (err) {
      toastError(err);
    } finally {
      setSending(false);
    }
  }

  const approved = templates.data?.filter((t) => t.status === 'APPROVED') ?? [];
  return (
    <Modal title="Kirim template resmi WhatsApp" onClose={onClose} width="max-w-xl">
      {!selected ? (
        <div className="max-h-96 space-y-1 overflow-y-auto">
          {approved.length === 0 && (
            <ActionHint code="channel.no_templates" params={{ id: conversation.channel.id }} />
          )}
          {approved.map((t) => (
            <button key={t.id} onClick={() => (setSelected(t), setParams([]))} className="block w-full rounded-lg px-3 py-2 text-left hover:bg-slate-50">
              <div className="text-sm font-medium">
                {t.name} <span className="text-xs font-normal text-slate-400">· {t.language} · {t.category}</span>
              </div>
              <div className="truncate text-xs text-slate-500">{t.components.find((c) => c.type === 'BODY')?.text}</div>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <button className="text-xs text-indigo-600" onClick={() => setSelected(null)}>
            ← Pilih template lain
          </button>
          {Array.from({ length: count }, (_, i) => (
            <div key={i}>
              <label className="label">Isi untuk {`{{${i + 1}}}`}</label>
              <input className="input" value={params[i] ?? ''} onChange={(e) => setParams((p) => Object.assign([...p], { [i]: e.target.value }))} />
            </div>
          ))}
          <div className="whitespace-pre-wrap rounded-xl bg-emerald-50 p-3 text-sm text-emerald-950 ring-1 ring-emerald-100">{preview}</div>
          <button className="btn-primary w-full" disabled={sending || params.slice(0, count).some((p) => !p?.trim()) || params.length < count} onClick={send}>
            {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Kirim template
          </button>
        </div>
      )}
    </Modal>
  );
}

function ProductPicker({ onClose, onPick }: { onClose: () => void; onPick: (p: Product) => void }) {
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['products', q, 'active'], queryFn: () => api<Product[]>(`/products?active=true&q=${encodeURIComponent(q)}`) });
  return (
    <Modal title="Kirim info produk" onClose={onClose}>
      <input className="input mb-2" placeholder="Cari produk…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="max-h-80 space-y-1 overflow-y-auto">
        {list.data?.length === 0 && (q ? <p className="py-4 text-center text-sm text-slate-400">Tidak ada produk yang cocok.</p> : <ActionHint tone="info" actions={[{ label: 'Tambah produk', to: '/catalog?do=new-product', perm: 'catalog.manage' }]}>Belum ada produk aktif di katalog.</ActionHint>)}
        {list.data?.map((p) => (
          <button key={p.id} onClick={() => onPick(p)} className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-slate-50">
            {p.images[0] ? <img src={fileUrl(p.images[0].key)} className="h-10 w-10 rounded object-cover" alt="" /> : <div className="h-10 w-10 rounded bg-slate-100" />}
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{p.name}</div>
              <div className="text-xs text-slate-500">{rupiah(p.price, p.currency)}{p.stock != null ? ` · stok ${p.stock}` : ''}</div>
            </div>
          </button>
        ))}
      </div>
    </Modal>
  );
}
