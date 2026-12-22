import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Bot,
  ClipboardCheck,
  CheckCircle2,
  Gauge,
  Globe,
  Loader2,
  Plug,
  Plus,
  Rocket,
  Send,
  Shield,
  Sparkles,
  Trash2,
  User,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { QuickstartPage } from './Quickstart';
import { AiToolsPage } from './AITools';
import { AiAgentsPage } from './AIAgents';
import { AiEvaluationsPage } from './AIEvaluations';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Empty, Modal } from '../components/ui';
import { FactCorrectionsPage, MyStylePage } from './AIStyle';
import {
  api,
  type AiMeta,
  type AiPolicy,
  type AiSource,
  type AiTestResult,
  type AssistantProfile,
  type KbDocument,
  type Me,
  type SimReply, can } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint, HintActions, LinkedText, useDeepLink } from '../components/ActionHint';
import { AiEfficiencyPanel } from '../components/AiEfficiency';
import type { HintAction } from '@omni/shared';

const info = (t: string) => useUi.getState().toast(t, 'info');

export function AiPage({ me }: { me: Me }) {
  const isAdmin = can(me, 'ai.admin');
  const canReview = can(me, 'ai.review_style');
  const isManager = can(me, 'ai.knowledge');
  const tab = ({ isActive }: { isActive: boolean }) =>
    `nav-item ${isActive ? 'nav-item-on' : 'nav-item-off'}`;
  return (
    <div className="module">
      <aside className="subnav">
        <h2 className="flex items-center gap-2 px-3 pb-2 pt-1 text-lg font-semibold">
          <Sparkles size={18} className="text-violet-500" /> AI
        </h2>
        {isManager && <NavLink to="/ai/quickstart" className={tab}><Rocket size={16} /> Mulai Cepat</NavLink>}
        <NavLink to="/ai/simulate" className={tab}><Bot size={16} /> Simulasi</NavLink>
        {isManager && <NavLink to="/ai/assistant" className={tab}><User size={16} /> Profil asisten</NavLink>}
        <NavLink to="/ai/agents" className={tab}><Bot size={16} /> Agen spesialis</NavLink>
        {isManager && <NavLink to="/ai/knowledge" className={tab}><BookOpen size={16} /> Pengetahuan</NavLink>}
        <NavLink to="/ai/my-sources" className={tab}><Plug size={16} /> AI Saya</NavLink>
        <NavLink to="/ai/my-style" className={tab}><Sparkles size={16} /> Gaya AI Saya</NavLink>
        {isManager && <NavLink to="/ai/evaluations" className={tab}><ClipboardCheck size={16} /> Evaluasi</NavLink>}
        {canReview && <NavLink to="/ai/facts" className={tab}><BookOpen size={16} /> Koreksi fakta</NavLink>}
        {isAdmin && <NavLink to="/ai/tools" className={tab}><Wrench size={16} /> Alat</NavLink>}
        {isAdmin && <NavLink to="/ai/workspace" className={tab}><Globe size={16} /> AI Workspace</NavLink>}
        {isAdmin && <NavLink to="/ai/policy" className={tab}><Shield size={16} /> Kebijakan</NavLink>}
        <NavLink to="/ai/usage" className={tab}><Gauge size={16} /> Pemakaian & audit</NavLink>
      </aside>
      <div className="module-body">
        <Routes>
          <Route index element={<Navigate to="/ai/simulate" replace />} />
            <Route path="*" element={<Navigate to="/ai/simulate" replace />} />
          <Route path="evaluations" element={<AiEvaluationsPage />} />
          <Route path="agents" element={<AiAgentsPage />} />
          <Route path="tools" element={<AiToolsPage />} />
          <Route path="quickstart" element={<QuickstartPage />} />
          <Route path="simulate" element={<SimulatePage me={me} />} />
          <Route path="assistant" element={<AssistantPage />} />
          <Route path="knowledge" element={<KnowledgePage />} />
          <Route path="my-sources" element={<SourcesPage scope="me" me={me} />} />
          <Route path="my-style" element={<MyStylePage />} />
          <Route path="facts" element={<FactCorrectionsPage />} />
          <Route path="workspace" element={<SourcesPage scope="workspace" me={me} />} />
          <Route path="policy" element={<PolicyPage />} />
          <Route path="usage" element={<UsagePage me={me} />} />
        </Routes>
      </div>
    </div>
  );
}

const Wrap = ({ title, hint, actions, children }: { title: string; hint?: string; actions?: React.ReactNode; children: React.ReactNode }) => (
  <div className="page mx-auto max-w-4xl">
    <div className="mb-6 flex flex-wrap items-start gap-3">
      <div className="min-w-48 flex-1">
        <h1 className="text-xl font-semibold">{title}</h1>
        {hint && <p className="text-sm text-slate-500">{hint}</p>}
      </div>
      {actions}
    </div>
    {children}
  </div>
);

