import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Empty, Modal, PageSkeleton } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Traits { greeting?: string | null; addressTerm?: string | null; signOff?: string | null; medianLength?: number; lengthVsAiPct?: number | null; emojiRate?: number; topEmojis?: string[]; tone?: string; particles?: string[] }
interface MyStyle {
  profile: { enabled: boolean; manualNotes: string | null; traits: Traits; variantStats: Record<string, { a: number; b: number }>; sampleCount: number; computedAt: string | null } | null;
  examples: string[];
  feedback: Record<string, number>;
  hint: string;
  pendingFactCorrections: number;
  minSamples: number;
}
const VARIANT: Record<string, string> = { informative: 'Informatif', friendly: 'Ramah', closing: 'Closing' };
const info = (t: string) => useUi.getState().toast(t, 'info');

/** "Gaya AI Saya" — profil gaya pribadi, hanya terlihat oleh pemiliknya (ADR-0013). */
export function MyStylePage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['my-style'], queryFn: () => api<MyStyle>('/ai/my-style') });
  const [notes, setNotes] = useState('');
  useEffect(() => setNotes(q.data?.profile?.manualNotes ?? ''), [q.data?.profile?.manualNotes]);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['my-style'] });
  const save = useMutation({ mutationFn: (b: { enabled?: boolean; manualNotes?: string | null }) => api('/ai/my-style', { method: 'PUT', body: b }), onSuccess: () => (info('Tersimpan'), refresh()), onError: toastError });
  const recompute = useMutation({ mutationFn: () => api('/ai/my-style/recompute', { method: 'POST' }), onSuccess: refresh, onError: toastError });
  const reset = useMutation({ mutationFn: () => api('/ai/my-style', { method: 'DELETE' }), onSuccess: () => (info('Data gaya dihapus'), refresh()), onError: toastError });
  if (!q.data) return <PageSkeleton cards={0} />;
  const d = q.data;
  const p = d.profile;
  const t = p?.traits ?? {};
  const fb = d.feedback;
  const ready = (p?.sampleCount ?? 0) >= d.minSamples;
  const stats = p?.variantStats ?? {};

  return (
    <>
      <h1 className="flex items-center gap-2 text-xl font-semibold"><Sparkles size={20} className="text-indigo-500" /> Gaya AI Saya</h1>
      <p className="mb-6 text-sm text-slate-500">
        Co-Pilot mempelajari cara Anda menulis — sapaan, panggilan, panjang, emoji, nada — dari pesan yang Anda kirim dan kartu saran yang Anda pilih/edit. Profil ini <b>hanya milik Anda</b>: staf lain dan admin tidak dapat melihatnya, dan gaya Anda tidak memengaruhi saran untuk orang lain. Fakta (harga, stok) tidak dipelajari dari sini — editan yang mengubah fakta dikirim ke admin untuk diperbarui di basis pengetahuan.
      </p>

      <div className="mb-6 flex items-center gap-3 rounded-2xl bg-slate-50 p-4">
        <label className="flex flex-1 items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={p?.enabled ?? true} onChange={(e) => save.mutate({ enabled: e.target.checked })} /> Sesuaikan saran Co-Pilot dengan gaya saya
        </label>
        <button className="btn-outline px-3 py-1.5 text-xs" disabled={recompute.isPending} onClick={() => recompute.mutate()}><RefreshCw size={12} className={recompute.isPending ? 'animate-spin' : ''} /> Perbarui sekarang</button>
        <button className="btn-ghost px-2 py-1.5 text-xs text-red-600" onClick={() => confirm('Hapus semua data gaya Anda (profil, contoh, riwayat pilihan kartu)? Tidak dapat dibatalkan.') && reset.mutate()}><Trash2 size={12} /> Hapus data saya</button>
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
        {[['Contoh dipelajari', p?.sampleCount ?? 0], ['Kartu dipakai', fb.picked ?? 0], ['Kartu diedit', fb.edited ?? 0], ['Tulis sendiri / ulang', (fb.typed_own ?? 0) + (fb.regenerated ?? 0) + (fb.ignored ?? 0)]].map(([k, v]) => (
          <div key={k} className="rounded-xl p-3 ring-1 ring-slate-200"><div className="text-xl font-semibold">{v}</div><div className="text-[11px] text-slate-500">{k}</div></div>
        ))}
      </div>

      {!ready ? (
        <Empty icon={<Sparkles size={32} />} title={`Butuh minimal ${d.minSamples} pesan untuk mulai belajar`} hint="Gaya dipelajari dari balasan yang Anda kirim." actions={[{ label: 'Balas pesan di Inbox', to: '/inbox', perm: 'inbox.reply' }]} />
      ) : (
        <div className="mb-6 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          {[
            ['Sapaan', t.greeting ?? '—'],
            ['Panggilan', t.addressTerm ?? '—'],
            ['Nada', `${t.tone ?? '—'}${t.particles?.length ? ` · ${t.particles.join(', ')}` : ''}`],
            ['Panjang khas', `±${t.medianLength ?? 0} karakter${t.lengthVsAiPct ? ` · ${t.lengthVsAiPct}% dari draf AI` : ''}`],
            ['Emoji', `${Math.round((t.emojiRate ?? 0) * 100)}% pesan ${t.topEmojis?.join(' ') ?? ''}`],
            ['Penutup', t.signOff ?? '—'],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl p-3 ring-1 ring-slate-200"><div className="text-xs text-slate-400">{k}</div><div className="font-medium">{v}</div></div>
          ))}
        </div>
      )}

      <div className="mb-6">
        <div className="label">Urutan kartu favorit Anda (dipelajari dari pilihan)</div>
        <div className="flex gap-2">
          {Object.entries(stats).sort((a, b) => b[1].a / (b[1].a + b[1].b) - a[1].a / (a[1].a + a[1].b)).map(([v, s]) => (
            <div key={v} className="flex-1 rounded-xl p-3 ring-1 ring-slate-200">
              <div className="text-sm font-medium">{VARIANT[v] ?? v}</div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-500" style={{ width: `${(s.a / (s.a + s.b)) * 100}%` }} /></div>
              <div className="mt-1 text-[11px] text-slate-400">{Math.round((s.a / (s.a + s.b)) * 100)}% peluang dipilih</div>
            </div>
          ))}
          {!Object.keys(stats).length && <p className="text-sm text-slate-400">Belum ada data pilihan kartu.</p>}
        </div>
      </div>

      <div className="mb-6">
        <label className="label">Instruksi gaya tambahan dari saya</label>
        <textarea className="input" rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder='mis. "Selalu tutup dengan Salam hangat, Dina" atau "Jangan pakai kata gan"' />
        <button className="btn-primary mt-2" disabled={save.isPending} onClick={() => save.mutate({ manualNotes: notes || null })}>Simpan instruksi</button>
      </div>

      <div>
        <div className="label">Yang dikirim ke AI sebagai petunjuk gaya (transparansi)</div>
        <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-700">{d.hint || '(belum ada — Co-Pilot memakai gaya default asisten)'}</pre>
      </div>
      {d.pendingFactCorrections > 0 && <p className="mt-4 text-xs text-slate-500">{d.pendingFactCorrections} editan fakta Anda sedang menunggu tinjauan admin.</p>}
    </>
  );
}

