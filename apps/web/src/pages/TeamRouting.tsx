import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Modal } from '../components/ui';
import { api, type Me, can } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { ActionHint, MenuLink, useDeepLink } from '../components/ActionHint';

const info = (t: string) => useUi.getState().toast(t, 'info');
interface Settings {
  stickyDays: number;
  intentRouting: boolean;
  reassignAfterMinutes: number;
  sla: { normal: [number, number]; high: [number, number]; urgent: [number, number] };
  vipTags: string[];
  handoverSummary: boolean;
  approvalGate: { juniorAll: boolean; maxDiscountPct: number | null; patterns: string[] };
}
interface Team { id: string; name: string; handle: string; intents: string[]; memberIds: string[]; divisionId: string | null }
interface U { id: string; name: string; role: string; seniority: string; maxConcurrentChats: number }
const INTENT_LABEL: Record<string, string> = { produk: 'Tanya produk', grosir_b2b: 'Grosir / B2B', komplain_teknis: 'Komplain teknis', konfirmasi_bayar: 'Konfirmasi bayar', lainnya: 'Lainnya' };

export function TeamRoutingTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['orchestration'], queryFn: () => api<{ settings: Settings; intents: string[]; teams: Team[]; users: U[] }>('/orchestration') });
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => void (q.data && setS(q.data.settings)), [q.data]);
  const [team, setTeam] = useState<Team | 'new' | null>(null);
  const [preset, setPreset] = useState<{ name: string; intents: string[] }>();
  useDeepLink('new-team', () => can(me, 'team.manage') && setTeam('new'), !!q.data);
  const newTeam = (name: string, intent: string) => ({ label: `Buat tim ${name}`, perm: 'team.manage' as const, onClick: () => (setPreset({ name, intents: [intent] }), setTeam('new')) });
  const admin = can(me, 'team.routing');
  const save = useMutation({ mutationFn: () => api('/orchestration', { method: 'PUT', body: s }), onSuccess: () => info('Pengaturan disimpan'), onError: toastError });
  const userPatch = useMutation({ mutationFn: (p: { id: string; body: Partial<U> }) => api(`/users/${p.id}/orchestration`, { method: 'PATCH', body: p.body }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['orchestration'] }), onError: toastError });
  if (!q.data || !s) return null;
  const slaRow = (k: keyof Settings['sla'], label: string) => (
    <div className="flex items-center gap-2 text-sm">
      <span className="w-28">{label}</span>
      respons pertama <input type="number" min={1} className="input w-16 py-1" value={s.sla[k][0]} onChange={(e) => setS({ ...s, sla: { ...s.sla, [k]: [Number(e.target.value), s.sla[k][1]] } })} /> mnt · berikutnya
      <input type="number" min={1} className="input w-16 py-1" value={s.sla[k][1]} onChange={(e) => setS({ ...s, sla: { ...s.sla, [k]: [s.sla[k][0], Number(e.target.value)] } })} /> mnt
    </div>
  );
  return (
    <>
      <h1 className="text-xl font-semibold">Tim & routing</h1>
      <p className="mb-6 text-sm text-slate-500">Atur siapa menangani chat apa, seberapa cepat harus dibalas, dan kapan balasan perlu persetujuan.</p>

      <section className="mb-6 space-y-3 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Routing</h3>
        <label className="flex items-center gap-2 text-sm">Pelanggan lama kembali ke staf terakhir (sticky) bila menghubungi lagi dalam <input type="number" min={0} max={365} className="input w-20 py-1" value={s.stickyDays} onChange={(e) => setS({ ...s, stickyDays: Number(e.target.value) })} /> hari (0 = mati)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.intentRouting} onChange={(e) => setS({ ...s, intentRouting: e.target.checked })} /> AI membaca pesan pembuka & mengarahkan ke tim yang sesuai (butuh <MenuLink to="/ai/workspace" perm="ai.admin">sumber AI</MenuLink> dengan izin <code>classify</code>)</label>
        <label className="flex items-center gap-2 text-sm">Alihkan otomatis bila belum dibalas <input type="number" min={0} max={1440} className="input w-20 py-1" value={s.reassignAfterMinutes} onChange={(e) => setS({ ...s, reassignAfterMinutes: Number(e.target.value) })} /> menit setelah tenggat SLA (0 = mati)</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.handoverSummary} onChange={(e) => setS({ ...s, handoverSummary: e.target.checked })} /> Kartu ringkasan saat transfer / eskalasi AI → manusia</label>
      </section>

      <section className="mb-6 space-y-2 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Target SLA</h3>
        {slaRow('urgent', 'Urgent')}
        {slaRow('high', 'VIP / tinggi')}
        {slaRow('normal', 'Normal')}
        <label className="flex items-center gap-2 text-sm">Tag VIP: <input className="input flex-1 py-1" value={s.vipTags.join(', ')} onChange={(e) => setS({ ...s, vipTags: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} /></label>
        <p className="text-xs text-slate-500">Sentimen negatif dari AI otomatis menjadi Urgent. Urutan antrean: Urgent → VIP → normal, lalu tenggat terdekat.</p>
      </section>

      <section className="mb-6 space-y-2 rounded-2xl p-4 ring-1 ring-slate-200">
        <h3 className="font-semibold">Gerbang persetujuan</h3>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.approvalGate.juniorAll} onChange={(e) => setS({ ...s, approvalGate: { ...s.approvalGate, juniorAll: e.target.checked } })} /> Semua balasan agent <b>junior</b> perlu disetujui supervisor</label>
        <label className="flex items-center gap-2 text-sm">Tahan balasan agent yang menawarkan diskon di atas <input type="number" min={0} max={100} className="input w-20 py-1" value={s.approvalGate.maxDiscountPct ?? ''} placeholder="—" onChange={(e) => setS({ ...s, approvalGate: { ...s.approvalGate, maxDiscountPct: e.target.value === '' ? null : Number(e.target.value) } })} /> %</label>
        <label className="block text-sm">Kata/pola sensitif lain (pisahkan koma; regex dalam /…/): <input className="input mt-1" value={s.approvalGate.patterns.join(', ')} placeholder="gratis ongkir, refund, /cashback\s*\d+/" onChange={(e) => setS({ ...s, approvalGate: { ...s.approvalGate, patterns: e.target.value.split(',').map((x) => x.trim()).filter((x) => x.length >= 2) } })} /></label>
      </section>
      {admin && <button className="btn-primary mb-8" disabled={save.isPending} onClick={() => save.mutate()}>Simpan pengaturan</button>}

      <section className="mb-6">
        <div className="mb-2 flex items-center"><h3 className="flex-1 font-semibold">Tim & keahlian</h3><button className="btn-outline py-1 text-xs" onClick={() => setTeam('new')}><Plus size={12} /> Tim</button></div>
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {!q.data.teams.length && <ActionHint tone="plain" className="p-3" actions={[newTeam('Grosir', 'grosir_b2b'), newTeam('Teknis', 'komplain_teknis')]}>Belum ada tim. Contoh: "Grosir" untuk niat Grosir/B2B, "Teknis" untuk komplain.</ActionHint>}
          {q.data.teams.map((t) => (
            <button key={t.id} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-slate-50" onClick={() => setTeam(t)}>
              <b>{t.name}</b><code className="text-xs text-slate-400">@{t.handle}</code>
              <span className="flex-1 text-xs text-slate-500">{t.intents.map((i) => INTENT_LABEL[i]).join(', ') || 'tanpa niat'}</span>
              <span className="text-xs text-slate-400">{t.memberIds.length} anggota</span>
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3 className="mb-2 font-semibold">Staf</h3>
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {q.data.users.map((u) => (
            <div key={u.id} className="flex items-center gap-3 px-4 py-2 text-sm">
              <span className="flex-1">{u.name} <span className="text-xs text-slate-400">{u.role}</span></span>
              <label className="text-xs">Level <select className="input w-28 py-0.5 text-xs" disabled={!admin} value={u.seniority} onChange={(e) => userPatch.mutate({ id: u.id, body: { seniority: e.target.value } })}><option value="junior">Junior</option><option value="regular">Reguler</option><option value="senior">Senior</option></select></label>
              <label className="text-xs">Maks chat aktif <input type="number" min={1} max={500} disabled={!admin} className="input w-16 py-0.5 text-xs" defaultValue={u.maxConcurrentChats} onBlur={(e) => Number(e.target.value) !== u.maxConcurrentChats && userPatch.mutate({ id: u.id, body: { maxConcurrentChats: Number(e.target.value) } })} /></label>
            </div>
          ))}
        </div>
      </section>
      {team && <TeamModal team={team === 'new' ? null : team} initial={preset} users={q.data.users} intents={q.data.intents} onClose={() => (setTeam(null), setPreset(undefined), void qc.invalidateQueries({ queryKey: ['orchestration'] }))} />}
    </>
  );
}

function TeamModal({ team, initial, users, intents, onClose }: { team: Team | null; initial?: { name: string; intents: string[] }; users: U[]; intents: string[]; onClose: () => void }) {
  const [f, setF] = useState({ name: team?.name ?? initial?.name ?? '', handle: team?.handle ?? initial?.name.toLowerCase() ?? '', intents: team?.intents ?? initial?.intents ?? [], memberIds: team?.memberIds ?? [], divisionId: team?.divisionId ?? null });
  const divisions = useQuery({ queryKey: ['divisions'], queryFn: () => api<{ divisions: { id: string; name: string }[] }>('/org/divisions') });
  const save = useMutation({ mutationFn: () => (team ? api(`/teams/${team.id}`, { method: 'PUT', body: f }) : api('/teams', { body: f })), onSuccess: onClose, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/teams/${team!.id}`, { method: 'DELETE' }), onSuccess: onClose });
  const toggle = (k: 'intents' | 'memberIds', v: string) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  return (
    <Modal title={team ? 'Ubah tim' : 'Tim baru'} onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input className="input" placeholder="Nama tim" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, handle: team ? f.handle : e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30) })} />
          <input className="input font-mono" placeholder="handle untuk @mention" value={f.handle} onChange={(e) => setF({ ...f, handle: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} />
        </div>
        <label className="block"><span className="label">Divisi (opsional)</span><select className="input" value={f.divisionId ?? ''} onChange={(e) => setF({ ...f, divisionId: e.target.value || null })}><option value="">— tanpa divisi —</option>{divisions.data?.divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <div><div className="label">Niat pelanggan yang diarahkan ke tim ini</div><div className="flex flex-wrap gap-1">{intents.map((i) => <button key={i} onClick={() => toggle('intents', i)} className={`rounded-full px-2 py-0.5 text-xs ${f.intents.includes(i) ? 'chip-on' : 'chip-off'}`}>{INTENT_LABEL[i] ?? i}</button>)}</div></div>
        <div><div className="label">Anggota</div><div className="max-h-48 space-y-1 overflow-y-auto">{users.map((u) => <label key={u.id} className="flex items-center gap-2"><input type="checkbox" checked={f.memberIds.includes(u.id)} onChange={() => toggle('memberIds', u.id)} /> {u.name}</label>)}</div></div>
        <p className="text-xs text-slate-500">Anggota juga harus menjadi anggota channel agar bisa menerima chat dari channel tersebut.</p>
        <div className="flex gap-2">
          {team && <button className="btn-danger" onClick={() => confirm('Hapus tim?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.name.trim() || f.handle.length < 2 || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}

interface Macro { id: string; shortcode: string; title: string; body: string; actions: { type: string; value?: string | null; days?: number; hours?: number }[]; uses: number; ownerId: string | null }
const ACTIONS: Record<string, string> = { add_tag: 'Tambah tag', set_lead_status: 'Ubah status prospek', set_stage: 'Pindah tahap pipeline', create_task: 'Buat tugas follow-up', assign: 'Alihkan ke staf', snooze: 'Tunda percakapan', resolve: 'Selesaikan percakapan' };

export function MacrosTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['macros'], queryFn: () => api<Macro[]>('/macros') });
  const [edit, setEdit] = useState<Macro | 'new' | null>(null);
  useDeepLink('new-macro', () => setEdit('new'));
  return (
    <>
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1"><h1 className="text-xl font-semibold">Macro</h1><p className="text-sm text-slate-500">Ketik <kbd className="rounded bg-slate-100 px-1">/kode</kbd> di chat: teks dengan variabel <code>{'{{customer_name}} {{agent_name}} {{last_order_total}} {{last_order_number}}'}</code> + aksi CRM sekali klik.</p></div>
        <button className="btn-primary" onClick={() => setEdit('new')}><Plus size={16} /> Macro</button>
      </div>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {list.data && !list.data.length && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat macro', onClick: () => setEdit('new'), perm: 'templates.personal' }]}>Belum ada macro.</ActionHint>}
        {list.data?.map((m) => (
          <button key={m.id} className="flex w-full items-start gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50" onClick={() => setEdit(m)}>
            <code className="rounded bg-indigo-50 px-1.5 text-xs text-indigo-700">/{m.shortcode}</code>
            <div className="min-w-0 flex-1"><b>{m.title}</b><p className="truncate text-xs text-slate-500">{m.body || '(tanpa teks)'}</p><p className="text-xs text-slate-400">{m.actions.map((a) => ACTIONS[a.type]).join(' → ') || 'tanpa aksi'}</p></div>
            <span className="text-xs text-slate-400">{m.ownerId ? 'Pribadi' : 'Tim'} · {m.uses}× dipakai</span>
          </button>
        ))}
      </div>
      {edit && <MacroModal macro={edit === 'new' ? null : edit} me={me} onClose={() => (setEdit(null), void qc.invalidateQueries({ queryKey: ['macros'] }))} />}
    </>
  );
}

function MacroModal({ macro, me, onClose }: { macro: Macro | null; me: Me; onClose: () => void }) {
  const [f, setF] = useState({ shortcode: macro?.shortcode ?? '', title: macro?.title ?? '', body: macro?.body ?? 'Halo {{customer_name}}, ', shared: macro ? !macro.ownerId : can(me, 'templates.shared'), actions: macro?.actions ?? [] });
  const save = useMutation({ mutationFn: () => (macro ? api(`/macros/${macro.id}`, { method: 'PUT', body: f }) : api('/macros', { body: f })), onSuccess: onClose, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/macros/${macro!.id}`, { method: 'DELETE' }), onSuccess: onClose, onError: toastError });
  const setA = (i: number, patch: Partial<Macro['actions'][number]>) => setF({ ...f, actions: f.actions.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
  return (
    <Modal title={macro ? 'Ubah macro' : 'Macro baru'} onClose={onClose} width="max-w-2xl">
      <div className="space-y-3 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input className="input font-mono" placeholder="kode" value={f.shortcode} onChange={(e) => setF({ ...f, shortcode: e.target.value.replace(/[^\w-]/g, '') })} />
          <input className="input col-span-2" placeholder="Judul, mis. Konfirmasi pembayaran diterima" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </div>
        <textarea className="input" rows={4} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} placeholder="Teks balasan (boleh kosong bila hanya aksi)" />
        <div className="label">Aksi setelah terkirim</div>
        {f.actions.map((a, i) => (
          <div key={i} className="flex items-center gap-2">
            <select className="input w-56 py-1" value={a.type} onChange={(e) => setA(i, { type: e.target.value })}>{Object.entries(ACTIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {['add_tag', 'set_lead_status', 'set_stage', 'create_task'].includes(a.type) && <input className="input flex-1 py-1" placeholder={a.type === 'add_tag' ? 'nama tag' : a.type === 'set_lead_status' ? 'mis. Hot' : a.type === 'set_stage' ? 'nama tahap, mis. Won' : 'judul tugas'} value={a.value ?? ''} onChange={(e) => setA(i, { value: e.target.value })} />}
            {a.type === 'create_task' && <label className="text-xs">H+<input type="number" min={0} className="input w-14 py-1" value={a.days ?? 1} onChange={(e) => setA(i, { days: Number(e.target.value) })} /></label>}
            {a.type === 'snooze' && <label className="text-xs"><input type="number" min={1} className="input w-16 py-1" value={a.hours ?? 24} onChange={(e) => setA(i, { hours: Number(e.target.value) })} /> jam</label>}
            <button className="text-slate-400 hover:text-red-600" onClick={() => setF({ ...f, actions: f.actions.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
          </div>
        ))}
        {f.actions.length < 10 && <button className="btn-ghost text-xs" onClick={() => setF({ ...f, actions: [...f.actions, { type: 'add_tag', value: '' }] })}><Plus size={12} /> Aksi</button>}
        {can(me, 'templates.shared') && <label className="flex items-center gap-2"><input type="checkbox" checked={f.shared} onChange={(e) => setF({ ...f, shared: e.target.checked })} /> Bagikan ke seluruh tim</label>}
        <div className="flex gap-2">
          {macro && <button className="btn-danger" onClick={() => confirm('Hapus macro?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.shortcode || !f.title.trim() || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}
