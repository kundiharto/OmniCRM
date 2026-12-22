import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Shield, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, type Channel } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { PageSkeleton } from '../components/ui';

const info = (t: string) => useUi.getState().toast(t, 'info');

interface Gk { enabled: boolean; threshold: number; dmAction: 'quarantine' | 'quarantine_block'; groupProtection: boolean; groupActions: ('delete' | 'warn' | 'kick')[]; warnDeleteAfterSec: number; warnText: string }
interface Rule { id: string; kind: 'keyword' | 'regex'; pattern: string; weight: number; note: string | null; active: boolean; hits: number }
interface Feed { id: string; name: string; url: string; builtin: boolean; enabled: boolean; licenseNote: string | null; lastSyncAt: string | null; domainCount: number; lastError: string | null; hasSecret: boolean; needsSecret: boolean }
interface ListRow { id: string; kind: 'block_sender' | 'block_domain' | 'allow_sender'; value: string; reason: string | null; createdAt: string }
interface Overview { rules: Rule[]; feeds: Feed[]; lists: ListRow[]; threatDomains: number; defaults: Gk }
interface SpamEvent { id: string; channelId: string; sender: string; senderName: string | null; groupJid: string | null; score: number; signals: { code: string; points: number; detail?: string }[]; actions: { action: string; status: string; error?: string }[]; excerpt: string | null; status: string; createdAt: string }

const SIGNAL: Record<string, string> = {
  blacklist_sender: 'Pengirim di blacklist', blacklist_domain: 'Domain di blacklist', dangerous_file: 'Berkas berbahaya', mass_forward: 'Terusan massal + tautan/nomor', mass_forward_plain: 'Terusan massal',
  threat_feed: 'Domain threat feed', risky_tld: 'TLD berisiko', shortener: 'Pemendek tautan', invite_link: 'Tautan undangan grup', flood: 'Banjir pesan', cross_number_duplicate: 'Sama ke beberapa nomor', rule_keyword: 'Kata kunci', rule_regex: 'Regex',
};
const ACTION: Record<string, string> = { quarantine: 'Karantina', block: 'Blokir', delete: 'Hapus', warn: 'Peringatan', kick: 'Keluarkan', logged: 'Dicatat' };
const LIST_LABEL = { block_sender: 'Blacklist pengirim', block_domain: 'Blacklist domain', allow_sender: 'Whitelist pengirim' };

