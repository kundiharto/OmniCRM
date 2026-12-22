import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Copy, Database, History, ListChecks, Play, Plus, Trash2, X, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Empty, ListSkeleton, Modal } from '../components/ui';
import { RegionPicker } from '../components/AddressFields';
import { NOTIFICATION_PRIORITIES, NOTIFICATION_TYPE_KEYS, NOTIFICATION_TYPES, PRIORITY_LABEL } from '@omni/shared';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { HintActions, useDeepLink } from '../components/ActionHint';
import { deepLink } from '@omni/shared';

/* ── Tipe (cermin API /auto) ─────────────────────────────────────────────── */
interface Cond { field: string; op: string; value?: unknown }
interface Filter { mode: 'all' | 'any'; items: (Cond | Filter)[] }
interface Act { id: string; type: string; label?: string; if?: Filter | null; params: Record<string, unknown> }
interface TimeCfg { field: string; delayValue: number; delayUnit: 'minutes' | 'hours' | 'days' | 'weeks' | 'months'; direction: 'before' | 'after'; recurrence: 'none' | 'yearly'; graceHours: number }
interface RuleT {
  id: string; name: string; description: string | null; active: boolean; model: string; trigger: string; triggerFields: string[];
  beforeFilter: Filter | null; filter: Filter | null; time: TimeCfg | null; webhookUrl: string | null; hasWebhookSecret: boolean; webhookLookup: { field: string; payloadPath: string } | null;
  actions: Act[]; onError: 'stop' | 'continue'; cooldownMinutes: number; maxRunsPerHour: number; pausedReason: string | null; runCount: number; failCount: number; lastRunAt: string | null; recipe: string | null;
}
interface FieldM { key: string; label: string; type: string; options?: string[]; editable: boolean; relation?: string; group?: string }
interface ModelM { key: string; label: string; group: string; fields: FieldM[]; relations: { key: string; label: string; table: string }[]; source: 'registry' | 'auto'; dateFields: string[]; ruleCount: number; supportsTime: boolean }
interface Meta {
  models: ModelM[]; triggers: { key: string; label: string; hint: string }[]; operators: { key: string; label: string; needsValue: boolean; types: string[] }[];
  actions: { type: string; label: string; icon: string; hint: string }[]; templateHelp: string[]; denied: string[]; captureTriggers: number;
}
interface Step { actionId: string; type: string; status: string; message?: string; at: string }
interface RunT { id: string; ruleId: string; ruleName: string; model: string; recordId: string | null; trigger: string; status: string; steps: Step[]; error: string | null; startedAt: string; resumeAt: string | null }
interface Recipe { key: string; name: string; description: string; group: string; model: string; trigger: string; actionCount: number }

const ok = (t: string) => useUi.getState().toast(t, 'info');
const uid = () => Math.random().toString(36).slice(2, 8);
const isGroup = (x: Cond | Filter): x is Filter => 'items' in x;
const STATUS_STYLE: Record<string, string> = { success: 'tone-emerald', partial: 'tone-amber', failed: 'tone-rose', waiting: 'tone-sky', running: 'tone-slate', skipped: 'tone-slate', simulated: 'tone-indigo', ok: 'tone-emerald' };
const Pill = ({ s }: { s: string }) => <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[s] ?? 'bg-slate-100'}`}>{s}</span>;

const useMeta = () => useQuery({ queryKey: ['auto-meta'], queryFn: () => api<Meta>('/auto/meta'), staleTime: 30_000 });

/* ── Halaman ─────────────────────────────────────────────────────────────── */
export function AutoActionsTab() {
  const [view, setView] = useState<'rules' | 'recipes' | 'runs' | 'models'>('rules');
  const meta = useMeta();
  const stats = useQuery({ queryKey: ['auto-stats'], queryFn: () => api<{ pending: number; runs24: number; failed24: number; waiting: number }>('/auto/stats'), refetchInterval: 15_000 });
  const t = (k: typeof view, label: string, icon: React.ReactNode) => (
    <button onClick={() => setView(k)} className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${view === k ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50'}`}>{icon}{label}</button>
  );
  return (
    <>
      <div className="mb-4">
        <h1 className="text-xl font-semibold">Aksi otomatis</h1>
        <p className="text-sm text-slate-500">Seperti Automated Actions di Odoo: pilih <b>model</b>, <b>pemicu</b>, <b>kondisi</b>, lalu <b>aksi</b>. Modul/tabel baru otomatis muncul di sini{meta.data ? ` (${meta.data.models.length} model terdeteksi)` : ''}.</p>
        {stats.data && <p className="mt-1 text-xs text-slate-400">24 jam terakhir: {stats.data.runs24} eksekusi · {stats.data.failed24} gagal · {stats.data.waiting} menunggu · antrean kejadian {stats.data.pending}</p>}
      </div>
      <div className="mb-5 flex flex-wrap gap-1 border-b border-slate-100 pb-2">
        {t('rules', 'Aturan', <Zap size={14} />)}
        {t('recipes', 'Resep siap pakai', <BookOpen size={14} />)}
        {t('runs', 'Log eksekusi', <History size={14} />)}
        {t('models', 'Model & cakupan', <Database size={14} />)}
      </div>
      {view === 'rules' && <RulesPanel meta={meta.data} onRecipes={() => setView('recipes')} />}
      {view === 'recipes' && <RecipesPanel onUsed={() => setView('rules')} />}
      {view === 'runs' && <RunsPanel />}
      {view === 'models' && meta.data && <ModelsPanel meta={meta.data} />}
    </>
  );
}

