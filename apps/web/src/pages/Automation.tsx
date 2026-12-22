import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ClipboardList, FileInput, GitBranch, History, Plus, Shield, ShieldAlert, Sparkles, Trash2, Workflow, Zap } from 'lucide-react';
import { FlowCanvas, autoLayout, type CNode } from '../components/FlowCanvas';
import { AntiSpamTab } from './AntiSpam';
import { AutoActionsTab } from './AutoActions';
import { SpamShieldTab } from './SpamShield';
import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Empty, ListSkeleton, Modal } from '../components/ui';
import { api, rupiah, type Channel, type Me, can } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { useDeepLink } from '../components/ActionHint';

type Match = { mode: 'contains' | 'exact' | 'starts_with' | 'regex'; keywords: string[] };
interface Rule { id: string; name: string; channelIds: string[]; match: Match; replyText: string; onlyUnassigned: boolean; cooldownMinutes: number; priority: number; active: boolean; hits: number }
interface FormField { key: string; label: string; type: 'text' | 'number' | 'date' | 'email' | 'phone' | 'select' | 'product' | 'region'; required: boolean; options?: string[] }
interface ServiceForm { id: string; name: string; kind: string; fields: FormField[]; confirmText: string; doneText: string; active: boolean }
type FlowNodeBase =
  | { id: string; type: 'message'; text: string; next?: string }
  | { id: string; type: 'choice'; text: string; options: { id: string; label: string; next?: string }[]; invalidText?: string }
  | { id: string; type: 'collect'; prompt: string; field: string; validate: 'text' | 'email' | 'phone' | 'number' | 'date'; next?: string }
  | { id: string; type: 'form'; formId: string; next?: string }
  | { id: string; type: 'tag'; tag: string; next?: string }
  | { id: string; type: 'handover'; note?: string }
  | { id: string; type: 'ai' }
  | { id: string; type: 'end'; text?: string };
type FlowNode = FlowNodeBase & { pos?: { x: number; y: number } };
interface Flow { id: string; name: string; trigger: { type: 'keyword'; match: Match } | { type: 'new_conversation' }; channelIds: string[]; nodes: FlowNode[]; startNodeId: string; active: boolean; timeoutMinutes: number }
interface ServiceRecord { id: string; formName: string; kind: string; data: Record<string, unknown>; items: { name: string; qty: number; price: number }[]; total: number | null; status: string; createdBy: string; createdAt: string; contactName: string | null; contactPhone: string | null; conversationId: string | null }

const info = (t: string) => useUi.getState().toast(t, 'info');
const MODE_LABEL = { contains: 'Mengandung kata', exact: 'Persis sama', starts_with: 'Diawali', regex: 'Regex' };

