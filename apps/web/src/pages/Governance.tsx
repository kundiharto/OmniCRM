import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../components/ui';
import { api, type Me, can } from '../lib/api';
import { toastError, useUi } from '../lib/store';

const info = (t: string) => useUi.getState().toast(t, 'info');
interface TrashRow { id: string; deletedAt: string; reason: string | null; by: string | null }
interface Trash {
  conversations: (TrashRow & { contactName: string | null; preview: string | null })[];
  messages: (TrashRow & { body: string | null; conversationId: string })[];
  contacts: (TrashRow & { name: string | null; phone: string | null; hasTransactions: boolean })[];
  settings: { trashRetentionDays: number; agentRevokeMinutes: number };
}

/** Konfirmasi ulang password untuk tindakan permanen (ADR-0023 §3). */
export function PasswordConfirm({ title, warning, needReason, onConfirm, onClose }: { title: string; warning: string; needReason?: boolean; onConfirm: (p: { password: string; reason?: string }) => Promise<unknown>; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-800">{warning}</p>
      {needReason && <textarea className="input mb-2" rows={2} placeholder="Alasan (wajib, tercatat di audit log)" value={reason} onChange={(e) => setReason(e.target.value)} />}
      <input type="password" className="input" placeholder="Masukkan ulang password Anda" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
      <button className="btn-danger mt-3 w-full" disabled={!password || (needReason && reason.trim().length < 5) || busy} onClick={async () => { setBusy(true); try { await onConfirm({ password, reason }); onClose(); } catch (err) { toastError(err); } finally { setBusy(false); } }}>
        Konfirmasi permanen
      </button>
    </Modal>
  );
}

export function TrashTab({ me }: { me: Me }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['trash'], queryFn: () => api<Trash>('/trash') });
  const [purge, setPurge] = useState<{ type: string; id: string; label: string } | null>(null);
  const admin = can(me, 'governance.trash_manage');
  const canPolicy = can(me, 'governance.settings');
  const refresh = () => void qc.invalidateQueries({ queryKey: ['trash'] });
  const restore = useMutation({ mutationFn: (p: { type: string; id: string }) => api(`/trash/${p.type}/${p.id}/restore`, { method: 'POST' }), onSuccess: () => (info('Dipulihkan'), refresh()), onError: toastError });
  const [s, setS] = useState<Trash['settings'] | null>(null);
  const settings = s ?? q.data?.settings;
  const saveSettings = useMutation({ mutationFn: () => api('/governance/settings', { method: 'PUT', body: settings }), onSuccess: () => info('Kebijakan disimpan'), onError: toastError });
  const d = q.data;
  const Row = ({ type, id, title, sub, row, blockPurge }: { type: string; id: string; title: string; sub?: string | null; row: TrashRow; blockPurge?: string }) => (
    <div className="flex items-start gap-3 px-4 py-2.5 text-sm">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{title}</div>
        {sub && <div className="truncate text-xs text-slate-500">{sub}</div>}
        <div className="text-xs text-slate-400">Dihapus {new Date(row.deletedAt).toLocaleString('id-ID')} oleh {row.by ?? 'sistem'} · alasan: {row.reason ?? '—'}</div>
      </div>
      {admin && <button className="btn-ghost px-2 py-1 text-xs" onClick={() => restore.mutate({ type, id })}><RotateCcw size={12} /> Pulihkan</button>}
      {admin && (blockPurge ? <span className="max-w-40 text-[11px] text-amber-700">{blockPurge}</span> : <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => setPurge({ type, id, label: title })}><Trash2 size={12} /> Hapus permanen</button>)}
    </div>
  );
  return (
    <>
      <h1 className="text-xl font-semibold">Sampah</h1>
      <p className="mb-4 text-sm text-slate-500">Pesan, percakapan, dan kontak yang dihapus lunak. {admin ? 'Admin dapat memulihkan atau menghapus permanen (dengan password).' : 'Hanya admin yang dapat memulihkan atau menghapus permanen.'} Semua tindakan tercatat di Audit Log.</p>
      {canPolicy && settings && (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-2xl bg-slate-50 p-4 text-sm">
          <label className="flex items-center gap-2">Kosongkan Sampah otomatis setelah <input type="number" min={1} max={3650} className="input w-20 py-1" value={settings.trashRetentionDays} onChange={(e) => setS({ ...settings, trashRetentionDays: Number(e.target.value) })} /> hari</label>
          <label className="flex items-center gap-2">Agent boleh menarik pesan ≤ <input type="number" min={0} max={2880} className="input w-20 py-1" value={settings.agentRevokeMinutes} onChange={(e) => setS({ ...settings, agentRevokeMinutes: Number(e.target.value) })} /> menit</label>
          <button className="btn-primary py-1" onClick={() => saveSettings.mutate()}>Simpan</button>
          <p className="w-full text-xs text-slate-500">Kontak yang punya pesanan/deal menang tidak dihapus permanen oleh retensi — otomatis dianonimkan agar laporan omzet tetap utuh.</p>
        </div>
      )}
      {d && (
        <div className="space-y-6">
          <section><h3 className="mb-1 font-semibold">Percakapan ({d.conversations.length})</h3><div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">{d.conversations.map((c) => <Row key={c.id} type="conversation" id={c.id} title={c.contactName ?? '(tanpa nama)'} sub={c.preview} row={c} />)}{!d.conversations.length && <p className="p-3 text-xs text-slate-400">Kosong</p>}</div></section>
          <section><h3 className="mb-1 font-semibold">Pesan ({d.messages.length})</h3><div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">{d.messages.map((m) => <Row key={m.id} type="message" id={m.id} title={m.body ?? '📎 Lampiran'} row={m} />)}{!d.messages.length && <p className="p-3 text-xs text-slate-400">Kosong</p>}</div></section>
          <section><h3 className="mb-1 font-semibold">Kontak ({d.contacts.length})</h3><div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">{d.contacts.map((c) => <Row key={c.id} type="contact" id={c.id} title={c.name ?? c.phone ?? '—'} sub={c.phone} row={c} blockPurge={c.hasTransactions ? 'Punya transaksi — gunakan Anonimkan di panel kontak' : undefined} />)}{!d.contacts.length && <p className="p-3 text-xs text-slate-400">Kosong</p>}</div></section>
        </div>
      )}
      {purge && <PasswordConfirm title={`Hapus permanen: ${purge.label}`} warning="Data akan dihapus selamanya dan tidak dapat dipulihkan. Jejaknya tetap tercatat di Audit Log." onClose={() => setPurge(null)} onConfirm={({ password }) => api(`/trash/${purge.type}/${purge.id}/purge`, { body: { password } }).then(() => (info('Dihapus permanen'), refresh()))} />}
    </>
  );
}