/* ── Daftar aturan ───────────────────────────────────────────────────────── */
function RulesPanel({ meta, onRecipes }: { meta?: Meta; onRecipes: () => void }) {
  const qc = useQueryClient();
  const rules = useQuery({ queryKey: ['auto-rules'], queryFn: () => api<RuleT[]>('/auto/rules') });
  const [editing, setEditing] = useState<RuleT | 'new' | null>(null);
  const [running, setRunning] = useState<RuleT | null>(null);
  const ready = !!meta && !!rules.data;
  useDeepLink('edit-rule', (p) => setEditing(rules.data!.find((r) => r.id === p.id) ?? null), ready);
  useDeepLink('new-rule', () => setEditing('new'), ready);
  const inv = () => void qc.invalidateQueries({ queryKey: ['auto-rules'] });
  const toggle = useMutation({ mutationFn: (r: RuleT) => api(`/auto/rules/${r.id}/toggle`, { body: { active: !r.active } }), onSuccess: inv, onError: toastError });
  const dup = useMutation({ mutationFn: (r: RuleT) => api(`/auto/rules/${r.id}/duplicate`, { body: {} }), onSuccess: inv, onError: toastError });
  const del = useMutation({ mutationFn: (r: RuleT) => api(`/auto/rules/${r.id}`, { method: 'DELETE' }), onSuccess: inv, onError: toastError });
  const label = (k: string) => meta?.models.find((m) => m.key === k)?.label ?? k;
  const trig = (k: string) => meta?.triggers.find((x) => x.key === k)?.label ?? k;
  return (
    <>
      <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => setEditing('new')} disabled={!meta}><Plus size={16} /> Aturan baru</button></div>
      {rules.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {rules.data?.length === 0 && <Empty icon={<Zap size={36} />} title="Belum ada aksi otomatis" actions={[{ label: 'Lihat resep siap pakai', onClick: onRecipes }, { label: 'Buat aturan sendiri', onClick: () => setEditing('new'), perm: 'automation.auto_manage' }]} />}
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {rules.data?.map((r) => (
          <div key={r.id} className={`flex items-start gap-3 px-4 py-3 ${r.active ? '' : 'bg-slate-50/60'}`}>
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(r)}>
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">{r.name}{r.pausedReason && <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">dijeda</span>}</div>
              <div className="text-xs text-slate-500">{label(r.model)} · {trig(r.trigger)} · {r.actions.length} aksi · {r.runCount}× jalan{r.failCount ? ` · ${r.failCount} gagal` : ''}</div>
              {r.pausedReason && <div className="text-xs text-rose-600">{r.pausedReason}</div>}
            </button>
            {r.pausedReason && <HintActions actions={[{ label: 'Periksa', onClick: () => setEditing(r) }, { label: 'Aktifkan lagi', onClick: () => toggle.mutate(r), perm: 'automation.auto_manage' }]} />}
            {r.trigger === 'manual' && <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setRunning(r)}><Play size={13} /> Jalankan</button>}
            <button className="btn-ghost px-2 py-1" title="Duplikat" onClick={() => dup.mutate(r)}><Copy size={14} /></button>
            <button className="btn-ghost px-2 py-1" title="Hapus" onClick={() => confirm(`Hapus aturan “${r.name}”?`) && del.mutate(r)}><Trash2 size={14} /></button>
            <button className={`rounded-full px-3 py-1 text-xs font-medium ${r.active ? 'tone-emerald' : 'tone-slate'}`} onClick={() => toggle.mutate(r)}>{r.active ? 'Aktif' : 'Nonaktif'}</button>
          </div>
        ))}
      </div>
      {editing && meta && <Editor meta={meta} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={inv} />}
      {running && <ManualRun rule={running} onClose={() => setRunning(null)} />}
    </>
  );
}