export function AutomationPage({ me }: { me: Me }) {
  const tab = ({ isActive }: { isActive: boolean }) => `nav-item ${isActive ? 'nav-item-on' : 'nav-item-off'}`;
  const manager = can(me, 'automation.manage');
  const auto = can(me, 'automation.auto_view');
  const spam = can(me, 'spam.manage');
  const marketing = can(me, 'marketing.manage');
  return (
    <div className="module">
      <aside className="subnav">
        <h2 className="flex items-center gap-2 px-3 pb-2 pt-1 text-lg font-semibold"><Workflow size={18} className="text-indigo-500" /> Otomasi</h2>
        {manager && <NavLink to="/automation/rules" className={tab}><Zap size={16} /> Auto-reply</NavLink>}
        {auto && <NavLink to="/automation/actions" className={tab}><Sparkles size={16} /> Aksi otomatis</NavLink>}
        {manager && <NavLink to="/automation/flows" className={tab}><GitBranch size={16} /> Alur percakapan</NavLink>}
        {manager && <NavLink to="/automation/forms" className={tab}><FileInput size={16} /> Formulir</NavLink>}
        <NavLink to="/automation/records" className={tab}><ClipboardList size={16} /> Pesanan & data</NavLink>
        {manager && <NavLink to="/automation/runs" className={tab}><History size={16} /> Log keputusan</NavLink>}
        {spam && <NavLink to="/automation/shield" className={tab}><Shield size={16} /> Anti-Spam Shield</NavLink>}
        {marketing && <NavLink to="/automation/antispam" className={tab}><ShieldAlert size={16} /> Anti-Spam Grup</NavLink>}
      </aside>
      <div className="module-body">
        <div className="page mx-auto max-w-5xl">
          <Routes>
            <Route index element={<Navigate to={manager ? '/automation/rules' : '/automation/records'} replace />} />
            <Route path="*" element={<Navigate to={manager ? '/automation/rules' : '/automation/records'} replace />} />
            <Route path="rules" element={<RulesTab />} />
            <Route path="actions" element={<AutoActionsTab />} />
            <Route path="flows" element={<FlowsTab />} />
            <Route path="forms" element={<FormsTab />} />
            <Route path="records" element={<RecordsTab />} />
            <Route path="runs" element={<RunsTab />} />
            <Route path="antispam" element={<AntiSpamTab />} />
            <Route path="shield" element={<SpamShieldTab />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

function Header({ title, hint, onAdd }: { title: string; hint: string; onAdd?: () => void }) {
  return (
    <div className="mb-6 flex flex-wrap items-start gap-3">
      <div className="min-w-48 flex-1"><h1 className="text-xl font-semibold">{title}</h1><p className="text-sm text-slate-500">{hint}</p></div>
      {onAdd && <button className="btn-primary" onClick={onAdd}><Plus size={16} /> Tambah</button>}
    </div>
  );
}

function ChannelPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  return (
    <div className="flex flex-wrap gap-1.5">
      <button type="button" onClick={() => onChange([])} className={`rounded-full px-2.5 py-1 text-xs ring-1 ${!value.length ? 'chip-on' : 'chip-off'}`}>Semua channel</button>
      {channels.data?.map((c) => {
        const on = value.includes(c.id);
        return <button type="button" key={c.id} onClick={() => onChange(on ? value.filter((x) => x !== c.id) : [...value, c.id])} className={`rounded-full px-2.5 py-1 text-xs ring-1 ${on ? 'chip-on' : 'chip-off'}`}>{c.name}</button>;
      })}
    </div>
  );
}

function MatchEditor({ value, onChange }: { value: Match; onChange: (m: Match) => void }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
      <select className="input" value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as Match['mode'] })}>
        {Object.entries(MODE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <input className="input col-span-2" placeholder="kata kunci, pisahkan dengan koma" value={value.keywords.join(', ')} onChange={(e) => onChange({ ...value, keywords: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
    </div>
  );
}

// ── Auto-reply ───────────────────────────────────────────────────────────────
function RulesTab() {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => api<Rule[]>('/automation/rules') });
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  useDeepLink('new-autoreply', () => setEditing('new'));
  const toggle = useMutation({ mutationFn: (r: Rule) => api(`/automation/rules/${r.id}`, { method: 'PATCH', body: { active: !r.active } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['rules'] }), onError: toastError });
  return (
    <>
      <Header title="Auto-reply kata kunci" hint="Balasan tetap untuk pertanyaan yang sering muncul. Dicek setelah alur aktif, sebelum Auto-Pilot AI. Pesan STOP/MULAI selalu ditangani otomatis." onAdd={() => setEditing('new')} />
      {rules.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {rules.data?.length === 0 && <Empty icon={<Zap size={36} />} title="Belum ada auto-reply" actions={[{ label: 'Buat auto-reply', onClick: () => setEditing('new'), perm: 'automation.manage' }]} />}
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {rules.data?.map((r) => (
          <div key={r.id} className={`flex items-start gap-3 px-4 py-3 ${r.active ? '' : 'opacity-50'}`}>
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(r)}>
              <div className="text-sm font-medium">{r.name} <span className="text-xs font-normal text-slate-400">· {MODE_LABEL[r.match.mode]}: {r.match.keywords.join(', ')} · dipakai {r.hits}×</span></div>
              <div className="truncate text-xs text-slate-500">{r.replyText}</div>
            </button>
            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toggle.mutate(r)}>{r.active ? 'Matikan' : 'Aktifkan'}</button>
          </div>
        ))}
      </div>
      {editing && <RuleModal rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RuleModal({ rule, onClose }: { rule: Rule | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: rule?.name ?? '', channelIds: rule?.channelIds ?? [], match: rule?.match ?? { mode: 'contains' as const, keywords: [] as string[] }, replyText: rule?.replyText ?? '', onlyUnassigned: rule?.onlyUnassigned ?? false, cooldownMinutes: rule?.cooldownMinutes ?? 60, priority: rule?.priority ?? 100 });
  const done = () => (void qc.invalidateQueries({ queryKey: ['rules'] }), onClose());
  const save = useMutation({ mutationFn: () => (rule ? api(`/automation/rules/${rule.id}`, { method: 'PATCH', body: f }) : api('/automation/rules', { body: f })), onSuccess: done, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/automation/rules/${rule!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  return (
    <Modal title={rule ? 'Ubah auto-reply' : 'Auto-reply baru'} onClose={onClose} width="max-w-xl">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div><label className="label">Nama</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
        <div><label className="label">Jika pesan pelanggan…</label><MatchEditor value={f.match} onChange={(match) => setF({ ...f, match })} /></div>
        <div><label className="label">Balas dengan</label><textarea className="input" rows={4} value={f.replyText} onChange={(e) => setF({ ...f, replyText: e.target.value })} required /></div>
        <div><label className="label">Channel</label><ChannelPicker value={f.channelIds} onChange={(channelIds) => setF({ ...f, channelIds })} /></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Jeda per percakapan (menit)</label><input type="number" min={0} className="input" value={f.cooldownMinutes} onChange={(e) => setF({ ...f, cooldownMinutes: Number(e.target.value) })} /></div>
          <div><label className="label">Prioritas (kecil = dicek dulu)</label><input type="number" min={0} className="input" value={f.priority} onChange={(e) => setF({ ...f, priority: Number(e.target.value) })} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.onlyUnassigned} onChange={(e) => setF({ ...f, onlyUnassigned: e.target.checked })} /> Hanya untuk chat yang belum dipegang staf</label>
        <div className="flex gap-2">
          {rule && <button type="button" className="btn-danger" onClick={() => confirm('Hapus aturan?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.match.keywords.length || save.isPending}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}

// ── Alur percakapan ─────────────────────────────────────────────────────────
const NODE_LABEL: Record<FlowNode['type'], string> = { message: 'Kirim pesan', choice: 'Pilihan (tombol)', collect: 'Minta data', form: 'Isi formulir', tag: 'Beri tag', handover: 'Serahkan ke staf', ai: 'Serahkan ke AI', end: 'Selesai' };
const uid = () => Math.random().toString(36).slice(2, 8);

function FlowsTab() {
  const qc = useQueryClient();
  const flows = useQuery({ queryKey: ['flows'], queryFn: () => api<Flow[]>('/automation/flows') });
  const [editing, setEditing] = useState<Flow | 'new' | null>(null);
  useDeepLink('new-flow', () => setEditing('new'));
  const toggle = useMutation({ mutationFn: (f: Flow) => api(`/automation/flows/${f.id}`, { method: 'PUT', body: { ...f, active: !f.active } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['flows'] }), onError: toastError });
  return (
    <>
      <Header title="Alur percakapan" hint="Menu & alur berdasarkan pilihan pelanggan. Tombol tampil sebagai tombol WhatsApp di Cloud API/Telegram/Messenger, dan otomatis menjadi pilihan bernomor di WhatsApp biasa (ADR-0016)." onAdd={() => setEditing('new')} />
      {flows.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {flows.data?.length === 0 && <Empty icon={<GitBranch size={36} />} title="Belum ada alur" hint='Contoh: pelanggan mengetik "menu" → pilihan Pesan / Booking / CS.' actions={[{ label: 'Buat alur', onClick: () => setEditing('new'), perm: 'automation.manage' }]} />}
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {flows.data?.map((f) => (
          <div key={f.id} className={`flex items-center gap-3 px-4 py-3 ${f.active ? '' : 'opacity-50'}`}>
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(f)}>
              <div className="text-sm font-medium">{f.name}</div>
              <div className="text-xs text-slate-500">{f.trigger.type === 'new_conversation' ? 'Dipicu: percakapan baru' : `Dipicu: ${f.trigger.match.keywords.join(', ')}`} · {f.nodes.length} langkah</div>
            </button>
            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toggle.mutate(f)}>{f.active ? 'Matikan' : 'Aktifkan'}</button>
          </div>
        ))}
      </div>
      {editing && <FlowModal flow={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function FlowModal({ flow, onClose }: { flow: Flow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const forms = useQuery({ queryKey: ['forms'], queryFn: () => api<ServiceForm[]>('/automation/forms') });
  const startId = flow?.startNodeId ?? 'awal';
  const [f, setF] = useState<Omit<Flow, 'id'>>(
    flow ?? {
      name: '',
      trigger: { type: 'keyword', match: { mode: 'exact', keywords: ['menu'] } },
      channelIds: [],
      nodes: [{ id: startId, type: 'choice', text: 'Halo! Silakan pilih:', options: [{ id: uid(), label: 'Info produk' }, { id: uid(), label: 'Bicara dengan CS' }] }],
      startNodeId: startId,
      active: true,
      timeoutMinutes: 30,
    },
  );
  const [view, setView] = useState<'list' | 'canvas'>('list');
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    // Saat kanvas dibuka: beri posisi tersimpan bagi node yang belum punya (node baru ditaruh di bawah yang lain)
    if (view !== 'canvas' || f.nodes.every((n) => n.pos)) return;
    const lay = autoLayout(f.nodes as CNode[], f.startNodeId);
    const maxY = Math.max(-190, ...f.nodes.filter((n) => n.pos).map((n) => n.pos!.y));
    let k = 0;
    setF((cur) => ({ ...cur, nodes: cur.nodes.map((n) => (n.pos ? n : { ...n, pos: cur.nodes.some((x) => x.pos) ? { x: 0, y: maxY + 190 * ++k } : lay[n.id] })) }));
  }, [view, f.nodes.length]);
  const done = () => (void qc.invalidateQueries({ queryKey: ['flows'] }), onClose());
  const save = useMutation({ mutationFn: () => (flow ? api(`/automation/flows/${flow.id}`, { method: 'PUT', body: f }) : api('/automation/flows', { body: f })), onSuccess: () => (info('Alur disimpan'), done()), onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/automation/flows/${flow!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  const setNode = (i: number, n: FlowNode) => setF({ ...f, nodes: f.nodes.map((x, j) => (j === i ? n : x)) });
  const addNode = (type: FlowNode['type']) => {
    const id = uid();
    const base: Record<FlowNode['type'], FlowNode> = {
      message: { id, type: 'message', text: '' },
      choice: { id, type: 'choice', text: '', options: [{ id: uid(), label: 'Pilihan 1' }] },
      collect: { id, type: 'collect', prompt: 'Boleh tahu nama lengkap Anda?', field: 'contact.name', validate: 'text' },
      form: { id, type: 'form', formId: forms.data?.[0]?.id ?? '' },
      tag: { id, type: 'tag', tag: '' },
      handover: { id, type: 'handover', note: '' },
      ai: { id, type: 'ai' },
      end: { id, type: 'end', text: '' },
    };
    setF({ ...f, nodes: [...f.nodes, base[type]] });
  };
  const NextSel = ({ value, onChange, self }: { value?: string; onChange: (v?: string) => void; self: string }) => (
    <select className="input py-1 text-xs" value={value ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">→ (selesai)</option>
      {f.nodes.filter((n) => n.id !== self).map((n) => <option key={n.id} value={n.id}>→ {n.id} · {NODE_LABEL[n.type]}</option>)}
    </select>
  );
  /** Hapus node sekaligus semua panah yang menunjuk ke sana (server menolak penunjuk yatim). */
  const removeNode = (id: string) => {
    const rest = f.nodes.filter((x) => x.id !== id).map((x) => ({ ...x, ...('next' in x && x.next === id ? { next: undefined } : {}), ...(x.type === 'choice' ? { options: x.options.map((o) => (o.next === id ? { ...o, next: undefined } : o)) } : {}) }) as FlowNode);
    setF({ ...f, nodes: rest, startNodeId: f.startNodeId === id ? (rest[0]?.id ?? f.startNodeId) : f.startNodeId });
    if (selected === id) setSelected(null);
  };
  const nodeEditor = (n: FlowNode, i: number) => (
            <div key={n.id} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
              <div className="mb-2 flex items-center gap-2 text-xs">
                <span className="rounded bg-white px-1.5 py-0.5 font-mono ring-1 ring-slate-200">{n.id}</span>
                <span className="font-semibold">{NODE_LABEL[n.type]}</span>
                {f.startNodeId === n.id ? <span className="rounded tone-emerald px-1.5">awal</span> : <button className="text-slate-400 hover:text-indigo-600" onClick={() => setF({ ...f, startNodeId: n.id })}>jadikan awal</button>}
                <button className="ml-auto text-slate-400 hover:text-red-600" onClick={() => removeNode(n.id)}><Trash2 size={13} /></button>
              </div>
              {n.type === 'message' && (<><textarea className="input text-sm" rows={2} value={n.text} onChange={(e) => setNode(i, { ...n, text: e.target.value })} /><div className="mt-1"><NextSel self={n.id} value={n.next} onChange={(next) => setNode(i, { ...n, next })} /></div></>)}
              {n.type === 'choice' && (
                <>
                  <textarea className="input text-sm" rows={2} placeholder="Teks pertanyaan" value={n.text} onChange={(e) => setNode(i, { ...n, text: e.target.value })} />
                  {n.options.map((o, k) => (
                    <div key={o.id} className="mt-1 flex gap-1">
                      <input className="input py-1 text-xs" maxLength={24} value={o.label} onChange={(e) => setNode(i, { ...n, options: n.options.map((x, j) => (j === k ? { ...x, label: e.target.value } : x)) })} />
                      <NextSel self={n.id} value={o.next} onChange={(next) => setNode(i, { ...n, options: n.options.map((x, j) => (j === k ? { ...x, next } : x)) })} />
                      <button className="text-slate-400 hover:text-red-600" onClick={() => setNode(i, { ...n, options: n.options.filter((_, j) => j !== k) })}><Trash2 size={12} /></button>
                    </div>
                  ))}
                  {n.options.length < 10 && <button className="btn-ghost mt-1 text-xs" onClick={() => setNode(i, { ...n, options: [...n.options, { id: uid(), label: `Pilihan ${n.options.length + 1}` }] })}><Plus size={12} /> Pilihan</button>}
                </>
              )}
              {n.type === 'collect' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-1">
                  <input className="input col-span-3 text-sm" value={n.prompt} onChange={(e) => setNode(i, { ...n, prompt: e.target.value })} />
                  <select className="input py-1 text-xs" value={n.field} onChange={(e) => setNode(i, { ...n, field: e.target.value })}>
                    {['contact.name', 'contact.email', 'contact.phone', 'contact.company', 'var:catatan'].map((x) => <option key={x}>{x}</option>)}
                  </select>
                  <select className="input py-1 text-xs" value={n.validate} onChange={(e) => setNode(i, { ...n, validate: e.target.value as typeof n.validate })}>
                    {['text', 'email', 'phone', 'number', 'date'].map((x) => <option key={x}>{x}</option>)}
                  </select>
                  <NextSel self={n.id} value={n.next} onChange={(next) => setNode(i, { ...n, next })} />
                </div>
              )}
              {n.type === 'form' && (
                <div className="flex gap-1">
                  <select className="input py-1 text-xs" value={n.formId} onChange={(e) => setNode(i, { ...n, formId: e.target.value })}>
                    <option value="">— pilih formulir —</option>
                    {forms.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                  <NextSel self={n.id} value={n.next} onChange={(next) => setNode(i, { ...n, next })} />
                </div>
              )}
              {n.type === 'tag' && (<div className="flex gap-1"><input className="input py-1 text-xs" placeholder="nama tag" value={n.tag} onChange={(e) => setNode(i, { ...n, tag: e.target.value })} /><NextSel self={n.id} value={n.next} onChange={(next) => setNode(i, { ...n, next })} /></div>)}
              {n.type === 'handover' && <input className="input py-1 text-xs" placeholder="Catatan untuk staf (opsional)" value={n.note ?? ''} onChange={(e) => setNode(i, { ...n, note: e.target.value })} />}
              {n.type === 'end' && <input className="input py-1 text-xs" placeholder="Pesan penutup (opsional)" value={n.text ?? ''} onChange={(e) => setNode(i, { ...n, text: e.target.value })} />}
              {n.type === 'ai' && <p className="text-xs text-slate-500">Percakapan beralih ke Auto-Pilot AI.</p>}
            </div>
  );
  return (
    <Modal title={flow ? `Ubah alur: ${flow.name}` : 'Alur baru'} onClose={onClose} width={view === 'canvas' ? 'max-w-5xl' : 'max-w-3xl'}>
      <div className="max-h-[75vh] space-y-3 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Nama alur</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="label">Dipicu oleh</label>
            <select className="input" value={f.trigger.type} onChange={(e) => setF({ ...f, trigger: e.target.value === 'new_conversation' ? { type: 'new_conversation' } : { type: 'keyword', match: { mode: 'exact', keywords: ['menu'] } } })}>
              <option value="keyword">Kata kunci</option><option value="new_conversation">Pesan pertama pelanggan baru</option>
            </select></div>
        </div>
        {f.trigger.type === 'keyword' && <MatchEditor value={f.trigger.match} onChange={(match) => setF({ ...f, trigger: { type: 'keyword', match } })} />}
        <div><label className="label">Channel</label><ChannelPicker value={f.channelIds} onChange={(channelIds) => setF({ ...f, channelIds })} /></div>

        <div className="space-y-2">
          {view === 'list' && f.nodes.map((n, i) => nodeEditor(n, i))}
          {view === 'canvas' && (
            <>
              <FlowCanvas nodes={f.nodes as CNode[]} startNodeId={f.startNodeId} selectedId={selected} onSelect={setSelected} onChange={(nodes) => setF({ ...f, nodes: nodes as FlowNode[] })} />
              <p className="text-xs text-slate-500">Seret kotak untuk memindah; tarik dari titik di tepi kanan ke kotak lain untuk menyambungkan; pilih panah lalu tekan Delete untuk memutus. Klik kotak untuk mengedit isinya di bawah.</p>
              {selected && f.nodes.findIndex((x) => x.id === selected) >= 0 && nodeEditor(f.nodes.find((x) => x.id === selected)!, f.nodes.findIndex((x) => x.id === selected))}
            </>
          )}
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <span className="mr-2 inline-flex rounded-lg bg-slate-100 p-0.5"><button className={`rounded-md px-2 py-1 ${view === 'list' ? 'bg-white shadow-sm' : ''}`} onClick={() => setView('list')}>Daftar</button><button className={`rounded-md px-2 py-1 ${view === 'canvas' ? 'bg-white shadow-sm' : ''}`} onClick={() => setView('canvas')}>Kanvas</button></span>
            <ArrowDown size={14} className="text-slate-400" /> Tambah langkah:
            {(Object.keys(NODE_LABEL) as FlowNode['type'][]).map((t) => <button key={t} className="rounded-full bg-slate-100 px-2 py-1 hover:bg-indigo-100" onClick={() => addNode(t)}>{NODE_LABEL[t]}</button>)}
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          {flow && <button className="btn-danger" onClick={() => confirm('Hapus alur?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.name || save.isPending} onClick={() => save.mutate()}>Simpan alur</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Formulir ─────────────────────────────────────────────────────────────────
const KIND = { order: 'Pesanan', booking: 'Booking', registration: 'Pendaftaran', consultation: 'Konsultasi', survey: 'Survei' };
const FIELD_TYPES = { text: 'Teks', number: 'Angka', date: 'Tanggal', email: 'Email', phone: 'Telepon', select: 'Pilihan', product: 'Produk katalog + jumlah', region: 'Wilayah / kode pos' };

function FormsTab() {
  const forms = useQuery({ queryKey: ['forms'], queryFn: () => api<ServiceForm[]>('/automation/forms') });
  const [editing, setEditing] = useState<ServiceForm | 'new' | null>(null);
  useDeepLink('new-form', () => setEditing('new'));
  return (
    <>
      <Header title="Formulir layanan & pesanan" hint="Kumpulkan data pesanan, booking, pendaftaran, konsultasi, atau survei lewat chat. Data dicatat setelah pelanggan mengonfirmasi ringkasannya." onAdd={() => setEditing('new')} />
      {forms.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {forms.data?.length === 0 && <Empty icon={<FileInput size={36} />} title="Belum ada formulir" actions={[{ label: 'Buat formulir', onClick: () => setEditing('new'), perm: 'automation.manage' }]} />}
      <div className="grid gap-3 md:grid-cols-2">
        {forms.data?.map((f) => (
          <button key={f.id} onClick={() => setEditing(f)} className={`rounded-2xl p-4 text-left ring-1 ring-slate-200 hover:ring-indigo-300 ${f.active ? '' : 'opacity-50'}`}>
            <div className="text-sm font-semibold">{f.name} <span className="text-xs font-normal text-slate-400">· {KIND[f.kind as keyof typeof KIND] ?? f.kind}</span></div>
            <div className="mt-1 text-xs text-slate-500">{f.fields.map((x) => x.label).join(' · ')}</div>
          </button>
        ))}
      </div>
      {editing && <FormModal form={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function FormModal({ form, onClose }: { form: ServiceForm | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Omit<ServiceForm, 'id'>>(
    form ?? { name: '', kind: 'booking', fields: [{ key: 'nama', label: 'Nama lengkap', type: 'text', required: true }], confirmText: 'Mohon cek kembali data berikut. Balas YA untuk konfirmasi atau BATAL untuk membatalkan.', doneText: 'Terima kasih, data Anda sudah kami catat ✅', active: true },
  );
  const done = () => (void qc.invalidateQueries({ queryKey: ['forms'] }), onClose());
  const save = useMutation({ mutationFn: () => (form ? api(`/automation/forms/${form.id}`, { method: 'PUT', body: f }) : api('/automation/forms', { body: f })), onSuccess: done, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/automation/forms/${form!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  const setField = (i: number, x: Partial<FormField>) => setF({ ...f, fields: f.fields.map((y, j) => (j === i ? { ...y, ...x } : y)) });
  return (
    <Modal title={form ? 'Ubah formulir' : 'Formulir baru'} onClose={onClose} width="max-w-2xl">
      <div className="max-h-[75vh] space-y-3 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Nama</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="label">Jenis</label><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        </div>
        <div className="label">Field yang ditanyakan (berurutan)</div>
        {f.fields.map((x, i) => (
          <div key={i} className="grid grid-cols-12 gap-1">
            <input className="input col-span-3 py-1 text-xs font-mono" value={x.key} onChange={(e) => setField(i, { key: e.target.value.toLowerCase().replace(/[^\w]/g, '_') })} />
            <input className="input col-span-4 py-1 text-xs" value={x.label} onChange={(e) => setField(i, { label: e.target.value })} />
            <select className="input col-span-3 py-1 text-xs" value={x.type} onChange={(e) => setField(i, { type: e.target.value as FormField['type'] })}>{Object.entries(FIELD_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <label className="col-span-1 flex items-center text-[10px]"><input type="checkbox" checked={x.required} onChange={(e) => setField(i, { required: e.target.checked })} />wajib</label>
            <button className="col-span-1 text-slate-400 hover:text-red-600" onClick={() => setF({ ...f, fields: f.fields.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
            {x.type === 'select' && <input className="input col-span-12 py-1 text-xs" placeholder="Opsi, pisahkan dengan koma" value={(x.options ?? []).join(', ')} onChange={(e) => setField(i, { options: e.target.value.split(',').map((o) => o.trim()).filter(Boolean) })} />}
          </div>
        ))}
        <button className="btn-ghost text-xs" onClick={() => setF({ ...f, fields: [...f.fields, { key: `field_${f.fields.length + 1}`, label: 'Pertanyaan', type: 'text', required: true }] })}><Plus size={12} /> Field</button>
        <div><label className="label">Teks konfirmasi (sebelum dicatat)</label><textarea className="input" rows={2} value={f.confirmText} onChange={(e) => setF({ ...f, confirmText: e.target.value })} /></div>
        <div><label className="label">Teks setelah dicatat</label><input className="input" value={f.doneText} onChange={(e) => setF({ ...f, doneText: e.target.value })} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Aktif (boleh dipakai AI & alur)</label>
        <div className="flex gap-2">
          {form && <button className="btn-danger" onClick={() => confirm('Hapus formulir?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.name || !f.fields.length || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}

// ── Data masuk ───────────────────────────────────────────────────────────────
const REC_STATUS: Record<string, [string, string]> = {
  pending_confirmation: ['Menunggu konfirmasi', 'tone-amber'],
  confirmed: ['Terkonfirmasi', 'tone-emerald'],
  done: ['Selesai', 'tone-slate'],
  cancelled: ['Dibatalkan', 'tone-red'],
};

function RecordsTab() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const recs = useQuery({ queryKey: ['records', status], queryFn: () => api<ServiceRecord[]>(`/automation/records${status ? `?status=${status}` : ''}`) });
  const update = useMutation({ mutationFn: (p: { id: string; status: string }) => api(`/automation/records/${p.id}`, { method: 'PATCH', body: { status: p.status } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['records'] }), onError: toastError });
  return (
    <>
      <Header title="Pesanan & data layanan" hint="Data yang dikumpulkan lewat alur, AI, atau staf." />
      <div className="mb-4 flex gap-2 flex-wrap">
        {['', 'pending_confirmation', 'confirmed', 'done', 'cancelled'].map((s) => <button key={s} onClick={() => setStatus(s)} className={`rounded-full px-3 py-1 text-xs ${status === s ? 'chip-on' : 'chip-off'}`}>{s ? REC_STATUS[s]![0] : 'Semua'}</button>)}
      </div>
      {recs.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {recs.data?.length === 0 && (status
        ? <Empty icon={<ClipboardList size={36} />} title="Tidak ada data berstatus ini" actions={[{ label: 'Tampilkan semua', onClick: () => setStatus('') }]} />
        : <Empty icon={<ClipboardList size={36} />} title="Belum ada data" hint="Data masuk dari formulir layanan yang diisi pelanggan." actions={[{ label: 'Buat formulir', to: '/automation/forms?do=new-form', perm: 'automation.manage' }]} />)}
      <div className="space-y-3">
        {recs.data?.map((r) => (
          <div key={r.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">{r.formName}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] ${REC_STATUS[r.status]?.[1] ?? ''}`}>{REC_STATUS[r.status]?.[0] ?? r.status}</span>
              <span className="text-xs text-slate-400">oleh {r.createdBy === 'ai' ? 'AI' : r.createdBy === 'flow' ? 'alur' : 'staf'} · {new Date(r.createdAt).toLocaleString('id-ID')}</span>
              {r.conversationId && <Link to={`/inbox/${r.conversationId}`} className="ml-auto text-xs text-indigo-600">Buka chat →</Link>}
            </div>
            <div className="mt-1 text-xs text-slate-500">{r.contactName ?? 'Tanpa nama'}{r.contactPhone ? ` · +${r.contactPhone}` : ''}</div>
            <div className="mt-2 grid gap-x-6 gap-y-0.5 text-sm md:grid-cols-2">{Object.entries(r.data).map(([k, v]) => <div key={k}><span className="text-slate-400">{k}:</span> {String(v)}</div>)}</div>
            {r.total != null && <div className="mt-1 text-sm font-semibold">Total {rupiah(r.total)}</div>}
            <div className="mt-2 flex gap-1">
              {r.status === 'pending_confirmation' && <button className="btn-outline px-2 py-1 text-xs" onClick={() => update.mutate({ id: r.id, status: 'confirmed' })}>Tandai terkonfirmasi</button>}
              {r.status === 'confirmed' && <button className="btn-outline px-2 py-1 text-xs" onClick={() => update.mutate({ id: r.id, status: 'done' })}>Tandai selesai</button>}
              {r.status !== 'cancelled' && r.status !== 'done' && <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => update.mutate({ id: r.id, status: 'cancelled' })}>Batalkan</button>}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function RunsTab() {
  const runs = useQuery({ queryKey: ['auto-runs'], queryFn: () => api<{ id: string; handler: string; outcome: string; detail: Record<string, unknown>; createdAt: string; conversationId: string }[]>('/automation/runs') });
  const H: Record<string, string> = { stop: 'STOP/MULAI', flow: 'Alur', keyword: 'Auto-reply', autopilot: 'Auto-Pilot AI', none: '—', error: 'Error' };
  return (
    <>
      <Header title="Log keputusan otomasi" hint="Satu keputusan per pesan masuk: siapa yang menangani dan hasilnya." />
      <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] text-xs">
        <thead className="text-left text-slate-400"><tr><th className="py-1">Waktu</th><th>Penangan</th><th>Hasil</th><th>Detail</th><th /></tr></thead>
        <tbody>{runs.data?.map((r) => (
          <tr key={r.id} className="border-t border-slate-100">
            <td className="py-1.5">{new Date(r.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'medium' })}</td>
            <td>{H[r.handler] ?? r.handler}</td>
            <td className={r.outcome === 'handover' ? 'text-amber-700' : r.outcome === 'failed' ? 'text-red-600' : ''}>{r.outcome}</td>
            <td className="max-w-md truncate text-slate-500">{(r.detail.reason as string) ?? (r.detail.error as string) ?? ''}</td>
            <td><Link className="text-indigo-600" to={`/inbox/${r.conversationId}`}>chat</Link></td>
          </tr>
        ))}</tbody>
      </table>
      </div>
    </>
  );
}
