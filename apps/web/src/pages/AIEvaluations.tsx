import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, ThumbsDown } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { REASONS } from '../components/AiFeedback';
import { Empty, ListSkeleton } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Ev { id: string; conversationId: string | null; aiText: string | null; customerText: string | null; correction: string | null; reason: string | null; reasonLabel: string | null; status: 'open' | 'applied' | 'dismissed'; userName: string | null; createdAt: string; kbDocumentId: string | null }
interface Summary { days: number; down: number; up: number; open: number; autopilotTotal: number; handovers: number; ungrounded: number }
const TABS = [['open', 'Perlu ditinjau'], ['applied', 'Sudah jadi pengetahuan'], ['dismissed', 'Diabaikan'], ['all', 'Semua']] as const;

/** Evaluasi AI (ADR-0037): antrean 👎 staf + pemantau kualitas. Koreksi → dokumen pengetahuan draft. */
export function AiEvaluationsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<(typeof TABS)[number][0]>('open');
  const list = useQuery({ queryKey: ['ai-eval', status], queryFn: () => api<Ev[]>(`/ai/evaluations?status=${status}`) });
  const sum = useQuery({ queryKey: ['ai-eval-summary'], queryFn: () => api<Summary>('/ai/evaluations/summary') });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['ai-eval'] }); void qc.invalidateQueries({ queryKey: ['ai-eval-summary'] }); };
  const patch = useMutation({ mutationFn: (p: { id: string; body: Record<string, unknown> }) => api(`/ai/evaluations/${p.id}`, { method: 'PATCH', body: p.body }), onSuccess: refresh, onError: toastError });
  const apply = useMutation({ mutationFn: (id: string) => api(`/ai/evaluations/${id}/apply`, { method: 'POST', body: {} }), onSuccess: () => { refresh(); useUi.getState().toast('Dibuat sebagai draft di Pengetahuan', 'info'); }, onError: toastError });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const s = sum.data;
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-4xl">
        <div className="mb-5 flex items-center gap-3"><ClipboardCheck className="text-indigo-500" />
          <div><h1 className="text-xl font-semibold">Evaluasi AI</h1><p className="text-sm text-slate-500">Koreksi sekali di sini; jadikan pengetahuan agar AI menjawab benar di semua channel.</p></div></div>
        {s && (
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            {([['👎 (30 hari)', s.down], ['👍 (30 hari)', s.up], ['Auto-Pilot diserahkan', `${s.handovers}/${s.autopilotTotal}`], ['Jawaban tanpa dasar data', s.ungrounded]] as const).map(([l, v]) => (
              <div key={l} className="card p-3"><div className="text-xs text-slate-500">{l}</div><div className="text-xl font-semibold tabular-nums">{v}</div></div>
            ))}
          </div>
        )}
        <div className="mb-3 flex flex-wrap gap-1">{TABS.map(([k, l]) => <button key={k} className={status === k ? 'chip-on' : 'chip-off'} onClick={() => setStatus(k)}>{l}</button>)}</div>
        {!list.data ? <ListSkeleton /> : list.data.length === 0 ? (
          <Empty icon={<ThumbsDown size={36} />} title="Belum ada evaluasi" hint="Di Inbox, arahkan kursor ke balasan AI lalu tekan 👎 bila kurang pas." actions={[{ label: 'Buka Inbox', to: '/inbox' }]} />
        ) : (
          <div className="space-y-3">
            {list.data.map((e) => (
              <div key={e.id} className="card p-4 text-sm">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="badge tone-red">{e.reasonLabel ?? REASONS[e.reason ?? ''] ?? '—'}</span>
                  <span>{e.userName ?? 'Staf'} · {new Date(e.createdAt).toLocaleString('id-ID')}</span>
                  {e.conversationId && <Link className="text-indigo-600" to={`/inbox/${e.conversationId}`}>Lihat percakapan</Link>}
                  {e.status === 'applied' && <span className="badge tone-emerald">Jadi pengetahuan</span>}
                </div>
                {e.customerText && <p className="mb-1"><span className="text-slate-400">Pelanggan:</span> {e.customerText}</p>}
                <p className="mb-2"><span className="text-slate-400">AI:</span> {e.aiText}</p>
                {e.status === 'open' && (
                  <>
                    <textarea className="input mb-2 min-h-16" placeholder="Jawaban yang benar…" value={draft[e.id] ?? e.correction ?? ''} onChange={(ev) => setDraft({ ...draft, [e.id]: ev.target.value })} maxLength={2000} />
                    <div className="flex flex-wrap gap-2">
                      <button className="btn-primary" disabled={apply.isPending || !(draft[e.id] ?? e.correction)?.trim()} onClick={() => patch.mutateAsync({ id: e.id, body: { correction: draft[e.id] ?? e.correction ?? '' } }).then(() => apply.mutate(e.id))}>Jadikan pengetahuan</button>
                      <button className="btn-ghost" onClick={() => patch.mutate({ id: e.id, body: { status: 'dismissed' } })}>Abaikan</button>
                    </div>
                  </>
                )}
                {e.status !== 'open' && e.correction && <p className="rounded-md bg-slate-50 p-2 text-slate-600"><span className="text-slate-400">Seharusnya:</span> {e.correction}</p>}
                {e.status === 'dismissed' && <button className="btn-ghost mt-2" onClick={() => patch.mutate({ id: e.id, body: { status: 'open' } })}>Buka lagi</button>}
                {e.kbDocumentId && <Link className="mt-2 inline-block text-xs text-indigo-600" to="/ai/knowledge">Lihat di Pengetahuan</Link>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
