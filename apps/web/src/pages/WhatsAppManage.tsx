import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Copy, Link2, LogOut, Plus, RefreshCw, Shield, Tags, UserRound, Users } from 'lucide-react';
import { useState } from 'react';
import { Empty, Modal, PageSkeleton, ListSkeleton } from '../components/ui';
import { api, fileUrl, uploadFile, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { hint, type WaLabelMode } from '@omni/shared';
import { ActionHint } from '../components/ActionHint';

const info = (t: string) => useUi.getState().toast(t, 'info');
const wa = <T,>(channelId: string, body: Record<string, unknown>) => api<T>(`/channels/${channelId}/wa`, { body });

const PRIVACY: { key: string; label: string; options: [string, string][] }[] = [
  { key: 'last', label: 'Terakhir dilihat', options: [['all', 'Semua orang'], ['contacts', 'Kontak saya'], ['contact_blacklist', 'Kontak kecuali…'], ['none', 'Tidak ada']] },
  { key: 'online', label: 'Status online', options: [['all', 'Semua orang'], ['match_last_seen', 'Sama dengan terakhir dilihat']] },
  { key: 'profile', label: 'Foto profil', options: [['all', 'Semua orang'], ['contacts', 'Kontak saya'], ['contact_blacklist', 'Kontak kecuali…'], ['none', 'Tidak ada']] },
  { key: 'status', label: 'Info/About', options: [['all', 'Semua orang'], ['contacts', 'Kontak saya'], ['contact_blacklist', 'Kontak kecuali…'], ['none', 'Tidak ada']] },
  { key: 'readreceipts', label: 'Laporan dibaca (centang biru)', options: [['all', 'Aktif'], ['none', 'Nonaktif']] },
  { key: 'groupadd', label: 'Siapa yang bisa menambahkan ke grup', options: [['all', 'Semua orang'], ['contacts', 'Kontak saya'], ['contact_blacklist', 'Kontak kecuali…']] },
];
const DISAPPEAR: [number, string][] = [[0, 'Mati'], [86400, '24 jam'], [604800, '7 hari'], [7776000, '90 hari']];

export function WhatsAppManageTab() {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const list = (channels.data ?? []).filter((c) => c.type === 'wa_baileys');
  const [channelId, setChannelId] = useState('');
  const ch = list.find((c) => c.id === channelId) ?? list[0];
  const [tab, setTab] = useState<'profile' | 'privacy' | 'groups' | 'labels'>('groups');
  if (channels.data && !list.length) return <Empty icon={<Users size={36} />} title="Belum ada channel WhatsApp (scan QR)" actions={hint('channel.no_whatsapp').actions} />;
  if (!ch) return <PageSkeleton cards={0} />;
  const t = (k: typeof tab, label: string, icon: React.ReactNode) => (
    <button onClick={() => setTab(k)} className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-sm ${tab === k ? 'chip-on' : 'chip-off'}`}>{icon} {label}</button>
  );
  return (
    <>
      <h1 className="text-xl font-semibold">WhatsApp</h1>
      <p className="mb-4 text-sm text-slate-500">Kelola nomor WhatsApp (scan QR) langsung dari CRM: profil, privasi, daftar blokir, dan grup. Perubahan langsung berlaku di HP.</p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {list.length > 1 && <select className="input w-56" value={ch?.id} onChange={(e) => setChannelId(e.target.value)}>{list.map((c) => <option key={c.id} value={c.id}>{c.name} {c.displayIdentifier ?? ''}</option>)}</select>}
        {t('groups', 'Grup', <Users size={14} />)}
        {t('profile', 'Profil', <UserRound size={14} />)}
        {t('labels', 'Label', <Tags size={14} />)}
        {t('privacy', 'Privasi & blokir', <Shield size={14} />)}
      </div>
      {tab === 'labels' ? (
        <LabelsPanel channelId={ch.id} connected={ch.connStatus === 'connected'} />
      ) : ch.connStatus !== 'connected' ? (
        <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} />
      ) : tab === 'profile' ? (
        <ProfilePanel channelId={ch.id} />
      ) : tab === 'privacy' ? (
        <PrivacyPanel channelId={ch.id} />
      ) : (
        <GroupsPanel channelId={ch.id} />
      )}
    </>
  );
}

interface LabelRow { labelId: string; name: string | null; tagId: string | null; tagName: string | null; chats: number }
const LABEL_MODE: Record<WaLabelMode, string> = { off: 'Sinkron mati. Label di HP belum memengaruhi tag kontak.', in: 'Label dari HP diterapkan sebagai tag kontak.', both: 'Label di HP dan tag kontak disamakan dua arah.' };

/** Pasangan label WhatsApp Business ↔ tag kontak (ADR-0048). */
function LabelsPanel({ channelId, connected }: { channelId: string; connected: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['wa-labels', channelId], queryFn: () => api<{ labels: LabelRow[]; mode: WaLabelMode }>(`/channels/${channelId}/labels`), refetchInterval: 15_000 });
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<{ id: string; name: string }[]>('/tags') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['wa-labels', channelId] });
  const link = useMutation({ mutationFn: (v: { labelId: string; tagId: string | null }) => api(`/channels/${channelId}/labels/${encodeURIComponent(v.labelId)}`, { method: 'PATCH', body: { tagId: v.tagId } }), onSuccess: refresh, onError: toastError });
  const reread = useMutation({ mutationFn: () => api(`/channels/${channelId}/labels/reread`, { method: 'POST' }), onSuccess: () => (info('Label sedang dibaca dari HP'), refresh()), onError: toastError });
  if (q.isError) return <p className="text-sm text-red-600">Label gagal dimuat. <button className="underline" onClick={() => void q.refetch()}>Coba lagi</button></p>;
  if (!q.data) return <ListSkeleton />;
  const used = new Set(q.data.labels.map((l) => l.tagId).filter(Boolean));
  return (
    <div className="space-y-4">
      <ActionHint tone="info" actions={[{ label: 'Atur sinkron label', to: '/settings/config?key=walabel.mode' }]}>{LABEL_MODE[q.data.mode]}</ActionHint>
      <div className="card">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          <h2 className="text-sm font-semibold text-slate-900">Label dan tag</h2>
          <button className="btn-outline ml-auto text-xs" disabled={!connected || reread.isPending} title={connected ? undefined : 'WhatsApp belum terhubung'} onClick={() => reread.mutate()}><RefreshCw size={14} className={reread.isPending ? 'animate-spin' : ''} /> Baca ulang dari HP</button>
        </div>
        {q.data.labels.length === 0 ? (
          <p className="p-4 text-sm text-slate-500">Belum ada label. Label hanya tersedia di WhatsApp Business. Bila di HP sudah ada label, tekan “Baca ulang dari HP”.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {q.data.labels.map((l) => (
              <li key={l.labelId} className="flex flex-col gap-2 p-4 text-sm sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-slate-900">{l.name ?? `Label tanpa nama (${l.labelId})`}</span>
                  <span className="ml-2 text-xs text-slate-500">{l.chats} chat</span>
                </div>
                <select className="input w-full sm:w-56" aria-label={`Tag untuk label ${l.name ?? l.labelId}`} value={l.tagId ?? ''} disabled={link.isPending} onChange={(e) => link.mutate({ labelId: l.labelId, tagId: e.target.value || null })}>
                  <option value="">Tidak dipasangkan</option>
                  {tags.data?.filter((t) => t.id === l.tagId || !used.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ProfilePanel({ channelId }: { channelId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['wa-me', channelId], queryFn: () => wa<{ jid: string; name: string | null; about: string | null; avatarKey: string | null; business: { description?: string; category?: string } | null }>(channelId, { op: 'myProfile' }) });
  const [name, setName] = useState<string | null>(null);
  const [about, setAbout] = useState<string | null>(null);
  const run = useMutation({ mutationFn: (b: Record<string, unknown>) => wa(channelId, b), onSuccess: () => (info('Tersimpan di WhatsApp'), void qc.invalidateQueries({ queryKey: ['wa-me', channelId] })), onError: toastError });
  if (q.isLoading) return <PageSkeleton cards={0} />;
  if (!q.data) return <p className="text-sm text-red-600">{(q.error as Error)?.message}</p>;
  const d = q.data;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        {d.avatarKey ? <img src={fileUrl(d.avatarKey)} className="h-20 w-20 rounded-full object-cover" alt="" /> : <div className="h-20 w-20 rounded-full bg-slate-100" />}
        <div className="space-x-2">
          <label className="btn-outline cursor-pointer text-xs">Ganti foto<input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) try { const a = await uploadFile(f); run.mutate({ op: 'updateProfilePicture', key: a.key }); } catch (err) { toastError(err); } }} /></label>
          {d.avatarKey && <button className="btn-ghost text-xs text-red-600" onClick={() => confirm('Hapus foto profil?') && run.mutate({ op: 'removeProfilePicture' })}>Hapus foto</button>}
        </div>
      </div>
      <div><label className="label">Nama profil (maks 25)</label><div className="flex gap-2"><input className="input" maxLength={25} value={name ?? d.name ?? ''} onChange={(e) => setName(e.target.value)} /><button className="btn-primary" disabled={!name} onClick={() => run.mutate({ op: 'updateProfileName', name })}>Simpan</button></div></div>
      <div><label className="label">Info/About (maks 139)</label><div className="flex gap-2"><input className="input" maxLength={139} value={about ?? d.about ?? ''} onChange={(e) => setAbout(e.target.value)} /><button className="btn-primary" disabled={about === null} onClick={() => run.mutate({ op: 'updateProfileStatus', status: about })}>Simpan</button></div></div>
      {d.business && <div className="rounded-xl bg-slate-50 p-3 text-sm"><div className="text-xs font-semibold text-slate-500">Profil bisnis (ubah di aplikasi WhatsApp Business)</div>{d.business.category && <div>{d.business.category}</div>}{d.business.description && <div>{d.business.description}</div>}</div>}
      <p className="text-xs text-slate-400">Nomor: {d.jid.split('@')[0]}</p>
    </div>
  );
}

function PrivacyPanel({ channelId }: { channelId: string }) {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['wa-privacy', channelId], queryFn: () => wa<Record<string, string>>(channelId, { op: 'privacySettings' }) });
  const blocked = useQuery({ queryKey: ['wa-blocklist', channelId], queryFn: () => wa<string[]>(channelId, { op: 'blocklist' }) });
  const [blockNum, setBlockNum] = useState('');
  const run = useMutation({
    mutationFn: (b: Record<string, unknown>) => wa(channelId, b),
    onSuccess: () => (info('Tersimpan di WhatsApp'), void qc.invalidateQueries({ queryKey: ['wa-privacy', channelId] }), void qc.invalidateQueries({ queryKey: ['wa-blocklist', channelId] })),
    onError: toastError,
  });
  return (
    <div className="space-y-6">
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {settings.isLoading && <ListSkeleton rows={3} />}
        {settings.data && PRIVACY.map((p) => (
          <div key={p.key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span className="flex-1">{p.label}</span>
            <select className="input w-56 py-1 text-sm" value={settings.data[p.key] ?? ''} onChange={(e) => run.mutate({ op: 'updatePrivacy', setting: p.key, value: e.target.value })}>
              {!settings.data[p.key] && <option value="">—</option>}
              {p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        ))}
        <div className="flex items-center gap-3 px-4 py-2.5 text-sm">
          <span className="flex-1">Pesan sementara default untuk chat baru</span>
          <div className="flex gap-1">{DISAPPEAR.map(([s, l]) => <button key={s} className="rounded bg-slate-100 px-2 py-0.5 text-xs hover:bg-indigo-100" onClick={() => run.mutate({ op: 'updateDefaultDisappearing', seconds: s })}>{l}</button>)}</div>
        </div>
      </div>
      <div>
        <h3 className="mb-2 flex items-center gap-2 font-semibold"><Ban size={16} /> Daftar blokir</h3>
        <div className="mb-2 flex gap-2"><input className="input" placeholder="Nomor, mis. 62812…" value={blockNum} onChange={(e) => setBlockNum(e.target.value)} /><button className="btn-danger" disabled={blockNum.replace(/\D/g, '').length < 8} onClick={() => (run.mutate({ op: 'blockStatus', jid: blockNum.replace(/\D/g, ''), block: true }), setBlockNum(''))}>Blokir</button></div>
        <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
          {blocked.data?.length === 0 && <p className="p-3 text-sm text-slate-400">Tidak ada nomor yang diblokir.</p>}
          {blocked.data?.map((j) => (
            <div key={j} className="flex items-center px-4 py-2 text-sm"><span className="flex-1">{j.split('@')[0]}</span><button className="btn-ghost py-0.5 text-xs" onClick={() => run.mutate({ op: 'blockStatus', jid: j, block: false })}>Buka blokir</button></div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface Group { jid: string; subject: string; size: number; isAdmin: boolean }
function GroupsPanel({ channelId }: { channelId: string }) {
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: ['groups', channelId], queryFn: () => api<Group[]>(`/channels/${channelId}/groups`) });
  const [open, setOpen] = useState<Group | null>(null);
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState('');
  const join = useMutation({
    mutationFn: async () => {
      const c = code.trim().replace(/^https?:\/\/chat\.whatsapp\.com\//, '').replace(/\W.*$/, '');
      const inf = await wa<{ subject?: string; size?: number }>(channelId, { op: 'groupInviteInfo', code: c });
      if (!confirm(`Gabung ke grup "${inf.subject ?? '?'}" (${inf.size ?? '?'} anggota)?`)) return null;
      return wa(channelId, { op: 'groupAcceptInvite', code: c });
    },
    onSuccess: (r) => r && (info('Bergabung ke grup'), setCode(''), void qc.invalidateQueries({ queryKey: ['groups', channelId] })),
    onError: toastError,
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <button className="btn-primary text-sm" onClick={() => setCreating(true)}><Plus size={14} /> Buat grup</button>
        <input className="input w-80" placeholder="Tempel link undangan chat.whatsapp.com/…" value={code} onChange={(e) => setCode(e.target.value)} />
        <button className="btn-outline text-sm" disabled={code.length < 10 || join.isPending} onClick={() => join.mutate()}><Link2 size={14} /> Gabung</button>
        <button className="btn-ghost text-sm" onClick={() => void groups.refetch()}><RefreshCw size={14} /></button>
      </div>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {groups.isLoading && <ListSkeleton rows={3} />}
        {groups.data?.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat grup', onClick: () => setCreating(true) }]}>Belum tergabung di grup mana pun.</ActionHint>}
        {groups.data?.map((g) => (
          <button key={g.jid} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-slate-50" onClick={() => setOpen(g)}>
            <Users size={16} className="text-slate-400" />
            <span className="flex-1 truncate font-medium">{g.subject}</span>
            <span className="text-xs text-slate-400">{g.size} anggota{g.isAdmin ? ' · admin' : ''}</span>
          </button>
        ))}
      </div>
      {open && <GroupModal channelId={channelId} group={open} onClose={() => (setOpen(null), void qc.invalidateQueries({ queryKey: ['groups', channelId] }))} />}
      {creating && <CreateGroupModal channelId={channelId} onClose={() => (setCreating(false), void qc.invalidateQueries({ queryKey: ['groups', channelId] }))} />}
    </>
  );
}

function CreateGroupModal({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const [subject, setSubject] = useState('');
  const [members, setMembers] = useState('');
  const nums = members.split(/[\s,;]+/).map((x) => x.replace(/\D/g, '').replace(/^0/, '62')).filter((x) => x.length >= 8);
  const create = useMutation({ mutationFn: () => wa(channelId, { op: 'groupCreate', subject, participants: nums }), onSuccess: () => (info('Grup dibuat'), onClose()), onError: toastError });
  return (
    <Modal title="Buat grup WhatsApp" onClose={onClose}>
      <div className="space-y-3">
        <input className="input" placeholder="Nama grup" maxLength={100} value={subject} onChange={(e) => setSubject(e.target.value)} />
        <textarea className="input" rows={4} placeholder="Nomor anggota (pisahkan koma/baris), mis. 0812…" value={members} onChange={(e) => setMembers(e.target.value)} />
        <p className="text-xs text-slate-500">{nums.length} nomor valid. Tambahkan hanya orang yang setuju dimasukkan ke grup.</p>
        <button className="btn-primary w-full" disabled={!subject || !nums.length || create.isPending} onClick={() => create.mutate()}>Buat grup</button>
      </div>
    </Modal>
  );
}

interface GroupMeta { id: string; subject: string; desc?: string; owner?: string; announce?: boolean; restrict?: boolean; ephemeralDuration?: number; memberAddMode?: boolean; joinApprovalMode?: boolean; participants: { id: string; phone: string | null; admin: string | null }[] }
function GroupModal({ channelId, group, onClose }: { channelId: string; group: Group; onClose: () => void }) {
  const qc = useQueryClient();
  const key = ['wa-group-meta', group.jid];
  const meta = useQuery({ queryKey: key, queryFn: () => wa<GroupMeta>(channelId, { op: 'groupMetadata', jid: group.jid }) });
  const reqs = useQuery({ queryKey: ['wa-group-req', group.jid], queryFn: () => wa<{ jid: string; phone_number?: string }[]>(channelId, { op: 'groupRequests', jid: group.jid }), enabled: group.isAdmin, retry: false });
  const [invite, setInvite] = useState<string | null>(null);
  const [add, setAdd] = useState('');
  const [subject, setSubject] = useState<string | null>(null);
  const [desc, setDesc] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: (b: Record<string, unknown>) => wa<unknown>(channelId, { jid: group.jid, ...b }),
    onSuccess: (r, b) => {
      if (b.op === 'groupInviteCode' || b.op === 'groupRevokeInvite') setInvite(`https://chat.whatsapp.com/${(r as { code: string }).code}`);
      else info('Tersimpan di WhatsApp');
      if (b.op === 'groupLeave') return onClose();
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['wa-group-req', group.jid] });
    },
    onError: toastError,
  });
  const m = meta.data;
  const admin = group.isAdmin;
  return (
    <Modal title={group.subject} onClose={onClose} width="max-w-2xl">
      {!m ? <ListSkeleton rows={3} /> : (
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1 text-sm">
          {!admin && <p className="rounded-lg bg-slate-50 p-2 text-xs text-slate-500">Nomor ini bukan admin — sebagian besar pengaturan hanya bisa diubah admin grup.</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label className="label">Nama grup</label><div className="flex gap-1"><input className="input" value={subject ?? m.subject} disabled={!admin && !!m.restrict} onChange={(e) => setSubject(e.target.value)} /><button className="btn-outline px-2" disabled={!subject} onClick={() => run.mutate({ op: 'groupSubject', subject })}>✓</button></div></div>
            <div><label className="label">Deskripsi</label><div className="flex gap-1"><input className="input" value={desc ?? m.desc ?? ''} disabled={!admin && !!m.restrict} onChange={(e) => setDesc(e.target.value)} /><button className="btn-outline px-2" disabled={desc === null} onClick={() => run.mutate({ op: 'groupDescription', description: desc })}>✓</button></div></div>
          </div>
          {admin && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex items-center gap-2"><input type="checkbox" checked={!!m.announce} onChange={(e) => run.mutate({ op: 'groupSetting', setting: e.target.checked ? 'announcement' : 'not_announcement' })} /> Hanya admin yang bisa kirim pesan</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={!!m.restrict} onChange={(e) => run.mutate({ op: 'groupSetting', setting: e.target.checked ? 'locked' : 'unlocked' })} /> Hanya admin yang bisa ubah info grup</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={m.memberAddMode === false} onChange={(e) => run.mutate({ op: 'groupAddMode', mode: e.target.checked ? 'admin_add' : 'all_member_add' })} /> Hanya admin yang bisa menambah anggota</label>
              <div className="flex items-center gap-1">Pesan sementara: {DISAPPEAR.map(([s, l]) => <button key={s} className={`rounded px-1.5 py-0.5 text-xs ${(m.ephemeralDuration ?? 0) === s ? 'chip-on' : 'chip-off'}`} onClick={() => run.mutate({ op: 'groupEphemeral', seconds: s })}>{l}</button>)}</div>
            </div>
          )}
          {admin && (
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-outline text-xs" onClick={() => run.mutate({ op: 'groupInviteCode' })}><Link2 size={12} /> Link undangan</button>
              {invite && <><code className="rounded bg-slate-100 px-2 py-1 text-xs">{invite}</code><button className="btn-ghost px-1" onClick={() => void navigator.clipboard.writeText(invite).then(() => info('Disalin'))}><Copy size={12} /></button><button className="btn-ghost text-xs text-red-600" onClick={() => confirm('Cabut link lama dan buat yang baru?') && run.mutate({ op: 'groupRevokeInvite' })}>Cabut & buat baru</button></>}
            </div>
          )}
          {admin && (reqs.data?.length ?? 0) > 0 && (
            <div>
              <div className="label">Permintaan bergabung ({reqs.data!.length})</div>
              {reqs.data!.map((r) => (
                <div key={r.jid} className="flex items-center gap-2 py-1"><span className="flex-1">{(r.phone_number ?? r.jid).split('@')[0]}</span>
                  <button className="btn-primary py-0.5 text-xs" onClick={() => run.mutate({ op: 'groupRequestsUpdate', participants: [r.jid], action: 'approve' })}>Terima</button>
                  <button className="btn-ghost py-0.5 text-xs" onClick={() => run.mutate({ op: 'groupRequestsUpdate', participants: [r.jid], action: 'reject' })}>Tolak</button></div>
              ))}
            </div>
          )}
          <div>
            <div className="label">Anggota ({m.participants.length})</div>
            {admin && <div className="mb-2 flex gap-2"><input className="input" placeholder="Tambah nomor, mis. 62812…" value={add} onChange={(e) => setAdd(e.target.value)} /><button className="btn-primary text-xs" disabled={add.replace(/\D/g, '').length < 8} onClick={() => (run.mutate({ op: 'groupParticipants', action: 'add', participants: [add.replace(/\D/g, '').replace(/^0/, '62')] }), setAdd(''))}>Tambah</button></div>}
            <div className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl ring-1 ring-slate-200">
              {m.participants.map((p) => (
                <div key={p.id} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="flex-1">{p.phone ? `+${p.phone}` : p.id.split('@')[0]}{p.admin && <span className="ml-2 rounded bg-emerald-50 px-1 text-[10px] text-emerald-700">{p.admin === 'superadmin' ? 'pembuat' : 'admin'}</span>}</span>
                  {admin && p.admin !== 'superadmin' && (
                    <>
                      <button className="btn-ghost py-0.5 text-xs" onClick={() => run.mutate({ op: 'groupParticipants', action: p.admin ? 'demote' : 'promote', participants: [p.id] })}>{p.admin ? 'Jadikan anggota' : 'Jadikan admin'}</button>
                      <button className="btn-ghost py-0.5 text-xs text-red-600" onClick={() => confirm('Keluarkan anggota ini?') && run.mutate({ op: 'groupParticipants', action: 'remove', participants: [p.id] })}>Keluarkan</button>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
          <button className="btn-ghost text-xs text-red-600" onClick={() => confirm(`Keluar dari grup "${group.subject}"?`) && run.mutate({ op: 'groupLeave' })}><LogOut size={12} /> Keluar dari grup</button>
        </div>
      )}
    </Modal>
  );
}
