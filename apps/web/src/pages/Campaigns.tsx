import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, CheckSquare, CircleDot, Filter, HeartHandshake, Loader2, Megaphone, Pause, Play, Plus, Repeat, Trash2, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useSearchParams } from 'react-router-dom';
import { hint, renderVariables } from '@omni/shared';
import { ApprovalTab, LifecycleTab, SegmentModal, SegmentsTab } from './Lifecycle';
import { ActionHint, HintActions, LinkedText, useDeepLink } from '../components/ActionHint';
import { ChannelBadge, Empty, ListSkeleton, Modal } from '../components/ui';
import { RegionPicker } from '../components/AddressFields';
import { api, fileUrl, uploadFile, type Canned, type Channel, type LeadStatus, type MessageTemplate, type Tag } from '../lib/api';
import { toastError, useUi } from '../lib/store';
import { parseCsv, readTableFile } from '../lib/tabular';
import type { Attachment } from '@omni/shared';

const info = (t: string) => useUi.getState().toast(t, 'info');
type Stats = { total?: number; pending?: number; sent?: number; skipped?: number; failed?: number; delivered?: number; read?: number };
interface CampaignRow { id: string; name: string; channelId: string; category: string; status: string; statusReason: string | null; body: string; scheduledAt: string | null; startedAt: string | null; completedAt: string | null; createdAt: string; stats: Stats; dailyCap: number; minDelaySec: number; maxDelaySec: number }

const STATUS: Record<string, [string, string]> = {
  draft: ['Draft', 'tone-slate'],
  scheduled: ['Terjadwal', 'tone-sky'],
  running: ['Berjalan', 'tone-emerald'],
  paused: ['Dijeda', 'tone-amber'],
  completed: ['Selesai', 'tone-slate'],
  cancelled: ['Dibatalkan', 'tone-red'],
};
const SKIP: Record<string, string> = { opted_out: 'Berhenti berlangganan (STOP)', hard_dnc: 'Berhenti dari semua pesan otomatis', no_consent: 'Belum setuju promosi', frequency_cap: 'Batas frekuensi mingguan', not_on_whatsapp: 'Tidak terdaftar di WhatsApp', duplicate: 'Duplikat', invalid_address: 'Nomor/email tidak valid' };