interface FactCorrection { id: string; userName: string | null; originalText: string; finalText: string; changes: { removed: string[]; added: string[] }; status: string; createdAt: string; kbDocumentId: string | null }

/** Antrian koreksi fakta dari editan staf → draf KB (tetap melalui tinjauan sebelum terbit). */
export function FactCorrectionsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'pending' | 'accepted' | 'dismissed'>('pending');
  const list = useQuery({ queryKey: ['fact-corrections', status], queryFn: () => api<FactCorrection[]>(`/ai/fact-corrections?status=${status}`) });
  const [accepting, setAccepting] = useState<FactCorrection | null>(null);
  const dismiss = useMutation({ mutationFn: (id: string) => api(`/ai/fact-corrections/${id}/dismiss`, { method: 'POST' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['fact-corrections'] }) });
  return (
    <>
      <h1 className="text-xl font-semibold">Koreksi Fakta</h1>
      <p className="mb-4 text-sm text-slate-500">Saat staf mengedit saran AI dan mengubah harga, angka, atau besaran, perubahan itu tidak dipelajari sebagai "gaya" — melainkan masuk ke sini. Terima untuk membuat draf dokumen pengetahuan (tetap ditinjau sebelum terbit), atau abaikan bila hanya kasus khusus.</p>
      <div className="mb-4 flex gap-1">{(['pending', 'accepted', 'dismissed'] as const).map((s) => <button key={s} onClick={() => setStatus(s)} className={`rounded-full px-3 py-1 text-xs ${status === s ? 'chip-on' : 'chip-off'}`}>{{ pending: 'Menunggu', accepted: 'Diterima', dismissed: 'Diabaikan' }[s]}</button>)}</div>
      {list.data?.length === 0 && <Empty icon={<Sparkles size={32} />} title="Tidak ada koreksi" />}
      <div className="space-y-3">
        {list.data?.map((c) => (
          <div key={c.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
            <div className="mb-2 flex items-center gap-2 text-xs text-slate-500">{c.userName ?? 'Staf'} · {new Date(c.createdAt).toLocaleString('id-ID')}
              <span className="ml-auto">{c.changes.removed.map((x) => <span key={x} className="mr-1 rounded bg-red-50 px-1 text-red-700 line-through">{x}</span>)}{c.changes.added.map((x) => <span key={x} className="mr-1 rounded bg-emerald-50 px-1 text-emerald-700">{x}</span>)}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div><div className="text-[11px] text-slate-400">Saran AI</div><p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-2">{c.originalText}</p></div>
              <div><div className="text-[11px] text-slate-400">Dikirim staf</div><p className="whitespace-pre-wrap rounded-lg bg-emerald-50 p-2">{c.finalText}</p></div>
            </div>
            {status === 'pending' && (
              <div className="mt-3 flex justify-end gap-2">
                <button className="btn-ghost text-xs" onClick={() => dismiss.mutate(c.id)}>Abaikan</button>
                <button className="btn-primary text-xs" onClick={() => setAccepting(c)}>Jadikan draf pengetahuan</button>
              </div>
            )}
          </div>
        ))}
      </div>
      {accepting && <AcceptModal c={accepting} onClose={() => setAccepting(null)} />}
    </>
  );
}

function AcceptModal({ c, onClose }: { c: FactCorrection; onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('Pembaruan informasi');
  const [body, setBody] = useState(c.finalText);
  const accept = useMutation({
    mutationFn: () => api(`/ai/fact-corrections/${c.id}/accept`, { body: { title, body } }),
    onSuccess: () => (useUi.getState().toast('Draf pengetahuan dibuat — tinjau & terbitkan', 'info', undefined, [{ label: 'Buka Pengetahuan', to: '/ai/knowledge', perm: 'ai.knowledge' }]), void qc.invalidateQueries({ queryKey: ['fact-corrections'] }), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Buat draf pengetahuan" onClose={onClose}>
      <div className="space-y-3">
        <div><label className="label">Judul</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div><label className="label">Isi (tulis sebagai fakta umum, bukan balasan ke pelanggan)</label><textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></div>
        <button className="btn-primary w-full" disabled={!title || !body || accept.isPending} onClick={() => accept.mutate()}>Simpan sebagai draf</button>
      </div>
    </Modal>
  );
}
