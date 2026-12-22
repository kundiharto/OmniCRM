import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, BarChart3, Ban, BellOff, Contact as ContactIcon, Info, Loader2, MapPin, Mic, Pin, Square, Timer, Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { WS, type WaSendExtras } from '@omni/shared';
import { api, fileUrl, uploadFile, type Conversation, type Message } from '../lib/api';
import { getSocket } from '../lib/realtime';
import { toastError, useUi } from '../lib/store';
import { Modal } from './ui';

const info = (t: string) => useUi.getState().toast(t, 'info');
const DISAPPEAR = [
  { s: 0, label: 'Mati' },
  { s: 86400, label: '24 jam' },
  { s: 604800, label: '7 hari' },
  { s: 7776000, label: '90 hari' },
];

// ── Kehadiran pelanggan (online / mengetik / merekam) ────────────────────────
export function useContactPresence(conversationId: string) {
  const [p, setP] = useState<{ state: string; lastSeen: number | null } | null>(null);
  useEffect(() => {
    setP(null);
    const s = getSocket();
    const h = (e: { conversationId: string; state: string; lastSeen: number | null }) => e.conversationId === conversationId && setP({ state: e.state, lastSeen: e.lastSeen });
    s?.on(WS.contactPresence, h);
    return () => void s?.off(WS.contactPresence, h);
  }, [conversationId]);
  useEffect(() => {
    // "mengetik" WhatsApp tidak selalu diikuti "paused": padamkan otomatis
    if (p?.state !== 'composing' && p?.state !== 'recording') return;
    const t = setTimeout(() => setP((x) => (x ? { ...x, state: 'available' } : x)), 15_000);
    return () => clearTimeout(t);
  }, [p]);
  if (!p) return null;
  if (p.state === 'composing') return { text: 'sedang mengetik…', tone: 'text-emerald-600' };
  if (p.state === 'recording') return { text: 'sedang merekam suara…', tone: 'text-emerald-600' };
  if (p.state === 'available') return { text: 'online', tone: 'text-emerald-600' };
  if (p.lastSeen) return { text: `terakhir dilihat ${new Date(p.lastSeen * 1000).toLocaleString('id-ID')}`, tone: 'text-slate-400' };
  return null;
}