/* ── Pemilih record (uji & manual) ───────────────────────────────────────── */
function RecordPicker({ model, value, onChange }: { model: string; value: string; onChange: (id: string) => void }) {
  const [q, setQ] = useState('');
  const recs = useQuery({ queryKey: ['auto-records', model, q], queryFn: () => api<{ id: string; label: string }[]>(`/auto/records?model=${model}&q=${encodeURIComponent(q)}`) });
  return (
    <div className="space-y-1">
      <input className="input" placeholder="Cari record…" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">— pilih record —</option>
        {recs.data?.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
      </select>
    </div>
  );
}

function ManualRun({ rule, onClose }: { rule: RuleT; onClose: () => void }) {
  const [id, setId] = useState('');
  const run = useMutation({ mutationFn: () => api<{ results: { id: string; status: string }[] }>(`/auto/rules/${rule.id}/run`, { body: { recordIds: [id] } }), onSuccess: (r) => ok(`Hasil: ${r.results[0]?.status}`), onError: toastError });
  return (
    <Modal title={`Jalankan “${rule.name}”`} onClose={onClose}>
      <RecordPicker model={rule.model} value={id} onChange={setId} />
      <button className="btn-primary mt-3 w-full" disabled={!id || run.isPending} onClick={() => run.mutate()}>Jalankan pada record ini</button>
    </Modal>
  );
}

/* ── Pembangun kondisi (rekursif) ────────────────────────────────────────── */
function fieldOptions(meta: Meta, model: ModelM) {
  const out: { key: string; label: string; f: FieldM }[] = model.fields.map((f) => ({ key: f.key, label: f.label, f }));
  for (const rel of model.relations.slice(0, 12)) {
    const rm = meta.models.find((m) => m.key === rel.table);
    if (rm) for (const f of rm.fields.slice(0, 30)) if (!f.relation) out.push({ key: `${rel.key}.${f.key}`, label: `${rel.label} → ${f.label}`, f });
  }
  return out;
}

function ValueInput({ f, op, meta, value, onChange }: { f?: FieldM; op: string; meta: Meta; value: unknown; onChange: (v: unknown) => void }) {
  const needs = meta.operators.find((o) => o.key === op)?.needsValue ?? true;
  if (!needs) return <span className="flex-1 text-xs text-slate-400">tanpa nilai</span>;
  const v = value == null ? '' : String(value);
  if (f?.type === 'region' && (op === 'in_region' || op === 'not_in_region')) return <RegionPicker className="flex-1" value={Array.isArray(value) ? (value as string[]) : v ? v.split(',') : []} onChange={onChange} />;
  if (f?.type === 'region' && ['eq', 'ne', 'changed_to', 'changed_from'].includes(op)) return <RegionPicker className="flex-1" multiple={false} placeholder="Pilih wilayah" value={v ? [v] : []} onChange={(x) => onChange(x[0] ?? '')} />;
  if (f?.options?.length && ['eq', 'ne', 'changed_to', 'changed_from'].includes(op)) return <select className="input flex-1" value={v} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select>;
  if (f?.type === 'boolean') return <select className="input flex-1" value={v} onChange={(e) => onChange(e.target.value)}><option value="">—</option><option value="true">Ya</option><option value="false">Tidak</option></select>;
  const hint = op === 'within_last' || op === 'older_than' ? 'mis. 7d, 12h, 30m' : op === 'in' || op === 'not_in' ? 'pisah dengan koma' : '';
  return <input className="input flex-1" placeholder={hint} value={v} onChange={(e) => onChange(e.target.value)} />;
}

function FilterBuilder({ meta, model, value, onChange, depth = 0 }: { meta: Meta; model: ModelM; value: Filter | null; onChange: (f: Filter | null) => void; depth?: number }) {
  const opts = useMemo(() => fieldOptions(meta, model), [meta, model]);
  const f: Filter = value ?? { mode: 'all', items: [] };
  const set = (items: (Cond | Filter)[]) => onChange(items.length || depth === 0 ? { ...f, items } : null);
  return (
    <div className={`space-y-2 rounded-xl ${depth ? 'border border-slate-200 bg-slate-50/60 p-3' : ''}`}>
      {f.items.length > 1 && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          Cocokkan <select className="input w-auto py-0.5 text-xs" value={f.mode} onChange={(e) => onChange({ ...f, mode: e.target.value as 'all' | 'any' })}><option value="all">SEMUA</option><option value="any">SALAH SATU</option></select> syarat berikut
        </div>
      )}
      {f.items.map((it, i) =>
        isGroup(it) ? (
          <div key={i} className="flex gap-2"><div className="flex-1"><FilterBuilder meta={meta} model={model} value={it} depth={depth + 1} onChange={(g) => set(g ? f.items.map((x, j) => (j === i ? g : x)) : f.items.filter((_, j) => j !== i))} /></div><button type="button" className="btn-ghost h-8 px-2" onClick={() => set(f.items.filter((_, j) => j !== i))}><X size={14} /></button></div>
        ) : (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <input list={`fl-${model.key}`} className="input w-52" placeholder="field…" value={it.field} onChange={(e) => set(f.items.map((x, j) => (j === i ? { ...it, field: e.target.value } : x)))} />
            <select className="input w-44" value={it.op} onChange={(e) => set(f.items.map((x, j) => (j === i ? { ...it, op: e.target.value } : x)))}>{meta.operators.filter((o) => !o.types.includes('region') || o.key === it.op || opts.find((x) => x.key === it.field)?.f.type === 'region').map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
            <ValueInput f={opts.find((o) => o.key === it.field)?.f} op={it.op} meta={meta} value={it.value} onChange={(v) => set(f.items.map((x, j) => (j === i ? { ...it, value: v } : x)))} />
            <button type="button" className="btn-ghost h-8 px-2" onClick={() => set(f.items.filter((_, j) => j !== i))}><X size={14} /></button>
          </div>
        ),
      )}
      <datalist id={`fl-${model.key}`}>{opts.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</datalist>
      <div className="flex gap-3 text-xs">
        <button type="button" className="text-indigo-600 hover:underline" onClick={() => set([...f.items, { field: '', op: 'eq', value: '' }])}>+ Syarat</button>
        {depth < 2 && <button type="button" className="text-indigo-600 hover:underline" onClick={() => set([...f.items, { mode: 'any', items: [{ field: '', op: 'eq', value: '' }] }])}>+ Grup (ATAU/DAN)</button>}
      </div>
    </div>
  );
}

/* ── Formulir parameter aksi ─────────────────────────────────────────────── */
type PF = { key: string; label: string; kind: 'text' | 'tpl' | 'textarea' | 'number' | 'select' | 'combo' | 'bool' | 'values' | 'kv' | 'channel' | 'model'; options?: [string, string][]; hint?: string; target?: boolean };
const TO_NOTIFY: [string, string][] = [['supervisors', 'Admin & supervisor'], ['admins', 'Admin saja'], ['assignee', 'Penangan percakapan/record'], ['owner', 'Pemilik record']];
// Daftar jenis diambil dari katalog bersama: jenis baru otomatis tersedia di sini (ADR-0030)
const NOTIFY_TYPES: [string, string][] = [['automation', NOTIFICATION_TYPES.automation.label], ...NOTIFICATION_TYPE_KEYS.filter((k) => k !== 'automation' && k !== 'digest').map((k): [string, string] => [k, NOTIFICATION_TYPES[k].label])];
const FORMS: Record<string, PF[]> = {
  update_record: [{ key: 'target', label: 'Ubah pada', kind: 'select', target: true }, { key: 'values', label: 'Isi field', kind: 'values', target: true }],
  create_record: [{ key: 'model', label: 'Model yang dibuat', kind: 'model' }, { key: 'values', label: 'Isi field', kind: 'values' }],
  send_message: [{ key: 'to', label: 'Kirim ke', kind: 'select', options: [['conversation', 'Percakapan yang sedang berjalan'], ['contact', 'Kontak (buka/buat percakapan di channel)']] }, { key: 'channelId', label: 'Channel (bila ke kontak)', kind: 'channel' }, { key: 'category', label: 'Jenis pesan', kind: 'select', options: [['service', 'Layanan / transaksional'], ['marketing', 'Promosi (butuh opt-in)']] }, { key: 'body', label: 'Isi pesan', kind: 'tpl' }],
  internal_note: [{ key: 'body', label: 'Isi catatan', kind: 'tpl' }],
  notify: [{ key: 'to', label: 'Penerima', kind: 'combo', options: TO_NOTIFY, hint: 'atau ketik user:<id> / team:<id>' }, { key: 'title', label: 'Judul', kind: 'tpl' }, { key: 'body', label: 'Isi', kind: 'tpl' }, { key: 'link', label: 'Tautan (opsional)', kind: 'text' }, { key: 'type', label: 'Jenis notifikasi (menentukan preferensi penerima)', kind: 'select', options: NOTIFY_TYPES }, { key: 'priority', label: 'Prioritas', kind: 'select', options: [['', 'Ikut jenis'], ...NOTIFICATION_PRIORITIES.map((p): [string, string] => [p, PRIORITY_LABEL[p]])] }],
  assign: [{ key: 'to', label: 'Alihkan ke', kind: 'combo', options: [['round_robin', 'Round-robin otomatis'], ['unassign', 'Lepas penugasan']], hint: 'atau ketik user:<id> / team:<id>' }],
  tag: [{ key: 'op', label: 'Operasi', kind: 'select', options: [['add', 'Tambah tag'], ['remove', 'Hapus tag']] }, { key: 'names', label: 'Nama tag (pisah koma)', kind: 'tpl' }],
  set_lead_status: [{ key: 'name', label: 'Nama status prospek', kind: 'tpl' }],
  set_stage: [{ key: 'name', label: 'Nama tahap pipeline', kind: 'tpl' }],
  create_task: [{ key: 'title', label: 'Judul tugas', kind: 'tpl' }, { key: 'notes', label: 'Catatan', kind: 'tpl' }, { key: 'dueMinutes', label: 'Tenggat (menit dari sekarang)', kind: 'number' }, { key: 'assignee', label: 'Penanggung jawab', kind: 'combo', options: [['assignee', 'Penangan record'], ['none', 'Tanpa penanggung jawab']], hint: 'atau user:<id>' }],
  webhook_out: [{ key: 'url', label: 'URL tujuan', kind: 'text' }, { key: 'secret', label: 'Secret tanda tangan HMAC (opsional)', kind: 'text', hint: 'kosongkan agar secret lama dipertahankan' }, { key: 'extra', label: 'Data tambahan (kunci=nilai per baris)', kind: 'kv' }, { key: 'includeRecord', label: 'Sertakan data record', kind: 'bool' }],
  wait: [{ key: 'minutes', label: 'Tunggu (menit; 60 = 1 jam, 1440 = 1 hari)', kind: 'number' }, { key: 'recheck', label: 'Cek ulang kondisi aturan setelah menunggu', kind: 'bool' }],
  stop: [],
};

function TplField({ meta, model, value, onChange, multiline }: { meta: Meta; model: ModelM; value: string; onChange: (v: string) => void; multiline?: boolean }) {
  const chips = useMemo(() => [...model.fields.filter((f) => !f.relation).slice(0, 10).map((f) => `record.${f.key}`), ...model.relations.slice(0, 3).map((r) => `record.${r.key}.name`), 'now'], [model]);
  return (
    <div>
      {multiline ? <textarea className="input" rows={3} value={value} onChange={(e) => onChange(e.target.value)} /> : <input className="input" value={value} onChange={(e) => onChange(e.target.value)} />}
      <div className="mt-1 flex flex-wrap gap-1">
        {chips.map((c) => <button type="button" key={c} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-indigo-50" onClick={() => onChange(`${value}{{${c}}}`)}>{c}</button>)}
        <span className="text-[10px] text-slate-400" title={meta.templateHelp.join(' · ')}>filter: | upper · lower · title · first_name · rupiah · date · default:x</span>
      </div>
    </div>
  );
}

function ValuesEditor({ meta, fields, value, onChange }: { meta: Meta; fields: FieldM[]; value: unknown; onChange: (v: { field: string; value: string }[]) => void }) {
  const rows = (Array.isArray(value) ? value : []) as { field: string; value: string }[];
  const model = { key: 'x', fields } as unknown as ModelM;
  return (
    <div className="space-y-2">
      {rows.map((r, i) => {
        const f = fields.find((x) => x.key === r.field);
        return (
          <div key={i} className="flex items-start gap-2">
            <select className="input w-52" value={r.field} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, field: e.target.value } : x)))}><option value="">— field —</option>{fields.filter((x) => x.editable).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
            <div className="flex-1">{f?.type === 'region' && !r.value.includes('{{') ? <RegionPicker multiple={false} placeholder="Pilih wilayah" value={r.value ? [r.value] : []} onChange={(x) => onChange(rows.map((y, j) => (j === i ? { ...y, value: x[0] ?? '' } : y)))} /> : f?.options?.length ? <select className="input" value={r.value} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}><option value="">—</option>{f.options.map((o) => <option key={o}>{o}</option>)}</select> : <TplField meta={meta} model={model} value={r.value} onChange={(v) => onChange(rows.map((x, j) => (j === i ? { ...x, value: v } : x)))} />}</div>
            <button type="button" className="btn-ghost h-8 px-2" onClick={() => onChange(rows.filter((_, j) => j !== i))}><X size={14} /></button>
          </div>
        );
      })}
      <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={() => onChange([...rows, { field: '', value: '' }])}>+ Field</button>
      <p className="text-[11px] text-slate-400">Tanggal relatif didukung: +3d, +2h, -1w.</p>
    </div>
  );
}