export function SpamShieldTab() {
  const qc = useQueryClient();
  const ov = useQuery({ queryKey: ['spam-overview'], queryFn: () => api<Overview>('/spam/overview') });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const events = useQuery({ queryKey: ['spam-events'], queryFn: () => api<SpamEvent[]>('/spam/events'), refetchInterval: 10_000 });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['spam-overview'] });
  const [tab, setTab] = useState<'settings' | 'rules' | 'feeds' | 'lists' | 'log'>('settings');
  if (!ov.data) return <PageSkeleton />;
  const d = ov.data;
  const chName = (id: string) => channels.data?.find((c) => c.id === id)?.name ?? '';
  const pill = (k: typeof tab, l: string) => <button key={k} onClick={() => setTab(k)} className={`rounded-full px-3 py-1 text-sm ${tab === k ? 'chip-on' : 'chip-off'}`}>{l}</button>;
  return (
    <>
      <h1 className="flex items-center gap-2 text-xl font-semibold"><Shield size={20} className="text-emerald-600" /> Anti-Spam Shield</h1>
      <p className="mb-4 text-sm text-slate-500">Penyaring pesan masuk sebelum Inbox & AI — 100% berbasis aturan (tanpa AI), di bawah 5 ms per pesan. Spam pribadi masuk folder <b>🛡 Spam</b> di Inbox (tidak di-assign, tidak dihitung SLA); spam grup dihapus/diperingatkan/dikeluarkan bila nomor Anda admin.</p>
      <div className="mb-5 flex flex-wrap gap-2">
        {pill('settings', 'Pengaturan & uji')}
        {pill('rules', `Kata kunci & regex (${d.rules.length})`)}
        {pill('feeds', `Threat feed (${d.threatDomains.toLocaleString('id-ID')} domain)`)}
        {pill('lists', `Blacklist/whitelist (${d.lists.length})`)}
        {pill('log', 'Log karantina')}
      </div>
      {tab === 'settings' && <SettingsPanel channels={(channels.data ?? []).filter((c) => c.type !== 'simulator' || true)} defaults={d.defaults} />}
      {tab === 'rules' && <RulesPanel rules={d.rules} onChange={refresh} />}
      {tab === 'feeds' && <FeedsPanel feeds={d.feeds} total={d.threatDomains} onChange={refresh} />}
      {tab === 'lists' && <ListsPanel lists={d.lists} onChange={refresh} />}
      {tab === 'log' && (
        <div className="space-y-2">
          {!events.data?.length && <p className="text-sm text-slate-400">Belum ada pesan yang ditahan.</p>}
          {events.data?.map((e) => (
            <div key={e.id} className={`rounded-xl p-3 text-sm ring-1 ring-slate-200 ${e.status === 'restored' ? 'opacity-50' : ''}`}>
              <div className="flex items-center gap-2">
                <b>{e.senderName ?? e.sender}</b><span className="text-xs text-slate-400">{e.sender} · {chName(e.channelId)}{e.groupJid ? ' · grup' : ''} · {new Date(e.createdAt).toLocaleString('id-ID')}</span>
                <span className={`ml-auto rounded-full px-2 py-0.5 text-xs ${e.score >= 100 ? 'tone-red' : 'tone-amber'}`}>skor {e.score}</span>
                {e.status === 'restored' ? <span className="text-xs text-emerald-700">dipulihkan</span> : <button className="btn-outline px-2 py-0.5 text-xs" onClick={() => void api(`/spam/events/${e.id}/restore`, { method: 'POST' }).then(() => (info('Dipulihkan & di-whitelist'), void events.refetch(), refresh())).catch(toastError)}>Pulihkan & whitelist</button>}
              </div>
              {e.excerpt && <p className="mt-1 line-clamp-2 text-slate-600">{e.excerpt}</p>}
              <div className="mt-1 flex flex-wrap gap-1 text-[11px]">
                {e.signals.map((s, i) => <span key={i} className="rounded bg-slate-100 px-1.5 py-0.5" title={s.detail}>{SIGNAL[s.code] ?? s.code} +{s.points}</span>)}
                {e.actions.map((a, i) => <span key={`a${i}`} className={`rounded px-1.5 py-0.5 ${a.status === 'done' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`} title={a.error}>{ACTION[a.action] ?? a.action}{a.status !== 'done' ? ` (${a.status})` : ''}</span>)}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function SettingsPanel({ channels, defaults }: { channels: Channel[]; defaults: Gk }) {
  const qc = useQueryClient();
  const [testCh, setTestCh] = useState('');
  const [t, setT] = useState({ text: '', forwardingScore: 0, fileName: '' });
  const test = useMutation({ mutationFn: () => api<{ normalized: string; score: number; spam: boolean; ms: number; signals: { code: string; points: number; detail?: string }[]; threshold: number }>('/spam/test', { body: { channelId: testCh || channels[0]?.id, text: t.text, forwardingScore: t.forwardingScore, fileName: t.fileName || undefined } }), onError: toastError });
  const save = useMutation({
    mutationFn: (p: { ch: Channel; gk: Gk }) => api(`/channels/${p.ch.id}`, { method: 'PATCH', body: { settings: { gatekeeper: p.gk } } }),
    onSuccess: () => (info('Tersimpan'), void qc.invalidateQueries({ queryKey: ['channels'] })),
    onError: toastError,
  });
  return (
    <div className="space-y-4">
      {channels.map((ch) => {
        const gk: Gk = { ...defaults, ...((ch.settings as { gatekeeper?: Partial<Gk> }).gatekeeper ?? {}) };
        const set = (patch: Partial<Gk>) => save.mutate({ ch, gk: { ...gk, ...patch } });
        const isWa = ch.type === 'wa_baileys';
        return (
          <div key={ch.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
            <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={gk.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {ch.name} <span className="text-xs font-normal text-slate-400">{ch.type}</span></label>
            {gk.enabled && (
              <div className="mt-3 grid gap-3 pl-6 text-sm md:grid-cols-2">
                <div><label className="label">Ambang skor spam: {gk.threshold}</label><input type="range" min={30} max={100} step={5} value={gk.threshold} onChange={(e) => set({ threshold: Number(e.target.value) })} className="w-full" /><p className="text-xs text-slate-400">Lebih rendah = lebih ketat. Sinyal keras (berkas berbahaya, threat feed, blacklist) selalu 100.</p></div>
                <div><label className="label">Chat pribadi</label>
                  <select className="input" value={gk.dmAction} onChange={(e) => set({ dmAction: e.target.value as Gk['dmAction'] })}>
                    <option value="quarantine">Karantina saja</option>
                    {isWa && <option value="quarantine_block">Karantina + blokir pengirim di WhatsApp</option>}
                  </select>
                </div>
                {isWa && (
                  <div className="md:col-span-2">
                    <label className="flex items-center gap-2"><input type="checkbox" checked={gk.groupProtection} onChange={(e) => set({ groupProtection: e.target.checked })} /> Lindungi grup tempat nomor ini admin</label>
                    {gk.groupProtection && (
                      <div className="mt-2 flex flex-wrap items-center gap-3 pl-6">
                        {(['delete', 'warn', 'kick'] as const).map((a) => <label key={a} className="flex items-center gap-1"><input type="checkbox" checked={gk.groupActions.includes(a)} onChange={() => set({ groupActions: gk.groupActions.includes(a) ? gk.groupActions.filter((x) => x !== a) : [...gk.groupActions, a] })} /> {a === 'delete' ? 'Hapus pesan' : a === 'warn' ? 'Peringatan' : 'Keluarkan (berkas berbahaya/phishing atau pelanggaran ke-2)'}</label>)}
                        {gk.groupActions.includes('warn') && <label className="flex items-center gap-1 text-xs">Hapus peringatan setelah <input type="number" min={0} max={3600} className="input w-20 py-0.5" value={gk.warnDeleteAfterSec} onChange={(e) => set({ warnDeleteAfterSec: Number(e.target.value) })} /> dtk</label>}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      <div className="rounded-2xl bg-slate-50 p-4">
        <h3 className="mb-2 font-semibold">Uji pesan</h3>
        <div className="grid gap-2 md:grid-cols-3">
          <select className="input" value={testCh} onChange={(e) => setTestCh(e.target.value)}>{channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <input className="input" type="number" min={0} placeholder="Skor terusan" value={t.forwardingScore} onChange={(e) => setT({ ...t, forwardingScore: Number(e.target.value) })} title="forwardingScore (≥5 = sering diteruskan)" />
          <input className="input" placeholder="Nama berkas (mis. hadiah.apk)" value={t.fileName} onChange={(e) => setT({ ...t, fileName: e.target.value })} />
        </div>
        <textarea className="input mt-2" rows={3} placeholder="Tempel contoh pesan spam, mis. 'D.A.F.T.A.R s l o t g4c0r di bit.ly/xxx'" value={t.text} onChange={(e) => setT({ ...t, text: e.target.value })} />
        <button className="btn-primary mt-2" disabled={(!t.text && !t.fileName) || test.isPending} onClick={() => test.mutate()}>Uji</button>
        {test.data && (
          <div className="mt-3 rounded-xl bg-white p-3 text-sm ring-1 ring-slate-200">
            <div className="flex items-center gap-2"><b className={test.data.spam ? 'text-red-600' : 'text-emerald-700'}>{test.data.spam ? 'SPAM' : 'Lolos'}</b> skor {test.data.score} / ambang {test.data.threshold} · {test.data.ms} ms</div>
            <div className="mt-1 text-xs text-slate-500">Teks ternormalisasi: <code>{test.data.normalized || '—'}</code></div>
            <div className="mt-1 flex flex-wrap gap-1 text-xs">{test.data.signals.map((s, i) => <span key={i} className="rounded bg-slate-100 px-1.5 py-0.5">{SIGNAL[s.code] ?? s.code} +{s.points}{s.detail ? ` · ${s.detail}` : ''}</span>)}</div>
          </div>
        )}
      </div>
    </div>
  );
}

function RulesPanel({ rules, onChange }: { rules: Rule[]; onChange: () => void }) {
  const [f, setF] = useState({ kind: 'keyword' as 'keyword' | 'regex', pattern: '', weight: 60, note: '' });
  const add = useMutation({ mutationFn: () => api('/spam/rules', { body: { ...f, note: f.note || undefined } }), onSuccess: () => (setF({ ...f, pattern: '', note: '' }), onChange()), onError: toastError });
  const upd = useMutation({ mutationFn: (p: { id: string; body: Partial<Rule> }) => api(`/spam/rules/${p.id}`, { method: 'PATCH', body: p.body }), onSuccess: onChange, onError: toastError });
  const del = useMutation({ mutationFn: (id: string) => api(`/spam/rules/${id}`, { method: 'DELETE' }), onSuccess: onChange });
  return (
    <>
      <p className="mb-3 text-sm text-slate-500">Dicocokkan pada teks <b>yang sudah dinormalisasi</b> (huruf kecil, tanpa samaran: "J.U.D.O.L"→"judol", "g4c0r"→"gacor", huruf fancy→biasa). Perubahan berlaku tanpa restart.</p>
      <div className="mb-4 flex flex-wrap gap-2 rounded-2xl bg-slate-50 p-3">
        <select className="input w-32" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as 'keyword' | 'regex' })}><option value="keyword">Kata kunci</option><option value="regex">Regex</option></select>
        <input className="input min-w-60 flex-1 font-mono text-sm" placeholder={f.kind === 'keyword' ? 'slot gacor' : '\\b(depo|wd)\\s?\\d+(rb|k)\\b'} value={f.pattern} onChange={(e) => setF({ ...f, pattern: e.target.value })} />
        <label className="flex items-center gap-1 text-xs">Bobot <input type="number" min={5} max={100} className="input w-20" value={f.weight} onChange={(e) => setF({ ...f, weight: Number(e.target.value) })} /></label>
        <input className="input w-48" placeholder="Catatan" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        <button className="btn-primary" disabled={f.pattern.length < 2 || add.isPending} onClick={() => add.mutate()}>Tambah</button>
      </div>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {!rules.length && <p className="p-3 text-sm text-slate-400">Belum ada aturan.</p>}
        {rules.map((r) => (
          <div key={r.id} className={`flex items-center gap-3 px-4 py-2 text-sm ${r.active ? '' : 'opacity-50'}`}>
            <span className="rounded bg-slate-100 px-1.5 text-[11px]">{r.kind === 'regex' ? 'regex' : 'kata'}</span>
            <code className="flex-1 truncate">{r.pattern}</code>
            {r.note && <span className="text-xs text-slate-400">{r.note}</span>}
            <span className="text-xs">+{r.weight}</span>
            <span className="text-xs text-slate-400">{r.hits}× kena</span>
            <input type="checkbox" checked={r.active} onChange={(e) => upd.mutate({ id: r.id, body: { active: e.target.checked } })} />
            <button className="text-slate-400 hover:text-red-600" onClick={() => del.mutate(r.id)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
    </>
  );
}

function FeedsPanel({ feeds, total, onChange }: { feeds: Feed[]; total: number; onChange: () => void }) {
  const [keyFor, setKeyFor] = useState<Record<string, string>>({});
  const [nf, setNf] = useState({ name: '', url: '' });
  const patch = useMutation({
    mutationFn: (p: { id: string; body: Record<string, unknown> }) => api<{ ok: boolean; error: string | null; domainCount: number }>(`/spam/feeds/${p.id}`, { method: 'PATCH', body: p.body }),
    onSuccess: (r) => (r.error ? toastError(new Error(`Sinkron gagal: ${r.error}`)) : info(`Tersinkron: ${r.domainCount.toLocaleString('id-ID')} domain`), onChange()),
    onError: toastError,
  });
  const add = useMutation({ mutationFn: () => api('/spam/feeds', { body: nf }), onSuccess: () => (setNf({ name: '', url: '' }), onChange()), onError: toastError });
  const sync = useMutation({ mutationFn: () => api('/spam/feeds/sync', { method: 'POST' }), onSuccess: () => (info('Sinkron selesai'), onChange()), onError: toastError });
  const del = useMutation({ mutationFn: (id: string) => api(`/spam/feeds/${id}`, { method: 'DELETE' }), onSuccess: onChange, onError: toastError });
  return (
    <>
      <div className="mb-3 flex items-center gap-3"><p className="flex-1 text-sm text-slate-500">Daftar domain berbahaya publik diunduh otomatis tiap 6 jam lewat lapisan keamanan jaringan, disimpan di Redis ({total.toLocaleString('id-ID')} domain aktif).</p><button className="btn-outline text-xs" disabled={sync.isPending} onClick={() => sync.mutate()}><RefreshCw size={12} className={sync.isPending ? 'animate-spin' : ''} /> Sinkron sekarang</button></div>
      <div className="space-y-3">
        {feeds.map((f) => (
          <div key={f.id} className="rounded-2xl p-4 text-sm ring-1 ring-slate-200">
            <div className="flex items-center gap-2">
              <input type="checkbox" checked={f.enabled} disabled={f.needsSecret && !f.hasSecret} onChange={(e) => patch.mutate({ id: f.id, body: { enabled: e.target.checked } })} />
              <b className="flex-1">{f.name}</b>
              <span className="text-xs text-slate-400">{f.domainCount.toLocaleString('id-ID')} domain{f.lastSyncAt ? ` · ${new Date(f.lastSyncAt).toLocaleString('id-ID')}` : ''}</span>
              {!f.builtin && <button className="text-slate-400 hover:text-red-600" onClick={() => del.mutate(f.id)}><Trash2 size={14} /></button>}
            </div>
            <code className="mt-1 block truncate text-xs text-slate-400">{f.url}</code>
            {f.licenseNote && <p className="mt-1 text-xs text-amber-700">{f.licenseNote}</p>}
            {f.lastError && <p className="mt-1 text-xs text-red-600">Terakhir gagal: {f.lastError}</p>}
            {f.needsSecret && (
              <div className="mt-2 flex gap-2">
                <input type="password" className="input text-xs" placeholder={f.hasSecret ? 'Auth-Key tersimpan (isi untuk mengganti)' : 'Tempel Auth-Key Anda'} value={keyFor[f.id] ?? ''} onChange={(e) => setKeyFor({ ...keyFor, [f.id]: e.target.value })} />
                <button className="btn-primary text-xs" disabled={(keyFor[f.id] ?? '').length < 8 || patch.isPending} onClick={() => (patch.mutate({ id: f.id, body: { authKey: keyFor[f.id] } }), setKeyFor({ ...keyFor, [f.id]: '' }))}>Simpan & sinkron</button>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2 rounded-2xl bg-slate-50 p-3">
        <input className="input w-56" placeholder="Nama feed" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
        <input className="input flex-1 font-mono text-xs" placeholder="https://… (hosts, daftar domain, atau daftar URL)" value={nf.url} onChange={(e) => setNf({ ...nf, url: e.target.value })} />
        <button className="btn-primary" disabled={!nf.name || !nf.url.startsWith('https://') || add.isPending} onClick={() => add.mutate()}>Tambah feed</button>
      </div>
      <p className="mt-2 text-xs text-slate-400">Pastikan Anda berhak memakai daftar yang ditambahkan (cek lisensinya).</p>
    </>
  );
}

function ListsPanel({ lists, onChange }: { lists: ListRow[]; onChange: () => void }) {
  const [kind, setKind] = useState<ListRow['kind']>('block_domain');
  const [vals, setVals] = useState('');
  const add = useMutation({ mutationFn: () => api('/spam/lists', { body: { kind, values: vals.split(/[\s,;]+/).filter((v) => v.length >= 3) } }), onSuccess: () => (setVals(''), onChange()), onError: toastError });
  const rm = useMutation({ mutationFn: (r: ListRow) => api('/spam/lists/remove', { body: { kind: r.kind, values: [r.value] } }), onSuccess: onChange });
  return (
    <>
      <p className="mb-3 text-sm text-slate-500">Berlaku untuk semua nomor di workspace. Pengirim yang pernah dibalas staf otomatis dianggap aman (whitelist otomatis).</p>
      <div className="mb-4 flex flex-wrap gap-2 rounded-2xl bg-slate-50 p-3">
        <select className="input w-52" value={kind} onChange={(e) => setKind(e.target.value as ListRow['kind'])}>{Object.entries(LIST_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input className="input flex-1" placeholder={kind === 'block_domain' ? 'contoh-judi.com, link-phishing.xyz' : '62812…, 62813…'} value={vals} onChange={(e) => setVals(e.target.value)} />
        <button className="btn-primary" disabled={!vals.trim() || add.isPending} onClick={() => add.mutate()}>Tambah</button>
      </div>
      {(['block_sender', 'block_domain', 'allow_sender'] as const).map((k) => (
        <div key={k} className="mb-4">
          <h3 className="mb-1 text-sm font-semibold">{LIST_LABEL[k]} ({lists.filter((l) => l.kind === k).length})</h3>
          <div className="flex flex-wrap gap-1.5">
            {lists.filter((l) => l.kind === k).map((l) => (
              <span key={l.id} className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${k === 'allow_sender' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`} title={l.reason ?? ''}>
                {l.value}<button onClick={() => rm.mutate(l)} className="opacity-60 hover:opacity-100">×</button>
              </span>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}
