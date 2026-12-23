/** Panel ERP di samping chat (ADR-0051). Isinya dibaca langsung dari ClickERP dengan hak user yang login; tidak ada yang disimpan. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Building2, CheckCircle2, FilePlus2, Loader2, RefreshCw, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  ERP_DOC_LABEL, ERP_DOC_STATUS, ERP_INQUIRY_STATUS, ERP_QUOTATION_STATUS,
  type ErpCandidate, type ErpDraftKind, type ErpDraftResult, type ErpPanel as ErpData, type ErpProblem,
} from '@omni/shared';
import { api, type Conversation, type Me } from '../lib/api';
import { ActionHint, type UiAction } from './ActionHint';
import { ListSkeleton, Modal } from './ui';

type Ready = Extract<ErpData, { state: 'ready' }>;
export const ERP_DRAFT_LABEL: Record<ErpDraftKind, string> = { inquiry: 'Draft Inquiry', quotation: 'Draft Quotation' };

const money = (n: number, currency: string) => new Intl.NumberFormat('id-ID', { style: 'currency', currency, maximumFractionDigits: currency === 'IDR' ? 0 : 2 }).format(n);
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const TONE: Record<string, string> = {
  paid: 'tone-emerald', confirmed: 'tone-emerald', order: 'tone-emerald', won: 'tone-emerald', unpaid: 'tone-amber', partial: 'tone-amber', sourcing: 'tone-amber', unfulfillable: 'tone-red',
  sent: 'tone-sky', quotation: 'tone-sky', quoted: 'tone-sky', matched: 'tone-sky', analyzing: 'tone-sky',
};
const Status = ({ code, label }: { code: string; label: string }) => <span className={`badge shrink-0 ${TONE[code] ?? 'tone-slate'}`}>{label}</span>;

/** Pilihan kontak hanya diingat di tab ini: berisi ID kontak ClickERP, bukan transaksi. */
const pickKey = (me: Me, c: Conversation) => `omni.erp.pick.${me.id}.${c.contact.id}`;
const readPick = (key: string) => Number(sessionStorage.getItem(key)) || undefined;

export function ErpPanel({ me, conversation }: { me: Me; conversation: Conversation }) {
  const qc = useQueryClient();
  const key = pickKey(me, conversation);
  const [picked, setPicked] = useState(() => readPick(key));
  const [draft, setDraft] = useState<ErpDraftKind | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const queryKey = ['erp', me.id, conversation.id, picked ?? null];
  const url = (refresh = false) => `/conversations/${conversation.id}/erp?${new URLSearchParams({ ...(picked ? { partnerId: String(picked) } : {}), ...(refresh ? { refresh: '1' } : {}) })}`;
  // Masa simpan di browser sependek cache server, supaya angka lama tidak tampak seperti yang terbaru.
  const q = useQuery({ queryKey, queryFn: () => api<ErpData>(url()), staleTime: 15_000, gcTime: 15_000, retry: false, refetchOnWindowFocus: false });

  const pick = (id: number | undefined) => {
    if (id) sessionStorage.setItem(key, String(id)); else sessionStorage.removeItem(key);
    setPicked(id);
  };
  const reload = async () => {
    setRefreshing(true);
    try { qc.setQueryData(queryKey, await api<ErpData>(url(true))); } catch { await q.refetch(); } finally { setRefreshing(false); }
  };

  return (
    <aside className="scroll-thin h-full w-full overflow-y-auto overflow-x-hidden bg-white" aria-busy={q.isPending || refreshing}>
      {q.isPending ? <div className="p-4"><p className="mb-2 text-xs text-slate-500">Mengambil data dari ClickERP…</p><ListSkeleton rows={4} /></div>
        : q.isError ? <Problem text={q.error.message} actions={[{ label: 'Coba lagi', onClick: () => void reload() }]} />
        : <ErpPanelView data={q.data} me={me} refreshing={refreshing} onReload={() => void reload()} onPick={pick} onDraft={setDraft} />}
      {draft && q.data?.state === 'ready' && <DraftModal kind={draft} contact={q.data.contact} conversationId={conversation.id} onClose={() => setDraft(null)} onCreated={() => void reload()} />}
    </aside>
  );
}