function ActionCard({ meta, model, act, onChange, onRemove, index, total, move }: { meta: Meta; model: ModelM; act: Act; onChange: (a: Act) => void; onRemove: () => void; index: number; total: number; move: (d: -1 | 1) => void }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const def = meta.actions.find((a) => a.type === act.type);
  const form = FORMS[act.type] ?? [];
  const setP = (k: string, v: unknown) => onChange({ ...act, params: { ...act.params, [k]: v } });
  const targetModel = (() => {
    const t = String(act.params.target ?? 'record');
    if (t === 'record') return model;
    const rel = model.relations.find((r) => r.key === t);
    return meta.models.find((m) => m.key === rel?.table) ?? model;
  })();
  const createModel = meta.models.find((m) => m.key === String(act.params.model ?? '')) ?? model;
  const [showIf, setShowIf] = useState(!!act.if?.items?.length);
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-50 text-xs font-semibold text-indigo-700">{index + 1}</span>
        <select className="input w-auto flex-1 font-medium" value={act.type} onChange={(e) => onChange({ ...act, type: e.target.value, params: e.target.value === 'send_message' ? { to: 'conversation', category: 'service' } : e.target.value === 'wait' ? { minutes: 60 } : {} })}>
          {meta.actions.map((a) => <option key={a.type} value={a.type}>{a.icon} {a.label}</option>)}
        </select>
        <button type="button" className="btn-ghost px-2 text-xs" disabled={index === 0} onClick={() => move(-1)}>↑</button>
        <button type="button" className="btn-ghost px-2 text-xs" disabled={index === total - 1} onClick={() => move(1)}>↓</button>
        <button type="button" className="btn-ghost px-2" onClick={onRemove}><Trash2 size={14} /></button>
      </div>
      {def && <p className="mb-2 text-xs text-slate-400">{def.hint}</p>}
      <div className="space-y-2">
        {form.map((p) => {
          const val = act.params[p.key];
          const lab = <label className="label">{p.label}</label>;
          switch (p.kind) {
            case 'select':
              if (p.target) return <div key={p.key}>{lab}<select className="input" value={String(val ?? 'record')} onChange={(e) => onChange({ ...act, params: { ...act.params, target: e.target.value, values: [] } })}><option value="record">Record ini ({model.label})</option>{model.relations.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></div>;
              return <div key={p.key}>{lab}<select className="input" value={String(val ?? p.options![0]![0])} onChange={(e) => setP(p.key, e.target.value)}>{p.options!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>;
            case 'combo':
              return <div key={p.key}>{lab}<input list={`cb-${act.id}-${p.key}`} className="input" value={String(val ?? '')} onChange={(e) => setP(p.key, e.target.value)} /><datalist id={`cb-${act.id}-${p.key}`}>{p.options!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</datalist>{p.hint && <p className="text-[11px] text-slate-400">{p.hint}</p>}</div>;
            case 'tpl':
              return <div key={p.key}>{lab}<TplField meta={meta} model={model} multiline={p.key === 'body'} value={String(val ?? '')} onChange={(v) => setP(p.key, v)} /></div>;
            case 'textarea':
              return <div key={p.key}>{lab}<textarea className="input" rows={3} value={String(val ?? '')} onChange={(e) => setP(p.key, e.target.value)} /></div>;
            case 'number':
              return <div key={p.key}>{lab}<input type="number" min={0} className="input" value={String(val ?? '')} onChange={(e) => setP(p.key, e.target.value === '' ? undefined : Number(e.target.value))} /></div>;
            case 'bool':
              return <label key={p.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.key === 'includeRecord' ? val !== false : !!val} onChange={(e) => setP(p.key, e.target.checked)} /> {p.label}</label>;
            case 'channel':
              return <div key={p.key}>{lab}<select className="input" value={String(val ?? '')} onChange={(e) => setP(p.key, e.target.value)}><option value="">—</option>{channels.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>;
            case 'model':
              return <div key={p.key}>{lab}<select className="input" value={String(val ?? '')} onChange={(e) => onChange({ ...act, params: { ...act.params, model: e.target.value, values: [] } })}><option value="">— pilih —</option>{meta.models.map((m) => <option key={m.key} value={m.key}>{m.group} · {m.label}</option>)}</select></div>;
            case 'values':
              return <div key={p.key}>{lab}<ValuesEditor meta={meta} fields={(p.target ? targetModel : createModel).fields} value={val} onChange={(v) => setP(p.key, v)} /></div>;
            case 'kv': {
              const obj = (val as Record<string, string> | undefined) ?? {};
              return <div key={p.key}>{lab}<textarea className="input font-mono text-xs" rows={3} placeholder="nama={{record.name}}" value={Object.entries(obj).map(([k, v]) => `${k}=${v}`).join('\n')} onChange={(e) => setP(p.key, Object.fromEntries(e.target.value.split('\n').map((l) => l.split(/=(.*)/s)).filter((a) => a[0]?.trim()).map((a) => [a[0]!.trim(), a[1] ?? ''])))} /></div>;
            }
            default:
              return <div key={p.key}>{lab}<input className="input" value={String(val ?? '')} onChange={(e) => setP(p.key, e.target.value)} />{p.hint && <p className="text-[11px] text-slate-400">{p.hint}</p>}</div>;
          }
        })}
      </div>
      <div className="mt-2">
        <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={() => setShowIf(!showIf)}>{showIf ? 'Sembunyikan syarat' : '+ Syarat “hanya jika” untuk aksi ini'}</button>
        {showIf && <div className="mt-2"><FilterBuilder meta={meta} model={model} value={act.if ?? null} onChange={(f) => onChange({ ...act, if: f })} depth={1} /></div>}
      </div>
    </div>
  );
}

/* ── Editor aturan ───────────────────────────────────────────────────────── */
function Editor({ meta, rule, onClose, onSaved }: { meta: Meta; rule: RuleT | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState(() => ({
    name: rule?.name ?? '', description: rule?.description ?? '', model: rule?.model ?? 'conversations', trigger: rule?.trigger ?? 'on_create', triggerFields: rule?.triggerFields ?? [],
    beforeFilter: rule?.beforeFilter ?? null, filter: rule?.filter ?? null,
    time: rule?.time ?? ({ field: '', delayValue: 1, delayUnit: 'days', direction: 'after', recurrence: 'none', graceHours: 24 } as TimeCfg),
    webhookSecret: '', webhookLookup: rule?.webhookLookup ?? null as { field: string; payloadPath: string } | null,
    actions: rule?.actions ?? ([] as Act[]), onError: rule?.onError ?? 'stop', cooldownMinutes: rule?.cooldownMinutes ?? 0, maxRunsPerHour: rule?.maxRunsPerHour ?? 500,
  }));
  const model = meta.models.find((m) => m.key === f.model) ?? meta.models[0]!;
  const groups = useMemo(() => [...new Set(meta.models.map((m) => m.group))], [meta]);
  const body = () => ({ ...f, description: f.description || null, time: f.trigger === 'on_time' ? f.time : null, webhookSecret: f.webhookSecret || undefined, webhookLookup: f.trigger === 'on_webhook' && f.webhookLookup?.field ? f.webhookLookup : null });
  const save = useMutation({ mutationFn: () => (rule ? api(`/auto/rules/${rule.id}`, { method: 'PUT', body: body() }) : api('/auto/rules', { body: body() })), onSuccess: () => (onSaved(), ok('Tersimpan' + (rule ? '' : ' (nonaktif — aktifkan setelah diuji)')), onClose()), onError: toastError });
  const [simId, setSimId] = useState('');
  const [simOut, setSimOut] = useState<{ matches: boolean; reason: string | null; steps: Step[] } | null>(null);
  const sim = useMutation({
    mutationFn: async () => { if (!rule) throw new Error('Simpan aturan dulu agar bisa diuji'); return api<{ matches: boolean; reason: string | null; steps: Step[] }>(`/auto/rules/${rule.id}/simulate`, { body: { recordId: simId || null } }); },
    onSuccess: setSimOut, onError: toastError,
  });
  const showFields = f.trigger === 'on_update' || f.trigger === 'on_create_or_update';
  const sec = (t: string, hint?: string) => <div className="mb-2 mt-5 border-b border-slate-100 pb-1"><h3 className="text-sm font-semibold">{t}</h3>{hint && <p className="text-xs text-slate-400">{hint}</p>}</div>;
  return (
    <Modal title={rule ? 'Ubah aksi otomatis' : 'Aksi otomatis baru'} onClose={onClose} width="max-w-3xl">
      <form className="max-h-[75vh] overflow-y-auto pr-1" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <div className="space-y-3">
          <div><label className="label">Nama</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="label">Model (modul data)</label>
              <select className="input" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value, triggerFields: [], filter: null, beforeFilter: null, actions: [] })}>
                {groups.map((g) => <optgroup key={g} label={g}>{meta.models.filter((m) => m.group === g).map((m) => <option key={m.key} value={m.key}>{m.label}{m.source === 'auto' ? ' ✦' : ''}</option>)}</optgroup>)}
              </select></div>
            <div><label className="label">Pemicu</label>
              <select className="input" value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value })}>{meta.triggers.filter((t) => t.key !== 'on_time' || model.supportsTime).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
              <p className="text-[11px] text-slate-400">{meta.triggers.find((t) => t.key === f.trigger)?.hint}</p></div>
          </div>
        </div>

        {showFields && <>{sec('Field yang dipantau', 'Kosong = semua perubahan')}
          <div className="flex flex-wrap gap-1.5">
            {model.fields.filter((x) => !x.key.startsWith('custom_attrs.')).slice(0, 60).map((x) => { const on = f.triggerFields.includes(x.key); return <button type="button" key={x.key} onClick={() => setF({ ...f, triggerFields: on ? f.triggerFields.filter((k) => k !== x.key) : [...f.triggerFields, x.key] })} className={`rounded-full px-2.5 py-1 text-xs ${on ? 'chip-on' : 'chip-off'}`}>{x.label}</button>; })}
          </div>
          {f.trigger === 'on_update' && <><p className="mb-1 mt-3 text-xs font-medium text-slate-500">Syarat SEBELUM diubah (opsional)</p><FilterBuilder meta={meta} model={model} value={f.beforeFilter} onChange={(v) => setF({ ...f, beforeFilter: v })} /></>}</>}

        {f.trigger === 'on_time' && <>{sec('Waktu', 'Dicek tiap menit; tidak menjalankan ulang kejadian lampau saat diaktifkan')}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2"><label className="label">Field tanggal</label><select className="input" value={f.time.field} onChange={(e) => setF({ ...f, time: { ...f.time, field: e.target.value } })} required><option value="">—</option>{model.fields.filter((x) => model.dateFields.includes(x.key)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></div>
            <div><label className="label">Selisih</label><input type="number" min={0} className="input" value={f.time.delayValue} onChange={(e) => setF({ ...f, time: { ...f.time, delayValue: Number(e.target.value) } })} /></div>
            <div><label className="label">Satuan</label><select className="input" value={f.time.delayUnit} onChange={(e) => setF({ ...f, time: { ...f.time, delayUnit: e.target.value as TimeCfg['delayUnit'] } })}><option value="minutes">menit</option><option value="hours">jam</option><option value="days">hari</option><option value="weeks">minggu</option><option value="months">bulan</option></select></div>
            <div><label className="label">Arah</label><select className="input" value={f.time.direction} onChange={(e) => setF({ ...f, time: { ...f.time, direction: e.target.value as 'before' | 'after' } })}><option value="before">sebelum</option><option value="after">sesudah</option></select></div>
            <div><label className="label">Pengulangan</label><select className="input" value={f.time.recurrence} onChange={(e) => setF({ ...f, time: { ...f.time, recurrence: e.target.value as 'none' | 'yearly' } })}><option value="none">sekali</option><option value="yearly">tiap tahun (ulang tahun)</option></select></div>
            <div><label className="label">Toleransi (jam)</label><input type="number" min={1} max={168} className="input" value={f.time.graceHours} onChange={(e) => setF({ ...f, time: { ...f.time, graceHours: Number(e.target.value) } })} /></div>
          </div></>}

        {f.trigger === 'on_webhook' && <>{sec('Webhook masuk', 'Sistem lain memanggil URL ini (POST JSON). Payload tersedia sebagai {{payload.kunci}}')}
          {rule?.webhookUrl ? <div className="break-all rounded-lg bg-slate-50 p-2 font-mono text-xs">{rule.webhookUrl}</div> : <p className="text-xs text-slate-400">URL dibuat setelah disimpan.</p>}
          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="label">Secret HMAC (opsional){rule?.hasWebhookSecret ? ' — sudah diatur' : ''}</label><input className="input" placeholder="kosong = tidak diubah" value={f.webhookSecret} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} /><p className="text-[11px] text-slate-400">Header x-omni-timestamp & x-omni-signature: v1=HMAC-SHA256(secret, “ts.body”)</p></div>
            <div><label className="label">Cari record (opsional)</label><div className="flex gap-1"><select className="input" value={f.webhookLookup?.field ?? ''} onChange={(e) => setF({ ...f, webhookLookup: { field: e.target.value, payloadPath: f.webhookLookup?.payloadPath ?? '' } })}><option value="">tanpa record</option>{model.fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select><input className="input" placeholder="kunci payload" value={f.webhookLookup?.payloadPath ?? ''} onChange={(e) => setF({ ...f, webhookLookup: { field: f.webhookLookup?.field ?? '', payloadPath: e.target.value } })} /></div></div>
          </div></>}

        {sec('Kondisi', 'Aksi hanya jalan bila record cocok. Kosong = selalu. Field relasi: mis. contact.name')}
        <FilterBuilder meta={meta} model={model} value={f.filter} onChange={(v) => setF({ ...f, filter: v })} />

        {sec('Aksi (berurutan)')}
        <div className="space-y-3">
          {f.actions.map((a, i) => <ActionCard key={a.id} meta={meta} model={model} act={a} index={i} total={f.actions.length}
            onChange={(n) => setF({ ...f, actions: f.actions.map((x) => (x.id === a.id ? n : x)) })} onRemove={() => setF({ ...f, actions: f.actions.filter((x) => x.id !== a.id) })}
            move={(d) => { const arr = [...f.actions]; const [it] = arr.splice(i, 1); arr.splice(i + d, 0, it!); setF({ ...f, actions: arr }); }} />)}
          <button type="button" className="btn-ghost w-full border border-dashed border-slate-300" onClick={() => setF({ ...f, actions: [...f.actions, { id: uid(), type: 'notify', params: { to: 'supervisors' } }] })}><Plus size={14} /> Tambah aksi</button>
        </div>

        {sec('Pengaman')}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label className="label">Jika aksi gagal</label><select className="input" value={f.onError} onChange={(e) => setF({ ...f, onError: e.target.value as 'stop' | 'continue' })}><option value="stop">Berhenti</option><option value="continue">Lanjut ke aksi berikut</option></select></div>
          <div><label className="label">Jeda per record (menit)</label><input type="number" min={0} className="input" value={f.cooldownMinutes} onChange={(e) => setF({ ...f, cooldownMinutes: Number(e.target.value) })} /></div>
          <div><label className="label">Maks. eksekusi/jam</label><input type="number" min={1} className="input" value={f.maxRunsPerHour} onChange={(e) => setF({ ...f, maxRunsPerHour: Number(e.target.value) })} /></div>
        </div>
        <p className="mt-1 text-[11px] text-slate-400">Melebihi batas per jam → aturan dijeda otomatis (pelindung loop). Rantai aturan dibatasi 3 tingkat dan tidak pernah memicu dirinya sendiri.</p>

        {rule && <>{sec('Uji tanpa efek (simulasi)', 'Menampilkan apa yang AKAN terjadi pada record pilihan — tidak ada yang diubah/dikirim')}
          <div className="flex gap-2"><div className="flex-1"><RecordPicker model={f.model} value={simId} onChange={setSimId} /></div><button type="button" className="btn-ghost self-start border border-slate-200" disabled={sim.isPending} onClick={() => sim.mutate()}><ListChecks size={14} /> Simulasikan</button></div>
          <p className="text-[11px] text-slate-400">Simulasi memakai versi yang TERSIMPAN — simpan dulu bila baru mengubah.</p>
          {simOut && <div className="mt-2 space-y-1 rounded-xl bg-slate-50 p-3 text-xs">{simOut.matches ? simOut.steps.map((s, i) => <div key={i} className="flex gap-2"><Pill s={s.status} /><span className="text-slate-600">{s.message}</span></div>) : <span className="text-slate-500">{simOut.reason}</span>}</div>}</>}

        <div className="sticky bottom-0 mt-5 flex gap-2 bg-white pt-3"><button className="btn-primary flex-1" disabled={save.isPending || !f.name}>Simpan</button></div>
      </form>
    </Modal>
  );
}