// ── Menu chat WhatsApp (isi menu "⋯" header) ─────────────────────────────────────────────
export function WaChatMenuItems({ conversation, close, onInfo }: { conversation: Conversation; close: () => void; onInfo: () => void }) {
  const meta = conversation.meta ?? {};
  const isGroup = !!meta.isGroup;
  const act = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/conversations/${conversation.id}/wa`, { body }),
    onSuccess: (_, b) => (info(`Disinkronkan ke WhatsApp: ${String(b.op).replace('chat', '')}`), close()),
    onError: toastError,
  });
  const item = 'flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50 sm:min-h-8';
  const muted = !!meta.waMutedUntil && meta.waMutedUntil > Date.now();
  return (
    <>
    <button className={item} onClick={onInfo}><Info size={14} /> Info {isGroup ? 'grup' : 'kontak'} WhatsApp</button>
    <div className="my-1 border-t border-slate-100" />
    <p className="px-3 pb-1 text-[10px] uppercase tracking-wide text-slate-400">Disinkronkan ke HP</p>
    <button className={item} onClick={() => act.mutate({ op: 'chatArchive', archive: !meta.waArchived })}><Archive size={14} /> {meta.waArchived ? 'Keluarkan dari arsip' : 'Arsipkan chat'}</button>
    <button className={item} onClick={() => act.mutate({ op: 'chatPin', pin: !meta.waPinned })}><Pin size={14} /> {meta.waPinned ? 'Lepas sematan chat' : 'Sematkan chat'}</button>
    {muted ? (
      <button className={item} onClick={() => act.mutate({ op: 'chatMute', hours: null })}><BellOff size={14} /> Bunyikan lagi</button>
    ) : (
      [8, 168, 24 * 365].map((h) => (
        <button key={h} className={item} onClick={() => act.mutate({ op: 'chatMute', hours: h })}><BellOff size={14} /> Bisukan {h === 8 ? '8 jam' : h === 168 ? '1 minggu' : 'selalu'}</button>
      ))
    )}
    <button className={item} onClick={() => act.mutate({ op: 'chatMarkUnread' })}><Mail size={14} /> Tandai belum dibaca (di HP)</button>
    <div className="px-3 py-1.5 text-sm">
      <div className="flex items-center gap-2"><Timer size={14} /> Pesan sementara</div>
      <div className="mt-1 flex gap-1">
        {DISAPPEAR.map((d) => (
          <button key={d.s} onClick={() => act.mutate({ op: 'chatDisappearing', seconds: d.s })} className={`rounded px-1.5 py-0.5 text-xs ${(meta.waDisappearing ?? 0) === d.s ? 'chip-on' : 'chip-off'}`}>{d.label}</button>
        ))}
      </div>
    </div>
    {!isGroup && (
      <>
        <div className="my-1 border-t border-slate-100" />
        <button className={`${item} text-red-600`} onClick={() => confirm(meta.waBlocked ? 'Buka blokir kontak ini?' : 'Blokir kontak ini di WhatsApp? Ia tidak dapat mengirim pesan ke nomor ini.') && act.mutate({ op: 'blockStatus', block: !meta.waBlocked })}>
          <Ban size={14} /> {meta.waBlocked ? 'Buka blokir' : 'Blokir kontak'}
        </button>
      </>
    )}
    </>
  );
}

interface BusinessProfile { description?: string; email?: string; website?: string[]; address?: string; category?: string }
export function WaInfoModal({ conversation, onClose }: { conversation: Conversation; onClose: () => void }) {
  const isGroup = !!conversation.meta?.isGroup;
  const q = useQuery({
    queryKey: ['wa-profile', conversation.id],
    queryFn: () => api<{ about: string | null; business: BusinessProfile | null; avatarKey: string | null; blocked: boolean }>(`/conversations/${conversation.id}/wa-profile`, { method: 'POST' }),
    retry: false,
  });
  return (
    <Modal title={isGroup ? 'Info grup WhatsApp' : 'Info kontak WhatsApp'} onClose={onClose}>
      {q.isLoading && <Loader2 className="animate-spin text-slate-400" />}
      {q.error && <p className="text-sm text-red-600">{(q.error as Error).message}</p>}
      {q.data && (
        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-3">
            {q.data.avatarKey ? <img src={fileUrl(q.data.avatarKey)} className="h-16 w-16 rounded-full object-cover" alt="" /> : <div className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-100 text-xs text-slate-400">tanpa foto</div>}
            <div>
              <div className="font-semibold">{conversation.contact.name ?? conversation.contact.phone}</div>
              {conversation.contact.phone && <div className="text-slate-500">+{conversation.contact.phone}</div>}
              {q.data.blocked && <div className="text-xs text-red-600">Diblokir</div>}
            </div>
          </div>
          {!isGroup && <div><div className="text-xs text-slate-400">Info/About</div><div>{q.data.about ?? '— (disembunyikan atau kosong)'}</div></div>}
          {q.data.business && (
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="mb-1 text-xs font-semibold text-slate-500">Profil bisnis</div>
              {q.data.business.category && <div>Kategori: {q.data.business.category}</div>}
              {q.data.business.description && <div className="whitespace-pre-wrap">{q.data.business.description}</div>}
              {q.data.business.address && <div>📍 {q.data.business.address}</div>}
              {q.data.business.email && <div>✉️ {q.data.business.email}</div>}
              {q.data.business.website?.map((w) => <div key={w}>🔗 {w}</div>)}
            </div>
          )}
          <p className="text-xs text-slate-400">Foto profil disimpan ke kontak CRM.</p>
        </div>
      )}
    </Modal>
  );
}

// ── Teruskan pesan ───────────────────────────────────────────────────────────
export function ForwardModal({ m, onClose }: { m: Message; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const targets = useQuery({ queryKey: ['forward-targets', q], queryFn: () => api<{ id: string; name: string | null; phone: string | null }[]>(`/forward-targets?q=${encodeURIComponent(q)}`) });
  const send = useMutation({
    mutationFn: () => api<{ results: { ok: boolean; error?: string }[] }>(`/messages/${m.id}/forward`, { body: { conversationIds: sel } }),
    onSuccess: (r) => {
      const bad = r.results.filter((x) => !x.ok);
      info(bad.length ? `${r.results.length - bad.length} terkirim, ${bad.length} gagal: ${bad[0]!.error}` : `Diteruskan ke ${r.results.length} percakapan`);
      onClose();
    },
    onError: toastError,
  });
  return (
    <Modal title="Teruskan pesan" onClose={onClose}>
      <p className="mb-2 line-clamp-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">{m.body ?? `📎 ${m.attachments.length} lampiran`}</p>
      <input className="input mb-2" placeholder="Cari nama/nomor…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="max-h-64 overflow-y-auto">
        {targets.data?.filter((t) => t.id !== m.conversationId).map((t) => (
          <label key={t.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
            <input type="checkbox" checked={sel.includes(t.id)} disabled={!sel.includes(t.id) && sel.length >= 10} onChange={() => setSel(sel.includes(t.id) ? sel.filter((x) => x !== t.id) : [...sel, t.id])} />
            {t.name ?? '(tanpa nama)'} <span className="text-xs text-slate-400">{t.phone ?? ''}</span>
          </label>
        ))}
      </div>
      <button className="btn-primary mt-3 w-full" disabled={!sel.length || send.isPending} onClick={() => send.mutate()}>Teruskan ke {sel.length || ''} percakapan</button>
    </Modal>
  );
}

// ── Lampiran khusus WhatsApp ─────────────────────────────────────────────────
type SendExtra = (wa: WaSendExtras, extra?: { body?: string; attachments?: unknown[] }) => Promise<void>;

export function WaAttachMenu({ onSend, onVoice, onClose }: { onSend: SendExtra; onVoice: () => void; onClose: () => void }) {
  const [modal, setModal] = useState<'location' | 'contact' | 'poll' | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (modal) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    setTimeout(() => document.addEventListener('mousedown', h));
    return () => document.removeEventListener('mousedown', h);
  }, [modal, onClose]);
  const item = 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-slate-50';
  return (
    <>
      {!modal && (
        <div ref={ref} className="absolute bottom-11 left-0 z-30 w-48 rounded-xl bg-white py-1 shadow-xl ring-1 ring-slate-200">
          <button className={item} onClick={() => setModal('location')}><MapPin size={14} className="text-emerald-600" /> Lokasi</button>
          <button className={item} onClick={() => setModal('contact')}><ContactIcon size={14} className="text-sky-600" /> Kartu kontak</button>
          <button className={item} onClick={() => setModal('poll')}><BarChart3 size={14} className="text-amber-600" /> Polling</button>
          <button className={item} onClick={() => (onVoice(), onClose())}><Mic size={14} className="text-rose-600" /> Rekam pesan suara</button>
        </div>
      )}
      {modal === 'location' && <LocationModal onSend={onSend} onClose={onClose} />}
      {modal === 'contact' && <ContactCardModal onSend={onSend} onClose={onClose} />}
      {modal === 'poll' && <PollModal onSend={onSend} onClose={onClose} />}
    </>
  );
}

function LocationModal({ onSend, onClose }: { onSend: SendExtra; onClose: () => void }) {
  const [f, setF] = useState({ lat: '', lng: '', name: '', address: '' });
  const [busy, setBusy] = useState(false);
  const parsed = (() => {
    const m = /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/.exec(`${f.lat},${f.lng}`) ?? /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/.exec(f.lat);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
  })();
  return (
    <Modal title="Kirim lokasi" onClose={onClose}>
      <div className="space-y-3">
        <div><label className="label">Koordinat (tempel dari Google Maps, mis. -6.2000, 106.8166)</label><input className="input" value={f.lat} onChange={(e) => setF({ ...f, lat: e.target.value })} placeholder="-6.2000, 106.8166" /></div>
        <button className="text-xs text-indigo-600" onClick={() => navigator.geolocation?.getCurrentPosition((p) => setF({ ...f, lat: `${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}` }), () => toastError(new Error('Lokasi perangkat tidak diizinkan')))}>Pakai lokasi perangkat ini</button>
        <div><label className="label">Nama tempat (opsional)</label><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Toko Kami" /></div>
        <div><label className="label">Alamat (opsional)</label><input className="input" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
        {parsed && <a className="text-xs text-indigo-600 underline" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${parsed.lat},${parsed.lng}`}>Periksa di peta</a>}
        <button className="btn-primary w-full" disabled={!parsed || busy} onClick={async () => { setBusy(true); try { await onSend({ location: { ...parsed!, name: f.name || undefined, address: f.address || undefined } }); onClose(); } finally { setBusy(false); } }}>Kirim lokasi</button>
      </div>
    </Modal>
  );
}

