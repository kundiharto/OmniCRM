import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Circle, Rocket } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PageSkeleton } from '../components/ui';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

interface Pack { id: string; label: string; emoji: string; description: string; tone: string; counts: { kb: number; quickReplies: number; tags: number; recipes: number }; kb: { kind: string; title: string }[]; quickReplies: string[]; tags: string[]; recipes: string[] }
interface Status { items: { key: string; label: string; done: boolean; link: string; optional?: boolean }[]; doneCount: number; total: number; canApply: boolean }
interface ApplyResult { profile: 'draft' | 'published'; kbCreated: number; kbSkipped: number; quickRepliesCreated: number; tagsCreated: number; recipesCreated: number; recipesSkipped: number; aiMode: string }

const STEPS = ['Bisnis', 'Paket industri', 'Pengetahuan', 'Aktifkan'];

/** Mulai Cepat (ADR-0037): wizard aktivasi AI + Paket Template Industri — beberapa menit, tanpa kode. */
export function QuickstartPage() {
  const qc = useQueryClient();
  const packs = useQuery({ queryKey: ['qs-packs'], queryFn: () => api<Pack[]>('/quickstart/packs') });
  const status = useQuery({ queryKey: ['qs-status'], queryFn: () => api<Status>('/quickstart/status') });
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [packId, setPackId] = useState('');
  const [sop, setSop] = useState('');
  const [opt, setOpt] = useState({ applyKb: true, applyQuickReplies: true, applyRecipes: true, applyTags: true });
  const [publish, setPublish] = useState(false);
  const [aiMode, setAiMode] = useState<'keep' | 'copilot' | 'auto'>('keep');
  const [done, setDone] = useState<ApplyResult | null>(null);
  const pack = packs.data?.find((p) => p.id === packId);

  const apply = useMutation({
    mutationFn: () => api<ApplyResult>('/quickstart/apply', { body: { packId, businessName: name, sop: sop || undefined, publish, aiMode, ...opt } }),
    onSuccess: (r) => { setDone(r); void qc.invalidateQueries({ queryKey: ['qs-status'] }); useUi.getState().toast('Paket diterapkan', 'info'); },
    onError: toastError,
  });
  const canNext = step === 0 ? name.trim().length > 0 : step === 1 ? !!packId : true;

  if (!packs.data || !status.data) return <PageSkeleton cards={2} />;
  return (
    <div className="scroll-thin h-full overflow-y-auto bg-slate-50">
      <div className="page mx-auto max-w-4xl">
        <div className="mb-5 flex items-center gap-3">
          <Rocket className="text-indigo-500" />
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">Mulai Cepat</h1>
            <p className="text-sm text-slate-500">Siapkan asisten AI, pengetahuan, balasan cepat, dan aturan otomatis dalam beberapa menit. Semua tersimpan sebagai draft sampai Anda menerbitkannya.</p>
          </div>
        </div>

        <div className="card mb-4 p-4">
          <div className="mb-2 flex items-center justify-between text-sm font-semibold"><span>Kesiapan</span><span className="text-slate-500">{status.data.doneCount}/{status.data.total}</span></div>
          <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-indigo-600" style={{ width: `${(status.data.doneCount / status.data.total) * 100}%` }} /></div>
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {status.data.items.map((i) => (
              <li key={i.key}>
                <Link to={i.link} className="flex items-center gap-2 text-sm text-slate-600 hover:text-indigo-700">
                  {i.done ? <Check size={15} className="text-emerald-500" /> : <Circle size={15} className="text-slate-300" />}
                  <span className={i.done ? 'text-slate-400 line-through' : ''}>{i.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>

        {done ? (
          <div className="card p-5">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Check className="text-emerald-500" size={16} /> Selesai</h2>
            <ul className="mb-4 space-y-1 text-sm">
              <li>Profil asisten: <b>{done.profile === 'published' ? 'diterbitkan' : 'draft (terbitkan di Profil asisten)'}</b></li>
              <li>Dokumen pengetahuan dibuat: <b>{done.kbCreated}</b>{done.kbSkipped ? ` (${done.kbSkipped} sudah ada, dilewati)` : ''}</li>
              <li>Balasan cepat: <b>{done.quickRepliesCreated}</b> · Tag: <b>{done.tagsCreated}</b> · Aturan otomatis (nonaktif): <b>{done.recipesCreated}</b></li>
            </ul>
            <div className="flex flex-wrap gap-2">
              <Link to="/ai/simulate" className="btn-primary">Uji di Simulasi</Link>
              <Link to="/ai/knowledge" className="btn-outline">Tinjau pengetahuan</Link>
              <Link to="/ai/assistant" className="btn-outline">Profil asisten</Link>
              <Link to="/automation/auto" className="btn-outline">Aturan otomatis</Link>
              <button className="btn-ghost" onClick={() => { setDone(null); setStep(0); }}>Ulangi</button>
            </div>
          </div>
        ) : !status.data.canApply ? (
          <div className="card p-5 text-sm text-slate-500">Anda tidak memiliki izin mengelola pengetahuan AI. Minta admin menjalankan Mulai Cepat.</div>
        ) : (
          <div className="card p-5">
            <ol className="mb-5 flex flex-wrap gap-2 text-xs">
              {STEPS.map((s, i) => <li key={s} className={`badge ${i === step ? 'tone-indigo' : i < step ? 'tone-emerald' : 'tone-slate'}`}>{i + 1}. {s}</li>)}
            </ol>

            {step === 0 && (
              <div className="max-w-md space-y-3">
                <div><label className="label">Nama bisnis</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="mis. Klinik Sehat Sentosa" autoFocus /></div>
                <p className="text-xs text-slate-500">Nama dipakai pada persona asisten dan teks awal. Anda bisa mengubah semuanya nanti.</p>
              </div>
            )}

            {step === 1 && (
              <div className="grid gap-3 sm:grid-cols-2">
                {packs.data.map((p) => (
                  <button key={p.id} type="button" onClick={() => setPackId(p.id)} className={`rounded-lg border p-3 text-left transition ${packId === p.id ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
                    <div className="mb-1 text-sm font-semibold">{p.emoji} {p.label}</div>
                    <div className="mb-2 text-xs text-slate-500">{p.description}</div>
                    <div className="flex flex-wrap gap-1 text-[11px] text-slate-500"><span className="badge tone-slate">{p.counts.kb} pengetahuan</span><span className="badge tone-slate">{p.counts.quickReplies} balasan cepat</span><span className="badge tone-slate">{p.counts.recipes} aturan</span></div>
                  </button>
                ))}
              </div>
            )}

            {step === 2 && pack && (
              <div className="space-y-4">
                <div>
                  <div className="mb-1 text-sm font-semibold">Isi paket {pack.label}</div>
                  <p className="mb-2 text-xs text-slate-500">Kerangka berisi <b>[placeholder dalam kurung siku]</b> yang perlu Anda lengkapi di menu Pengetahuan (harga, jam, kebijakan nyata). Karena itu dokumen ditaruh sebagai draft kecuali Anda memilih terbitkan.</p>
                  <div className="space-y-1.5">
                    {([['applyKb', `Dokumen pengetahuan: ${pack.kb.map((k) => k.title).join(', ')}`], ['applyQuickReplies', `Balasan cepat: ${pack.quickReplies.map((s) => '/' + s).join(', ')}`], ['applyTags', `Tag: ${pack.tags.join(', ')}`], ['applyRecipes', `Aturan otomatis (nonaktif): ${pack.recipes.join(', ')}`]] as const).map(([k, l]) => (
                      <label key={k} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={opt[k]} onChange={(e) => setOpt({ ...opt, [k]: e.target.checked })} /> <span>{l}</span></label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="label">Tempel SOP / info bisnis Anda (opsional)</label>
                  <textarea className="input min-h-32" value={sop} onChange={(e) => setSop(e.target.value)} maxLength={20000} placeholder="Daftar harga, kebijakan, jam buka, alamat… AI akan menjawab dari sini." />
                  <p className="mt-1 text-xs text-slate-500">Punya halaman website? Tambahkan lewat <Link className="text-indigo-600" to="/ai/knowledge">Pengetahuan → Impor URL</Link>.</p>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="max-w-xl space-y-3 text-sm">
                <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={publish} onChange={(e) => setPublish(e.target.checked)} /> <span><b>Terbitkan sekarang</b> — profil & dokumen langsung dipakai AI. Biarkan kosong untuk meninjau dulu sebagai draft.</span></label>
                <div>
                  <label className="label">Mode AI bawaan channel</label>
                  <select className="input" value={aiMode} onChange={(e) => setAiMode(e.target.value as typeof aiMode)}>
                    <option value="keep">Jangan ubah</option>
                    <option value="copilot">Co-Pilot — AI menyarankan, staf mengirim</option>
                    <option value="auto">Auto-Pilot — AI membalas sendiri ke pelanggan sungguhan</option>
                  </select>
                  {aiMode === 'auto' && <p className="mt-1 text-xs text-amber-600">Auto-Pilot membalas pelanggan sungguhan. Uji dulu di Simulasi dan pastikan dokumen sudah dilengkapi.</p>}
                </div>
                <p className="text-xs text-slate-500">Ringkasan: paket <b>{pack?.label}</b> untuk <b>{name}</b>. Penerapan ulang aman: dokumen/balasan/aturan yang sudah ada dilewati.</p>
              </div>
            )}

            <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-4">
              <button className="btn-ghost" disabled={step === 0} onClick={() => setStep(step - 1)}><ChevronLeft size={15} /> Kembali</button>
              {step < 3
                ? <button className="btn-primary" disabled={!canNext} onClick={() => setStep(step + 1)}>Lanjut <ChevronRight size={15} /></button>
                : <button className="btn-primary" disabled={apply.isPending} onClick={() => apply.mutate()}>{apply.isPending ? 'Menerapkan…' : 'Terapkan paket'}</button>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