const PROBLEM: Record<ErpProblem, (me: Me) => { title: string; text: string; retry?: boolean; admin?: boolean }> = {
  disabled: () => ({ title: 'Panel ERP belum aktif', text: 'Admin perlu menyambungkan ClickERP lebih dulu.', admin: true }),
  no_identity: () => ({ title: 'Belum bisa dicocokkan', text: 'Kontak ini belum punya nomor telepon atau email. Lengkapi di Detail kontak, lalu buka panel ini lagi. Chat grup tidak dicocokkan.' }),
  unmapped: (me) => ({ title: 'Akun Anda belum dipetakan ke ClickERP', text: `Hubungi admin mapping di ClickERP dan minta akun Omni CRM Anda (${me.email}) dipasangkan. Setelah itu tekan Coba lagi.`, retry: true }),
  no_access: () => ({ title: 'Tidak ada data yang boleh Anda lihat', text: 'Akun ClickERP Anda tidak punya hak atas dokumen pelanggan ini. Bila perlu, minta admin ClickERP memeriksa peran Anda.', retry: true }),
  no_match: () => ({ title: 'Kontak belum ada di ClickERP', text: 'Tidak ada kontak ClickERP dengan nomor atau email ini. Periksa nomornya di Detail kontak, atau tambahkan kontaknya di ClickERP.', retry: true }),
  misconfigured: () => ({ title: 'Sambungan ke ClickERP perlu diperiksa', text: 'ClickERP menolak permintaan atau modul panelnya belum terpasang. Beri tahu admin; chat tetap bisa dipakai.', retry: true, admin: true }),
  unavailable: () => ({ title: 'Data ERP belum bisa dimuat', text: 'ClickERP tidak menjawab. Chat tetap bisa dipakai seperti biasa.', retry: true }),
};

function Problem({ title, text, actions }: { title?: string; text: string; actions: UiAction[] }) {
  return (
    <div className="p-4" role="status">
      {title && <p className="mb-1.5 text-sm font-semibold text-slate-900">{title}</p>}
      <ActionHint tone="info" actions={actions}>{text}</ActionHint>
    </div>
  );
}

interface ViewProps { data: ErpData; me: Me; refreshing?: boolean; onReload: () => void; onPick: (id: number | undefined) => void; onDraft: (kind: ErpDraftKind) => void }

/** Tampilan murni dari data server; dites tanpa jaringan. */
export function ErpPanelView({ data, me, refreshing = false, onReload, onPick, onDraft }: ViewProps) {
  if (data.state === 'problem') {
    const p = PROBLEM[data.problem](me);
    const actions: UiAction[] = [
      ...(p.retry ? [{ label: refreshing ? 'Memuat…' : 'Coba lagi', onClick: onReload }] : []),
      ...(p.admin && me.permissions.includes('developers.manage') ? [{ label: 'Buka pengaturan ClickERP', to: '/settings/erp', primary: !p.retry }] : []),
    ];
    return <Problem title={p.title} text={p.text} actions={actions} />;
  }
  if (data.state === 'ambiguous') return <Picker candidates={data.candidates} matchCount={data.matchCount} onPick={onPick} />;
  return <Documents d={data} refreshing={refreshing} onReload={onReload} onPick={onPick} onDraft={onDraft} />;
}

