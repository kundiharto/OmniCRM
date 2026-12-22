import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ExternalLink, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { cleanSocialLink, isAddressKey } from '@omni/shared';
import { api, rupiah, type Me, can } from '../lib/api';
import { toastError } from '../lib/store';
import type { FieldDef } from '../pages/ContactFields';
import { ActionHint } from './ActionHint';

/** Profil kontak dinamis: semua field berkelompok, input sesuai tipe, kelengkapan profil (ADR-0020). */
export function ProfileFields({ contactId, values, me }: { contactId: string; values: Record<string, unknown>; me?: Me }) {
  const qc = useQueryClient();
  const defs = useQuery({ queryKey: ['contact-fields'], queryFn: () => api<FieldDef[]>('/contact-fields'), staleTime: 60_000 });
  const [showEmpty, setShowEmpty] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const save = useMutation({
    mutationFn: (v: Record<string, unknown>) => api(`/contacts/${contactId}/fields`, { method: 'PATCH', body: v }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['contact', contactId] }),
    onError: toastError,
  });
  // Field alamat dikelola bagian "Alamat" (editor berjenjang, ADR-0029)
  const list = (defs.data ?? []).filter((d) => d.showInPanel && !isAddressKey(d.key));
  if (!list.length) {
    // Tunggu data: jangan menawarkan pemasangan saat daftar field masih dimuat
    return defs.data ? (
      <div className="border-b border-slate-100 px-5 py-3">
        <ActionHint code="contacts.no_fields" tone="plain">Belum ada field profil (identitas, alamat, bisnis, preferensi).</ActionHint>
      </div>
    ) : null;
  }
  const filled = (d: FieldDef) => values[d.key] != null && values[d.key] !== '' && !(Array.isArray(values[d.key]) && !(values[d.key] as unknown[]).length);
  const required = list.filter((d) => d.required);
  const scoreBase = required.length ? required : list;
  const score = Math.round((scoreBase.filter(filled).length / scoreBase.length) * 100);
  const groups = [...new Set(list.map((d) => d.group))];
  return (
    <div className="border-b border-slate-100 px-5 py-4">
      <div className="mb-2 flex items-center gap-2">
        <h4 className="flex-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Profil</h4>
        <div className="flex items-center gap-1 text-[11px] text-slate-500" title={required.length ? 'Kelengkapan field wajib' : 'Kelengkapan semua field'}>
          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-100"><div className={`h-full ${score >= 80 ? 'bg-emerald-500' : score >= 40 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ width: `${score}%` }} /></div>
          {score}%
        </div>
        <button className={`text-[11px] ${showEmpty ? 'text-indigo-600' : 'text-slate-400'} hover:text-indigo-600`} onClick={() => setShowEmpty((v) => !v)}>{showEmpty ? 'Sembunyikan kosong' : 'Isi lengkap'}</button>
        {can(me, 'contacts.fields') && <Link to="/settings/fields" className="text-slate-300 hover:text-slate-600" title="Atur field"><Settings2 size={12} /></Link>}
      </div>
      {groups.map((g) => {
        const fields = list.filter((d) => d.group === g && (showEmpty || filled(d) || d.required));
        const total = list.filter((d) => d.group === g);
        if (!fields.length && !showEmpty) {
          return (
            <button key={g} onClick={() => setShowEmpty(true)} className="flex w-full items-center gap-1 py-1 text-left text-[11px] text-slate-400 hover:text-indigo-600">
              <ChevronRight size={12} /> {g} <span className="text-slate-300">· {total.length} field kosong</span>
            </button>
          );
        }
        const open = !collapsed[g];
        return (
          <div key={g} className="mb-1.5">
            <button onClick={() => setCollapsed({ ...collapsed, [g]: open })} className="flex w-full items-center gap-1 py-1 text-left text-[11px] font-semibold text-slate-500">
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {g}
              <span className="font-normal text-slate-300">{total.filter(filled).length}/{total.length}</span>
            </button>
            {open && (
              <div className="space-y-1 pl-4">
                {fields.map((d) => <FieldRow key={d.id} d={d} value={values[d.key]} onSave={(v) => save.mutate({ [d.key]: v })} />)}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function age(iso: string) {
  const b = new Date(iso);
  const n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--;
  return a >= 0 && a < 130 ? a : null;
}

function quickLink(d: FieldDef, v: unknown): string | null {
  if (v == null || v === '') return null;
  const s = String(v);
  if (d.type === 'url') return s;
  if (d.type === 'email') return `mailto:${s}`;
  if (d.type === 'phone') return `https://wa.me/${s}`;
  if (d.type === 'social') {
    const h = s.replace(/^@/, '');
    if (/tiktok/i.test(d.key + d.label)) return `https://www.tiktok.com/@${h}`;
    if (/twitter|x_/i.test(d.key + d.label)) return `https://x.com/${h}`;
    return `https://instagram.com/${h}`;
  }
  return null;
}

/** Label singkat platform dari tautan (ADR-0031). */
const PLATFORM: Record<string, [string, string]> = {
  instagram: ['IG', 'tone-pink'], tiktok: ['TT', 'tone-slate'], linkedin: ['in', 'tone-sky'], facebook: ['f', 'tone-indigo'], x: ['X', 'tone-slate'], youtube: ['YT', 'tone-red'], telegram: ['TG', 'tone-sky'],
};
function LinkIcon({ href }: { href: string }) {
  const p = PLATFORM[cleanSocialLink(href)?.platform ?? ''];
  return p ? <span className={`inline-flex h-4 min-w-4 items-center justify-center rounded px-0.5 text-[9px] font-semibold ${p[1]}`}>{p[0]}</span> : <ExternalLink size={12} />;
}

function FieldRow({ d, value, onSave }: { d: FieldDef; value: unknown; onSave: (v: unknown) => void }) {
  const cls = 'input py-1 text-xs';
  const display = Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value);
  const link = quickLink(d, value);
  const label = (
    <span className="w-24 shrink-0 truncate pt-1 text-xs text-slate-500" title={d.helpText ?? d.label}>
      {d.label}
      {d.required && <span className="text-red-500">*</span>}
    </span>
  );
  let input: React.ReactNode;
  switch (d.type) {
    case 'boolean':
      input = (
        <select className={cls} value={value === true ? 'y' : value === false ? 'n' : ''} onChange={(e) => onSave(e.target.value === '' ? null : e.target.value === 'y')}>
          <option value="">—</option><option value="y">Ya</option><option value="n">Tidak</option>
        </select>
      );
      break;
    case 'select':
      input = (
        <select className={cls} value={display} onChange={(e) => onSave(e.target.value || null)}>
          <option value="">{d.placeholder ?? '—'}</option>
          {d.options.map((o) => <option key={o}>{o}</option>)}
        </select>
      );
      break;
    case 'multiselect': {
      const cur = Array.isArray(value) ? (value as string[]) : [];
      input = (
        <div className="flex flex-wrap gap-1 py-0.5">
          {d.options.map((o) => (
            <button key={o} onClick={() => onSave(cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o])} className={`rounded-full px-2 py-0.5 text-[11px] ${cur.includes(o) ? 'chip-on' : 'chip-off'}`}>{o}</button>
          ))}
        </div>
      );
      break;
    }
    case 'textarea':
      input = <textarea key={display} className={`${cls} resize-none`} rows={2} defaultValue={display} placeholder={d.placeholder ?? ''} onBlur={(e) => e.target.value !== display && onSave(e.target.value || null)} />;
      break;
    case 'date':
      input = (
        <div className="flex items-center gap-1">
          <input key={display} type="date" className={cls} defaultValue={display} onBlur={(e) => e.target.value !== display && onSave(e.target.value || null)} />
          {/lahir/i.test(d.key + d.label) && display && age(display) != null && <span className="shrink-0 text-[11px] text-slate-400">{age(display)} th</span>}
        </div>
      );
      break;
    case 'number':
    case 'currency':
      input = (
        <div className="flex items-center gap-1">
          <input key={display} type="number" className={cls} defaultValue={display} placeholder={d.placeholder ?? ''} onBlur={(e) => e.target.value !== display && onSave(e.target.value === '' ? null : Number(e.target.value))} />
          {d.type === 'currency' && value != null && <span className="shrink-0 text-[11px] text-slate-400">{rupiah(Number(value))}</span>}
        </div>
      );
      break;
    default:
      input = (
        <input
          key={display}
          type={d.type === 'email' ? 'email' : d.type === 'url' ? 'url' : d.type === 'phone' ? 'tel' : 'text'}
          className={cls}
          defaultValue={display}
          placeholder={d.placeholder ?? ''}
          onBlur={(e) => e.target.value !== display && onSave(e.target.value || null)}
        />
      );
  }
  return (
    <label className="flex items-start gap-2">
      {label}
      <div className="min-w-0 flex-1">{input}</div>
      {link && <a href={link} target="_blank" rel="noreferrer" className="pt-1.5 text-slate-300 hover:text-indigo-600" title="Buka"><LinkIcon href={link} /></a>}
    </label>
  );
}