export function CampaignsPage() {
  const tab = ({ isActive }: { isActive: boolean }) => `nav-item ${isActive ? 'nav-item-on' : 'nav-item-off'}`;
  return (
    <div className="module">
      <aside className="subnav">
        <h2 className="flex items-center gap-2 px-3 pb-2 pt-1 text-lg font-semibold"><Megaphone size={18} className="text-indigo-500" /> Kampanye</h2>
        <NavLink to="/campaigns/blasts" className={tab}><Megaphone size={16} /> Blast</NavLink>
        <NavLink to="/campaigns/calendar" className={tab}><CalendarDays size={16} /> Kalender</NavLink>
        <NavLink to="/campaigns/sequences" className={tab}><Repeat size={16} /> Follow-up sequence</NavLink>
        <NavLink to="/campaigns/status" className={tab}><CircleDot size={16} /> Status WhatsApp</NavLink>
        <NavLink to="/campaigns/lifecycle" className={tab}><HeartHandshake size={16} /> Otomasi siklus hidup</NavLink>
        <NavLink to="/campaigns/approvals" className={tab}><CheckSquare size={16} /> Antrean persetujuan</NavLink>
        <NavLink to="/campaigns/segments" className={tab}><Filter size={16} /> Segmen</NavLink>
        <p className="px-3 pt-4 text-[11px] leading-relaxed text-slate-400">Pesan promosi hanya dikirim ke kontak yang setuju (opt-in). STOP menghentikan semua kiriman. <LinkedText text="Template pesan dikelola di Pengaturan → Template Balasan dan dipakai bersama Inbox." /></p>
      </aside>
      <div className="module-body">
        <div className="page mx-auto max-w-5xl">
          <Routes>
            <Route index element={<Navigate to="/campaigns/blasts" replace />} />
            <Route path="*" element={<Navigate to="/campaigns/blasts" replace />} />
            <Route path="blasts" element={<BlastsTab />} />
            <Route path="calendar" element={<CalendarTab />} />
            <Route path="sequences" element={<SequencesTab />} />
            <Route path="status" element={<StatusTab />} />
            <Route path="lifecycle" element={<LifecycleTab />} />
            <Route path="approvals" element={<ApprovalTab />} />
            <Route path="segments" element={<SegmentsTab />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

// ── Blast ────────────────────────────────────────────────────────────────────
function BlastsTab() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['campaigns'], queryFn: () => api<CampaignRow[]>('/campaigns'), refetchInterval: 5000 });
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const [wizard, setWizard] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [search, setSearch] = useSearchParams();
  const linked = search.get('campaign'); // tautan dari notifikasi kampanye
  useEffect(() => {
    if (!linked) return;
    setDetail(linked);
    setSearch((p) => (p.delete('campaign'), p), { replace: true });
  }, [linked, setSearch]);
  useDeepLink('new-blast', () => setWizard(true));
  const act = useMutation({ mutationFn: (p: { id: string; a: string }) => api(`/campaigns/${p.id}/${p.a}`, { method: 'POST' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['campaigns'] }), onError: toastError });
  return (
    <>
      <div className="mb-6 flex items-start gap-3">
        <div className="flex-1"><h1 className="text-xl font-semibold">Blast pesan</h1><p className="text-sm text-slate-500">Kirim pesan massal dengan nama & variabel dinamis dari kontak, CSV, Excel, atau tabel tempel.</p></div>
        <button className="btn-primary" onClick={() => setWizard(true)}><Plus size={16} /> Blast baru</button>
      </div>
      {list.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {list.data?.length === 0 && <Empty icon={<Megaphone size={36} />} title="Belum ada kampanye" actions={channels.data && !channels.data.length ? hint('channel.none').actions : [{ label: 'Buat blast pertama', onClick: () => setWizard(true), perm: 'campaigns.manage' }]} />}
      <div className="space-y-3">
        {list.data?.map((c) => {
          const ch = channels.data?.find((x) => x.id === c.channelId);
          const st = c.stats;
          const done = (st.sent ?? 0) + (st.skipped ?? 0) + (st.failed ?? 0);
          return (
            <div key={c.id} className="rounded-2xl p-4 ring-1 ring-slate-200">
              <div className="flex items-center gap-2">
                <button className="text-left font-semibold hover:text-indigo-700" onClick={() => setDetail(c.id)}>{c.name}</button>
                <span className={`rounded-full px-2 py-0.5 text-[11px] ${STATUS[c.status]?.[1]}`}>{STATUS[c.status]?.[0]}</span>
                {ch && <span className="flex items-center gap-1 text-xs text-slate-400"><ChannelBadge type={ch.type} /> {ch.name}</span>}
                <span className="text-xs text-slate-400">{c.category === 'marketing' ? 'Promosi' : 'Transaksional'}</span>
                <div className="ml-auto flex gap-1">
                  {c.status === 'running' && <button className="btn-outline px-2 py-1 text-xs" onClick={() => act.mutate({ id: c.id, a: 'pause' })}><Pause size={12} /> Jeda</button>}
                  {c.status === 'paused' && <button className="btn-outline px-2 py-1 text-xs" onClick={() => act.mutate({ id: c.id, a: 'resume' })}><Play size={12} /> Lanjutkan</button>}
                  {['scheduled', 'running', 'paused', 'draft'].includes(c.status) && <button className="btn-ghost px-2 py-1 text-xs text-red-600" onClick={() => confirm('Batalkan kampanye?') && act.mutate({ id: c.id, a: 'cancel' })}>Batalkan</button>}
                </div>
              </div>
              {c.statusReason && <p className="mt-1 text-xs text-amber-700"><LinkedText text={c.statusReason} /></p>}
              {c.status === 'paused' && ch?.type === 'wa_baileys' && ch.connStatus !== 'connected' && <HintActions actions={hint('channel.wa_disconnected', { id: ch.id }).actions} className="mt-2" />}
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full bg-indigo-500 transition-all" style={{ width: `${st.total ? (done / st.total) * 100 : 0}%` }} />
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 text-xs text-slate-500">
                <span>{st.total ?? 0} penerima</span><span>✓ {st.sent ?? 0} terkirim</span><span>✓✓ {st.delivered ?? 0} sampai</span><span className="text-sky-600">{st.read ?? 0} dibaca</span>
                <span>{st.skipped ?? 0} dilewati</span><span className={st.failed ? 'text-red-600' : ''}>{st.failed ?? 0} gagal</span>
                <span className="ml-auto">{c.scheduledAt ? `Jadwal ${new Date(c.scheduledAt).toLocaleString('id-ID')}` : c.startedAt ? `Mulai ${new Date(c.startedAt).toLocaleString('id-ID')}` : ''}</span>
              </div>
            </div>
          );
        })}
      </div>
      {wizard && <CampaignWizard onClose={() => setWizard(false)} />}
      {detail && <CampaignDetail id={detail} onClose={() => setDetail(null)} />}
    </>
  );
}

type AudienceKind = 'contacts' | 'rows' | 'groups' | 'segment';

function CampaignWizard({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const usable = (channels.data ?? []).filter((c) => !['telegram', 'messenger', 'instagram'].includes(c.type));
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const statuses = useQuery({ queryKey: ['lead-statuses'], queryFn: () => api<LeadStatus[]>('/lead-statuses') });
  const canned = useQuery({ queryKey: ['canned'], queryFn: () => api<Canned[]>('/canned') });
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [channelId, setChannelId] = useState('');
  const ch = usable.find((c) => c.id === channelId) ?? usable[0];
  const [category, setCategory] = useState<'marketing' | 'transactional'>('marketing');
  const [kind, setKind] = useState<AudienceKind>('contacts');
  const [addingSegment, setAddingSegment] = useState(false);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [statusIds, setStatusIds] = useState<string[]>([]);
  const [regionCodes, setRegionCodes] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [paste, setPaste] = useState('');
  const [addrCol, setAddrCol] = useState('');
  const [nameCol, setNameCol] = useState('');
  const [attest, setAttest] = useState(false);
  const [groupSel, setGroupSel] = useState<{ jid: string; name: string }[]>([]);
  const [segmentId, setSegmentId] = useState('');
  const segs = useQuery({ queryKey: ['segments'], queryFn: () => api<{ id: string; name: string; count: number }[]>('/segments'), enabled: kind === 'segment' });
  const groups = useQuery({ queryKey: ['groups', ch?.id], queryFn: () => api<{ jid: string; subject: string; size: number; isAdmin: boolean }[]>(`/channels/${ch!.id}/groups`), enabled: kind === 'groups' && ch?.type === 'wa_baileys' });
  const [body, setBody] = useState('Halo {{nama}}, ');
  const [files, setFiles] = useState<Attachment[]>([]);
  const templates = useQuery({ queryKey: ['templates', ch?.id], queryFn: () => api<MessageTemplate[]>(`/channels/${ch!.id}/templates`), enabled: ch?.type === 'wa_cloud' });
  const [tplId, setTplId] = useState('');
  const [tplParams, setTplParams] = useState<string[]>([]);
  const [minDelay, setMinDelay] = useState(8);
  const [maxDelay, setMaxDelay] = useState(25);
  const [dailyCap, setDailyCap] = useState(200);
  const [quiet, setQuiet] = useState(true);
  const [when, setWhen] = useState('');

  const header = rows?.[0] ?? [];
  const objects = useMemo(() => (rows ? rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? '']))) : []), [rows]);
  const fieldKeys = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<{ key: string }[]>('/contact-fields'), staleTime: 60_000 }).data?.map((d) => d.key) ?? [];
  const vars = kind === 'rows' ? header.map((h) => h.toLowerCase().trim()) : kind === 'groups' ? ['grup'] : ['nama', 'telepon', 'email', 'perusahaan', ...fieldKeys];
  const sample = kind === 'rows' ? objects.slice(0, 3).map((o) => ({ nama: nameCol ? o[nameCol] : '', ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k.toLowerCase().trim(), v])) })) : kind === 'groups' ? groupSel.slice(0, 3).map((g) => ({ grup: g.name, nama: g.name })) : [{ nama: 'Dina', telepon: '62812…', email: '', perusahaan: '' }];
  const tpl = templates.data?.find((t) => t.id === tplId);
  const tplBody = tpl?.components.find((c) => c.type === 'BODY')?.text ?? '';
  const nParams = Math.max(0, ...Array.from(tplBody.matchAll(/\{\{(\d+)\}\}/g)).map((m) => Number(m[1])));

  const loadRows = (d: string[][]) => {
    if (d.length < 2) return useUi.getState().toast('Minimal baris judul + 1 baris data');
    setRows(d);
    const h = d[0]!;
    setAddrCol(h.find((x) => /hp|phone|telepon|nomor|wa|email/i.test(x)) ?? h[0]!);
    setNameCol(h.find((x) => /nama|name/i.test(x)) ?? '');
  };

  const create = useMutation({
    mutationFn: async () => {
      const audience =
        kind === 'segment' ? { type: 'segment', segmentId } : kind === 'contacts' ? { type: 'contacts', tagIds, leadStatusIds: statusIds, regionCodes } : kind === 'rows' ? { type: 'rows', rows: objects, addressColumn: addrCol, nameColumn: nameCol || undefined, consentAttestation: attest } : { type: 'groups', groups: groupSel };
      const c = await api<{ id: string; recipients: number }>('/campaigns', {
        body: { name, channelId: ch!.id, category, body, attachments: files, template: ch!.type === 'wa_cloud' ? { id: tplId, params: tplParams.slice(0, nParams) } : null, minDelaySec: minDelay, maxDelaySec: Math.max(minDelay, maxDelay), dailyCap, respectQuietHours: quiet, audience },
      });
      await api(`/campaigns/${c.id}/schedule`, { body: { scheduledAt: when ? new Date(when).toISOString() : null } });
      return c;
    },
    onSuccess: (c) => (info(`Kampanye dibuat untuk ${c.recipients} penerima`), void qc.invalidateQueries({ queryKey: ['campaigns'] }), onClose()),
    onError: toastError,
  });

  const canNext =
    step === 1 ? !!name && !!ch : step === 2 ? (kind === 'segment' ? !!segmentId : kind === 'contacts' ? true : kind === 'rows' ? !!rows && !!addrCol : groupSel.length > 0) : step === 3 ? (ch?.type === 'wa_cloud' ? !!tplId : !!body.trim() || files.length > 0) : true;

  return (
    <Modal title={`Blast baru — langkah ${step}/4`} onClose={onClose} width="max-w-3xl">
      <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
        {step === 1 && (
          <>
            <div><label className="label">Nama kampanye</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="mis. Promo Akhir Tahun" /></div>
            <div><label className="label">Kirim lewat</label>
              <div className="flex flex-wrap gap-1.5">{usable.map((c) => <button key={c.id} onClick={() => setChannelId(c.id)} className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs ring-1 ${ch?.id === c.id ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200'}`}><ChannelBadge type={c.type} /> {c.name}</button>)}</div>
              {channels.data && !usable.length && <ActionHint code="channel.none" onDone={onClose}>Belum ada channel yang bisa dipakai blast.</ActionHint>}
              {ch?.type === 'wa_baileys' && ch.connStatus !== 'connected' && <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} onDone={onClose} className="mt-2" />}
              {ch?.type === 'wa_baileys' && <p className="mt-1 text-xs text-amber-700">WhatsApp biasa (Baileys) adalah klien tidak resmi: blast berisiko membuat nomor dibatasi. Jeda acak, batas harian, dan penghentian otomatis tetap diterapkan. Untuk volume besar, pakai WhatsApp Cloud API.</p>}
            </div>
            <div><label className="label">Jenis pesan</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button onClick={() => setCategory('marketing')} className={`rounded-xl p-3 text-left text-sm ring-1 ${category === 'marketing' ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200'}`}><b>Promosi</b><div className="text-xs text-slate-500">Hanya ke kontak yang setuju (opt-in), jam tenang & batas frekuensi berlaku.</div></button>
                <button onClick={() => setCategory('transactional')} className={`rounded-xl p-3 text-left text-sm ring-1 ${category === 'transactional' ? 'bg-indigo-50 ring-indigo-400' : 'ring-slate-200'}`}><b>Transaksional</b><div className="text-xs text-slate-500">Tagihan, status pesanan, pengingat janji — bukan promosi.</div></button>
              </div>
            </div>
          </>
        )}
        {step === 2 && (
          <>
            <div className="flex gap-2">
              {(['contacts', 'segment', 'rows', ...(ch?.capabilities.groups ? ['groups'] : [])] as AudienceKind[]).map((k) => (
                <button key={k} onClick={() => setKind(k)} className={`rounded-full px-3 py-1 text-xs ${kind === k ? 'chip-on' : 'chip-off'}`}>{{ contacts: 'Kontak CRM', segment: 'Segmen', rows: 'CSV / Excel / tempel', groups: 'Grup WhatsApp' }[k]}</button>
              ))}
            </div>
            {kind === 'contacts' && (
              <div className="space-y-3">
                <div><label className="label">Filter tag (kosong = semua)</label><div className="flex flex-wrap gap-1">{tags.data?.map((t) => <button key={t.id} onClick={() => setTagIds(tagIds.includes(t.id) ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])} className={`rounded-full px-2 py-0.5 text-xs ${tagIds.includes(t.id) ? 'chip-on' : 'chip-off'}`}>{t.name}</button>)}</div></div>
                <div><label className="label">Filter status prospek</label><div className="flex flex-wrap gap-1">{statuses.data?.map((s) => <button key={s.id} onClick={() => setStatusIds(statusIds.includes(s.id) ? statusIds.filter((x) => x !== s.id) : [...statusIds, s.id])} className="rounded-full px-2 py-0.5 text-xs" style={statusIds.includes(s.id) ? { background: s.color, color: '#fff' } : { color: s.color, boxShadow: `inset 0 0 0 1px ${s.color}` }}>{s.name}</button>)}</div></div>
                <div><label className="label">Filter wilayah domisili (kosong = semua)</label><RegionPicker value={regionCodes} onChange={setRegionCodes} /></div>
                {category === 'marketing' && <p className="text-xs text-slate-500">Kontak yang belum setuju/berhenti otomatis dilewati saat pengiriman.</p>}
              </div>
            )}
            {kind === 'segment' && (
              <div className="space-y-1">
                {segs.data?.length === 0 && <ActionHint actions={[{ label: 'Buat segmen', onClick: () => setAddingSegment(true), perm: 'lifecycle.manage' }]}>Belum ada segmen.</ActionHint>}
                {addingSegment && <SegmentModal seg={null} onClose={() => setAddingSegment(false)} />}
                {segs.data?.map((sg) => <label key={sg.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50"><input type="radio" checked={segmentId === sg.id} onChange={() => setSegmentId(sg.id)} /> {sg.name} <span className="text-xs text-slate-400">{sg.count} kontak</span></label>)}
              </div>
            )}
            {kind === 'rows' && (!rows ? (
              <div className="space-y-3">
                <label className="flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed border-slate-200 p-5 text-sm text-slate-500 hover:border-indigo-300">
                  <Upload size={20} /> Pilih CSV atau Excel (.xlsx)
                  <input type="file" hidden accept=".csv,.xlsx,.txt" onChange={async (e) => { const f = e.target.files?.[0]; if (f) loadRows(await readTableFile(f).catch((err) => (toastError(err), []))); }} />
                </label>
                <textarea className="input font-mono text-xs" rows={4} placeholder={'Nama\tNo HP\tPaket\tTagihan\nDina\t08123…\tGold\tRp150.000'} value={paste} onChange={(e) => setPaste(e.target.value)} />
                <button className="btn-outline text-xs" disabled={!paste.trim()} onClick={() => loadRows(parseCsv(paste))}>Pakai tabel tempel</button>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm">{objects.length} baris · kolom: {header.join(', ')} <button className="ml-2 text-xs text-indigo-600" onClick={() => setRows(null)}>ganti</button></p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><label className="label">Kolom {ch?.type === 'email' ? 'email' : 'nomor'}</label><select className="input" value={addrCol} onChange={(e) => setAddrCol(e.target.value)}>{header.map((h) => <option key={h}>{h}</option>)}</select></div>
                  <div><label className="label">Kolom nama</label><select className="input" value={nameCol} onChange={(e) => setNameCol(e.target.value)}><option value="">—</option>{header.map((h) => <option key={h}>{h}</option>)}</select></div>
                </div>
                {category === 'marketing' && (
                  <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
                    <input type="checkbox" className="mt-0.5" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
                    Saya menyatakan semua penerima di daftar ini telah setuju menerima pesan promosi dari kami. Tanpa centang ini, penerima yang belum tercatat setuju akan dilewati. Penerima yang pernah STOP tetap dilewati.
                  </label>
                )}
              </div>
            ))}
            {kind === 'groups' && (
              <div className="max-h-72 space-y-1 overflow-y-auto">
                {groups.isLoading && <p className="text-sm text-slate-400"><Loader2 size={14} className="inline animate-spin" /> Memuat grup…</p>}
                {groups.data?.map((g) => {
                  const on = groupSel.some((x) => x.jid === g.jid);
                  return (
                    <label key={g.jid} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                      <input type="checkbox" checked={on} onChange={() => setGroupSel(on ? groupSel.filter((x) => x.jid !== g.jid) : [...groupSel, { jid: g.jid, name: g.subject }])} />
                      {g.subject} <span className="text-xs text-slate-400">{g.size} anggota{g.isAdmin ? ' · admin' : ''}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </>
        )}
        {step === 3 && (ch?.type === 'wa_cloud' ? (
          <div className="space-y-2">
            <label className="label">Template resmi (wajib untuk Cloud API)</label>
            <select className="input" value={tplId} onChange={(e) => (setTplId(e.target.value), setTplParams([]))}><option value="">— pilih —</option>{templates.data?.filter((t) => t.status === 'APPROVED').map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}</select>
            {Array.from({ length: nParams }, (_, i) => <input key={i} className="input" placeholder={`{{${i + 1}}} — boleh pakai variabel, mis. {{nama}}`} value={tplParams[i] ?? ''} onChange={(e) => setTplParams((p) => Object.assign([...p], { [i]: e.target.value }))} />)}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1 text-xs">Variabel: {vars.map((v) => <button key={v} className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-indigo-700" onClick={() => setBody(body + `{{${v}}}`)}>{`{{${v}}}`}</button>)}
              <select className="ml-auto rounded border border-slate-200 px-1 py-0.5" value="" onChange={(e) => { const t = canned.data?.find((x) => x.id === e.target.value); if (t) { setBody(t.body); setFiles((t as Canned & { attachments?: Attachment[] }).attachments ?? []); } }}>
                <option value="">Pakai template…</option>{canned.data?.map((t) => <option key={t.id} value={t.id}>/{t.shortcode}</option>)}
              </select>
            </div>
            <textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              {files.map((f) => <span key={f.key} className="flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-xs">{f.name}<button onClick={() => setFiles(files.filter((x) => x.key !== f.key))}><X size={12} /></button></span>)}
              <label className="btn-outline cursor-pointer px-2 py-1 text-xs"><Upload size={12} /> Lampiran<input type="file" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) try { setFiles([...files, await uploadFile(f)]); } catch (err) { toastError(err); } }} /></label>
            </div>
            {category === 'marketing' && !/stop/i.test(body) && <p className="text-xs text-amber-700">Saran: tambahkan "Balas STOP untuk berhenti" agar penerima mudah berhenti berlangganan.</p>}
          </div>
        ))}
        {step === 4 && (
          <div className="space-y-4">
            <div>
              <div className="label">Pratinjau</div>
              <div className="space-y-2">{sample.map((v, i) => <div key={i} className="whitespace-pre-wrap rounded-xl bg-emerald-50 p-3 text-sm ring-1 ring-emerald-100">{ch?.type === 'wa_cloud' ? renderVariables(tplBody.replace(/\{\{(\d+)\}\}/g, (_, n) => tplParams[Number(n) - 1] ?? ''), v) : renderVariables(body, v)}{files.length > 0 && <div className="mt-1 text-xs text-emerald-700">+ {files.length} lampiran</div>}</div>)}</div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label className="label">Jeda min (detik)</label><input type="number" min={3} className="input" value={minDelay} onChange={(e) => setMinDelay(Number(e.target.value))} /></div>
              <div><label className="label">Jeda maks (detik)</label><input type="number" min={3} className="input" value={maxDelay} onChange={(e) => setMaxDelay(Number(e.target.value))} /></div>
              <div><label className="label">Batas per hari (nomor ini)</label><input type="number" min={1} className="input" value={dailyCap} onChange={(e) => setDailyCap(Number(e.target.value))} /></div>
            </div>
            {category === 'marketing' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} /> Jangan kirim pukul 21.00–08.00</label>}
            <div><label className="label">Waktu kirim (kosong = sekarang)</label><input type="datetime-local" className="input w-64" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
          </div>
        )}
      </div>
      <div className="mt-4 flex gap-2">
        {step > 1 && <button className="btn-ghost" onClick={() => setStep(step - 1)}>← Kembali</button>}
        <span className="flex-1" />
        {step < 4 ? <button className="btn-primary" disabled={!canNext} onClick={() => setStep(step + 1)}>Lanjut →</button> : <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>{create.isPending && <Loader2 size={14} className="animate-spin" />} {when ? 'Jadwalkan' : 'Kirim sekarang'}</button>}
      </div>
    </Modal>
  );
}

function CampaignDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useQuery({ queryKey: ['campaign', id], queryFn: () => api<CampaignRow & { skipReasons: { reason: string; n: number }[]; recipients: { id: string; address: string; name: string | null; status: string; skipReason: string | null; error: string | null; delivery: string | null; sentAt: string | null }[] }>(`/campaigns/${id}`), refetchInterval: 4000 });
  if (!d.data) return null;
  const c = d.data;
  return (
    <Modal title={c.name} onClose={onClose} width="max-w-3xl">
      <div className="mb-3 grid grid-cols-3 gap-2 text-center sm:grid-cols-6">
        {(['total', 'sent', 'delivered', 'read', 'skipped', 'failed'] as const).map((k) => (
          <div key={k} className="rounded-xl bg-slate-50 p-2"><div className="text-lg font-semibold">{c.stats[k] ?? 0}</div><div className="text-[11px] text-slate-500">{{ total: 'Penerima', sent: 'Terkirim', delivered: 'Sampai', read: 'Dibaca', skipped: 'Dilewati', failed: 'Gagal' }[k]}</div></div>
        ))}
      </div>
      {c.skipReasons.length > 0 && <p className="mb-3 text-xs text-slate-500">Dilewati: {c.skipReasons.map((r) => `${SKIP[r.reason] ?? r.reason} (${r.n})`).join(' · ')}</p>}
      <div className="max-h-80 overflow-y-auto">
        <table className="w-full text-xs">
          <thead className="text-left text-slate-400"><tr><th>Penerima</th><th>Status</th><th>Pengiriman</th><th>Waktu</th></tr></thead>
          <tbody>{c.recipients.map((r) => (
            <tr key={r.id} className="border-t border-slate-100"><td className="py-1">{r.name ?? ''} <span className="text-slate-400">{r.address}</span></td><td>{r.status}{r.skipReason ? ` · ${SKIP[r.skipReason] ?? r.skipReason}` : ''}{r.error ? ` · ${r.error}` : ''}</td><td>{r.delivery ?? '—'}</td><td>{r.sentAt ? new Date(r.sentAt).toLocaleTimeString('id-ID') : ''}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </Modal>
  );
}

// ── Kalender ─────────────────────────────────────────────────────────────────
function CalendarTab() {
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; });
  const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const data = useQuery({ queryKey: ['calendar', month.toISOString()], queryFn: () => api<{ items: { type: string; id: string; title: string; at: string | null; status: string }[] }>(`/campaigns-calendar?from=${month.toISOString()}&to=${end.toISOString()}`) });
  const startPad = (month.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((startPad + days) / 7) * 7 }, (_, i) => i - startPad + 1);
  return (
    <>
      <div className="mb-4 flex items-center gap-3">
        <h1 className="text-xl font-semibold">Kalender pengiriman</h1>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <button className="btn-ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>←</button>
          {month.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}
          <button className="btn-ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>→</button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl bg-slate-200 text-xs">
        {['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => <div key={d} className="bg-slate-50 p-2 font-semibold text-slate-500">{d}</div>)}
        {cells.map((d, i) => {
          const items = d > 0 && d <= days ? (data.data?.items ?? []).filter((it) => it.at && new Date(it.at).getDate() === d && new Date(it.at).getMonth() === month.getMonth()) : [];
          return (
            <div key={i} className={`min-h-24 bg-white p-1.5 ${d < 1 || d > days ? 'bg-slate-50' : ''}`}>
              {d > 0 && d <= days && <div className="mb-1 text-slate-400">{d}</div>}
              {items.map((it) => (
                <div key={it.id} className={`mb-0.5 truncate rounded px-1 py-0.5 ${it.type === 'status' ? 'tone-emerald' : 'tone-indigo'}`} title={`${it.title} · ${STATUS[it.status]?.[0] ?? it.status}`}>
                  {new Date(it.at!).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} {it.type === 'status' ? '◉' : '📣'} {it.title}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ── Sequence ─────────────────────────────────────────────────────────────────
interface Sequence { id: string; name: string; channelId: string; category: string; steps: { delayHours: number; body: string }[]; stopOnReply: boolean; active: boolean; enrollments: Record<string, number> }
function SequencesTab() {
  const list = useQuery({ queryKey: ['sequences'], queryFn: () => api<Sequence[]>('/sequences') });
  const [editing, setEditing] = useState<Sequence | 'new' | null>(null);
  const [enrolling, setEnrolling] = useState<Sequence | null>(null);
  useDeepLink('new-sequence', () => setEditing('new'));
  return (
    <>
      <div className="mb-6 flex items-start gap-3">
        <div className="flex-1"><h1 className="text-xl font-semibold">Follow-up sequence</h1><p className="text-sm text-slate-500">Rangkaian pesan bertahap. Berhenti otomatis saat pelanggan membalas atau mengetik STOP.</p></div>
        <button className="btn-primary" onClick={() => setEditing('new')}><Plus size={16} /> Sequence</button>
      </div>
      {list.isLoading && <div className="card"><ListSkeleton rows={3} /></div>}
      {list.data?.length === 0 && <Empty icon={<Repeat size={36} />} title="Belum ada sequence" actions={[{ label: 'Buat sequence', onClick: () => setEditing('new'), perm: 'campaigns.manage' }]} />}
      <div className="space-y-3">
        {list.data?.map((s) => (
          <div key={s.id} className={`flex items-center gap-3 rounded-2xl p-4 ring-1 ring-slate-200 ${s.active ? '' : 'opacity-50'}`}>
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(s)}>
              <div className="font-semibold">{s.name}</div>
              <div className="text-xs text-slate-500">{s.steps.length} langkah · {s.steps.map((x) => (x.delayHours ? `+${x.delayHours}j` : 'langsung')).join(' → ')}</div>
              <div className="text-xs text-slate-400">aktif {s.enrollments.active ?? 0} · selesai {s.enrollments.completed ?? 0} · berhenti {s.enrollments.stopped ?? 0}</div>
            </button>
            <button className="btn-outline text-xs" onClick={() => setEnrolling(s)}>Daftarkan kontak</button>
          </div>
        ))}
      </div>
      {editing && <SequenceModal seq={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {enrolling && <EnrollModal seq={enrolling} onClose={() => setEnrolling(null)} />}
    </>
  );
}

function SequenceModal({ seq, onClose }: { seq: Sequence | null; onClose: () => void }) {
  const qc = useQueryClient();
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const [f, setF] = useState({ name: seq?.name ?? '', channelId: seq?.channelId ?? '', category: seq?.category ?? 'marketing', steps: seq?.steps ?? [{ delayHours: 24, body: 'Halo {{nama}}, ' }], stopOnReply: seq?.stopOnReply ?? true, active: seq?.active ?? true });
  const chId = f.channelId || channels.data?.find((c) => !['telegram', 'messenger', 'instagram'].includes(c.type))?.id || '';
  const done = () => (void qc.invalidateQueries({ queryKey: ['sequences'] }), onClose());
  const save = useMutation({ mutationFn: () => (seq ? api(`/sequences/${seq.id}`, { method: 'PUT', body: { ...f, channelId: chId } }) : api('/sequences', { body: { ...f, channelId: chId } })), onSuccess: done, onError: toastError });
  const del = useMutation({ mutationFn: () => api(`/sequences/${seq!.id}`, { method: 'DELETE' }), onSuccess: done, onError: toastError });
  return (
    <Modal title={seq ? 'Ubah sequence' : 'Sequence baru'} onClose={onClose} width="max-w-2xl">
      <div className="max-h-[70vh] space-y-3 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label className="label">Nama</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><label className="label">Channel</label><select className="input" value={chId} onChange={(e) => setF({ ...f, channelId: e.target.value })}>{channels.data?.filter((c) => !['telegram', 'messenger', 'instagram', 'wa_cloud'].includes(c.type)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        </div>
        {f.steps.map((s, i) => (
          <div key={i} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200">
            <div className="mb-1 flex items-center gap-2 text-xs"><b>Langkah {i + 1}</b> kirim setelah <input type="number" min={0} className="input w-20 py-0.5 text-xs" value={s.delayHours} onChange={(e) => setF({ ...f, steps: f.steps.map((x, j) => (j === i ? { ...x, delayHours: Number(e.target.value) } : x)) })} /> jam {i === 0 ? 'sejak didaftarkan' : 'dari langkah sebelumnya'}
              <button className="ml-auto text-slate-400 hover:text-red-600" onClick={() => setF({ ...f, steps: f.steps.filter((_, j) => j !== i) })}><Trash2 size={12} /></button></div>
            <textarea className="input text-sm" rows={3} value={s.body} onChange={(e) => setF({ ...f, steps: f.steps.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)) })} />
          </div>
        ))}
        <button className="btn-ghost text-xs" onClick={() => setF({ ...f, steps: [...f.steps, { delayHours: 48, body: '' }] })}><Plus size={12} /> Langkah</button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.stopOnReply} onChange={(e) => setF({ ...f, stopOnReply: e.target.checked })} /> Berhenti saat pelanggan membalas</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.category === 'marketing'} onChange={(e) => setF({ ...f, category: e.target.checked ? 'marketing' : 'transactional' })} /> Pesan promosi (hanya ke kontak opt-in)</label>
        <div className="flex gap-2">
          {seq && <button className="btn-danger" onClick={() => confirm('Hapus sequence?') && del.mutate()}><Trash2 size={14} /></button>}
          <button className="btn-primary flex-1" disabled={!f.name || !chId || !f.steps.length || save.isPending} onClick={() => save.mutate()}>Simpan</button>
        </div>
      </div>
    </Modal>
  );
}

function EnrollModal({ seq, onClose }: { seq: Sequence; onClose: () => void }) {
  const qc = useQueryClient();
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/tags') });
  const [tagId, setTagId] = useState('');
  const enroll = useMutation({
    mutationFn: async () => {
      const ids: string[] = [];
      for (let page = 1; page < 200; page++) {
        const r = await api<{ items: { id: string }[]; total: number; pageSize: number }>(`/contacts?tagId=${tagId}&page=${page}`);
        ids.push(...r.items.map((x) => x.id));
        if (page * r.pageSize >= r.total) break;
      }
      return api<{ enrolled: number }>(`/sequences/${seq.id}/enroll`, { body: { contactIds: ids.slice(0, 5000) } });
    },
    onSuccess: (r) => (info(`${r.enrolled} kontak didaftarkan`), void qc.invalidateQueries({ queryKey: ['sequences'] }), onClose()),
    onError: toastError,
  });
  return (
    <Modal title={`Daftarkan kontak ke "${seq.name}"`} onClose={onClose}>
      <label className="label">Kontak dengan tag</label>
      <select className="input" value={tagId} onChange={(e) => setTagId(e.target.value)}><option value="">— pilih tag —</option>{tags.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      {tags.data?.length === 0 && <ActionHint className="mt-2" onDone={onClose} actions={[{ label: 'Buka Kontak untuk menandai', to: '/contacts', perm: 'contacts.edit' }]}>Belum ada tag.</ActionHint>}
      <p className="mt-2 text-xs text-slate-500">Kontak juga dapat didaftarkan satu per satu lewat API. Kontak yang belum setuju promosi akan dihentikan otomatis.</p>
      <button className="btn-primary mt-3 w-full" disabled={!tagId || enroll.isPending} onClick={() => enroll.mutate()}>Daftarkan</button>
    </Modal>
  );
}

// ── Status WhatsApp ──────────────────────────────────────────────────────────
interface StatusPost { id: string; channelId: string; kind: string; text: string | null; backgroundColor: string | null; attachment: Attachment | null; scheduledAt: string | null; status: string; audienceCount: number | null; error: string | null; postedAt: string | null; createdAt: string }
function StatusTab() {
  const qc = useQueryClient();
  const channels = useQuery({ queryKey: ['channels'], queryFn: () => api<Channel[]>('/channels') });
  const wa = (channels.data ?? []).filter((c) => c.capabilities.status);
  const posts = useQuery({ queryKey: ['status-posts'], queryFn: () => api<StatusPost[]>('/status-posts'), refetchInterval: 5000 });
  const [channelId, setChannelId] = useState('');
  const [kind, setKind] = useState<'text' | 'image' | 'video'>('text');
  const [text, setText] = useState('');
  const [bg, setBg] = useState('#4f46e5');
  const [file, setFile] = useState<Attachment | null>(null);
  const [when, setWhen] = useState('');
  const ch = wa.find((c) => c.id === channelId) ?? wa[0];
  const post = useMutation({
    mutationFn: () => api('/status-posts', { body: { channelId: ch!.id, kind, text: text || undefined, backgroundColor: bg, attachment: file, scheduledAt: when ? new Date(when).toISOString() : null } }),
    onSuccess: () => (setText(''), setFile(null), setWhen(''), info(when ? 'Status dijadwalkan' : 'Status sedang diposting'), void qc.invalidateQueries({ queryKey: ['status-posts'] })),
    onError: toastError,
  });
  const cancel = useMutation({ mutationFn: (id: string) => api(`/status-posts/${id}/cancel`, { method: 'POST' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['status-posts'] }) });
  return (
    <>
      <h1 className="text-xl font-semibold">Status WhatsApp</h1>
      <p className="mb-6 text-sm text-slate-500">Posting status teks, foto, atau video — sekarang atau terjadwal. Hanya tersedia di WhatsApp (scan QR). Status hanya terlihat oleh kontak yang menyimpan nomor bisnis Anda.</p>
      {channels.data && ch && ch.connStatus !== 'connected' && <ActionHint code="channel.wa_disconnected" params={{ id: ch.id, name: ch.name }} className="mb-4" />}
      {!channels.data ? <ListSkeleton rows={3} /> : !wa.length ? <Empty icon={<CircleDot size={36} />} title="Belum ada channel WhatsApp (scan QR)" actions={hint('channel.no_whatsapp').actions} /> : (
        <div className="grid gap-6 md:grid-cols-2">
          <div className="space-y-3">
            <select className="input" value={ch?.id} onChange={(e) => setChannelId(e.target.value)}>{wa.map((c) => <option key={c.id} value={c.id}>{c.name} {c.displayIdentifier ?? ''}</option>)}</select>
            <div className="flex gap-1">{(['text', 'image', 'video'] as const).map((k) => <button key={k} onClick={() => (setKind(k), setFile(null))} className={`rounded-full px-3 py-1 text-xs ${kind === k ? 'chip-on' : 'chip-off'}`}>{{ text: 'Teks & tautan', image: 'Foto', video: 'Video' }[k]}</button>)}</div>
            {kind !== 'text' && (
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-slate-200 p-3 text-sm text-slate-500">
                <Upload size={16} /> {file ? file.name : `Pilih ${kind === 'image' ? 'foto' : 'video'}`}
                <input type="file" hidden accept={kind === 'image' ? 'image/*' : 'video/*'} onChange={async (e) => { const f = e.target.files?.[0]; if (f) try { setFile(await uploadFile(f)); } catch (err) { toastError(err); } }} />
              </label>
            )}
            <textarea className="input" rows={4} maxLength={700} placeholder={kind === 'text' ? 'Teks status (boleh berisi tautan)' : 'Keterangan (opsional)'} value={text} onChange={(e) => setText(e.target.value)} />
            {kind === 'text' && <label className="flex items-center gap-2 text-xs">Warna latar <input type="color" value={bg} onChange={(e) => setBg(e.target.value)} /></label>}
            <div><label className="label">Jadwal (kosong = sekarang)</label><input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></div>
            <button className="btn-primary w-full" disabled={post.isPending || (kind === 'text' ? !text.trim() : !file)} onClick={() => post.mutate()}>{when ? 'Jadwalkan status' : 'Posting sekarang'}</button>
          </div>
          <div>
            <div className="label">Pratinjau</div>
            <div className="flex aspect-[9/16] w-56 items-center justify-center overflow-hidden rounded-2xl text-center text-white shadow" style={{ background: kind === 'text' ? bg : '#111' }}>
              {kind === 'text' ? <p className="whitespace-pre-wrap p-4 text-lg font-medium">{text || 'Teks status…'}</p> : file ? (kind === 'image' ? <img src={fileUrl(file.key)} className="h-full w-full object-cover" alt="" /> : <video src={fileUrl(file.key)} className="h-full w-full object-cover" />) : <span className="text-xs opacity-60">Belum ada media</span>}
            </div>
          </div>
        </div>
      )}
      <h3 className="mb-2 mt-8 text-sm font-semibold">Riwayat</h3>
      <div className="divide-y divide-slate-100 rounded-2xl ring-1 ring-slate-200">
        {posts.data?.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
            <span className="h-6 w-6 shrink-0 rounded" style={{ background: p.kind === 'text' ? (p.backgroundColor ?? '#4f46e5') : '#111' }} />
            <span className="flex-1 truncate">{p.kind === 'text' ? p.text : `${p.kind === 'image' ? '📷' : '🎬'} ${p.text ?? ''}`}</span>
            <span className="text-xs text-slate-400">{p.postedAt ? `diposting ${new Date(p.postedAt).toLocaleString('id-ID')} · ${p.audienceCount ?? 0} kontak` : p.scheduledAt ? `jadwal ${new Date(p.scheduledAt).toLocaleString('id-ID')}` : ''}</span>
            <span className={`text-xs ${p.status === 'failed' ? 'text-red-600' : ''}`} title={p.error ?? ''}>{p.status}</span>
            {p.status === 'scheduled' && <button className="btn-ghost px-2 py-0.5 text-xs" onClick={() => cancel.mutate(p.id)}>Batal</button>}
            {p.status === 'failed' && p.error && (
              <div className="basis-full pl-9">
                <ActionHint tone="error" hint={/belum terhubung|tidak terhubung/.test(p.error) ? hint('channel.wa_disconnected', { id: p.channelId }) : undefined}><LinkedText text={p.error} /></ActionHint>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