/* ── Resep ───────────────────────────────────────────────────────────────── */
function RecipesPanel({ onUsed }: { onUsed: () => void }) {
  const qc = useQueryClient();
  const recipes = useQuery({ queryKey: ['auto-recipes'], queryFn: () => api<Recipe[]>('/auto/recipes') });
  const use = useMutation({ mutationFn: (k: string) => api<{ id: string }>(`/auto/recipes/${k}/use`, { body: {} }), onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['auto-rules'] }), useUi.getState().toast('Resep ditambahkan (nonaktif) — periksa lalu aktifkan', 'info', undefined, [{ label: 'Periksa sekarang', to: deepLink('/automation/actions', 'edit-rule', { id: r.id }), perm: 'automation.auto_manage' }]), onUsed()), onError: toastError });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {recipes.data?.map((r) => (
        <div key={r.key} className="flex flex-col rounded-2xl p-4 ring-1 ring-slate-200">
          <div className="text-[11px] font-medium uppercase tracking-wide text-indigo-500">{r.group}</div>
          <div className="font-medium">{r.name}</div>
          <p className="flex-1 text-xs text-slate-500">{r.description}</p>
          <button className="btn-ghost mt-3 self-start border border-slate-200 text-xs" onClick={() => use.mutate(r.key)}><Plus size={13} /> Pakai resep ini</button>
        </div>
      ))}
    </div>
  );
}

