/** Buat booking, detail booking, dan kirim tautan booking (dipakai Kalender, chat, dan Kontak). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Copy, MapPin, Video } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BOOKING_STATUS, EVENT_KINDS, formatWhen } from '@omni/shared';
import { api, can, type Me } from '../../lib/api';
import { toastError, useUi } from '../../lib/store';
import { AiButton } from '../AiAssist';
import { Modal, ListSkeleton } from '../ui';
import { SlotPicker } from './SlotPicker';
import { ErrorHint } from '../ActionHint';
import { NoEventTypeHint } from './NoEventTypeHint';
import { myZone, type BookingRow, type EventTypeRow, type StaffSlots } from './types';

export const useCalendarRefresh = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ predicate: (q) => ['calendar', 'booking', 'tasks'].includes(String(q.queryKey[0])) });
};
const copy = (text: string) =>
  navigator.clipboard.writeText(text).then(() => useUi.getState().toast('Tersalin', 'info'), toastError);

const useTypes = () => useQuery({ queryKey: ['calendar', 'types'], queryFn: () => api<EventTypeRow[]>('/calendar/event-types') });

const SPAN = 14 * 86400_000;
function StaffSlotPicker({ url, value, onChange }: { url: string; value: string | null; onChange: (v: string | null, data?: StaffSlots) => void }) {
  const [page, setPage] = useState(0);
  const [base] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const from = new Date(base + page * SPAN).toISOString();
  const to = new Date(base + (page + 1) * SPAN).toISOString();
  const q = useQuery({ queryKey: ['calendar', 'slots', url, from], queryFn: () => api<StaffSlots>(`${url}${url.includes('?') ? '&' : '?'}from=${from}&to=${to}`) });
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <button type="button" className="btn-ghost p-1.5" disabled={page === 0} aria-label="Dua minggu sebelumnya" onClick={() => (setPage(page - 1), onChange(null))}><ChevronLeft size={14} /></button>
        <span>{q.data?.sticky ? 'Hanya jadwal PIC kontak ini' : 'Jadwal seluruh anggota acara'} · {myZone()}</span>
        <button type="button" className="btn-ghost p-1.5" disabled={page >= 5} aria-label="Dua minggu berikutnya" onClick={() => (setPage(page + 1), onChange(null))}><ChevronRight size={14} /></button>
      </div>
      {q.error ? <ErrorHint error={q.error} /> : q.data ? <SlotPicker emptyActions={page < 5 ? [{ label: 'Cek dua minggu berikutnya', onClick: () => (setPage(page + 1), onChange(null)) }] : undefined} slots={q.data.slots.map((s) => s.start)} recommended={q.data.recommended} tz={myZone()} value={value} onChange={(v) => onChange(v, q.data)} /> : <p className="py-4 text-center text-sm text-slate-400">Menghitung ketersediaan…</p>}
    </div>
  );
}

function ContactPick({ value, onChange }: { value: { id: string; name: string } | null; onChange: (v: { id: string; name: string } | null) => void }) {
  const [text, setText] = useState('');
  const q = useQuery({ queryKey: ['contacts', 'pick', text], queryFn: () => api<{ items: { id: string; name: string | null; phone: string | null }[] }>(`/contacts?q=${encodeURIComponent(text)}`), enabled: !value && text.length > 1 });
  const items = q.data?.items ?? [];
  if (value) return <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm"><span className="font-medium">{value.name}</span><button type="button" className="text-indigo-600" onClick={() => onChange(null)}>Ganti</button></div>;
  return (
    <div>
      <input className="input" placeholder="Cari kontak (nama/nomor)…" value={text} onChange={(e) => setText(e.target.value)} />
      {items.length > 0 && (
        <ul className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-slate-200">
          {items.slice(0, 8).map((c) => (
            <li key={c.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => onChange({ id: c.id, name: c.name ?? c.phone ?? 'Tanpa nama' })}>{c.name ?? '—'} <span className="text-slate-400">{c.phone}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NewBookingModal({ onClose, contact: fixed, conversationId, onCreated }: { onClose: () => void; contact?: { id: string; name: string }; conversationId?: string; onCreated?: (id: string) => void }) {
  const types = useTypes();
  const refresh = useCalendarRefresh();
  const [contact, setContact] = useState(fixed ?? null);
  const [typeId, setTypeId] = useState('');
  const [host, setHost] = useState('');
  const [slot, setSlot] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [send, setSend] = useState(true);
  const active = (types.data ?? []).filter((t) => t.active && t.hosts.length);
  const type = active.find((t) => t.id === typeId);
  const create = useMutation({
    mutationFn: () => api<BookingRow>('/calendar/bookings', { body: { eventTypeId: typeId, contactId: contact!.id, start: slot, hostUserId: host || undefined, notes: notes || undefined, sendMessage: send, conversationId } }),
    onSuccess: (b) => {
      useUi.getState().toast('Booking dibuat', 'info');
      void refresh();
      onCreated?.(b.id);
      onClose();
    },
    onError: (e) => (toastError(e), setSlot(null)),
  });
  return (
    <Modal title="Buat booking" onClose={onClose} width="max-w-lg">
      <div className="space-y-3">
        <div><span className="label">Kontak</span><ContactPick value={contact} onChange={(v) => (setContact(v), setSlot(null))} /></div>
        <div>
          <label className="label" htmlFor="nb-type">Jenis acara</label>
          <select id="nb-type" className="input" value={typeId} onChange={(e) => (setTypeId(e.target.value), setHost(''), setSlot(null))}>
            <option value="">Pilih…</option>
            {active.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.durationMin} mnt · {EVENT_KINDS[t.kind]}</option>)}
          </select>
          {types.data && !active.length && <div className="mt-1"><NoEventTypeHint types={types.data} /></div>}
        </div>
        {type && (
          <>
            <div>
              <label className="label" htmlFor="nb-host">Anggota tim</label>
              <select id="nb-host" className="input" value={host} onChange={(e) => (setHost(e.target.value), setSlot(null))}>
                <option value="">Otomatis (PIC kontak / bergiliran)</option>
                {type.hosts.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
              </select>
            </div>
            <StaffSlotPicker key={`${typeId}${host}${contact?.id}`} url={`/calendar/availability?eventTypeId=${typeId}${contact ? `&contactId=${contact.id}` : ''}${host ? `&hostUserId=${host}` : ''}`} value={slot} onChange={setSlot} />
          </>
        )}
        <div><label className="label" htmlFor="nb-notes">Ringkasan kebutuhan</label><textarea id="nb-notes" className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Kirim konfirmasi ke pelanggan</label>
        {slot && <p className="text-sm font-medium">{formatWhen(Date.parse(slot), myZone())}</p>}
        <button className="btn-primary w-full" disabled={!slot || !contact || create.isPending} onClick={() => create.mutate()}>Buat booking</button>
      </div>
    </Modal>
  );
}

/** `/booking` di chat: pilih jenis acara → tautan personal disisipkan ke kotak tulis (belum terkirim). */
export function BookingLinkModal({ contactId, conversationId, onInsert, onClose }: { contactId: string; conversationId: string; onInsert: (text: string) => void; onClose: () => void }) {
  const types = useTypes();
  const make = useMutation({
    mutationFn: (eventTypeId: string) => api<{ url: string; text: string }>('/calendar/links', { body: { eventTypeId, contactId, conversationId } }),
    onSuccess: (r) => (onInsert(r.text), onClose()),
    onError: toastError,
  });
  const [manual, setManual] = useState(false);
  const active = (types.data ?? []).filter((t) => t.active && t.hosts.length);
  if (manual) return <NewBookingModal contact={{ id: contactId, name: 'Kontak percakapan ini' }} conversationId={conversationId} onClose={onClose} />;
  return (
    <Modal title="Tautan booking" onClose={onClose}>
      <p className="mb-2 text-sm text-slate-500">Pelanggan tinggal memilih tanggal & jam, tanpa mengisi data lagi. Teksnya muncul di kotak chat untuk Anda periksa sebelum dikirim.</p>
      <ul className="space-y-1.5">
        {active.map((t) => (
          <li key={t.id}>
            <button className="btn-outline w-full justify-between" disabled={make.isPending} onClick={() => make.mutate(t.id)}>
              <span>{t.name}</span><span className="text-xs text-slate-400">{t.durationMin} mnt · {EVENT_KINDS[t.kind]}</span>
            </button>
          </li>
        ))}
      </ul>
      {types.data && !active.length && <NoEventTypeHint types={types.data} />}
      <button className="btn-ghost mt-3 w-full" onClick={() => setManual(true)}>Atau jadwalkan sendiri sekarang</button>
    </Modal>
  );
}