interface AuditRow { id: string; actorName: string | null; actorRole: string | null; action: string; targetType: string; targetId: string | null; reason: string | null; meta: Record<string, unknown>; ip: string | null; createdAt: string }
const ACTION_LABEL: Record<string, string> = {
  'message.revoke': 'Tarik pesan', 'message.trash': 'Pesan ke Sampah', 'message.restore': 'Pulihkan pesan', 'message.purge': 'Hapus permanen pesan',
  'conversation.trash': 'Percakapan ke Sampah', 'conversation.restore': 'Pulihkan percakapan', 'conversation.purge': 'Hapus permanen percakapan',
  'contact.trash': 'Kontak ke Sampah', 'contact.restore': 'Pulihkan kontak', 'contact.purge': 'Hapus permanen kontak', 'contact.anonymize': 'Anonimkan kontak',
  'retention.purge': 'Retensi otomatis', 'governance.settings': 'Ubah kebijakan', 'user.update': 'Ubah pengguna', 'api_key.create': 'Buat API key', 'api_key.revoke': 'Cabut API key',
  'order.cancel_paid': 'Batalkan pesanan terbayar', 'deal.delete': 'Hapus deal', 'lifecycle.approve': 'Setujui pesan otomasi',
};

export function AuditTab() {
  const [action, setAction] = useState('');
  const q = useQuery({ queryKey: ['audit', action], queryFn: () => api<AuditRow[]>(`/audit-logs${action ? `?action=${encodeURIComponent(action)}` : ''}`) });
  return (
    <>
      <h1 className="flex items-center gap-2 text-xl font-semibold"><ShieldCheck size={20} className="text-emerald-600" /> Audit Log</h1>
      <p className="mb-4 text-sm text-slate-500">Catatan permanen aksi sensitif. Tidak dapat diubah atau dihapus oleh siapa pun — dijaga di level database.</p>
      <div className="mb-3 flex flex-wrap gap-1">
        {['', 'message.', 'conversation.', 'contact.', 'retention.', 'user.', 'api_key.', 'order.', 'governance.'].map((a) => <button key={a} onClick={() => setAction(a)} className={`rounded-full px-3 py-1 text-xs ${action === a ? 'chip-on' : 'chip-off'}`}>{a ? a.replace('.', '').replace('_', ' ') : 'Semua'}</button>)}
      </div>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-left text-slate-500"><tr><th className="px-3 py-2">Waktu</th><th>Aktor</th><th>Aksi</th><th>Target</th><th>Alasan</th><th>Detail</th></tr></thead>
          <tbody>
            {q.data?.map((r) => (
              <tr key={r.id} className="border-t border-slate-100 align-top">
                <td className="px-3 py-1.5 text-slate-400">{new Date(r.createdAt).toLocaleString('id-ID')}</td>
                <td>{r.actorName ?? '—'} <span className="text-slate-400">{r.actorRole}</span></td>
                <td className="font-medium">{ACTION_LABEL[r.action] ?? r.action}</td>
                <td className="font-mono text-[10px] text-slate-500">{r.targetType}:{r.targetId?.slice(0, 8)}</td>
                <td className="max-w-48 truncate" title={r.reason ?? ''}>{r.reason ?? ''}</td>
                <td className="max-w-64 truncate font-mono text-[10px] text-slate-400" title={JSON.stringify(r.meta)}>{Object.keys(r.meta).length ? JSON.stringify(r.meta) : ''}{r.ip ? ` · ${r.ip}` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!q.data?.length && <p className="p-4 text-center text-sm text-slate-400">Belum ada catatan.</p>}
      </div>
    </>
  );
}