function Picker({ candidates, matchCount, onPick }: { candidates: ErpCandidate[]; matchCount: number; onPick: (id: number) => void }) {
  const hidden = matchCount - candidates.length;
  return (
    <div className="p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Users size={16} className="text-indigo-500" /> Kontak ini yang mana?</p>
      <p className="mb-3 mt-1 text-xs text-slate-500">Nomor atau email ini cocok dengan {matchCount} kontak ClickERP. Pilih satu; transaksinya baru dimuat setelah itu.</p>
      <ul className="space-y-1.5">
        {candidates.map((c) => (
          <li key={c.id}>
            <button type="button" className="flex min-h-11 w-full items-center gap-3 rounded-lg border border-slate-200 px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50" onClick={() => onPick(c.id)}>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-medium text-slate-900">{c.name}</span>
                <span className="block break-words text-xs text-slate-500">{c.company ?? 'Tanpa perusahaan'} · ID {c.id}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {hidden > 0 && <p className="mt-2 text-xs text-slate-500">{hidden} kontak lain tidak ditampilkan karena di luar hak Anda atau terlalu banyak.</p>}
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty: string | false; children: ReactNode }) {
  return (
    <section className="border-t border-slate-100 px-4 py-3">
      <h4 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</h4>
      {empty ? <p className="text-xs text-slate-500">{empty}</p> : <ul className="divide-y divide-slate-100">{children}</ul>}
    </section>
  );
}

function Doc({ number, url, status, children }: { number: string; url?: string | null; status: ReactNode; children: ReactNode }) {
  return (
    <li className="py-2 text-xs text-slate-500">
      <div className="mb-0.5 flex items-center gap-2">
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 flex-1 items-center gap-1 text-sm font-medium text-indigo-700 hover:underline max-md:min-h-9" title="Buka di ClickERP">
            <span className="truncate">{number}</span><ArrowUpRight size={13} className="shrink-0" />
          </a>
        ) : <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{number}</span>}
        {status}
      </div>
      {children}
    </li>
  );
}
const Line = ({ label, value, strong, danger }: { label: string; value: string; strong?: boolean; danger?: boolean }) => (
  <div className="flex justify-between gap-2"><span>{label}</span><span className={danger ? 'font-medium text-red-600' : strong ? 'font-medium text-slate-900' : 'text-slate-600'}>{value}</span></div>
);

function Documents({ d, refreshing, onReload, onPick, onDraft }: { d: Ready; refreshing: boolean } & Pick<ViewProps, 'onReload' | 'onPick' | 'onDraft'>) {
  const sales = d.views.includes('sales');
  return (
    <>
      <div className="flex items-start gap-2 px-4 py-3">
        <Building2 size={16} className="mt-0.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold text-slate-900">{d.contact.name}</p>
          {d.contact.company && <p className="break-words text-xs text-slate-500">{d.contact.company}</p>}
          {d.canChangeContact && <button type="button" className="text-xs text-indigo-700 underline max-md:min-h-9" onClick={() => onPick(undefined)}>Ganti kontak</button>}
        </div>
        <button type="button" className="btn-ghost shrink-0 p-2" onClick={onReload} disabled={refreshing} aria-label="Muat ulang data ClickERP" title="Muat ulang"><RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /></button>
      </div>
      {d.actions.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pb-3">
          {d.actions.map((k, i) => <button key={k} type="button" className={`${i === d.actions.length - 1 ? 'btn-primary' : 'btn-outline'} min-h-9 flex-1 whitespace-nowrap px-2 text-xs max-md:min-h-11`} onClick={() => onDraft(k)}><FilePlus2 size={14} /> Buat {ERP_DRAFT_LABEL[k]}</button>)}
        </div>
      )}
      {d.views.includes('summary') && (
        <Section title={sales ? 'Tagihan' : 'Ringkasan dokumen'} empty={!d.summary.length && (sales ? 'Belum ada tagihan untuk kontak ini.' : 'Belum ada dokumen untuk kontak ini.')}>
          {d.summary.map((r) => {
            const late = r.type === 'invoice' && !!r.dueDate && !!r.residual && r.residual > 0 && r.status !== 'cancelled' && r.dueDate < today();
            return (
              <Doc key={`${r.type}${r.number}`} number={r.number} status={<Status code={r.status} label={ERP_DOC_STATUS[r.status]} />}>
                <Line label={`Total ${ERP_DOC_LABEL[r.type].toLowerCase()}`} value={money(r.total, r.currency)} strong />
                {r.residual !== null && <Line label="Sisa" value={money(r.residual, r.currency)} strong={r.residual > 0} />}
                {r.dueDate && <Line label={r.type === 'invoice' ? 'Jatuh tempo' : 'Berlaku sampai'} value={`${day(r.dueDate)}${late ? ' · lewat' : ''}`} danger={late} />}
              </Doc>
            );
          })}
        </Section>
      )}
      {sales && (
        <>
          <Section title="Penawaran" empty={!d.quotations.length && 'Belum ada penawaran yang boleh Anda lihat untuk kontak ini.'}>
            {d.quotations.map((r) => (
              <Doc key={r.number} number={r.number} url={r.url} status={<Status code={r.status} label={ERP_QUOTATION_STATUS[r.status]} />}>
                <Line label="Total" value={money(r.total, r.currency)} strong />
                {r.validUntil && <Line label="Berlaku sampai" value={day(r.validUntil)} />}
              </Doc>
            ))}
          </Section>
          <Section title="Inquiry" empty={!d.inquiries.length && 'Belum ada inquiry yang boleh Anda lihat untuk kontak ini.'}>
            {d.inquiries.map((r) => <Doc key={r.number} number={r.number} url={r.url} status={<Status code={r.status} label={ERP_INQUIRY_STATUS[r.status]} />}>{r.date && <Line label="Tanggal" value={day(r.date)} />}</Doc>)}
          </Section>
        </>
      )}
      <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
        {d.hasMore && <>Hanya dokumen terbaru yang ditampilkan. Selengkapnya ada di ClickERP. </>}
        Langsung dari ClickERP pukul {new Date(d.fetchedAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}, sesuai hak akun Anda. Tidak disimpan di Omni CRM.
      </p>
    </>
  );
}

function DraftModal({ kind, contact, conversationId, onClose, onCreated }: { kind: ErpDraftKind; contact: ErpCandidate; conversationId: string; onClose: () => void; onCreated: () => void }) {
  // Satu kunci selama formulir terbuka: klik ganda dan "Coba lagi" tidak pernah membuat draf kedua.
  const [requestId] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState('');
  const send = useMutation({
    mutationFn: () => api<ErpDraftResult>(`/conversations/${conversationId}/erp/drafts`, { body: { kind, partnerId: contact.id, note, requestId } }),
    onSuccess: (r) => { if (r.status === 'created') onCreated(); },
  });
  const label = ERP_DRAFT_LABEL[kind];
  const done = send.data?.status === 'created' ? send.data : null;
  // Koneksi browser yang putus sama tidak pastinya dengan jawaban ClickERP yang hilang.
  const uncertain = send.data?.status === 'uncertain' || (send.isError && !('status' in send.error));
  return (
    <Modal title={`Buat ${label}`} onClose={onClose}>
      {done ? (
        <div className="p-5 text-center" role="status">
          <CheckCircle2 size={32} className="mx-auto mb-2 text-emerald-600" />
          <p className="text-sm font-semibold text-slate-900">{label} {done.number} dibuat</p>
          <p className="mt-1 text-xs text-slate-500">Lanjutkan produk, harga, dan persetujuannya di ClickERP.</p>
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" className="btn-outline" onClick={onClose}>Tutup</button>
            {done.url && <a className="btn-primary" href={done.url} target="_blank" rel="noopener noreferrer">Buka di ClickERP <ArrowUpRight size={14} /></a>}
          </div>
        </div>
      ) : (
        <form className="space-y-3 p-5" onSubmit={(e) => { e.preventDefault(); if (!send.isPending) send.mutate(); }}>
          <p className="text-xs text-slate-500">Draf dibuat di ClickERP atas nama Anda untuk <b className="text-slate-900">{contact.name}{contact.company ? ` · ${contact.company}` : ''}</b>. Tidak ada pesan yang terkirim ke pelanggan.</p>
          <div>
            <label className="label" htmlFor="erp-note">Kebutuhan pelanggan (opsional)</label>
            <textarea id="erp-note" className="input min-h-24" maxLength={1000} placeholder="Mis. kaos polos hitam 50 pcs, dikirim ke Bandung" value={note} disabled={send.isPending || uncertain} onChange={(e) => setNote(e.target.value)} />
          </div>
          {uncertain ? <ActionHint actions={[]}>Jawaban ClickERP tidak diterima, jadi drafnya mungkin sudah dibuat. Tekan Coba lagi untuk memastikan; draf tidak akan dobel.</ActionHint>
            : send.isError && <ActionHint tone="error" actions={[]}>{send.error.message}</ActionHint>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>Batal</button>
            <button className="btn-primary" disabled={send.isPending}>{send.isPending && <Loader2 size={14} className="animate-spin" />} {send.isPending ? 'Membuat…' : uncertain ? 'Coba lagi' : 'Buat draf'}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}