export function BookingDetailModal({ id, me, onClose }: { id: string; me: Me; onClose: () => void }) {
  const q = useQuery({ queryKey: ['booking', id], queryFn: () => api<BookingRow>(`/calendar/bookings/${id}`) });
  const refresh = useCalendarRefresh();
  const [moving, setMoving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [slot, setSlot] = useState<string | null>(null);
  const [send, setSend] = useState(true);
  const [reason, setReason] = useState('');
  const act = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: unknown; method?: string }) => api(`/calendar/bookings/${id}${path}`, { method: method ?? 'POST', body: body ?? {} }),
    onSuccess: () => {
      setMoving(false);
      setCancelling(false);
      setSlot(null);
      void refresh();
    },
    onError: toastError,
  });
  const b = q.data;
  const edit = can(me, 'calendar.book');
  return (
    <Modal title={b?.title ?? 'Booking'} onClose={onClose} width="max-w-lg">
      {q.error ? <p role="alert" className="text-sm text-red-600">{q.error.message}</p> : !b ? <ListSkeleton rows={4} /> : (
        <div className="space-y-3 text-sm">
          <div>
            <p className="font-semibold">{formatWhen(Date.parse(b.startsAt), myZone())}</p>
            <p className="text-slate-500">{BOOKING_STATUS[b.status]} · {EVENT_KINDS[b.kind]} · {b.hostName ?? 'tanpa PIC'}{b.resourceName ? ` · ${b.resourceName}` : ''}</p>
          </div>
          {b.pendingChange && (
            <div role="alert" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
              <p className="font-medium">{b.pendingChange.type === 'moved' ? `Digeser dari kalender (semula ${formatWhen(Date.parse(b.pendingChange.previousStartsAt), myZone())}). Pelanggan belum diberi tahu.` : 'Acara ini dihapus dari kalender staf. Booking masih aktif.'}</p>
              {b.pendingChange.conflict && <p className="text-red-600">Jadwal baru bentrok dengan agenda lain.</p>}
              {edit && (
                <div className="flex flex-wrap gap-2">
                  {(b.pendingChange.type === 'moved'
                    ? [['notify', 'Beri tahu pelanggan'], ['silent', 'Simpan tanpa memberi tahu'], ['revert', 'Kembalikan jadwal lama']]
                    : [['restore', 'Pulihkan ke kalender'], ['cancel', 'Batalkan & beri tahu']]
                  ).map(([action, label]) => <button key={action} className="btn-outline" disabled={act.isPending} onClick={() => act.mutate({ path: '/resolve-change', body: { action } })}>{label}</button>)}
                </div>
              )}
            </div>
          )}
          {b.contactId && <p><span className="text-slate-500">Kontak:</span> <Link className="font-medium text-indigo-600" to={`/contacts?id=${b.contactId}`} onClick={onClose}>{b.contactName ?? 'Tanpa nama'}</Link> {b.contactPhone && <span className="text-slate-400">{b.contactPhone}</span>}</p>}
          {b.conversationId && can(me, 'inbox.view') && <Link className="text-indigo-600" to={`/inbox/${b.conversationId}`} onClick={onClose}>Buka percakapan</Link>}
          {b.meetingUrl && <p className="flex items-start gap-1.5"><Video size={14} className="mt-0.5 shrink-0" /><a className="break-all text-indigo-600 underline" href={b.meetingUrl} target="_blank" rel="noreferrer">{b.meetingUrl}</a></p>}
          {b.kind === 'online' && !b.meetingUrl && b.status === 'confirmed' && edit && <MeetingUrl onSave={(meetingUrl) => act.mutate({ path: '', method: 'PATCH', body: { meetingUrl } })} />}
          {b.locationText && <p className="flex items-start gap-1.5"><MapPin size={14} className="mt-0.5 shrink-0" />{b.locationText}</p>}
          {b.maps && <p className="flex gap-3 text-indigo-600"><a className="underline" href={b.maps.google} target="_blank" rel="noreferrer">Google Maps</a><a className="underline" href={b.maps.apple} target="_blank" rel="noreferrer">Apple Maps</a></p>}
          {b.notes && <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-2">{b.notes}</p>}
          {b.cancelReason && <p className="text-slate-500">Alasan batal: {b.cancelReason}</p>}
          {b.syncError && <p className="text-xs text-amber-600">Belum tersimpan di kalender staf: {b.syncError}</p>}
          {b.contactId && b.status === 'confirmed' && can(me, 'ai.use') && <Briefing id={b.id} />}
          {b.manageUrl && b.status === 'confirmed' && <button className="btn-ghost" onClick={() => copy(b.manageUrl!)}><Copy size={14} /> Salin tautan ubah/batal untuk pelanggan</button>}
          {edit && b.status !== 'cancelled' && (
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              {Date.parse(b.startsAt) <= Date.now() && b.status !== 'completed' && <button className="btn-primary" onClick={() => act.mutate({ path: '/outcome', body: { status: 'completed' } })}>Tandai hadir</button>}
              {Date.parse(b.startsAt) <= Date.now() && b.status !== 'no_show' && <button className="btn-outline" onClick={() => act.mutate({ path: '/outcome', body: { status: 'no_show' } })}>Tidak hadir</button>}
              {b.status === 'confirmed' && <button className="btn-outline" onClick={() => (setMoving(!moving), setCancelling(false), setSlot(null))}>Ubah jadwal</button>}
              {b.status === 'confirmed' && <button className="btn-danger" onClick={() => (setCancelling(!cancelling), setMoving(false))}>Batalkan</button>}
            </div>
          )}
          {moving && (
            <div className="space-y-2">
              <StaffSlotPicker url={`/calendar/bookings/${id}/slots`} value={slot} onChange={setSlot} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Beri tahu pelanggan</label>
              <button className="btn-primary w-full" disabled={!slot || act.isPending} onClick={() => act.mutate({ path: '/reschedule', body: { start: slot, sendMessage: send } })}>Pindahkan jadwal</button>
            </div>
          )}
          {cancelling && (
            <div className="space-y-2 rounded-xl bg-red-50 p-3">
              <input className="input" placeholder="Alasan (opsional)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} /> Beri tahu pelanggan</label>
              <button className="btn-danger w-full" disabled={act.isPending} onClick={() => act.mutate({ path: '/cancel', body: { reason: reason || undefined, sendMessage: send } })}>Batalkan booking</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function MeetingUrl({ onSave }: { onSave: (url: string) => void }) {
  const [url, setUrl] = useState('');
  return (
    <div className="flex gap-2">
      <input className="input" placeholder="Tautan rapat (https://…)" value={url} onChange={(e) => setUrl(e.target.value)} />
      <button className="btn-outline shrink-0" disabled={!/^https?:\/\//.test(url)} onClick={() => onSave(url)}>Simpan</button>
    </div>
  );
}

/** Pratinjau saja: tidak disimpan, tidak dikirim. */
function Briefing({ id }: { id: string }) {
  const run = useMutation({ mutationFn: () => api<{ summary: string[]; questions: string[]; pinned: string[]; products: string[] }>(`/ai/calendar/briefing/${id}`, { body: {} }), onError: toastError });
  const r = run.data;
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <div>
        <p className="text-xs font-semibold text-slate-500">{title}</p>
        <ul className="list-disc pl-4">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
      </div>
    );
  return (
    <div className="space-y-2">
      <AiButton busy={run.isPending} onClick={() => run.mutate()}>1-Click Pre-Meeting Briefing</AiButton>
      {r && (
        <div className="space-y-2 rounded-xl bg-violet-50 p-3">
          {list('Catatan penting (tersemat)', r.pinned)}
          {list('Ringkasan percakapan (AI)', r.summary)}
          {list('Produk diminati', r.products)}
          {list('Saran pertanyaan (AI)', r.questions)}
          <p className="text-xs text-slate-400">Pratinjau — periksa sebelum dipakai.</p>
        </div>
      )}
    </div>
  );
}

/** "Sarankan slot kosong": AI membaca preferensi waktu, mesin ketersediaan yang mencocokkan; draf bisa diubah. */
export function SuggestSlotsModal({ contactId, conversationId, onInsert, onClose }: { contactId: string; conversationId: string; onInsert: (text: string) => void; onClose: () => void }) {
  const types = useTypes();
  const active = (types.data ?? []).filter((t) => t.active && t.hosts.length);
  const [typeId, setTypeId] = useState('');
  const [draft, setDraft] = useState('');
  const [link, setLink] = useState(true);
  const chosen = typeId || active[0]?.id || '';
  const run = useMutation({
    mutationFn: () => api<{ matched: boolean; draft: string }>('/ai/calendar/suggest-slots', { body: { conversationId, eventTypeId: chosen } }),
    onSuccess: (r) => setDraft(r.draft),
    onError: toastError,
  });
  const insert = useMutation({
    mutationFn: async () => (link ? `${draft}\n\nAtau pilih sendiri di sini: ${(await api<{ url: string }>('/calendar/links', { body: { eventTypeId: chosen, contactId, conversationId } })).url}` : draft),
    onSuccess: (text) => (onInsert(text), onClose()),
    onError: toastError,
  });
  return (
    <Modal title="Sarankan slot kosong" onClose={onClose}>
      <div className="space-y-3">
        <select className="input" aria-label="Jenis acara" value={chosen} onChange={(e) => (setTypeId(e.target.value), setDraft(''))}>
          {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {types.data && !active.length && <NoEventTypeHint types={types.data} />}
        <AiButton busy={run.isPending} disabled={!chosen} onClick={() => run.mutate()}>Baca pesan & cocokkan jadwal</AiButton>
        {draft && (
          <>
            <textarea className="input" rows={8} aria-label="Draf balasan" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={link} onChange={(e) => setLink(e.target.checked)} /> Sertakan tautan booking</label>
            <button className="btn-primary w-full" disabled={insert.isPending} onClick={() => insert.mutate()}>Masukkan ke kotak chat</button>
            <p className="text-xs text-slate-400">Belum terkirim. Slot belum dikunci sampai pelanggan memilih atau Anda membuat booking.</p>
          </>
        )}
      </div>
    </Modal>
  );
}