// ── Simulasi ─────────────────────────────────────────────────────────────────
function SimulatePage({ me }: { me: Me }) {
  const [simId, setSimId] = useState<string | undefined>();
  const [log, setLog] = useState<{ role: 'customer' | 'assistant'; text: string; r?: SimReply; actions?: HintAction[] }[]>([]);
  const [text, setText] = useState('');
  const [profileMode, setProfileMode] = useState<'published' | 'draft'>('published');
  const [kbScope, setKbScope] = useState<'published' | 'published_and_draft'>('published');
  const send = useMutation({
    mutationFn: (t: string) => api<SimReply>('/ai/simulations/messages', { body: { simulationId: simId, text: t, profileMode, kbScope } }),
    onMutate: (t) => setLog((l) => [...l, { role: 'customer', text: t }]),
    onSuccess: (r) => {
      if (r.unavailable) return setLog((l) => [...l, { role: 'assistant', text: `⚠️ ${r.message}`, actions: r.hint?.actions }]);
      setSimId(r.simulationId);
      setLog((l) => [...l, { role: 'assistant', text: r.text, r }]);
    },
    onError: toastError,
  });
  const reset = () => (setSimId(undefined), setLog([]));
  return (
    <Wrap
      title="Simulasi percakapan AI"
      hint="Uji jawaban AI untuk pertanyaan produk, harga, atau layanan. Simulasi TIDAK mengirim apa pun ke WhatsApp atau channel lain."
      actions={<button className="btn-outline text-xs" onClick={reset}>Mulai ulang</button>}
    >
      {can(me, 'ai.knowledge') && (
        <div className="mb-3 flex flex-wrap gap-3 text-xs">
          <label className="flex items-center gap-2">Profil asisten:
            <select className="input w-40 py-1 text-xs" value={profileMode} onChange={(e) => (setProfileMode(e.target.value as 'published'), reset())}>
              <option value="published">Versi terbit</option>
              <option value="draft">Draft (belum terbit)</option>
            </select>
          </label>
          <label className="flex items-center gap-2">Pengetahuan:
            <select className="input w-48 py-1 text-xs" value={kbScope} onChange={(e) => (setKbScope(e.target.value as 'published'), reset())}>
              <option value="published">Hanya yang terbit</option>
              <option value="published_and_draft">Terbit + draft</option>
            </select>
          </label>
        </div>
      )}
      <div className="flex h-[60dvh] min-h-80 flex-col rounded-2xl bg-slate-50 ring-1 ring-slate-200">
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-center text-[11px] font-medium text-amber-800">Simulasi — tidak dikirim ke pelanggan</div>
        <div className="scroll-thin flex-1 space-y-3 overflow-y-auto p-4">
          {!log.length && <Empty icon={<Bot size={36} />} title="Ketik pertanyaan seperti pelanggan" hint='Contoh: "Berapa harga kaos polos hitam?" atau "Garansinya berapa lama?"' />}
          {log.map((m, i) => (
            <div key={i} className={`flex ${m.role === 'customer' ? 'justify-start' : 'justify-end'}`}>
              <div className={`max-w-[75%] rounded-2xl px-3.5 py-2 text-sm ${m.role === 'customer' ? 'bg-white ring-1 ring-slate-200' : 'bg-indigo-50 text-slate-900 ring-1 ring-indigo-100'}`}>
                <p className="whitespace-pre-wrap"><LinkedText text={m.text} /></p>
                {m.actions && <HintActions actions={m.actions} className="mt-2" />}
                {m.r && (
                  <div className="mt-1.5 space-y-1 text-[11px] text-violet-100">
                    {m.r.handover && <div className="rounded tone-amber px-1.5 py-0.5">↪ Akan diserahkan ke manusia{m.r.reason ? `: ${m.r.reason}` : ''}</div>}
                    {m.r.sources.length > 0 && <div>Sumber: {m.r.sources.map((s) => (s.type === 'product' ? `📦 ${s.title}` : `📄 ${s.title}`)).join(' · ')}</div>}
                    <div>via {m.r.servedBy}{m.r.fallbackUsed ? ' (fallback)' : ''}</div>
                  </div>
                )}
              </div>
            </div>
          ))}
          {send.isPending && <div className="text-right text-xs text-slate-400"><Loader2 size={14} className="inline animate-spin" /> AI menyusun jawaban…</div>}
        </div>
        <form className="flex gap-2 border-t border-slate-200 p-3" onSubmit={(e) => (e.preventDefault(), text.trim() && (send.mutate(text.trim()), setText('')))}>
          <input className="input flex-1" placeholder="Tulis sebagai pelanggan…" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn-primary" disabled={send.isPending || !text.trim()}><Send size={16} /></button>
        </form>
      </div>
    </Wrap>
  );
}

// ── Profil asisten ───────────────────────────────────────────────────────────
function AssistantPage() {
  const qc = useQueryClient();
  const data = useQuery({ queryKey: ['assistant-profile'], queryFn: () => api<{ published: AssistantProfile | null; draft: AssistantProfile | null; versions: { id: string; version: number; status: string; publishedAt: string | null }[] }>('/ai/assistant-profile') });
  const base = data.data?.draft ?? data.data?.published;
  const [f, setF] = useState<Partial<AssistantProfile> | null>(null);
  const v = { name: 'Asisten', persona: '', tone: 'ramah', language: 'id', replyLength: 'short' as const, instructions: '', forbiddenTopics: '', handoverRules: '', ...base, ...f };
  const refresh = () => void qc.invalidateQueries({ queryKey: ['assistant-profile'] });
  const save = useMutation({ mutationFn: () => api('/ai/assistant-profile/draft', { method: 'PUT', body: { name: v.name, persona: v.persona, tone: v.tone, language: v.language, replyLength: v.replyLength, instructions: v.instructions, forbiddenTopics: v.forbiddenTopics, handoverRules: v.handoverRules } }), onSuccess: () => (refresh(), setF(null), info('Draft disimpan — uji di Simulasi sebelum terbit')), onError: toastError });
  const publish = useMutation({ mutationFn: () => api('/ai/assistant-profile/publish', { method: 'POST' }), onSuccess: () => (refresh(), info('Profil diterbitkan')), onError: toastError });
  const rollback = useMutation({ mutationFn: (version: number) => api('/ai/assistant-profile/rollback', { body: { version } }), onSuccess: () => (refresh(), info('Dikembalikan')), onError: toastError });
  const set = (k: keyof AssistantProfile) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Wrap title="Profil asisten" hint="Suara brand untuk semua jawaban AI. Perubahan disimpan sebagai draft, diuji di Simulasi, lalu diterbitkan.">
      <div className="mb-4 flex items-center gap-2 text-xs">
        {data.data?.published ? <span className="rounded-full tone-emerald px-2 py-0.5">Terbit: v{data.data.published.version}</span> : <span className="rounded-full bg-slate-100 px-2 py-0.5">Belum ada versi terbit (memakai bawaan)</span>}
        {data.data?.draft && <span className="rounded-full tone-amber px-2 py-0.5">Draft v{data.data.draft.version} belum terbit</span>}
      </div>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label className="label">Nama asisten</label><input className="input" value={v.name} onChange={set('name')} /></div>
          <div><label className="label">Gaya bahasa</label><input className="input" value={v.tone} onChange={set('tone')} placeholder="ramah / formal / santai" /></div>
          <div><label className="label">Panjang jawaban</label>
            <select className="input" value={v.replyLength} onChange={set('replyLength')}>
              <option value="short">Singkat</option><option value="medium">Sedang</option><option value="long">Lengkap</option>
            </select></div>
        </div>
        <div><label className="label">Persona</label><textarea className="input" rows={2} value={v.persona} onChange={set('persona')} placeholder="mis. CS Toko Kaos yang sabar dan cekatan" /></div>
        <div><label className="label">Instruksi</label><textarea className="input" rows={4} value={v.instructions} onChange={set('instructions')} placeholder="mis. Selalu sapa dengan 'kak'. Tawarkan bundling bila beli ≥3." /></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Topik yang dilarang</label><textarea className="input" rows={2} value={v.forbiddenTopics} onChange={set('forbiddenTopics')} /></div>
          <div><label className="label">Kapan menyerahkan ke manusia</label><textarea className="input" rows={2} value={v.handoverRules} onChange={set('handoverRules')} /></div>
        </div>
        <div className="flex gap-2">
          <button className="btn-outline" disabled={save.isPending}>Simpan draft</button>
          <button type="button" className="btn-primary" disabled={!data.data?.draft || publish.isPending || !!f} onClick={() => publish.mutate()}>Terbitkan draft</button>
        </div>
      </form>
      {!!data.data?.versions.length && (
        <div className="mt-8">
          <h3 className="mb-2 text-xs font-semibold uppercase text-slate-400">Riwayat versi</h3>
          {data.data.versions.map((x) => (
            <div key={x.id} className="flex items-center gap-3 py-1 text-sm">
              <span>v{x.version}</span>
              <span className="text-xs text-slate-400">{x.publishedAt && new Date(x.publishedAt).toLocaleString('id-ID')}</span>
              {x.status === 'published' ? <span className="text-xs text-emerald-600">aktif</span> : <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => rollback.mutate(x.version)}>Kembalikan</button>}
            </div>
          ))}
        </div>
      )}
    </Wrap>
  );
}

