import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Plug } from 'lucide-react';
import { useState } from 'react';
import type { ErpPanelConfig, ErpPanelConfigSaved, ErpTestResult } from '@omni/shared';
import { ActionHint } from '../components/ActionHint';
import { ERP_DRAFT_LABEL } from '../components/ErpPanel';
import { api } from '../lib/api';
import { toastError, useUi } from '../lib/store';

const info = (t: string) => useUi.getState().toast(t, 'info');
const copy = (t: string) => void navigator.clipboard.writeText(t).then(() => info('Disalin'));

/** Pengaturan → ClickERP (ADR-0051): alamat dan rahasia tanda tangan panel ERP di chat. */
export function ErpSettingsTab() {
  const q = useQuery({ queryKey: ['erp-conf'], queryFn: () => api<ErpPanelConfig>('/integrations/clickerp') });
  if (q.isError) return <ActionHint tone="error" actions={[{ label: 'Coba lagi', onClick: () => void q.refetch() }]}>{q.error.message}</ActionHint>;
  if (!q.data) return <p className="text-sm text-slate-500">Memuat…</p>;
  return (
    <>
      <h1 className="text-xl font-semibold">ClickERP</h1>
      <p className="mb-5 text-sm text-slate-500">Tampilkan tagihan, penawaran, dan inquiry pelanggan di samping chat. Data dibaca langsung dari ClickERP dengan hak tiap staf, dan tidak disimpan di Omni CRM. Persetujuan tetap di ClickERP.</p>
      <Connection key={`${q.data.baseUrl}${q.data.appUrl}`} c={q.data} />
    </>
  );
}

