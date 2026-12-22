import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Check, Loader2, ScanSearch, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { getSocket } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';

interface Extraction { id: string; kind: 'relationship' | 'important_date' | 'preference' | 'followup'; label: string; evidence: string | null; payload: { relation?: string | null; name?: string | null; date?: string | null; title?: string; dueDate?: string | null } }
const REL: Record<string, string> = { pasangan: 'Pasangan', anak: 'Anak', orang_tua: 'Orang tua', saudara: 'Saudara', lainnya: 'Lainnya' };

/** Kartu konfirmasi 1-klik dari AI Passive Extraction (ADR-0021): Simpan / Abaikan. */
export function ExtractionCards({ contactId, conversationId }: { contactId: string; conversationId?: string }) {
  const qc = useQueryClient();
  const key = ['extractions', contactId];
  const list = useQuery({ queryKey: key, queryFn: () => api<Extraction[]>(`/contacts/${contactId}/extractions`) });
  useEffect(() => {
    const s = getSocket();
    const h = (e: { contactId: string }) => e.contactId === contactId && void qc.invalidateQueries({ queryKey: key });
    s?.on('extraction:new', h);
    return () => void s?.off('extraction:new', h);
  }, [contactId]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => (void qc.invalidateQueries({ queryKey: key }), void qc.invalidateQueries({ queryKey: ['relationships', contactId] }), void qc.invalidateQueries({ queryKey: ['tasks'] }));
  const act = useMutation({
    mutationFn: (p: { id: string; action: 'save' | 'dismiss'; body?: Record<string, unknown> }) => api(`/extractions/${p.id}/${p.action}`, { body: p.body ?? {} }),
    onSuccess: (_, p) => (p.action === 'save' && useUi.getState().toast('Disimpan ke profil', 'info'), refresh()),
    onError: toastError,
  });
  const scan = useMutation({
    mutationFn: () => api<{ cards?: number; skipped?: string }>(`/conversations/${conversationId}/extract`, { method: 'POST' }),
    onSuccess: (r) => (useUi.getState().toast(r.cards ? `${r.cards} temuan baru` : r.skipped ? `Tidak dipindai: ${r.skipped}` : 'Tidak ada temuan baru', 'info'), refresh()),
    onError: toastError,
  });
  const items = list.data ?? [];
  if (!items.length && !conversationId) return null;
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center">
        <h4 className="flex flex-1 items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-violet-500"><Sparkles size={12} /> Temuan AI dari chat</h4>
        {conversationId && (
          <button className="text-slate-400 hover:text-violet-600" title="Pindai percakapan sekarang" disabled={scan.isPending} onClick={() => scan.mutate()}>
            {scan.isPending ? <Loader2 size={14} className="animate-spin" /> : <ScanSearch size={14} />}
          </button>
        )}
      </div>
      {!items.length && <p className="text-xs text-slate-400">AI memindai chat setelah percakapan tenang 2 menit — ulang tahun keluarga, momen penting, janji follow-up. Tidak ada yang disimpan tanpa persetujuan Anda.</p>}
      <div className="space-y-2">
        {items.map((x) => <Card key={x.id} x={x} onAct={(action, body) => act.mutate({ id: x.id, action, body })} busy={act.isPending} />)}
      </div>
    </div>
  );
}

function Card({ x, onAct, busy }: { x: Extraction; onAct: (a: 'save' | 'dismiss', body?: Record<string, unknown>) => void; busy: boolean }) {
  const fu = x.kind === 'followup';
  const [date, setDate] = useState((fu ? x.payload.dueDate : x.payload.date) ?? '');
  const [name, setName] = useState(x.payload.name ?? '');
  return (
    <div className="rounded-xl bg-violet-50 p-2.5 text-xs ring-1 ring-violet-100">
      <div className="font-medium text-violet-900">{fu ? <><CalendarClock size={12} className="inline" /> Buat pengingat: {x.payload.title ?? x.label}</> : <>Simpan ke profil: {x.label}</>}</div>
      {x.evidence && <p className="mt-0.5 italic text-violet-700/80">"{x.evidence}"</p>}
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {!fu && x.payload.relation && <span className="rounded bg-white px-1.5 py-0.5">{REL[x.payload.relation] ?? x.payload.relation}</span>}
        {!fu && <input className="input w-28 py-0.5 text-xs" placeholder="Nama" value={name} onChange={(e) => setName(e.target.value)} />}
        <input type="date" className="input w-36 py-0.5 text-xs" value={date} onChange={(e) => setDate(e.target.value)} title={fu ? 'Tenggat' : 'Tanggal'} />
      </div>
      <div className="mt-2 flex gap-1">
        <button className="btn-primary flex-1 py-1 text-xs" disabled={busy} onClick={() => onAct('save', fu ? { dueDate: date || null } : { date: date || null, ...(name ? { name } : {}) })}><Check size={12} /> Simpan</button>
        <button className="btn-ghost py-1 text-xs" disabled={busy} onClick={() => onAct('dismiss')}><X size={12} /> Abaikan</button>
      </div>
    </div>
  );
}