// ── Pengetahuan ──────────────────────────────────────────────────────────────
const STATUS: Record<KbDocument['status'], { label: string; cls: string }> = {
  draft: { label: 'Draft', cls: 'tone-slate' },
  in_review: { label: 'Perlu ditinjau', cls: 'tone-amber' },
  published: { label: 'Terbit', cls: 'tone-emerald' },
  archived: { label: 'Arsip', cls: 'bg-slate-100 text-slate-400' },
};
const KINDS: Record<string, string> = { faq: 'FAQ', policy: 'Kebijakan', guide: 'Panduan', product_info: 'Info produk', url: 'Halaman web', file: 'File' };

function KnowledgePage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>('');
  const [editing, setEditing] = useState<KbDocument | 'new' | null>(null);
  useDeepLink('new-doc', () => setEditing('new'));
  const [url, setUrl] = useState('');
  const docs = useQuery({ queryKey: ['kb', status], queryFn: () => api<KbDocument[]>(`/ai/kb/documents${status ? `?status=${status}` : ''}`) });
  const importUrl = useMutation({ mutationFn: () => api('/ai/kb/import-url', { body: { url } }), onSuccess: () => (setUrl(''), void qc.invalidateQueries({ queryKey: ['kb'] }), info('Halaman diimpor sebagai draft — tinjau sebelum terbit')), onError: toastError });
  const importFile = useMutation({
    mutationFn: (f: File) => { const form = new FormData(); form.append('file', f); return api<{ chars: number; pages: number | null; truncated: boolean }>('/ai/kb/import-file', { form }); },
    onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['kb'] }), info(`Berkas diimpor sebagai draft (${r.chars.toLocaleString('id-ID')} karakter${r.truncated ? ', dipotong' : ''}) — tinjau sebelum terbit`)),
    onError: toastError,
  });
  return (
    <Wrap title="Pengetahuan bisnis" hint="FAQ, kebijakan, panduan, dan info produk untuk jawaban AI. Hanya dokumen TERBIT yang dipakai di percakapan nyata." actions={<button className="btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Dokumen</button>}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {['', 'draft', 'in_review', 'published', 'archived'].map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={`rounded-full px-3 py-1 text-xs ${status === s ? 'chip-on' : 'chip-off'}`}>
            {s ? STATUS[s as KbDocument['status']].label : 'Semua'}
          </button>
        ))}
        <label className="btn-outline ml-auto cursor-pointer px-2 py-1 text-xs" title="PDF, DOCX, TXT, MD, CSV — maks. 15 MB">
          {importFile.isPending ? 'Membaca…' : 'Impor berkas'}
          <input type="file" accept=".pdf,.docx,.txt,.md,.csv" className="hidden" disabled={importFile.isPending} onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile.mutate(f); e.target.value = ''; }} />
        </label>
        <form className="flex gap-1" onSubmit={(e) => (e.preventDefault(), url && importUrl.mutate())}>
          <input className="input w-64 py-1 text-xs" placeholder="Impor dari URL halaman web…" value={url} onChange={(e) => setUrl(e.target.value)} />
          <button className="btn-outline px-2 py-1 text-xs" disabled={importUrl.isPending}>Impor</button>
        </form>
      </div>
      {docs.data?.length === 0 && (status
        ? <Empty icon={<BookOpen size={36} />} title="Tidak ada dokumen berstatus ini" actions={[{ label: 'Tampilkan semua', onClick: () => setStatus('') }]} />
        : <Empty icon={<BookOpen size={36} />} title="Belum ada dokumen" hint="AI menjawab lebih akurat bila ada FAQ, kebijakan, atau info produk." actions={[{ label: 'Tulis dokumen pertama', onClick: () => setEditing('new'), perm: 'ai.knowledge' }]} />)}
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {docs.data?.map((d) => (
          <button key={d.id} onClick={() => setEditing(d)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{d.title}</div>
              <div className="truncate text-xs text-slate-500">{KINDS[d.kind] ?? d.kind} · {d.authorName ?? '—'} · {new Date(d.updatedAt).toLocaleDateString('id-ID')}{d.publishedBody && d.status !== 'published' ? ' · versi terbit tetap aktif' : ''}</div>
            </div>
            <span className={`rounded-full px-2 py-0.5 text-[11px] ${STATUS[d.status].cls}`}>{STATUS[d.status].label}</span>
          </button>
        ))}
      </div>
      {editing && <DocModal doc={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Wrap>
  );
}

function DocModal({ doc, onClose }: { doc: KbDocument | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ title: doc?.title ?? '', kind: doc?.kind ?? 'faq', body: doc?.body ?? '' });
  const [note, setNote] = useState('');
  const done = (msg: string) => () => (void qc.invalidateQueries({ queryKey: ['kb'] }), info(msg), onClose());
  const save = useMutation({ mutationFn: () => (doc ? api(`/ai/kb/documents/${doc.id}`, { method: 'PATCH', body: f }) : api('/ai/kb/documents', { body: f })), onSuccess: done('Disimpan sebagai draft'), onError: toastError });
  const submit = useMutation({ mutationFn: () => api(`/ai/kb/documents/${doc!.id}/submit`, { method: 'POST' }), onSuccess: done('Diajukan untuk ditinjau'), onError: toastError });
  const review = useMutation({ mutationFn: (approve: boolean) => api(`/ai/kb/documents/${doc!.id}/review`, { body: { approve, note: note || undefined } }), onSuccess: done('Tinjauan disimpan'), onError: toastError });
  const archive = useMutation({ mutationFn: () => api(`/ai/kb/documents/${doc!.id}/archive`, { method: 'POST' }), onSuccess: done('Diarsipkan'), onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/ai/kb/documents/${doc!.id}`, { method: 'DELETE' }), onSuccess: done('Dihapus'), onError: toastError });
  const dirty = !doc || f.title !== doc.title || f.body !== doc.body || f.kind !== doc.kind;
  const changed = doc?.publishedBody && doc.publishedBody !== doc.body;
  return (
    <Modal title={doc ? doc.title : 'Dokumen baru'} onClose={onClose} width="max-w-4xl">
      <div className="space-y-3">
        <div className="flex gap-3">
          <input className="input flex-1" placeholder="Judul" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          <select className="input w-40" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </div>
        {changed ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><div className="label">Versi terbit (dipakai AI sekarang)</div><pre className="h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-xs">{doc!.publishedBody}</pre></div>
            <div><div className="label">Draft (akan menggantikan setelah disetujui)</div><textarea className="input h-72 font-mono text-xs" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></div>
          </div>
        ) : (
          <textarea className="input h-72 font-mono text-xs" placeholder="Isi pengetahuan. Pisahkan topik dengan baris kosong." value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        )}
        {doc?.reviewNote && <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">Catatan tinjauan: {doc.reviewNote}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-outline" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Simpan draft</button>
          {doc && !dirty && doc.status === 'draft' && <button className="btn-outline" onClick={() => submit.mutate()}>Ajukan tinjauan</button>}
          {doc && !dirty && (doc.status === 'in_review' || doc.status === 'draft') && (
            <>
              <input className="input w-56 py-1.5 text-xs" placeholder="Catatan tinjauan (opsional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn-success" onClick={() => review.mutate(true)}><CheckCircle2 size={14} /> Setujui & terbitkan</button>
              {doc.status === 'in_review' && <button className="btn-danger" onClick={() => review.mutate(false)}><XCircle size={14} /> Tolak</button>}
            </>
          )}
          <span className="flex-1" />
          {doc && doc.status !== 'archived' && <button className="btn-ghost text-xs" onClick={() => archive.mutate()}><Archive size={14} /> Arsipkan</button>}
          {doc && <button className="btn-ghost text-xs text-red-600" onClick={() => confirm('Hapus dokumen?') && del.mutate()}><Trash2 size={14} /></button>}
        </div>
      </div>
    </Modal>
  );
}

// ── Sumber AI (pribadi & workspace) ──────────────────────────────────────────
const PURPOSES: Record<string, string> = { copilot: 'Co-Pilot', simulate: 'Simulasi', autopilot: 'Auto-Pilot', classify: 'Klasifikasi', summarize: 'Ringkasan', embed: 'Embedding KB' };

function SourcesPage({ scope, me }: { scope: 'me' | 'workspace'; me: Me }) {
  const meta = useQuery({ queryKey: ['ai-meta'], queryFn: () => api<AiMeta>('/ai/meta') });
  const list = useQuery({ queryKey: ['ai-sources', scope], queryFn: () => api<AiSource[]>(`/ai/sources?scope=${scope}`) });
  const others = useQuery({ queryKey: ['ai-sources', 'all'], queryFn: () => api<AiSource[]>('/ai/sources?scope=all'), enabled: scope === 'workspace' && can(me, 'ai.admin') });
  const [editing, setEditing] = useState<AiSource | 'new' | null>(null);
  useDeepLink('new-source', () => setEditing('new'), !!meta.data);
  const qc = useQueryClient();
  const adminDisable = useMutation({ mutationFn: (s: AiSource) => api(`/ai/sources/${s.id}`, { method: 'PATCH', body: { disabledByAdmin: !s.disabledByAdmin } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-sources'] }), onError: toastError });
  const modeNote = scope === 'me' && meta.data && !meta.data.personalAllowed;
  return (
    <Wrap
      title={scope === 'me' ? 'AI Saya' : 'AI Workspace'}
      hint={scope === 'me' ? 'Sumber AI pribadi Anda (API key sendiri atau endpoint kompatibel OpenAI). Dipakai untuk chat yang Anda pegang sesuai mode routing.' : 'Sumber AI milik perusahaan: dipakai untuk chat yang belum di-assign dan sebagai fallback (mode Hybrid).'}
      actions={<button className="btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Sumber</button>}
    >
      {modeNote && <ActionHint className="mb-4" actions={[{ label: 'Ubah mode routing', to: '/ai/policy', perm: 'ai.admin' }]}>Mode routing workspace saat ini <b>Workspace</b>: sumber pribadi tidak dipakai sampai mode diubah ke Individual atau Hybrid.</ActionHint>}
      <p className="mb-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-500">Kepatuhan endpoint yang Anda pasang (LiteLLM, gateway internal, dsb.) terhadap ketentuan penyedia AI menjadi tanggung jawab pemilik endpoint (ADR-0008). Kredensial disimpan terenkripsi dan tidak pernah ditampilkan ulang.</p>
      <div className="space-y-3">
        {list.data?.length === 0 && <Empty icon={<Plug size={32} />} title="Belum ada sumber AI" actions={[{ label: 'Tambah sumber AI', onClick: () => setEditing('new'), perm: scope === 'me' ? 'ai.sources' : 'ai.admin' }]} />}
        {list.data?.map((s) => <SourceCard key={s.id} s={s} onEdit={() => setEditing(s)} />)}
      </div>
      {scope === 'workspace' && !!others.data?.filter((s) => s.ownerUserId).length && (
        <div className="mt-8">
          <h3 className="mb-2 text-xs font-semibold uppercase text-slate-400">Sumber pribadi anggota tim (admin dapat menonaktifkan, tidak dapat membaca kredensial)</h3>
          {others.data.filter((s) => s.ownerUserId).map((s) => (
            <div key={s.id} className="flex items-center gap-3 border-b border-slate-50 py-2 text-sm">
              <span className="flex-1">{s.ownerName} · <b>{s.name}</b> <span className="text-xs text-slate-400">{s.baseUrl ? new URL(s.baseUrl).host : s.adapterKind} · {s.modelId}</span></span>
              <span className="text-xs text-slate-400">{s.stats24h.n} req/24j</span>
              <button className="btn-ghost px-2 py-1 text-xs" onClick={() => adminDisable.mutate(s)}>{s.disabledByAdmin ? 'Aktifkan' : 'Nonaktifkan'}</button>
            </div>
          ))}
        </div>
      )}
      {editing && meta.data && <SourceModal scope={scope} meta={meta.data} source={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </Wrap>
  );
}

function SourceCard({ s, onEdit }: { s: AiSource; onEdit: () => void }) {
  const qc = useQueryClient();
  const [result, setResult] = useState<AiTestResult | null>(null);
  const test = useMutation({ mutationFn: () => api<AiTestResult>(`/ai/sources/${s.id}/test`, { method: 'POST' }), onSuccess: (r) => (setResult(r), void qc.invalidateQueries({ queryKey: ['ai-sources'] })), onError: toastError });
  const toggle = useMutation({ mutationFn: () => api(`/ai/sources/${s.id}`, { method: 'PATCH', body: { enabled: !s.enabled } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-sources'] }), onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/ai/sources/${s.id}`, { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-sources'] }), onError: toastError });
  const status = s.disabledByAdmin ? ['Dinonaktifkan admin', 'tone-red'] : !s.enabled ? ['Nonaktif', 'tone-slate'] : s.health.needsAttention ? ['Perlu diperbaiki', 'tone-red'] : s.health.ok ? ['Sehat', 'tone-emerald'] : ['Belum diuji', 'tone-slate'];
  return (
    <div className="rounded-2xl p-4 ring-1 ring-slate-200">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{s.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] ${status[1]}`}>{status[0]}</span>
            <span className="text-[11px] text-slate-400">prioritas {s.priority}</span>
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            {s.sourceType === 'custom_endpoint' ? 'Endpoint kustom' : 'API key'} · {s.baseUrl ? new URL(s.baseUrl).host : s.adapterKind} · model <code>{s.modelId}</code>
            {s.apiKeyHint && ` · key ${s.apiKeyHint}`}{s.headerNames.length ? ` · header: ${s.headerNames.join(', ')}` : ''}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">{s.purposes.map((p) => <span key={p} className="rounded bg-violet-50 px-1.5 text-[10px] text-violet-700">{PURPOSES[p] ?? p}</span>)}</div>
          <div className="mt-1 text-[11px] text-slate-400">
            24 jam: {s.stats24h.n} request · {s.stats24h.errors} gagal{s.stats24h.p50 != null ? ` · p50 ${s.stats24h.p50} ms · p95 ${s.stats24h.p95} ms` : ''}
            {s.health.error && <span className="text-red-500"> · terakhir: {s.health.error}</span>}
          </div>
        </div>
        <div className="flex gap-1">
          <button className="btn-outline px-2 py-1 text-xs" onClick={() => test.mutate()} disabled={test.isPending}>{test.isPending ? <Loader2 size={12} className="animate-spin" /> : <Plug size={12} />} Test</button>
          <button className="btn-outline px-2 py-1 text-xs" onClick={onEdit}>Ubah</button>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toggle.mutate()}>{s.enabled ? 'Matikan' : 'Aktifkan'}</button>
          <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => confirm('Hapus sumber ini?') && del.mutate()}><Trash2 size={12} /></button>
        </div>
      </div>
      {result && <TestResultView r={result} />}
    </div>
  );
}

function TestResultView({ r }: { r: AiTestResult }) {
  return (
    <div className={`mt-3 rounded-xl p-3 text-xs ${r.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-900'}`}>
      <div className="mb-1 font-semibold">{r.ok ? `✓ Terhubung — latensi ${r.latencyMs} ms${r.ttfbMs != null ? ` (TTFB ${r.ttfbMs} ms)` : ''}${r.resolvedIp ? ` · IP ${r.resolvedIp}` : ''}` : `✗ Gagal (${r.errorClass}): ${r.error}`}</div>
      {r.stages.map((s) => <div key={s.name}>{s.ok ? '✓' : '✗'} {s.name} · {s.ms} ms{s.detail ? ` — ${s.detail}` : ''}</div>)}
      {r.modelFound === false && <div className="mt-1 flex items-center gap-1 text-amber-700"><AlertTriangle size={12} /> Model ID tidak ada di daftar model endpoint</div>}
    </div>
  );
}

function SourceModal({ scope, meta, source, onClose }: { scope: 'me' | 'workspace'; meta: AiMeta; source: AiSource | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({
    name: source?.name ?? '',
    sourceType: source?.sourceType ?? 'custom_endpoint',
    adapterKind: source?.adapterKind ?? 'openai_chat_completions',
    baseUrl: source?.baseUrl ?? '',
    apiKey: '',
    modelId: source?.modelId ?? '',
    headers: source?.headerNames.length ? '' : '',
    timeoutMs: source?.timeoutMs ?? 30000,
    priority: source?.priority ?? 100,
    tier: source?.tier ?? 'standard',
    purposes: source?.purposes ?? ['copilot', 'simulate', 'autopilot', 'classify', 'summarize'],
    geminiPaidTier: source?.attestations.geminiPaidTier ?? false,
  });
  const [result, setResult] = useState<AiTestResult | null>(null);
  const [headerErr, setHeaderErr] = useState('');
  const parseHeaders = () => {
    if (!f.headers.trim()) return source?.headerNames.length ? undefined : null;
    try {
      const h = JSON.parse(f.headers);
      if (typeof h !== 'object' || Array.isArray(h)) throw new Error();
      setHeaderErr('');
      return h as Record<string, string>;
    } catch {
      setHeaderErr('Format JSON tidak valid, contoh: {"X-Org-Id": "tim-a"}');
      throw new Error('header');
    }
  };
  const body = () => ({
    scope,
    sourceType: f.sourceType,
    adapterKind: f.adapterKind,
    name: f.name,
    baseUrl: f.baseUrl || null,
    ...(f.apiKey ? { apiKey: f.apiKey } : {}),
    modelId: f.modelId,
    ...(parseHeaders() !== undefined ? { customHeaders: parseHeaders() } : {}),
    timeoutMs: f.timeoutMs,
    priority: f.priority,
    tier: f.tier,
    purposes: f.purposes,
    attestations: { geminiPaidTier: f.geminiPaidTier },
  });
  const test = useMutation({
    mutationFn: () => (source && !f.apiKey ? api<AiTestResult>(`/ai/sources/${source.id}/test`, { method: 'POST' }) : api<AiTestResult>('/ai/sources/test', { body: body() })),
    onSuccess: setResult,
    onError: (e) => (e as Error).message !== 'header' && toastError(e),
  });
  const save = useMutation({
    mutationFn: () => (source ? api(`/ai/sources/${source.id}`, { method: 'PATCH', body: (({ scope: _s, ...rest }) => rest)(body()) }) : api('/ai/sources', { body: body() })),
    onSuccess: () => (void qc.invalidateQueries({ queryKey: ['ai-sources'] }), onClose()),
    onError: (e) => (e as Error).message !== 'header' && toastError(e),
  });
  const isGemini = /generativelanguage\.googleapis\.com/.test(f.baseUrl);
  return (
    <Modal title={source ? `Ubah ${source.name}` : 'Sumber AI baru'} onClose={onClose} width="max-w-2xl">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div>
          <label className="label">Preset (hanya mengisi Base URL & adapter)</label>
          <div className="flex flex-wrap gap-1">
            {meta.presets.map((p) => (
              <button type="button" key={p.label} className="rounded-full bg-slate-100 px-2.5 py-1 text-xs hover:bg-violet-100"
                onClick={() => setF({ ...f, adapterKind: p.adapterKind, baseUrl: p.baseUrl ?? '', sourceType: p.adapterKind === 'openai_chat_completions' && (p.baseUrl === '' || /localhost|litellm|vllm/.test(p.baseUrl ?? '')) ? 'custom_endpoint' : 'byok', name: f.name || p.label })}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Nama</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
          <div><label className="label">Jenis</label>
            <select className="input" value={f.sourceType} onChange={(e) => setF({ ...f, sourceType: e.target.value as 'byok' })}>
              <option value="byok">API key vendor (BYOK)</option>
              <option value="custom_endpoint">Endpoint kompatibel OpenAI (kustom)</option>
            </select></div>
          <div><label className="label">Adapter</label>
            <select className="input" value={f.adapterKind} onChange={(e) => setF({ ...f, adapterKind: e.target.value })}>
              {meta.adapters.map((a) => <option key={a.kind} value={a.kind}>{a.label}</option>)}
            </select></div>
          <div><label className="label">Model ID (teks bebas)</label><input className="input font-mono text-xs" value={f.modelId} onChange={(e) => setF({ ...f, modelId: e.target.value })} placeholder="mis. gpt-4.1-mini, claude-opus-5-5, qwen2.5:7b" required /></div>
          <div className="col-span-2"><label className="label">Base URL {f.sourceType === 'byok' && <span className="text-slate-400">(opsional untuk vendor)</span>}</label>
            <input className="input font-mono text-xs" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} placeholder="http://llm-router:4000/v1 · http://192.168.1.20:11434/v1 · https://api.openai.com/v1" /></div>
          <div className="col-span-2"><label className="label">API key {source?.hasApiKey && <span className="text-slate-400">(tersimpan {source.apiKeyHint} — kosongkan bila tidak diubah)</span>}</label>
            <input className="input" type="password" autoComplete="new-password" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} placeholder={f.sourceType === 'custom_endpoint' ? 'Opsional (mis. Ollama tanpa key)' : ''} /></div>
          <div className="col-span-2"><label className="label">Custom headers (JSON opsional){source?.headerNames.length ? <span className="text-slate-400"> — tersimpan: {source.headerNames.join(', ')}; kosongkan bila tidak diubah</span> : null}</label>
            <textarea className="input font-mono text-xs" rows={2} value={f.headers} onChange={(e) => setF({ ...f, headers: e.target.value })} placeholder='{"X-Org-Id": "tim-a"}' />
            {headerErr && <p className="text-xs text-red-600">{headerErr}</p>}</div>
          <div><label className="label">Timeout (ms)</label><input type="number" className="input" min={1000} max={120000} value={f.timeoutMs} onChange={(e) => setF({ ...f, timeoutMs: Number(e.target.value) })} /></div>
          <div><label className="label">Prioritas (kecil = dicoba dulu)</label><input type="number" className="input" min={0} value={f.priority} onChange={(e) => setF({ ...f, priority: Number(e.target.value) })} /></div>
          <div><label className="label">Tier model</label><select className="input" value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value as 'standard' | 'utility' })}><option value="standard">Standar (model utama)</option><option value="utility">Utility (ringan/murah untuk tugas latar)</option></select></div>
        </div>
        <div>
          <label className="label">Dipakai untuk</label>
          <div className="flex flex-wrap gap-3 text-sm">
            {Object.entries(PURPOSES).filter(([k]) => k !== 'embed' || scope === 'workspace').map(([k, l]) => (
              <label key={k} className="flex items-center gap-1.5">
                <input type="checkbox" checked={f.purposes.includes(k)} onChange={(e) => setF({ ...f, purposes: e.target.checked ? [...f.purposes, k] : f.purposes.filter((x) => x !== k) })} /> {l}
              </label>
            ))}
          </div>
        </div>
        {isGemini && (
          <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
            <input type="checkbox" className="mt-0.5" checked={f.geminiPaidTier} onChange={(e) => setF({ ...f, geminiPaidTier: e.target.checked })} />
            API key ini berasal dari Google Cloud project dengan billing aktif (tier berbayar). Tier gratis memakai data untuk pelatihan dan tidak boleh dipakai untuk data pelanggan.
          </label>
        )}
        {result && <TestResultView r={result} />}
        <div className="flex gap-2">
          <button type="button" className="btn-outline" disabled={test.isPending || !f.modelId} onClick={() => test.mutate()}>
            {test.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plug size={14} />} Test connection
          </button>
          <button className="btn-primary flex-1" disabled={save.isPending}>Simpan</button>
        </div>
        {result && !result.ok && <p className="text-xs text-slate-500">Anda tetap dapat menyimpan; sumber yang gagal otomatis dilewati dan percakapan beralih ke fallback.</p>}
      </form>
    </Modal>
  );
}

// ── Kebijakan ────────────────────────────────────────────────────────────────
function PolicyPage() {
  const qc = useQueryClient();
  const p = useQuery({ queryKey: ['ai-policy'], queryFn: () => api<AiPolicy>('/ai/policy') });
  const [f, setF] = useState<Partial<AiPolicy> & { allowedText?: string; deniedText?: string }>({});
  const save = useMutation({
    mutationFn: () => {
      const { allowedText, deniedText, ...rest } = f;
      return api('/ai/policy', { method: 'PATCH', body: { ...rest, ...(allowedText !== undefined ? { allowedHosts: allowedText.split('\n').map((x) => x.trim()).filter(Boolean) } : {}), ...(deniedText !== undefined ? { deniedHosts: deniedText.split('\n').map((x) => x.trim()).filter(Boolean) } : {}) } });
    },
    onSuccess: () => (setF({}), void qc.invalidateQueries({ queryKey: ['ai-policy'] }), void qc.invalidateQueries({ queryKey: ['ai-meta'] }), info('Kebijakan disimpan')),
    onError: toastError,
  });
  if (!p.data) return null;
  const v = { ...p.data, ...f };
  const radio = <K extends keyof AiPolicy>(k: K, opts: [AiPolicy[K], string, string][]) => (
    <div className="grid gap-2 md:grid-cols-3">
      {opts.map(([val, label, hint]) => (
        <button type="button" key={String(val)} onClick={() => setF({ ...f, [k]: val })} className={`rounded-xl p-3 text-left ring-1 ${v[k] === val ? 'bg-violet-50 ring-violet-400' : 'ring-slate-200 hover:bg-slate-50'}`}>
          <div className="text-sm font-medium">{label}</div>
          <div className="text-xs text-slate-500">{hint}</div>
        </button>
      ))}
    </div>
  );
  return (
    <Wrap title="Kebijakan AI workspace" hint="Mengatur sumber mana yang dipakai dan ke mana CRM boleh terhubung (ADR-0009, ADR-0010).">
      <div className="space-y-6">
        <section>
          <h3 className="mb-2 font-semibold">Mode routing</h3>
          {radio('routingMode', [
            ['workspace', 'Workspace', 'Semua staf memakai AI milik perusahaan. Paling mudah diaudit.'],
            ['individual', 'Individual', 'Chat milik staf memakai AI miliknya saja, tanpa fallback ke workspace.'],
            ['hybrid', 'Hybrid', 'AI milik staf dulu; bila gagal/limit, otomatis pakai AI workspace.'],
          ])}
        </section>
        <section>
          <h3 className="mb-2 font-semibold">Kebijakan jaringan</h3>
          {radio('networkMode', [
            ['allowlist', 'Allowlist (default)', 'Host publik boleh; host privat/lokal/Docker hanya yang terdaftar.'],
            ['open', 'Open', 'Host publik & privat boleh — fleksibilitas penuh self-hosted.'],
            ['public_only', 'Public only', 'Hanya IP publik.'],
          ])}
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="label">Host yang diizinkan (satu per baris: host, host:port, *.domain, IP, CIDR)</label>
              <textarea className="input font-mono text-xs" rows={5} value={f.allowedText ?? v.allowedHosts.join('\n')} onChange={(e) => setF({ ...f, allowedText: e.target.value })} placeholder={'llm-router:4000\n10.0.0.0/8\n*.internal.corp'} /></div>
            <div><label className="label">Host yang diblokir (default: database & Redis CRM)</label>
              <textarea className="input font-mono text-xs" rows={5} value={f.deniedText ?? v.deniedHosts.join('\n')} onChange={(e) => setF({ ...f, deniedText: e.target.value })} /></div>
          </div>
          <p className="mt-2 text-xs text-slate-500">Selalu diblokir & tidak dapat diubah: alamat metadata cloud (169.254.x.x, fd00:ec2::254, metadata.google.internal), 0.0.0.0, multicast. Redirect tidak pernah diikuti; DNS divalidasi & dipaku ke IP yang lolos cek.</p>
          <label className="mt-2 flex items-center gap-2 text-sm">HTTP tanpa TLS:
            <select className="input w-56 py-1" value={v.allowPlainHttp} onChange={(e) => setF({ ...f, allowPlainHttp: e.target.value as AiPolicy['allowPlainHttp'] })}>
              <option value="private_only">Hanya untuk host privat</option><option value="always">Selalu boleh</option><option value="never">Tidak pernah</option>
            </select></label>
        </section>
        <section>
          <h3 className="mb-2 font-semibold">Jenis sumber yang boleh dipakai staf</h3>
          {[['byok', 'API key vendor (BYOK)'], ['custom_endpoint', 'Endpoint kompatibel OpenAI'], ['official_subscription', 'Langganan resmi (hanya connector yang lolos gerbang kepatuhan — ADR-0014)']].map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={v.allowedSourceTypes.includes(k!)} onChange={(e) => setF({ ...f, allowedSourceTypes: e.target.checked ? [...v.allowedSourceTypes, k!] : v.allowedSourceTypes.filter((x) => x !== k) })} /> {l}
            </label>
          ))}
        </section>
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label className="label">Budget harian per staf (token)</label><input type="number" className="input" value={v.userDailyBudget?.tokens ?? ''} onChange={(e) => setF({ ...f, userDailyBudget: e.target.value ? { ...v.userDailyBudget, tokens: Number(e.target.value) } : null })} placeholder="tanpa batas" /></div>
          <div><label className="label">Deadline Co-Pilot (ms)</label><input type="number" className="input" value={v.purposeDeadlinesMs.copilot} onChange={(e) => setF({ ...f, purposeDeadlinesMs: { ...v.purposeDeadlinesMs, copilot: Number(e.target.value) } })} /></div>
          <div><label className="label">Retensi log (hari)</label><input type="number" className="input" value={v.logRetentionDays} onChange={(e) => setF({ ...f, logRetentionDays: Number(e.target.value) })} /></div>
        </section>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.includeInternalNotes} onChange={(e) => setF({ ...f, includeInternalNotes: e.target.checked })} /> Sertakan catatan internal sebagai konteks AI</label>
        <button className="btn-primary" disabled={!Object.keys(f).length || save.isPending} onClick={() => save.mutate()}>Simpan kebijakan</button>
      </div>
    </Wrap>
  );
}