function Connection({ c }: { c: ErpPanelConfig }) {
  const qc = useQueryClient();
  const [baseUrl, setBaseUrl] = useState(c.baseUrl);
  const [appUrl, setAppUrl] = useState(c.appUrl);
  const fresh = qc.getQueryData<ErpPanelConfigSaved>(['erp-secret']);
  const [test, setTest] = useState<ErpTestResult | null>(null);
  const apply = (r: ErpPanelConfigSaved) => {
    const { secret, ...conf } = r;
    // Rahasia hanya di memori halaman ini, terpisah dari konfigurasi, dan hilang saat dimuat ulang.
    if (secret) qc.setQueryData(['erp-secret'], r);
    setTest(null);
    qc.setQueryData(['erp-conf'], conf);
    void qc.invalidateQueries({ queryKey: ['erp-status'] });
  };
  const save = useMutation({ mutationFn: (enabled: boolean) => api<ErpPanelConfigSaved>('/integrations/clickerp', { method: 'PUT', body: { baseUrl, appUrl, enabled } }), onSuccess: (r) => { apply(r); info('Tersimpan'); }, onError: toastError });
  const rotate = useMutation({ mutationFn: () => api<ErpPanelConfigSaved>('/integrations/clickerp/rotate', { method: 'POST', body: {} }), onSuccess: apply, onError: toastError });
  const check = useMutation({ mutationFn: () => api<ErpTestResult>('/integrations/clickerp/test', { method: 'POST', body: {} }), onSuccess: setTest, onError: toastError });
  const del = useMutation({ mutationFn: () => api('/integrations/clickerp', { method: 'DELETE' }), onSuccess: () => { qc.removeQueries({ queryKey: ['erp-secret'] }); void qc.invalidateQueries({ queryKey: ['erp-conf'] }); void qc.invalidateQueries({ queryKey: ['erp-status'] }); info('Sambungan dihapus'); }, onError: toastError });
  const busy = save.isPending || rotate.isPending || del.isPending;
  const moved = c.configured && baseUrl.trim().replace(/\/$/, '') !== c.baseUrl;

  return (
    <div className="card p-4">
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold"><Plug size={16} className="text-indigo-500" /> Sambungan {c.configured && <span className={`badge ${c.enabled ? 'tone-emerald' : 'tone-slate'}`}>{c.enabled ? 'Aktif' : 'Dimatikan'}</span>}</h2>
      <ol className="mb-4 list-decimal space-y-0.5 pl-5 text-xs text-slate-500">
        <li>Isi alamat server ClickERP, lalu simpan.</li>
        <li>Salin Client ID dan rahasia yang muncul ke server ClickERP.</li>
        <li>Di ClickERP, admin mapping memasangkan tiap akun Omni CRM dengan pengguna ClickERP.</li>
        <li>Tekan Uji koneksi. Setelah itu tombol ClickERP muncul di bagian atas setiap chat.</li>
      </ol>
      {!c.canManage && <ActionHint className="mb-4" actions={[]}>Hanya admin dengan akses penuh yang bisa mengubah sambungan ini, karena rahasianya bisa mewakili semua user.</ActionHint>}
      <fieldset disabled={!c.canManage || busy} className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="erp-base">Alamat server ClickERP</label>
          <input id="erp-base" className="input" type="url" placeholder="https://erp.contoh.co.id" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">{moved ? 'Mengganti alamat juga membuat rahasia baru.' : 'HTTPS, cukup sampai nama server.'}</p>
        </div>
        <div>
          <label className="label" htmlFor="erp-app">Alamat untuk browser (opsional)</label>
          <input id="erp-app" className="input" type="url" placeholder="Sama dengan alamat server" value={appUrl} onChange={(e) => setAppUrl(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">Isi bila staf membuka ClickERP lewat alamat lain.</p>
        </div>
      </fieldset>

      {fresh?.secret && fresh.clientId === c.clientId && (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3" role="status">
          <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-900"><KeyRound size={14} /> Salin sekarang. Rahasia ini hanya ditampilkan sekali.</p>
          {([['OMNICRM_PANEL_CLIENT_ID', fresh.clientId ?? ''], ['OMNICRM_PANEL_SECRET', fresh.secret]] as const).map(([name, value]) => (
            <div key={name} className="mb-1.5">
              <span className="label font-mono">{name}</span>
              <div className="flex gap-2"><code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1.5 text-xs">{value}</code><button type="button" className="btn-outline px-2 text-xs" onClick={() => copy(value)}><Copy size={13} /> Salin</button></div>
            </div>
          ))}
          <p className="text-xs text-amber-900">Simpan sebagai environment di server ClickERP. Siapa pun yang memegangnya bisa mewakili semua user di panel ini.</p>
        </div>
      )}
      {test && <TestResult r={test} />}

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {c.configured && c.canManage && (
          <>
            <button type="button" className="btn-ghost text-red-600" disabled={busy} onClick={() => confirm('Hapus sambungan ClickERP? Panel hilang dari semua chat, dan rahasianya tidak berlaku lagi.') && del.mutate()}>Hapus</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => confirm('Buat rahasia baru? Panel berhenti bekerja sampai rahasia baru dipasang di ClickERP.') && rotate.mutate()}>Ganti rahasia</button>
            <button type="button" className="btn-ghost" disabled={busy || moved} onClick={() => save.mutate(!c.enabled)}>{c.enabled ? 'Matikan panel' : 'Aktifkan panel'}</button>
          </>
        )}
        {c.configured && <button type="button" className="btn-outline" disabled={busy || check.isPending || moved} onClick={() => check.mutate()}>{check.isPending ? 'Menguji…' : 'Uji koneksi'}</button>}
        {c.canManage && <button type="button" className="btn-primary" disabled={busy || !baseUrl.trim()} onClick={() => save.mutate(c.configured ? c.enabled : true)}>Simpan</button>}
      </div>
    </div>
  );
}

function TestResult({ r }: { r: ErpTestResult }) {
  if (!r.ok) {
    return (
      <ActionHint tone="error" className="mt-4" actions={[]}>
        {r.problem === 'unavailable' ? 'ClickERP tidak menjawab dalam 5 detik. Periksa apakah servernya menyala dan bisa dijangkau dari server Omni CRM.'
          : r.problem === 'no_access' ? 'ClickERP menolak akun Anda. Periksa peran Anda di ClickERP.'
          : 'ClickERP menolak permintaan. Pastikan modul panelnya terpasang, rahasianya sama, dan alamatnya tidak dialihkan. Alamat internal harus terdaftar di ERP_PANEL_PRIVATE_HOSTS.'}
      </ActionHint>
    );
  }
  if (!r.mapped) return <ActionHint className="mt-4" actions={[]}>Sambungan berhasil, tetapi akun Anda belum dipetakan. Minta admin mapping di ClickERP memasangkannya bila Anda juga memakai panel ini.</ActionHint>;
  const parts = [r.views.includes('summary') && 'ringkasan dokumen', r.views.includes('sales') && 'penawaran dan inquiry', ...r.actions.map((a) => `buat ${ERP_DRAFT_LABEL[a]}`)].filter(Boolean);
  return <ActionHint tone="info" className="mt-4" actions={[]}>Berhasil. Anda dikenal sebagai <b>{r.userName ?? 'pengguna ClickERP'}</b>. Hak Anda: {parts.join(', ') || 'belum ada; minta admin ClickERP memeriksa peran Anda'}.</ActionHint>;
}
