/** Tombol AI opsional (ADR-0031): hanya berjalan saat ditekan, selalu pratinjau sebelum disimpan. */
import { hint } from '@omni/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { TASK_PRIORITIES, type TaskPriority, type TaskType } from '@omni/shared';
import { api, can, type ContactDetail, type Me } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { toLocalInput, useTaskRefresh } from './TaskModals';
import { Modal } from './ui';

/** Mengikuti data pengguna yang sudah dimuat aplikasi; tidak meminta ulang. */
export function useAiAllowed() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/me'), enabled: false });
  return can(me.data, 'ai.use');
}

export function AiButton({ children, busy, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button type="button" {...props} disabled={busy || props.disabled} className={`inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-800 hover:bg-violet-100 disabled:opacity-50 max-md:min-h-10 ${props.className ?? ''}`}>
      {busy ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />} {children}
    </button>
  );
}

export interface ExtractedContact {
  fields: Partial<Record<'name' | 'salutation' | 'company' | 'email' | 'phone' | 'jobTitle', string>>;
  address: { street: string; regionCode: string | null; postalCode: string | null; label: string; unmatched: string[] } | null;
}
const FIELD_LABEL = { name: 'Nama', salutation: 'Sapaan', company: 'Perusahaan', email: 'Email', phone: 'Nomor HP', jobTitle: 'Jabatan' } as const;

/** "Tempel Teks / Alamat Bebas": hasil dipilih dulu, baru diterapkan oleh pemanggil. */
export function PasteExtractModal({ contactId, onApply, onClose }: { contactId?: string; onApply: (v: ExtractedContact) => Promise<void> | void; onClose: () => void }) {
  const [text, setText] = useState('');
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const extract = useMutation({ mutationFn: () => api<ExtractedContact>('/ai/smart/extract-contact', { body: { text, ...(contactId ? { contactId } : {}) } }), onSuccess: () => setSkip({}), onError: toastError });
  const r = extract.data;
  const apply = useMutation({
    mutationFn: async () => {
      await onApply({ fields: Object.fromEntries(Object.entries(r!.fields).filter(([k]) => !skip[k])), address: skip.address ? null : r!.address });
    },
    onSuccess: onClose,
    onError: toastError,
  });
  const empty = r && !Object.keys(r.fields).length && !r.address;
  return (
    <Modal title="Tempel teks / alamat bebas" onClose={onClose} width="max-w-lg">
      <div className="space-y-3">
        <textarea className="input" rows={5} aria-label="Teks untuk diekstrak" placeholder="Tempel chat, tanda tangan email, atau alamat…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <AiButton busy={extract.isPending} disabled={text.trim().length < 5} onClick={() => extract.mutate()}>Ekstrak</AiButton>
        {r && (
          <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm">
            <p className="text-xs font-semibold text-slate-500">Pratinjau · hanya kolom yang masih kosong</p>
            {empty && <p className="text-xs text-slate-500">Tidak ada data baru yang bisa diisikan.</p>}
            {Object.entries(r.fields).map(([k, v]) => (
              <label key={k} className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={!skip[k]} onChange={() => setSkip({ ...skip, [k]: !skip[k] })} />
                <span className="[overflow-wrap:anywhere]"><span className="text-slate-500">{FIELD_LABEL[k as keyof typeof FIELD_LABEL]}:</span> {v}</span>
              </label>
            ))}
            {r.address && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={!skip.address} onChange={() => setSkip({ ...skip, address: !skip.address })} />
                <span><span className="text-slate-500">Alamat:</span> {r.address.label}{r.address.unmatched.length > 0 && <span className="block text-xs text-amber-700">Sebagian wilayah belum cocok; periksa setelah diterapkan.</span>}</span>
              </label>
            )}
          </div>
        )}
        {r && !empty && <button className="btn-primary w-full" disabled={apply.isPending} onClick={() => apply.mutate()}>Terapkan yang dicentang</button>}
      </div>
    </Modal>
  );
}

/** Terapkan hasil ekstraksi ke kontak yang sudah ada. */
export async function applyToContact(contactId: string, v: ExtractedContact) {
  const { jobTitle, ...core } = v.fields;
  if (Object.keys(core).length) await api(`/contacts/${contactId}`, { method: 'PATCH', body: core });
  if (v.address) await api(`/contacts/${contactId}/address`, { method: 'PUT', body: { street: v.address.street, regionCode: v.address.regionCode, postalCode: v.address.postalCode ?? '' } });
  // Field "jabatan" hanya ada bila paket field profil dipasang
  if (jobTitle) await api(`/contacts/${contactId}/fields`, { method: 'PATCH', body: { jabatan: jobTitle } }).catch(() => useUi.getState().toast('Jabatan dilewati: field profilnya belum dipasang', 'info', undefined, hint('contacts.no_fields').actions));
}

