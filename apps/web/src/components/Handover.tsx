/** Serah terima AI → manusia di chat (ADR-0049): pil penanda, kartu ringkasan, dan dialog penyerahan manual. Hanya terlihat tim. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, Lock, UserCheck, UserRound } from 'lucide-react';
import { useState } from 'react';
import { sentimentLabel, type HandoverCard } from '@omni/shared';
import { api, can, type Conversation, type Me, type Message, type TeamUser } from '../lib/api';
import { clockTime } from '../lib/format';
import { toastError, useUi } from '../lib/store';
import { NewTicketModal } from '../pages/Tickets';
import { Modal } from './ui';

export const isHandoverPill = (m: Message) => !!(m.meta as { handoverEvent?: unknown }).handoverEvent;
export const handoverCardOf = (m: Message) => (m.meta as { handoverSummary?: Partial<HandoverCard> & Pick<HandoverCard, 'need' | 'status'> }).handoverSummary;

export function HandoverPill({ m }: { m: Message }) {
  return (
    <div className="mb-2 flex justify-center" data-handover="pill">
      <span className="flex max-w-[90%] items-baseline gap-2 rounded-2xl border border-teal-200 bg-teal-50 px-3 py-1 text-xs text-teal-900" title="Catatan internal: tidak terlihat pelanggan">
        <span className="[overflow-wrap:anywhere]">{m.body}</span>
        <time className="shrink-0 text-teal-700">{clockTime(m.createdAt)}</time>
      </span>
    </div>
  );
}

const TONE: Record<string, string> = { positif: 'tone-emerald', negatif: 'tone-red', frustrasi: 'tone-red', netral: 'tone-slate' };

export function HandoverCardView({ m, me, conversation }: { m: Message; me: Me; conversation: Conversation }) {
  const card = handoverCardOf(m)!;
  const qc = useQueryClient();
  const [ticket, setTicket] = useState(false);
  const mine = conversation.assignee?.id === me.id;
  const take = useMutation({
    mutationFn: () => api(`/conversations/${conversation.id}`, { method: 'PATCH', body: { assigneeId: me.id } }),
    onSuccess: () => (useUi.getState().toast('Percakapan Anda ambil alih', 'info'), void qc.invalidateQueries({ queryKey: ['conversations'] }), void qc.invalidateQueries({ queryKey: ['conversation', conversation.id] })),
    onError: toastError,
  });
  const btn = 'btn-outline min-h-8 px-2.5 py-1 text-xs max-md:min-h-10';
  return (
    <div className="mb-3 flex justify-center" data-handover="card">
      <section aria-label="Ringkasan handover" className="w-full max-w-xl rounded-xl border border-teal-200 bg-white text-sm text-slate-900">
        <header className="flex items-center gap-2 rounded-t-xl border-b border-teal-100 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-900">
          <span className="flex-1">🤝 Ringkasan handover</span>
          <span className="flex items-center gap-1 font-normal text-teal-700"><Lock size={11} /> Hanya tim</span>
          <time className="font-normal text-teal-700">{clockTime(m.createdAt)}</time>
        </header>
        <div className="space-y-1.5 px-3.5 py-3 [overflow-wrap:anywhere]">
          {/* Kartu sebelum ADR-0049 tidak punya judul */}
          <p className="font-semibold">{card.title ?? '🤝 Handover ke tim'}</p>
          <p><b>Kebutuhan:</b> {card.need}</p>
          <p><b>Status:</b> {card.status}</p>
          <p><b>Sentimen:</b> <span className={`badge ${TONE[card.sentiment ?? ''] ?? 'tone-slate'}`}>{sentimentLabel(card.sentiment)}</span></p>
        </div>
        {conversation.status !== 'resolved' && (
          <footer className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-3.5 py-2">
            {mine ? <span className="flex items-center gap-1 text-xs text-teal-800"><UserCheck size={14} /> Anda yang menangani</span> : can(me, 'inbox.update') && <button type="button" className={btn} disabled={take.isPending} onClick={() => take.mutate()}><UserCheck size={14} /> Ambil alih</button>}
            {can(me, 'tickets.manage') && <button type="button" className={btn} onClick={() => setTicket(true)}><LifeBuoy size={14} /> Buat tiket</button>}
          </footer>
        )}
        {ticket && <NewTicketModal me={me} conversationId={conversation.id} onClose={() => setTicket(false)} onDone={() => (setTicket(false), void qc.invalidateQueries({ queryKey: ['conv-tickets', conversation.id] }))} />}
      </section>
    </div>
  );
}

export function HandoverModal({ me, conversation, onClose }: { me: Me; conversation: Conversation; onClose: () => void }) {
  const qc = useQueryClient();
  const users = useQuery({ queryKey: ['users'], queryFn: () => api<TeamUser[]>('/users'), staleTime: 60_000 });
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const short = reason.trim().length > 0 && reason.trim().length < 3;
  const send = useMutation({
    mutationFn: () => api(`/conversations/${conversation.id}/handover`, { body: { ...(reason.trim() ? { reasonLabel: reason.trim() } : {}), ...(to ? { toUserId: to } : {}) } }),
    onSuccess: () => (useUi.getState().toast('Diserahkan. AI berhenti membalas percakapan ini.', 'info'), void qc.invalidateQueries({ queryKey: ['conversations'] }), onClose()),
    onError: toastError,
  });
  const choices = (users.data ?? []).filter((u) => can(me, 'inbox.assign') || u.id === me.id);
  return (
    <Modal title="Serahkan ke manusia" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), send.mutate())}>
        <p className="text-sm text-slate-600">AI berhenti membalas dan staf menerima ringkasan percakapan. Pelanggan tidak menerima pesan apa pun. Untuk melanjutkan AI, pilih lagi mode Auto-Pilot.</p>
        <div><label className="label" htmlFor="ho-to">Serahkan ke</label><select id="ho-to" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">{conversation.assignee ? `Tetap di ${conversation.assignee.name}` : 'Otomatis sesuai aturan tim'}</option>{choices.map((u) => <option key={u.id} value={u.id}>{u.name}{u.id === me.id ? ' (saya)' : ''}</option>)}</select></div>
        <div><label className="label" htmlFor="ho-why">Alasan <span className="font-normal text-slate-500">(opsional)</span></label><input id="ho-why" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="mis. Pelanggan minta harga khusus" />{short && <p className="mt-1 text-xs text-red-600">Tulis minimal 3 huruf, atau kosongkan.</p>}</div>
        <button className="btn-primary w-full" disabled={send.isPending || short}><UserRound size={14} /> Serahkan</button>
      </form>
    </Modal>
  );
}