/* ── Log ─────────────────────────────────────────────────────────────────── */
function RunsPanel() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const runs = useQuery({ queryKey: ['auto-runs', status], queryFn: () => api<RunT[]>(`/auto/runs?limit=80${status ? `&status=${status}` : ''}`), refetchInterval: 10_000 });
  const retry = useMutation({ mutationFn: (id: string) => api<{ status: string }>(`/auto/runs/${id}/retry`, { body: {} }), onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['auto-runs'] }), ok(`Diulang: ${r.status}`)), onError: toastError });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className="mb-3 flex gap-2"><select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Semua status</option>{['success', 'partial', 'failed', 'waiting', 'skipped'].map((s) => <option key={s}>{s}</option>)}</select></div>
      {runs.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {runs.data?.length === 0 && <Empty icon={<History size={36} />} title="Belum ada eksekusi" />}
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {runs.data?.map((r) => (
          <div key={r.id} className="px-4 py-2.5">
            <button className="flex w-full items-center gap-3 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <Pill s={r.status} /><span className="flex-1 truncate text-sm">{r.ruleName}</span><span className="text-xs text-slate-400">{r.model} · {r.trigger} · {new Date(r.startedAt).toLocaleString('id-ID')}</span>
            </button>
            {open === r.id && (
              <div className="mt-2 space-y-1 rounded-xl bg-slate-50 p-3 text-xs">
                {r.steps.map((s, i) => <div key={i} className="flex gap-2"><Pill s={s.status} /><span className="font-mono text-slate-400">{s.type}</span><span className="text-slate-600">{s.message}</span></div>)}
                {r.error && <div className="text-rose-600">{r.error}</div>}
                {r.resumeAt && <div className="text-sky-600">Lanjut: {new Date(r.resumeAt).toLocaleString('id-ID')}</div>}
                {(r.status === 'failed' || r.status === 'partial') && <button className="btn-ghost mt-1 border border-slate-200 px-2 py-1" onClick={() => retry.mutate(r.id)}>Ulangi</button>}
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

/* ── Model & cakupan ─────────────────────────────────────────────────────── */
function ModelsPanel({ meta }: { meta: Meta }) {
  const qc = useQueryClient();
  const rescan = useMutation({ mutationFn: () => api<{ models: number; added: string[] }>('/auto/rescan', { body: {} }), onSuccess: (r) => (void qc.invalidateQueries({ queryKey: ['auto-meta'] }), ok(`${r.models} model terpantau${r.added.length ? ` · baru: ${r.added.join(', ')}` : ''}`)), onError: toastError });
  const groups = [...new Set(meta.models.map((m) => m.group))];
  return (
    <>
      <div className="mb-4 rounded-xl bg-indigo-50 p-4 text-sm text-indigo-900">
        <b>Otomatis mengikuti aplikasi.</b> Database dipindai tiap 5 menit: setiap tabel baru dari modul/fitur baru langsung dipasangi perekam kejadian & muncul sebagai model di sini (tanda ✦ = terdeteksi otomatis, belum punya label khusus). Terpantau: {meta.models.length} model · {meta.captureTriggers} perekam aktif.
        <button className="btn-ghost ml-3 border border-indigo-200 bg-white px-2 py-1 text-xs" onClick={() => rescan.mutate()} disabled={rescan.isPending}>Pindai sekarang</button>
      </div>
      {groups.map((g) => (
        <div key={g} className="mb-4">
          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{g}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {meta.models.filter((m) => m.group === g).map((m) => <div key={m.key} className="rounded-xl px-3 py-2 text-sm ring-1 ring-slate-200"><div className="font-medium">{m.label}{m.source === 'auto' ? ' ✦' : ''} <span className="font-mono text-[11px] font-normal text-slate-400">{m.key}</span></div><div className="text-xs text-slate-500">{m.fields.length} field · {m.relations.length} relasi{m.supportsTime ? ' · waktu' : ''}{m.ruleCount ? ` · ${m.ruleCount} aturan` : ''}</div></div>)}
          </div>
        </div>
      ))}
      <p className="text-xs text-slate-400">Tidak dapat diotomasi (rahasia/sistem): {meta.denied.join(', ')}.</p>
    </>
  );
}
