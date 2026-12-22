import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Crown, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Modal, ListSkeleton } from '../../components/ui';
import { api, can, type Me } from '../../lib/api';
import { toastError } from '../../lib/store';
import { ActionHint } from '../../components/ActionHint';

export interface Division { id: string; parentId: string | null; name: string; description: string | null; headUserId: string | null; memberIds: string[]; teams: { id: string; name: string }[] }
interface Person { id: string; name: string; jobTitle: string | null; divisionId: string | null; managerId: string | null; active: boolean }

export const useDivisions = () => useQuery({ queryKey: ['divisions'], queryFn: () => api<{ divisions: Division[]; people: Person[] }>('/org/divisions') });

/** Urutan pohon (induk lalu anak) beserta kedalamannya. */
export function flattenTree(list: Division[], parentId: string | null = null, depth = 0): (Division & { depth: number })[] {
  return list.filter((d) => d.parentId === parentId).flatMap((d) => [{ ...d, depth }, ...flattenTree(list, d.id, depth + 1)]);
}

export function DivisionsTab({ me }: { me: Me }) {
  const q = useDivisions();
  const manage = can(me, 'users.divisions');
  const [edit, setEdit] = useState<Division | { parentId: string | null; preset?: string } | null>(null);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [view, setView] = useState<'divisi' | 'atasan'>('divisi');
  const list = q.data?.divisions ?? [];
  const people = (q.data?.people ?? []).filter((p) => p.active);
  const nameOf = (id: string | null) => people.find((p) => p.id === id)?.name;
  const hidden = (d: Division): boolean => !!d.parentId && (closed.has(d.parentId) || hidden(list.find((x) => x.id === d.parentId)!));
  const loose = people.filter((p) => !p.divisionId);

  return (
    <>
      <div className="mb-4 flex items-start gap-3">
        <div className="flex-1">
          <h1 className="text-xl font-semibold">Divisi & struktur organisasi</h1>
          <p className="text-sm text-slate-500">Divisi bertingkat menentukan cakupan data peran "Divisi sendiri" dan "Divisi + sub-divisi & bawahan".</p>
        </div>
        {manage && <button className="btn-primary" onClick={() => setEdit({ parentId: null })}><Plus size={16} /> Divisi</button>}
      </div>
      <div className="mb-3 flex gap-1 text-xs">
        {([['divisi', 'Pohon divisi'], ['atasan', 'Garis pelaporan']] as const).map(([k, v]) => <button key={k} onClick={() => setView(k)} className={`rounded-full px-3 py-1 ${view === k ? 'chip-on' : 'chip-off'}`}>{v}</button>)}
      </div>

      {view === 'atasan' ? (
        <div className="rounded-2xl p-3 ring-1 ring-slate-200">
          <ReportTree people={people} managerId={null} />
        </div>
      ) : (
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {!list.length && (q.isLoading
            ? <ListSkeleton rows={3} />
            : <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat divisi Penjualan', onClick: () => setEdit({ parentId: null, preset: 'Penjualan' }), perm: 'users.divisions' }]}>Belum ada divisi. Contoh: Penjualan → Penjualan Jakarta.</ActionHint>)}
          {flattenTree(list).filter((d) => !hidden(d)).map((d) => (
            <div key={d.id} className="flex items-start gap-2 px-4 py-3 text-sm" style={{ paddingLeft: 16 + d.depth * 28 }}>
              {list.some((x) => x.parentId === d.id) ? (
                <button aria-label={closed.has(d.id) ? 'Buka' : 'Tutup'} className="text-slate-400" onClick={() => setClosed((s) => { const n = new Set(s); if (!n.delete(d.id)) n.add(d.id); return n; })}>
                  {closed.has(d.id) ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                </button>
              ) : <span className="w-4" />}
              <div className="min-w-0 flex-1">
                <div className="font-medium">{d.name} <span className="text-xs font-normal text-slate-400">{d.memberIds.filter(nameOf).length} anggota{d.teams.length ? ` · tim: ${d.teams.map((t) => t.name).join(', ')}` : ''}</span></div>
                <div className="text-xs text-slate-500">
                  {d.headUserId && <span className="mr-2 inline-flex items-center gap-1"><Crown size={11} className="text-amber-500" /> {nameOf(d.headUserId)}</span>}
                  {d.memberIds.map(nameOf).filter(Boolean).join(', ') || 'belum ada anggota'}
                </div>
              </div>
              {manage && (
                <>
                  <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setEdit({ parentId: d.id })}><Plus size={12} /> Sub</button>
                  <button className="btn-outline px-2 py-1 text-xs" onClick={() => setEdit(d)}>Ubah</button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {view === 'divisi' && !!loose.length && <p className="mt-3 text-xs text-slate-500">Tanpa divisi: {loose.map((p) => p.name).join(', ')}</p>}
      {edit && <DivisionModal preset={'preset' in edit ? edit.preset : undefined} division={'id' in edit ? edit : null} parentId={edit.parentId} list={list} people={people} onClose={() => setEdit(null)} />}
    </>
  );
}

function ReportTree({ people, managerId, depth = 0 }: { people: Person[]; managerId: string | null; depth?: number }) {
  // Atasan yang nonaktif diperlakukan sebagai puncak
  const rows = people.filter((p) => (managerId ? p.managerId === managerId : !p.managerId || !people.some((x) => x.id === p.managerId)));
  if (depth > 20) return null;
  return (
    <ul className={depth ? 'ml-5 border-l border-slate-200 pl-3' : ''}>
      {rows.map((p) => (
        <li key={p.id} className="py-0.5 text-sm">
          {p.name} {p.jobTitle && <span className="text-xs text-slate-400">{p.jobTitle}</span>}
          <ReportTree people={people} managerId={p.id} depth={depth + 1} />
        </li>
      ))}
    </ul>
  );
}

function DivisionModal({ division, parentId, preset, list, people, onClose }: { preset?: string; division: Division | null; parentId: string | null; list: Division[]; people: Person[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: division?.name ?? preset ?? '', description: division?.description ?? '', parentId: division ? division.parentId : parentId, headUserId: division?.headUserId ?? null });
  const [members, setMembers] = useState<string[]>(division?.memberIds ?? []);
  const done = async () => {
    await Promise.all(['divisions', 'org-users', 'users'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    onClose();
  };
  const save = useMutation({
    mutationFn: async () => {
      const body = { ...f, description: f.description || null };
      const id = division ? (await api(`/org/divisions/${division.id}`, { method: 'PATCH', body }), division.id) : (await api<{ id: string }>('/org/divisions', { body })).id;
      if (JSON.stringify([...members].sort()) !== JSON.stringify([...(division?.memberIds ?? [])].sort())) await api(`/org/divisions/${id}/members`, { method: 'PUT', body: { userIds: members } });
    },
    onSuccess: done,
    onError: (e) => (toastError(e), void qc.invalidateQueries({ queryKey: ['divisions'] })),
  });
  const del = useMutation({ mutationFn: () => api(`/org/divisions/${division!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  // Induk tidak boleh dirinya sendiri atau turunannya
  const blocked = new Set(division ? [division.id, ...flattenTree(list, division.id).map((d) => d.id)] : []);

  return (
    <Modal title={division ? 'Ubah divisi' : 'Divisi baru'} onClose={onClose}>
      <form className="space-y-3 text-sm" onSubmit={(e: FormEvent) => (e.preventDefault(), save.mutate())}>
        <label className="block"><span className="label">Nama</span><input className="input" required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="block"><span className="label">Keterangan</span><input className="input" maxLength={200} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <label className="block"><span className="label">Divisi induk</span>
          <select className="input" value={f.parentId ?? ''} onChange={(e) => setF({ ...f, parentId: e.target.value || null })}>
            <option value="">— tingkat teratas —</option>
            {flattenTree(list).filter((d) => !blocked.has(d.id)).map((d) => <option key={d.id} value={d.id}>{'— '.repeat(d.depth)}{d.name}</option>)}
          </select>
        </label>
        <label className="block"><span className="label">Kepala divisi</span>
          <select className="input" value={f.headUserId ?? ''} onChange={(e) => setF({ ...f, headUserId: e.target.value || null })}>
            <option value="">— belum ada —</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div>
          <div className="label">Anggota (satu orang hanya di satu divisi)</div>
          <div className="scroll-thin max-h-40 overflow-y-auto">
            {people.map((p) => (
              <label key={p.id} className="flex items-center gap-2 py-0.5">
                <input type="checkbox" checked={members.includes(p.id)} onChange={() => setMembers((m) => (m.includes(p.id) ? m.filter((x) => x !== p.id) : [...m, p.id]))} /> {p.name}
                {p.divisionId && p.divisionId !== division?.id && <span className="text-xs text-slate-400">(sekarang di {list.find((d) => d.id === p.divisionId)?.name})</span>}
              </label>
            ))}
          </div>
        </div>
        <div className="flex gap-2">
          {division && <button type="button" className="btn-danger" aria-label="Hapus divisi" onClick={() => confirm('Hapus divisi? Anggota dan sub-divisi naik ke divisi induk.') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={save.isPending || !f.name.trim()}>Simpan</button>
        </div>
      </form>
    </Modal>
  );
}