function vcard(name: string, phone: string, org?: string) {
  const digits = phone.replace(/\D/g, '');
  return ['BEGIN:VCARD', 'VERSION:3.0', `FN:${name}`, ...(org ? [`ORG:${org};`] : []), `TEL;type=CELL;type=VOICE;waid=${digits}:+${digits}`, 'END:VCARD'].join('\n');
}

function ContactCardModal({ onSend, onClose }: { onSend: SendExtra; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [manual, setManual] = useState({ name: '', phone: '' });
  const list = useQuery({ queryKey: ['contacts-pick', q], queryFn: () => api<{ items: { id: string; name: string | null; phone: string | null; company: string | null }[] }>(`/contacts?q=${encodeURIComponent(q)}`) });
  const send = (name: string, phone: string, org?: string) => void onSend({ contacts: { displayName: name, vcards: [vcard(name, phone, org)] } }).then(onClose);
  return (
    <Modal title="Kirim kartu kontak" onClose={onClose}>
      <input className="input mb-2" placeholder="Cari kontak CRM…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div className="mb-3 max-h-56 overflow-y-auto">
        {list.data?.items.filter((c) => c.phone).map((c) => (
          <button key={c.id} className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm hover:bg-slate-50" onClick={() => send(c.name ?? c.phone!, c.phone!, c.company ?? undefined)}>
            {c.name ?? '(tanpa nama)'} <span className="text-xs text-slate-400">+{c.phone}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-2 border-t border-slate-100 pt-3">
        <input className="input" placeholder="Nama" value={manual.name} onChange={(e) => setManual({ ...manual, name: e.target.value })} />
        <input className="input" placeholder="62812…" value={manual.phone} onChange={(e) => setManual({ ...manual, phone: e.target.value })} />
        <button className="btn-primary" disabled={!manual.name || manual.phone.replace(/\D/g, '').length < 8} onClick={() => send(manual.name, manual.phone)}>Kirim</button>
      </div>
    </Modal>
  );
}

function PollModal({ onSend, onClose }: { onSend: SendExtra; onClose: () => void }) {
  const [name, setName] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const clean = opts.map((o) => o.trim()).filter(Boolean);
  return (
    <Modal title="Buat polling" onClose={onClose}>
      <div className="space-y-2">
        <input className="input" placeholder="Pertanyaan" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        {opts.map((o, i) => <input key={i} className="input" placeholder={`Opsi ${i + 1}`} value={o} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />)}
        {opts.length < 12 && <button className="text-xs text-indigo-600" onClick={() => setOpts([...opts, ''])}>+ Opsi</button>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={multi} onChange={(e) => setMulti(e.target.checked)} /> Boleh pilih lebih dari satu</label>
        <p className="text-xs text-slate-400">Hasil suara tampil di bawah polling dan diperbarui otomatis.</p>
        <button className="btn-primary w-full" disabled={!name.trim() || clean.length < 2 || new Set(clean).size !== clean.length} onClick={() => void onSend({ poll: { name: name.trim(), options: clean, selectableCount: multi ? 0 : 1 } }).then(onClose)}>Kirim polling</button>
      </div>
    </Modal>
  );
}

// ── Rekam pesan suara ────────────────────────────────────────────────────────
export function VoiceRecorder({ onSend, onCancel }: { onSend: SendExtra; onCancel: () => void }) {
  const [sec, setSec] = useState(0);
  const [busy, setBusy] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const cancelled = useRef(false);
  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
        const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
        rec.current = r;
        r.ondataavailable = (e) => chunks.current.push(e.data);
        r.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          if (cancelled.current) return;
          setBusy(true);
          try {
            const blob = new Blob(chunks.current, { type: r.mimeType || 'audio/webm' });
            const file = new File([blob], `pesan-suara.${blob.type.includes('ogg') ? 'ogg' : 'webm'}`, { type: blob.type });
            const att = await uploadFile(file);
            await onSend({ ptt: true }, { attachments: [{ ...att, kind: 'audio' }] });
          } catch (err) {
            toastError(err);
          } finally {
            onCancel();
          }
        };
        r.start();
        timer = setInterval(() => setSec((s) => s + 1), 1000);
      })
      .catch(() => (toastError(new Error('Mikrofon tidak diizinkan di browser ini')), onCancel()));
    return () => {
      clearInterval(timer);
      if (rec.current?.state === 'recording') {
        cancelled.current = true;
        rec.current.stop();
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex items-center gap-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-rose-600" />
      Merekam {Math.floor(sec / 60)}:{String(sec % 60).padStart(2, '0')}
      <span className="flex-1" />
      <button className="btn-ghost py-1 text-xs" onClick={() => { cancelled.current = true; rec.current?.stop(); onCancel(); }}>Batal</button>
      <button className="btn-primary py-1 text-xs" disabled={busy || sec < 1} onClick={() => rec.current?.stop()}>
        {busy ? <Loader2 size={12} className="animate-spin" /> : <Square size={12} />} Kirim
      </button>
    </div>
  );
}

/** Hasil polling di bawah gelembung pesan */
export function PollResults({ m }: { m: Message }) {
  const results = (m.meta as { pollResults?: { name: string; votes: number }[] }).pollResults;
  const poll = (m.meta as { wa?: WaSendExtras }).wa?.poll;
  if (!poll && !results) return null;
  const rows = results ?? poll!.options.map((name) => ({ name, votes: 0 }));
  const total = rows.reduce((a, r) => a + r.votes, 0);
  return (
    <div className="mt-1.5 space-y-1 rounded-lg bg-black/10 p-2 text-xs">
      {rows.map((r) => (
        <div key={r.name}>
          <div className="flex justify-between"><span>{r.name}</span><span>{r.votes}</span></div>
          <div className="h-1 overflow-hidden rounded-full bg-black/10"><div className="h-full bg-current opacity-60" style={{ width: `${total ? (r.votes / total) * 100 : 0}%` }} /></div>
        </div>
      ))}
      <div className="opacity-70">{total} suara</div>
    </div>
  );
}

export function useWaMessageAction(m: Message) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Message>(`/messages/${m.id}/wa`, { body }),
    onSuccess: (msg, b) => {
      qc.setQueryData<Message[]>(['messages', msg.conversationId], (prev) => prev?.map((x) => (x.id === msg.id ? msg : x)));
      info(b.op === 'deleteForMe' ? 'Dihapus dari HP (riwayat CRM tetap)' : 'Disinkronkan ke WhatsApp');
    },
    onError: toastError,
  });
}
