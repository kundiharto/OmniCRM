import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Empty, Modal, ListSkeleton } from '../components/ui';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { hint } from '@omni/shared';
import { ActionHint } from '../components/ActionHint';

interface RuleSet {
  links?: { enabled: boolean; allowDomains: string[] };
  repeat?: { enabled: boolean; windowMinutes: number; maxSame: number };
  flood?: { enabled: boolean; perMinute: number };
  forwarded?: { enabled: boolean };
  keywords?: { enabled: boolean; words: string[] };
  profanity?: { enabled: boolean };
  newMember?: { enabled: boolean; hours: number };
}
interface GroupRule { id: string; channelId: string; groupJid: string; groupName: string | null; mode: 'monitor' | 'enforce'; rules: RuleSet; actions: string[]; whitelist: string[]; warningText: string; active: boolean }
interface Group { jid: string; subject: string; size: number; isAdmin: boolean }
interface ModAction { id: string; groupJid: string; participant: string; participantName: string | null; rule: string; evidence: string | null; action: string; mode: string; status: string; error: string | null; createdAt: string }

const RULE_LABEL: Record<string, string> = { links: 'Tautan', repeat: 'Pesan berulang', flood: 'Banjir pesan', forwarded: 'Terusan massal', keywords: 'Kata terlarang', profanity: 'Kata kasar (daftar bahasa Indonesia)', newMember: 'Anggota baru' };
const ACTION_LABEL: Record<string, string> = { logged: 'Dicatat', delete: 'Dihapus', warn: 'Diperingatkan', remove: 'Dikeluarkan', reinvite: 'Diundang ulang' };
const DEFAULT_RULES: RuleSet = {
  links: { enabled: true, allowDomains: [] },
  repeat: { enabled: true, windowMinutes: 10, maxSame: 2 },
  flood: { enabled: true, perMinute: 8 },
  forwarded: { enabled: true },
  keywords: { enabled: false, words: [] },
  profanity: { enabled: false },
  newMember: { enabled: true, hours: 24 },
};