export function ContactAiSummary({ c, me }: { c: ContactDetail; me?: Me }) {
  const qc = useQueryClient();
  const allowed = useAiAllowed();
  const [preview, setPreview] = useState<string[] | null>(null);
  const run = useMutation({ mutationFn: () => api<{ points: string[] }>(`/contacts/${c.id}/ai-summary`, { method: 'POST' }), onSuccess: (r) => setPreview(r.points), onError: toastError });
  const save = useMutation({
    mutationFn: (points: string[] | null) => api(`/contacts/${c.id}/ai-summary`, { method: 'PUT', body: { points } }),
    onSuccess: () => (setPreview(null), void qc.invalidateQueries({ queryKey: ['contact', c.id] })),
    onError: toastError,
  });
  const saved = c.smart.aiSummary?.split('\n') ?? [];
  const editable = can(me, 'contacts.edit');
  if (!allowed && !saved.length) return null;
  const points = (list: string[]) => <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700">{list.map((p) => <li key={p}>{p}</li>)}</ul>;
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Ringkasan interaksi</h4>
      {preview ? (
        <div className="space-y-2 rounded-lg bg-violet-50 p-2">
          <p className="text-[11px] font-semibold text-violet-800">Pratinjau (belum disimpan)</p>
          {points(preview)}
          <div className="flex gap-2">
            {editable && <button className="btn-primary px-2 py-1 text-xs" disabled={save.isPending} onClick={() => save.mutate(preview)}>Simpan</button>}
            <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setPreview(null)}>Buang</button>
          </div>
        </div>
      ) : (
        <>
          {saved.length > 0 && (
            <>
              {points(saved)}
              <p className="mt-1 flex items-center gap-2 text-[11px] text-slate-400">
                Disusun AI {c.smart.aiSummaryAt && new Date(c.smart.aiSummaryAt).toLocaleDateString('id-ID', { dateStyle: 'medium' })}
                {editable && <button className="text-slate-400 hover:text-red-600" aria-label="Hapus ringkasan" onClick={() => save.mutate(null)}><Trash2 size={12} /></button>}
              </p>
            </>
          )}
          {allowed && <AiButton className="mt-2" busy={run.isPending} onClick={() => run.mutate()}>{saved.length ? 'Ringkas ulang' : 'Ringkas riwayat interaksi'}</AiButton>}
        </>
      )}
    </div>
  );
}

/** "Variasi Pesan AI" di modal sapaan: memilih hanya mengisi kolom pesan. */
export function MessageVariations({ contactId, intent, draft, onPick }: { contactId: string; intent: 'followup' | 'birthday'; draft: string; onPick: (v: string) => void }) {
  const allowed = useAiAllowed();
  const run = useMutation({ mutationFn: () => api<{ variations: string[] }>(`/contacts/${contactId}/ai-variations`, { body: { intent, draft } }), onError: toastError });
  if (!allowed) return null;
  return (
    <div className="space-y-1.5">
      <AiButton busy={run.isPending} onClick={() => run.mutate()}>Variasi pesan AI</AiButton>
      {run.data?.variations.map((v) => (
        <button type="button" key={v} className="block w-full rounded-lg bg-violet-50 px-3 py-2 text-left text-xs text-slate-800 hover:bg-violet-100" onClick={() => onPick(v)}>{v}</button>
      ))}
    </div>
  );
}

interface Draft {
  title: string;
  dueAt: string | null;
  priority: TaskPriority;
  type: TaskType | null;
  on: boolean;
}

