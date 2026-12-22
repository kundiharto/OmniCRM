import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { api, type Message } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

export const REASONS: Record<string, string> = { salah_fakta: 'Fakta salah', tidak_relevan: 'Tidak nyambung', nada: 'Nada kurang pas', terlalu_panjang: 'Terlalu panjang', lainnya: 'Lainnya' };
type Mine = { messageId: string; rating: 'up' | 'down' }[];

/** 👍/👎 pada balasan AI (ADR-0037): masuk antrean AI → Evaluasi. */
export function AiFeedbackButtons({ m, btn }: { m: Message; btn: string }) {
  const qc = useQueryClient();
  const key = ['ai-feedback', m.conversationId];
  const mine = useQuery({ queryKey: key, queryFn: () => api<Mine>(`/conversations/${m.conversationId}/ai-feedback`), staleTime: 30_000 });
  const rated = mine.data?.find((x) => x.messageId === m.id)?.rating;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('salah_fakta');
  const [correction, setCorrection] = useState('');
  const send = useMutation({
    mutationFn: (b: { rating: 'up' | 'down'; reason?: string; correction?: string }) => api(`/messages/${m.id}/ai-feedback`, { body: b }),
    onSuccess: (_r, b) => { void qc.invalidateQueries({ queryKey: key }); setOpen(false); useUi.getState().toast(b.rating === 'down' ? 'Terima kasih, masuk antrean Evaluasi AI' : 'Terima kasih!', 'info'); },
    onError: toastError,
  });
  return (
    <>
      <button className={`${btn} ${rated === 'up' ? 'text-emerald-600' : ''}`} title="Jawaban AI bagus" onClick={() => send.mutate({ rating: 'up' })}><ThumbsUp size={14} /></button>
      <button className={`${btn} ${rated === 'down' ? 'text-red-600' : ''}`} title="Jawaban AI kurang pas — laporkan" onClick={() => setOpen(true)}><ThumbsDown size={14} /></button>
      {open && (
        <Modal title="Jawaban AI kurang pas" onClose={() => setOpen(false)}>
          <div className="space-y-3 text-sm">
            <p className="rounded-md bg-slate-50 p-2 text-slate-600">{m.body}</p>
            <div><label className="label">Masalahnya</label>
              <select className="input" value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div><label className="label">Jawaban yang seharusnya (opsional)</label>
              <textarea className="input min-h-24" value={correction} onChange={(e) => setCorrection(e.target.value)} maxLength={2000} placeholder="Tulis jawaban yang benar; admin dapat menjadikannya pengetahuan AI." /></div>
            <div className="flex justify-end gap-2"><button className="btn-ghost" onClick={() => setOpen(false)}>Batal</button><button className="btn-primary" disabled={send.isPending} onClick={() => send.mutate({ rating: 'down', reason, correction: correction || undefined })}>Kirim</button></div>
          </div>
        </Modal>
      )}
    </>
  );
}