// ── Pemakaian & audit ────────────────────────────────────────────────────────
interface UsageRow { key: string | null; label: string; requests: number; ok: number; errors: number; inputTokens: number; outputTokens: number; costMicroUsd: number; p50: number | null; p95: number | null }
function UsagePage({ me }: { me: Me }) {
  const [days, setDays] = useState(7);
  const usage = useQuery({ queryKey: ['ai-usage', days], queryFn: () => api<{ byUser: UsageRow[]; bySource: UsageRow[]; byPurpose: UsageRow[]; byErrorClass: UsageRow[] }>(`/ai/usage?days=${days}`) });
  const audit = useQuery({ queryKey: ['ai-requests'], queryFn: () => api<{ id: string; createdAt: string; purpose: string; status: string; errorClass: string | null; errorMessage: string | null; sourceName: string | null; userName: string | null; host: string | null; resolvedIp: string | null; latencyMs: number | null; modelServed: string | null; attemptNo: number }[]>('/ai/requests'), enabled: can(me, 'ai.admin') });
  const Table = ({ title, rows }: { title: string; rows: UsageRow[] }) => (
    <div className="mb-6">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <table className="w-full text-xs">
        <thead className="text-left text-slate-400"><tr><th className="py-1">Nama</th><th>Request</th><th>Gagal</th><th>Token masuk/keluar</th><th>Biaya (USD)</th><th>p50 / p95</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i} className="border-t border-slate-100"><td className="py-1.5 font-medium">{r.label}</td><td>{r.requests}</td><td className={r.errors ? 'text-red-600' : ''}>{r.errors}</td><td>{r.inputTokens.toLocaleString('id-ID')} / {r.outputTokens.toLocaleString('id-ID')}</td><td>${(Number(r.costMicroUsd) / 1e6).toFixed(4)}</td><td>{r.p50 ?? '—'} / {r.p95 ?? '—'} ms</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
  return (
    <Wrap title="Pemakaian & audit" hint="Token, biaya, kegagalan, dan latensi per staf, sumber, dan tujuan. Isi prompt tidak pernah disimpan (ADR-0011)."
      actions={<select className="input w-32 py-1 text-xs" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>24 jam</option><option value={7}>7 hari</option><option value={30}>30 hari</option></select>}>
      {can(me, 'ai.admin') && <AiEfficiencyPanel days={days} />}
      {usage.data && (
        <>
          <Table title="Per staf" rows={usage.data.byUser} />
          <Table title="Per sumber" rows={usage.data.bySource} />
          <Table title="Per tujuan" rows={usage.data.byPurpose} />
          <Table title="Per kelas error" rows={usage.data.byErrorClass} />
        </>
      )}
      {audit.data && (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Audit koneksi (200 terakhir)</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-left text-slate-400"><tr><th>Waktu</th><th>Tujuan</th><th>Staf</th><th>Sumber</th><th>Host / IP</th><th>Status</th><th>Latensi</th></tr></thead>
              <tbody>{audit.data.map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1 whitespace-nowrap">{new Date(r.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'medium' })}</td>
                  <td>{r.purpose}{r.attemptNo > 1 ? ` #${r.attemptNo}` : ''}</td><td>{r.userName ?? 'Sistem'}</td><td>{r.sourceName ?? '—'}</td>
                  <td className="font-mono">{r.host ?? '—'}{r.resolvedIp ? ` (${r.resolvedIp})` : ''}</td>
                  <td className={r.status === 'ok' ? 'text-emerald-600' : r.status === 'blocked' ? 'text-red-700' : 'text-amber-700'} title={r.errorMessage ?? ''}>{r.status}{r.errorClass ? `:${r.errorClass}` : ''}</td>
                  <td>{r.latencyMs ?? '—'} ms</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
    </Wrap>
  );
}