/** "Deteksi Rencana Kerja": notulen/chat panjang → draf tugas yang dipilih & disunting dulu. */
export function DetectTasksModal({ onClose }: { onClose: () => void }) {
  const refresh = useTaskRefresh();
  const [text, setText] = useState('');
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const run = useMutation({
    mutationFn: () => api<{ drafts: Omit<Draft, 'on'>[] }>('/ai/smart/detect-tasks', { body: { text } }),
    onSuccess: (r) => setDrafts(r.drafts.map((d) => ({ ...d, on: true }))),
    onError: toastError,
  });
  const set = (i: number, patch: Partial<Draft>) => setDrafts(drafts!.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const chosen = drafts?.filter((d) => d.on && d.title.trim()) ?? [];
  const create = useMutation({
    mutationFn: async () => {
      // Yang sudah tersimpan dimatikan centangnya, agar percobaan ulang tidak menggandakan
      for (const [i, d] of drafts!.entries()) {
        if (!d.on || !d.title.trim()) continue;
        await api('/tasks', { body: { title: d.title.trim(), priority: d.priority, ...(d.type ? { type: d.type } : {}), ...(d.dueAt ? { dueAt: d.dueAt } : {}) } });
        setDrafts((all) => all!.map((x, j) => (j === i ? { ...x, on: false } : x)));
      }
    },
    onSuccess: () => (refresh(), useUi.getState().toast(`${chosen.length} tugas dibuat`, 'info'), onClose()),
    onError: (err) => (refresh(), toastError(err)),
  });
  return (
    <Modal title="Deteksi rencana kerja" onClose={onClose} width="max-w-lg">
      <div className="space-y-3">
        <textarea className="input" rows={6} aria-label="Catatan rapat atau chat" placeholder="Tempel notulen rapat atau chat panjang…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        <AiButton busy={run.isPending} disabled={text.trim().length < 5} onClick={() => run.mutate()}>Cari pekerjaan</AiButton>
        {drafts?.length === 0 && <p className="text-sm text-slate-500">Tidak ditemukan pekerjaan di teks ini.</p>}
        {drafts?.map((d, i) => (
          <div key={i} className="flex items-start gap-2 rounded-xl bg-slate-50 p-2">
            <input type="checkbox" className="mt-2.5" aria-label={`Pakai ${d.title}`} checked={d.on} onChange={() => set(i, { on: !d.on })} />
            <div className="min-w-0 flex-1 space-y-1">
              <input className="input py-1 text-sm" aria-label="Judul draf" value={d.title} onChange={(e) => set(i, { title: e.target.value })} />
              <div className="flex flex-wrap gap-1.5">
                <input type="datetime-local" className="input w-auto py-1 text-xs" aria-label="Tenggat draf" value={toLocalInput(d.dueAt)} onChange={(e) => set(i, { dueAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
                <select className="input w-auto py-1 text-xs" aria-label="Prioritas draf" value={d.priority} onChange={(e) => set(i, { priority: e.target.value as TaskPriority })}>
                  {Object.entries(TASK_PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
            </div>
          </div>
        ))}
        {!!drafts?.length && <button className="btn-primary w-full" disabled={!chosen.length || create.isPending} onClick={() => create.mutate()}>Buat {chosen.length} tugas</button>}
      </div>
    </Modal>
  );
}

/** "Susun Rencana Hari Ini": saran urutan saja, tidak mengubah data. */
export function PlanDayModal({ onClose }: { onClose: () => void }) {
  const run = useMutation({ mutationFn: () => api<{ plan: { taskId: string; title: string; minutes: number; reason: string }[] }>('/ai/smart/plan-day', { method: 'POST' }), onError: toastError });
  const total = run.data?.plan.reduce((n, p) => n + p.minutes, 0) ?? 0;
  return (
    <Modal title="Susun rencana hari ini" onClose={onClose} width="max-w-lg">
      <div className="space-y-3">
        <p className="text-xs text-slate-500">AI menyarankan urutan dan perkiraan waktu untuk tugas Fokus milik Anda. Data tugas tidak diubah.</p>
        <AiButton busy={run.isPending} onClick={() => run.mutate()}>{run.data ? 'Susun ulang' : 'Susun'}</AiButton>
        {run.data && (
          <>
            <ol className="space-y-1.5">
              {run.data.plan.map((p, i) => (
                <li key={p.taskId} className="flex gap-2 rounded-lg bg-slate-50 p-2 text-sm">
                  <span className="font-semibold text-slate-400">{i + 1}.</span>
                  <span className="min-w-0 flex-1">
                    <a className="hover:text-indigo-600" href={`/tasks?id=${p.taskId}`}>{p.title}</a>
                    {p.reason && <span className="block text-xs text-slate-500">{p.reason}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-slate-400">±{p.minutes} mnt</span>
                </li>
              ))}
            </ol>
            <p className="text-xs text-slate-500">Perkiraan total: {Math.floor(total / 60)} jam {total % 60} menit</p>
          </>
        )}
      </div>
    </Modal>
  );
}

/** "Pecah Jadi Langkah Kecil": disunting dulu, lalu dibuat berurutan. */
export function SplitTaskModal({ task, onClose }: { task: { id: string; title: string }; onClose: () => void }) {
  const refresh = useTaskRefresh();
  const [steps, setSteps] = useState<string[] | null>(null);
  const run = useMutation({ mutationFn: () => api<{ steps: string[] }>(`/ai/smart/split-task/${task.id}`, { method: 'POST' }), onSuccess: (r) => setSteps(r.steps), onError: toastError });
  const save = useMutation({ mutationFn: () => api(`/tasks/${task.id}/steps`, { body: { steps: steps!.map((s) => s.trim()).filter(Boolean) } }), onSuccess: () => (refresh(), onClose()), onError: toastError });
  return (
    <Modal title="Pecah jadi langkah kecil" onClose={onClose} width="max-w-lg">
      <div className="space-y-3">
        <p className="text-sm font-medium">{task.title}</p>
        <AiButton busy={run.isPending} onClick={() => run.mutate()}>{steps ? 'Buat ulang' : 'Usulkan langkah'}</AiButton>
        {steps?.map((s, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="w-5 text-sm text-slate-400">{i + 1}.</span>
            <input className="input" aria-label={`Langkah ${i + 1}`} value={s} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? e.target.value : x)))} />
            <button type="button" className="p-2 text-slate-300 hover:text-red-600" aria-label={`Hapus langkah ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Trash2 size={14} /></button>
          </div>
        ))}
        {!!steps?.length && (
          <>
            <p className="text-xs text-slate-500">Langkah berikutnya muncul setelah sebelumnya selesai; tugas utama muncul terakhir.</p>
            <button className="btn-primary w-full" disabled={save.isPending || !steps.some((s) => s.trim())} onClick={() => save.mutate()}>Buat {steps.filter((s) => s.trim()).length} langkah</button>
          </>
        )}
      </div>
    </Modal>
  );
}