export function AntiSpamTab() {
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const wa = (channels.data ?? []).filter((c) => c.type === 'wa_baileys');
  const [channelId, setChannelId] = useState('');
  const ch = wa.find((c) => c.id === channelId) ?? wa[0];
  const groups = useQuery({ queryKey: ['groups', ch?.id], queryFn: () => api<Group[]>(`/channels/${ch!.id}/groups`), enabled: !!ch && ch.connStatus === 'connected', retry: false });
  const rules = useQuery({ queryKey: ['group-rules'], queryFn: () => api<GroupRule[]>('/group-rules') });
  const log = useQuery({ queryKey: ['group-moderation', ch?.id], queryFn: () => api<ModAction[]>(`/group-moderation?channelId=${ch!.id}`), enabled: !!ch, refetchInterval: 10_000 });
  const [editing, setEditing] = useState<{ group: Group; rule?: GroupRule } | null>(null);
  const qc = useQueryClient();
  const reinvite = useMutation({ mutationFn: (id: string) => api(`/group-moderation/${id}/reinvite`, { method: 'POST' }), onSuccess: () => (useUi.getState().toast('Anggota diundang ulang', 'info'), void qc.invalidateQueries({ queryKey: ['group-moderation'] })), onError: toastError });

  if (channels.data && !wa.length) return <Empty icon={<ShieldAlert size={36} />} title="Butuh channel WhatsApp (scan QR)" actions={hint('channel.no_whatsapp').actions} />;
  if (!ch) return <ListSkeleton rows={3} />;
  const ruleOf = (jid: string) => rules.data?.find((r) => r.channelId === ch?.id && r.groupJid === jid);
  const nameOf = (jid: string) => groups.data?.find((g) => g.jid === jid)?.subject ?? rules.data?.find((r) => r.groupJid === jid)?.groupName ?? jid;

  return (
    <>
      <h1 className="text-xl font-semibold">Anti-Spam Grup</h1>
      <p className="mb-4 text-sm text-slate-500">
        Lindungi grup WhatsApp dari tautan spam, pesan berulang, banjir pesan, dan terusan massal. Mode <b>Pantau</b> hanya mencatat & memberi tahu admin; mode <b>Tindak</b> menghapus pesan, memperingatkan, atau mengeluarkan anggota — hanya di grup tempat nomor Anda admin. Admin grup & nomor whitelist tidak pernah ditindak.
      </p>
      {wa.length > 1 && <select className="input mb-4 w-64" value={ch?.id} onChange={(e) => setChannelId(e.target.value)}>{wa.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
      {ch.connStatus !== 'connected' && <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} className="mb-4">WhatsApp "{ch.name}" belum terhubung — daftar grup tidak dapat dimuat.</ActionHint>}

      <div className="mb-8 divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {groups.isLoading && <p className="p-4 text-sm text-slate-400"><Loader2 size={14} className="inline animate-spin" /> Memuat grup…</p>}
        {groups.data?.length === 0 && <ActionHint tone="plain" className="p-4" actions={[{ label: 'Buat atau gabung grup', to: '/settings/whatsapp', perm: 'channels.wa_manage' }]}>Nomor ini belum tergabung di grup mana pun.</ActionHint>}
        {groups.data?.map((g) => {
          const r = ruleOf(g.jid);
          return (
            <div key={g.jid} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              {r?.active ? <ShieldCheck size={18} className={r.mode === 'enforce' ? 'text-emerald-600' : 'text-sky-500'} /> : <ShieldAlert size={18} className="text-slate-300" />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{g.subject}</div>
                <div className="text-xs text-slate-400">{g.size} anggota · {g.isAdmin ? 'Anda admin' : 'bukan admin (hanya pantau)'}{r?.active ? ` · ${r.mode === 'enforce' ? 'Tindak' : 'Pantau'}` : ''}</div>
              </div>
              <button className="btn-outline px-3 py-1 text-xs" onClick={() => setEditing({ group: g, rule: r })}>{r ? 'Atur' : 'Aktifkan'}</button>
            </div>
          );
        })}
      </div>

      <h3 className="mb-2 font-semibold">Catatan tindakan</h3>
      <div className="max-h-96 overflow-auto rounded-2xl ring-1 ring-slate-200">
        {!log.data?.length && <p className="p-4 text-sm text-slate-400">Belum ada pelanggaran tercatat.</p>}
        <table className="w-full text-xs">
          <tbody>{log.data?.map((a) => (
            <tr key={a.id} className="border-b border-slate-100 align-top">
              <td className="px-3 py-1.5 text-slate-400">{new Date(a.createdAt).toLocaleString('id-ID')}</td>
              <td className="py-1.5">{nameOf(a.groupJid)}</td>
              <td className="py-1.5">{a.participantName ?? a.participant.split('@')[0]}</td>
              <td className="py-1.5"><b>{RULE_LABEL[a.rule] ?? a.rule}</b><div className="max-w-56 truncate text-slate-400" title={a.evidence ?? ''}>{a.evidence}</div></td>
              <td className={`py-1.5 ${a.status === 'failed' ? 'text-red-600' : a.status === 'skipped' ? 'text-amber-700' : ''}`} title={a.error ?? ''}>{ACTION_LABEL[a.action] ?? a.action}{a.status !== 'done' ? ` (${a.status === 'failed' ? 'gagal' : 'dilewati'})` : ''}{a.error ? <div className="text-[10px]">{a.error}</div> : null}</td>
              <td className="py-1.5 pr-2">{a.action === 'remove' && a.status === 'done' && <button className="text-indigo-600 hover:underline" onClick={() => reinvite.mutate(a.id)}>Undang ulang</button>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {editing && ch && <RuleModal channelId={ch.id} group={editing.group} rule={editing.rule} onClose={() => setEditing(null)} />}
    </>
  );
}

function RuleModal({ channelId, group, rule, onClose }: { channelId: string; group: Group; rule?: GroupRule; onClose: () => void }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'monitor' | 'enforce'>(rule?.mode ?? 'monitor');
  const [r, setR] = useState<RuleSet>({ ...DEFAULT_RULES, ...(rule?.rules ?? {}) });
  const [actions, setActions] = useState<string[]>(rule?.actions ?? ['delete', 'warn']);
  const [whitelist, setWhitelist] = useState((rule?.whitelist ?? []).join(', '));
  const [warning, setWarning] = useState(rule?.warningText ?? 'Pesan Anda dihapus karena melanggar aturan grup.');
  const [active, setActive] = useState(rule?.active ?? true);
  const done = () => (void qc.invalidateQueries({ queryKey: ['group-rules'] }), onClose());
  const save = useMutation({
    mutationFn: () => api('/group-rules', { method: 'PUT', body: { channelId, groupJid: group.jid, groupName: group.subject, mode, rules: r, actions, whitelist: whitelist.split(/[\s,]+/).filter(Boolean), warningText: warning, active } }),
    onSuccess: done,
    onError: toastError,
  });
  const del = useMutation({ mutationFn: () => api(`/group-rules/${rule!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  const toggle = <K extends keyof RuleSet>(k: K, v: boolean) => setR({ ...r, [k]: { ...(r[k] ?? DEFAULT_RULES[k]), enabled: v } });
  const set = <K extends keyof RuleSet>(k: K, patch: Partial<NonNullable<RuleSet[K]>>) => setR({ ...r, [k]: { ...(r[k] as object), ...patch } });
  const row = (k: keyof RuleSet, children?: React.ReactNode) => (
    <div className="rounded-xl bg-slate-50 p-3">
      <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!r[k]?.enabled} onChange={(e) => toggle(k, e.target.checked)} /> {RULE_LABEL[k]}</label>
      {r[k]?.enabled && children && <div className="mt-2 pl-6 text-xs">{children}</div>}
    </div>
  );
  return (
    <Modal title={`Anti-spam: ${group.subject}`} onClose={onClose} width="max-w-2xl">
      <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button onClick={() => setMode('monitor')} className={`rounded-xl p-3 text-left text-sm ring-1 ${mode === 'monitor' ? 'bg-sky-50 ring-sky-400' : 'ring-slate-200'}`}><b>Pantau</b><div className="text-xs text-slate-500">Catat & beri tahu admin, tanpa tindakan.</div></button>
          <button onClick={() => setMode('enforce')} disabled={!group.isAdmin} className={`rounded-xl p-3 text-left text-sm ring-1 disabled:opacity-40 ${mode === 'enforce' ? 'bg-emerald-50 ring-emerald-400' : 'ring-slate-200'}`}><b>Tindak</b><div className="text-xs text-slate-500">{group.isAdmin ? 'Hapus/peringatkan/keluarkan otomatis.' : 'Butuh nomor Anda sebagai admin grup.'}</div></button>
        </div>
        {row('links', <>Domain yang diizinkan (pisahkan koma): <input className="input mt-1 text-xs" value={(r.links?.allowDomains ?? []).join(', ')} onChange={(e) => set('links', { allowDomains: e.target.value.split(/[\s,]+/).filter(Boolean) })} placeholder="tokosaya.com, youtube.com" /></>)}
        {row('repeat', <>Pesan sama lebih dari <input type="number" min={1} className="input inline w-16 py-0.5 text-xs" value={r.repeat?.maxSame} onChange={(e) => set('repeat', { maxSame: Number(e.target.value) })} /> kali dalam <input type="number" min={1} className="input inline w-16 py-0.5 text-xs" value={r.repeat?.windowMinutes} onChange={(e) => set('repeat', { windowMinutes: Number(e.target.value) })} /> menit</>)}
        {row('flood', <>Lebih dari <input type="number" min={3} className="input inline w-16 py-0.5 text-xs" value={r.flood?.perMinute} onChange={(e) => set('flood', { perMinute: Number(e.target.value) })} /> pesan per menit dari satu anggota</>)}
        {row('forwarded')}
        {row('keywords', <>Kata/frasa (pisahkan koma): <input className="input mt-1 text-xs" value={(r.keywords?.words ?? []).join(', ')} onChange={(e) => set('keywords', { words: e.target.value.split(',').map((w) => w.trim()).filter(Boolean) })} /></>)}
        {row('profanity', <>Memakai daftar kata kasar bawaan + kata kustom workspace (tanpa AI). Ambang & tindakan: Pengaturan → Konfigurasi → Filter kata kasar. Kata ambigu/nama tempat dapat dikecualikan di Pengaturan → Kata kasar.</>)}
        {row('newMember', <>Anggota yang bergabung kurang dari <input type="number" min={1} className="input inline w-16 py-0.5 text-xs" value={r.newMember?.hours} onChange={(e) => set('newMember', { hours: Number(e.target.value) })} /> jam tidak boleh mengirim tautan/media/terusan</>)}
        {mode === 'enforce' && (
          <div className="rounded-xl p-3 ring-1 ring-slate-200">
            <div className="label">Tindakan saat melanggar</div>
            {(['delete', 'warn', 'remove'] as const).map((a) => (
              <label key={a} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={actions.includes(a)} onChange={() => setActions(actions.includes(a) ? actions.filter((x) => x !== a) : [...actions, a])} /> {a === 'delete' ? 'Hapus pesan untuk semua' : a === 'warn' ? 'Kirim peringatan (mention)' : 'Keluarkan setelah 3 pelanggaran dalam 24 jam'}</label>
            ))}
            {actions.includes('warn') && <input className="input mt-2 text-sm" value={warning} onChange={(e) => setWarning(e.target.value)} />}
          </div>
        )}
        <div><label className="label">Whitelist nomor (tidak pernah ditindak)</label><input className="input" value={whitelist} onChange={(e) => setWhitelist(e.target.value)} placeholder="62812…, 62813…" /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Aktif</label>
        <div className="flex gap-2">
          {rule && <button className="btn-danger" onClick={() => confirm('Hapus aturan grup ini?') && del.mutate()}>Hapus</button>}
          <button className="btn-primary flex-1" disabled={save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}
