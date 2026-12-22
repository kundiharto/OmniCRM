import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, MessageCircle, Phone, PhoneMissed, Undo2, Video } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CALL_NEEDS_FOLLOWUP, CALL_OUTCOME_LABEL, formatPhone, type CallAction, type CallOutcome, type CallReplyMode } from '@omni/shared';
import { ActionHint } from '../components/ActionHint';
import { api, can, type Me } from '../lib/api';
import { toastError } from '../lib/store';

interface CallRow {
  id: string; outcome: CallOutcome; isVideo: boolean; isGroup: boolean; replySent: boolean; rejectError: string | null; decision: string | null; startedAt: string;
  handledAt: string | null; handledByName: string | null; conversationId: string | null; channelName: string; contactName: string | null; contactPhone: string | null;
}
interface CallList { calls: CallRow[]; stats: { days: number; byOutcome: { outcome: CallOutcome; n: number }[]; pending: number }; settings: { action: CallAction; reply: CallReplyMode } }

const TONE: Record<CallOutcome, string> = { ringing: 'tone-sky', missed: 'tone-red', cancelled: 'tone-red', rejected_auto: 'tone-amber', declined: 'tone-slate', answered: 'tone-emerald' };
const ACTION: Record<CallAction, string> = { none: 'Tidak ada yang ditolak', outside_hours: 'Tolak di luar jam kerja', always: 'Tolak semua' };
const REPLY: Record<CallReplyMode, string> = { off: 'Mati', rejected: 'Bila ditolak otomatis', all: 'Setiap panggilan masuk' };

/** Pengaturan → Panggilan WhatsApp (ADR-0047): riwayat & tindak lanjut. Parameternya diubah di Konfigurasi. */
export function CallsTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'followUp' | 'all'>('followUp');
  const list = useQuery({ queryKey: ['calls', filter], queryFn: () => api<CallList>(`/calls${filter === 'followUp' ? '?followUp=1' : ''}`), refetchInterval: 15_000 });
  const mark = useMutation({
    mutationFn: (v: { id: string; handled: boolean }) => api(`/calls/${v.id}/handled`, { body: { handled: v.handled } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['calls'] }),
    onError: toastError,
  });
  const d = list.data;
  const canEdit = can(me, 'config.view') && (can(me, 'calls.manage') || can(me, 'config.manage'));

  return (
    <div className="page space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900"><Phone size={20} /> Panggilan WhatsApp</h1>
        <p className="mt-1 text-sm text-slate-500">Panggilan masuk ke nomor WhatsApp (QR) dicatat di sini dan di percakapan pelanggan.</p>
      </div>
      <ActionHint tone="info" actions={canEdit ? [{ label: 'Atur tolak & balasan', to: '/settings/config?key=calls.action' }] : []}>
        Panggilan hanya bisa dijawab dari HP. CRM mencatat panggilan, menolaknya, dan membalas lewat chat bila Anda mengaktifkannya.
      </ActionHint>

      {d && (
        <dl className="card grid grid-cols-1 gap-3 p-4 text-sm sm:grid-cols-3">
          <div><dt className="label">Perlu ditindaklanjuti</dt><dd className="text-slate-900">{d.stats.pending} panggilan</dd></div>
          <div><dt className="label">Tolak otomatis</dt><dd>{ACTION[d.settings.action]}</dd></div>
          <div><dt className="label">Balasan otomatis</dt><dd>{REPLY[d.settings.reply]}</dd></div>
        </dl>
      )}

      <div className="card">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          <button className={`rounded-lg px-3 py-1.5 text-sm ${filter === 'followUp' ? 'chip-on' : 'chip-off'}`} onClick={() => setFilter('followUp')}>Perlu ditindaklanjuti</button>
          <button className={`rounded-lg px-3 py-1.5 text-sm ${filter === 'all' ? 'chip-on' : 'chip-off'}`} onClick={() => setFilter('all')}>Semua</button>
          {d && d.stats.byOutcome.length > 0 && (
            <span className="text-xs text-slate-500 sm:ml-auto">{d.stats.days} hari: {d.stats.byOutcome.map((o) => `${CALL_OUTCOME_LABEL[o.outcome]} ${o.n}`).join(' · ')}</span>
          )}
        </div>
        {list.isError ? (
          <p className="p-4 text-sm text-red-600">Riwayat gagal dimuat. <button className="underline" onClick={() => void list.refetch()}>Coba lagi</button></p>
        ) : !d ? (
          <div className="p-4"><div className="skeleton h-24 rounded-xl" /></div>
        ) : d.calls.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">{filter === 'followUp' ? 'Tidak ada panggilan yang perlu ditindaklanjuti.' : 'Belum ada panggilan masuk.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {d.calls.map((c) => (
              <li key={c.id} className="flex flex-col gap-2 p-4 text-sm sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="mt-0.5 shrink-0 text-slate-400" title={c.isVideo ? 'Panggilan video' : 'Panggilan suara'}>{c.isVideo ? <Video size={16} /> : CALL_NEEDS_FOLLOWUP.includes(c.outcome) ? <PhoneMissed size={16} /> : <Phone size={16} />}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-slate-900">{c.isGroup ? 'Panggilan grup' : (c.contactName ?? (formatPhone(c.contactPhone) || 'Nomor tidak diketahui'))}</span>
                      <span className={`badge ${TONE[c.outcome]}`}>{CALL_OUTCOME_LABEL[c.outcome]}</span>
                      {c.replySent && <span className="badge tone-indigo">Dibalas otomatis</span>}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {new Date(c.startedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })} · {c.channelName}
                      {c.handledAt && ` · Ditindaklanjuti ${c.handledByName ?? ''}`}
                    </p>
                    {c.rejectError && <p className="mt-0.5 text-xs text-amber-700">Penolakan otomatis gagal; panggilan tetap berdering di HP.</p>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {c.conversationId && <Link className="btn-outline text-xs" to={`/inbox/${c.conversationId}`}><MessageCircle size={14} /> Buka chat</Link>}
                  {can(me, 'inbox.reply') && !c.isGroup && (c.handledAt ? (
                    <button className="btn-ghost text-xs" disabled={mark.isPending} onClick={() => mark.mutate({ id: c.id, handled: false })}><Undo2 size={14} /> Batalkan</button>
                  ) : CALL_NEEDS_FOLLOWUP.includes(c.outcome) ? (
                    <button className="btn-ghost text-xs" disabled={mark.isPending} onClick={() => mark.mutate({ id: c.id, handled: true })}><Check size={14} /> Tandai selesai</button>
                  ) : null)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
