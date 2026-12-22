/**
 * Impor/ekspor & sinkron kontak eksternal (ADR-0040). Pratinjau-dulu: tidak ada perubahan tanpa konfirmasi,
 * tidak ada penimpaan tanpa keputusan per field. Tanpa keadaan di server: pratinjau dihitung ulang saat "terapkan".
 */
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { contactExternalLinks, contactSyncAccounts, contactTags, contacts, tags } from '@omni/db';
import {
  SYNC_FIELDS,
  buildVcard,
  contactsToCsv,
  diffFields,
  emptySync,
  matchKeys,
  normalizePhone,
  toValues,
  type FieldChange,
  type FieldPolicy,
  type Resolution,
  type SyncContact,
  type SyncField,
  type SyncMode,
  type SyncValues,
  type AddressText,
} from '@omni/shared';
import type { AuthUser } from '../auth.ts';
import { HttpError, db } from '../context.ts';
import { addressOf, mapAddressText } from './address.ts';
import { audit } from './audit.ts';
import { contactScope } from './scope.ts';
import type { ContactProvider } from './contact-providers/types.ts';

type ContactRow = typeof contacts.$inferSelect;
export type SyncSource = 'vcard' | 'csv' | 'google' | 'apple' | 'simulator';

export interface PlanOptions {
  source: SyncSource;
  mode: SyncMode;
  policy: Partial<Record<SyncField, FieldPolicy>>;
  countryCode: string;
  account?: typeof contactSyncAccounts.$inferSelect;
  /** Tag CRM yang boleh dikirim keluar (hanya akun dua arah/ekspor) */
  crmTagId?: string | null;
}

export type ItemKind = 'create_local' | 'link' | 'update_local' | 'push_create' | 'ambiguous' | 'out_of_scope' | 'blocked' | 'duplicate_in_source' | 'unchanged';
export interface PlanItem {
  key: string;
  kind: ItemKind;
  matchedBy: 'tautan' | 'nomor' | 'email' | null;
  local: { id: string; name: string | null; phone: string | null; email: string | null; verificationStatus: string } | null;
  candidates?: { id: string; name: string | null }[];
  remote: { name: string | null; phones: string[]; emails: string[]; company: string | null; labels: string[] } | null;
  changes: FieldChange[];
  /** Nomor/email tambahan di sumber yang tidak ikut diimpor (CRM menyimpan satu nomor & satu email utama) */
  extras: string[];
  warnings: string[];
  defaultApply: boolean;
}
export interface Plan {
  items: PlanItem[];
  summary: Record<ItemKind, number> & { total: number };
}

const KINDS: ItemKind[] = ['create_local', 'link', 'update_local', 'push_create', 'ambiguous', 'out_of_scope', 'blocked', 'duplicate_in_source', 'unchanged'];
const dobText = (c: ContactRow) => (c.dobMonth && c.dobDay ? (c.dobYear ? `${c.dobYear}-${String(c.dobMonth).padStart(2, '0')}-${String(c.dobDay).padStart(2, '0')}` : `--${String(c.dobMonth).padStart(2, '0')}-${String(c.dobDay).padStart(2, '0')}`) : null);

export function localValues(c: ContactRow): SyncValues {
  const a = addressOf(c.customAttrs);
  return { name: c.name, phone: c.phone, email: c.email?.toLowerCase() ?? null, company: c.company, birthday: dobText(c), alamat: a.alamat ?? null, kota: a.kota ?? null, provinsi: a.provinsi ?? null, kode_pos: a.kode_pos ?? c.postalCode ?? null };
}

export function assertCanSync(me: AuthUser) {
  // Peran dengan data tersamarkan tidak boleh mengekspor/menyinkron (nilai asli bocor lewat berkas/penyedia)
  if (me.masked.has('phone') || me.masked.has('email')) throw new HttpError(403, 'Peran dengan nomor/email tersamarkan tidak boleh mengekspor atau menyinkron kontak');
}

/** Hitung rencana impor/sinkron. `incoming` boleh dari berkas maupun penyedia. */
export async function buildPlan(me: AuthUser, incoming: SyncContact[], o: PlanOptions): Promise<Plan> {
  const keys = incoming.map((c) => ({ ...matchKeys(c, o.countryCode), c }));
  const phones = [...new Set(keys.flatMap((k) => k.phones))];
  const emails = [...new Set(keys.flatMap((k) => k.emails))];
  const scope = await contactScope(me);
  const links = o.account ? await db.select().from(contactExternalLinks).where(eq(contactExternalLinks.accountId, o.account.id)) : [];
  const linkByExt = new Map(links.map((l) => [l.externalId, l]));

  const wanted = [...new Set(links.map((l) => l.contactId))];
  const conds: SQL[] = [];
  if (phones.length) conds.push(inArray(contacts.phone, phones));
  if (emails.length) conds.push(sql`lower(${contacts.email}) in (${sql.join(emails.map((e) => sql`${e}`), sql`, `)})`);
  if (wanted.length) conds.push(inArray(contacts.id, wanted));
  const found = conds.length ? await db.select().from(contacts).where(and(eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), sql`(${sql.join(conds, sql` or `)})`)) : [];
  const visible = new Set(found.length ? (await db.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, found.map((f) => f.id)), scope))).map((r) => r.id) : []);
  const byPhone = new Map<string, ContactRow[]>();
  const byEmail = new Map<string, ContactRow[]>();
  const byId = new Map(found.map((c) => [c.id, c]));
  for (const c of found) {
    if (c.phone) byPhone.set(c.phone, [...(byPhone.get(c.phone) ?? []), c]);
    if (c.email) byEmail.set(c.email.toLowerCase(), [...(byEmail.get(c.email.toLowerCase()) ?? []), c]);
  }

  const items: PlanItem[] = [];
  const seen = new Set<string>();
  const usedLocal = new Set<string>();
  incoming.forEach((c, i) => {
    const k = keys[i]!;
    const remoteVals = toValues(c, o.countryCode);
    const key = c.externalId && o.account ? `x:${c.externalId}` : `i:${i}`;
    const remote = { name: remoteVals.name, phones: c.phones, emails: c.emails, company: remoteVals.company, labels: c.labels };
    const extras = [...k.phones.filter((p) => p !== remoteVals.phone), ...k.emails.filter((e) => e !== remoteVals.email)];
    const base: Omit<PlanItem, 'kind' | 'matchedBy' | 'local' | 'changes' | 'defaultApply'> = { key, remote, extras, warnings: [] };
    const idKeys = [...k.phones.map((p) => `p:${p}`), ...k.emails.map((e) => `e:${e}`)];
    if (idKeys.some((x) => seen.has(x))) {
      items.push({ ...base, kind: 'duplicate_in_source', matchedBy: null, local: null, changes: [], defaultApply: false, warnings: ['Nomor/email yang sama muncul lebih dari sekali di sumber — baris ini dilewati'] });
      return;
    }
    idKeys.forEach((x) => seen.add(x));

    // 1) tautan lama → 2) nomor → 3) email
    const link = c.externalId ? linkByExt.get(c.externalId) : undefined;
    let matched: ContactRow[] = [];
    let by: PlanItem['matchedBy'] = null;
    if (link && byId.get(link.contactId)) (matched = [byId.get(link.contactId)!], (by = 'tautan'));
    if (!matched.length) {
      const p = [...new Map(k.phones.flatMap((x) => byPhone.get(x) ?? []).map((x) => [x.id, x])).values()];
      if (p.length) (matched = p, (by = 'nomor'));
    }
    if (!matched.length) {
      const e = [...new Map(k.emails.flatMap((x) => byEmail.get(x) ?? []).map((x) => [x.id, x])).values()];
      if (e.length) (matched = e, (by = 'email'));
    }
    if (!matched.length) {
      const hasChannel = !!(remoteVals.phone || remoteVals.email);
      const changes = SYNC_FIELDS.filter((f) => remoteVals[f]).map((f) => ({ field: f, local: null, remote: remoteVals[f], base: null, kind: 'fill_local' as const, default: 'remote' as const }));
      items.push({ ...base, kind: o.mode === 'export_only' ? 'blocked' : 'create_local', matchedBy: null, local: null, changes, defaultApply: hasChannel && o.mode !== 'export_only', warnings: [...(hasChannel ? [] : ['Tanpa nomor/email yang valid — tidak bisa dihubungi; tidak dipilih otomatis']), ...(o.mode === 'export_only' ? ['Akun ini hanya mengirim (tidak mengambil kontak baru)'] : [])] });
      return;
    }
    if (matched.length > 1) {
      items.push({ ...base, kind: 'ambiguous', matchedBy: by, local: null, candidates: matched.map((m) => ({ id: m.id, name: m.name })), changes: [], defaultApply: false, warnings: ['Cocok dengan lebih dari satu kontak CRM — gabungkan duplikatnya dulu agar tidak salah tautan'] });
      return;
    }
    const l = matched[0]!;
    const brief = { id: l.id, name: l.name, phone: l.phone, email: l.email, verificationStatus: l.verificationStatus };
    if (!visible.has(l.id)) {
      items.push({ ...base, kind: 'out_of_scope', matchedBy: by, local: { ...brief, name: null, phone: null, email: null }, changes: [], defaultApply: false, warnings: ['Kontak ini sudah ada di CRM tetapi di luar cakupan data Anda — tidak diubah'] });
      return;
    }
    if (usedLocal.has(l.id)) {
      items.push({ ...base, kind: 'duplicate_in_source', matchedBy: by, local: brief, changes: [], defaultApply: false, warnings: ['Kontak CRM yang sama sudah dicocokkan dengan baris lain di sumber'] });
      return;
    }
    usedLocal.add(l.id);
    if (['ignored', 'not_customer'].includes(l.verificationStatus)) {
      items.push({ ...base, kind: 'blocked', matchedBy: by, local: brief, changes: [], defaultApply: false, warnings: ['Kontak ini ditandai diabaikan / bukan pelanggan — tidak disentuh'] });
      return;
    }
    const baseSnap = link ? (link.base as Partial<SyncValues>) : null;
    const changes = diffFields(localValues(l), remoteVals, baseSnap, o.policy, o.mode);
    const warnings: string[] = [];
    if (['pending', 'needs_review'].includes(l.verificationStatus)) warnings.push('Kontak ini masih calon/perlu ditinjau; menerapkan impor akan menandainya terverifikasi');
    items.push({ ...base, kind: !changes.length ? 'unchanged' : link ? 'update_local' : 'link', matchedBy: by, local: brief, changes, defaultApply: changes.some((x) => x.default !== 'skip'), warnings });
  });

  // Kirim kontak CRM yang belum ada di penyedia (akun dua arah/ekspor dengan tag terpilih)
  if (o.account && o.mode !== 'import_only' && o.crmTagId) {
    const linkedIds = new Set(links.map((l) => l.contactId));
    const matchedIds = new Set(items.map((x) => x.local?.id).filter(Boolean) as string[]);
    const rows = await db
      .select({ c: contacts })
      .from(contacts)
      .innerJoin(contactTags, eq(contactTags.contactId, contacts.id))
      .where(and(eq(contactTags.tagId, o.crmTagId), eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), eq(contacts.verificationStatus, 'verified'), scope))
      .limit(2000);
    for (const { c } of rows) {
      if (linkedIds.has(c.id) || matchedIds.has(c.id)) continue;
      const v = localValues(c);
      items.push({
        key: `l:${c.id}`,
        kind: 'push_create',
        matchedBy: null,
        local: { id: c.id, name: c.name, phone: c.phone, email: c.email, verificationStatus: c.verificationStatus },
        remote: null,
        changes: SYNC_FIELDS.filter((f) => v[f]).map((f) => ({ field: f, local: v[f], remote: null, base: null, kind: 'fill_remote' as const, default: 'local' as const })),
        extras: [],
        warnings: ['Akan dibuat sebagai kontak baru di penyedia (tag CRM terpilih)'],
        defaultApply: true,
      });
    }
  }
  const summary = Object.fromEntries(KINDS.map((k) => [k, items.filter((x) => x.kind === k).length])) as Plan['summary'];
  summary.total = items.length;
  return { items, summary };
}

// ── Terapkan ─────────────────────────────────────────────────────────────────
export interface Decision {
  key: string;
  apply: boolean;
  /** keputusan per field; yang tidak disebut memakai usulan awal */
  fields?: Partial<Record<SyncField, Resolution>>;
}
export interface ApplyResult {
  created: number;
  updated: number;
  linked: number;
  pushedCreated: number;
  pushedUpdated: number;
  skipped: number;
  errors: { key: string; reason: string }[];
}

const fieldsOfKind = (items: FieldChange[], d: Decision | undefined, o: PlanOptions): Map<SyncField, Resolution> => {
  const m = new Map<SyncField, Resolution>();
  for (const ch of items) {
    let r = d?.fields?.[ch.field] ?? ch.default;
    if (o.mode === 'import_only' && r === 'local') r = 'skip';
    if (o.mode === 'export_only' && r === 'remote') r = 'skip';
    m.set(ch.field, r);
  }
  return m;
};

/** Teks alamat → kolom kontak (cocokkan referensi wilayah; yang tak cocok disimpan sebagai teks lama, tidak dibuang). */
async function addressPatch(current: ContactRow | null, text: AddressText): Promise<Partial<typeof contacts.$inferInsert>> {
  const m = await mapAddressText(text);
  const foreign = !!m.countryCode && m.countryCode !== 'ID';
  const prev = current ? Object.fromEntries(Object.entries(current.customAttrs).filter(([k]) => !(['alamat', 'kota', 'provinsi', 'kecamatan', 'kelurahan', 'kode_pos', 'negara'] as string[]).includes(k))) : {};
  const attrs = foreign ? text : { ...(text.alamat ? { alamat: text.alamat } : {}), ...(current ? { patokan: addressOf(current.customAttrs).patokan } : {}), ...m.canonical };
  return {
    customAttrs: { ...prev, ...Object.fromEntries(Object.entries(attrs).filter(([, v]) => v)) },
    countryCode: m.countryCode ?? (text.alamat ? 'ID' : null),
    regionCode: m.region?.code ?? null,
    postalCode: m.postalCode,
    addressLegacy: m.unmatched.length ? { values: text as Record<string, string>, unmatched: m.unmatched, at: new Date().toISOString() } : null,
  };
}

async function writeLocal(me: AuthUser, id: string | null, v: Partial<SyncValues>, sourceLabel: string): Promise<string> {
  const patch: Partial<typeof contacts.$inferInsert> = {};
  if (v.name) patch.name = v.name.slice(0, 120);
  if (v.phone) patch.phone = v.phone;
  if (v.email) patch.email = v.email;
  if (v.company) patch.company = v.company.slice(0, 120);
  if (v.birthday) {
    const m = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/.exec(v.birthday);
    if (m) Object.assign(patch, { dobDay: +m[3]!, dobMonth: +m[2]!, dobYear: m[1] ? +m[1] : null });
  }
  const addr: AddressText = {};
  const [cur] = id ? await db.select().from(contacts).where(eq(contacts.id, id)) : [];
  const curAddr = cur ? addressOf(cur.customAttrs) : {};
  const touches = (['alamat', 'kota', 'provinsi', 'kode_pos'] as const).some((f) => v[f] != null);
  if (touches) {
    for (const f of ['alamat', 'kota', 'provinsi', 'kode_pos'] as const) {
      const val = v[f] ?? curAddr[f];
      if (val) addr[f] = val;
    }
    Object.assign(patch, await addressPatch(cur ?? null, addr));
  }
  if (id) {
    // Impor menandai calon kontak sebagai terverifikasi: pengguna sengaja mengonfirmasi lewat pratinjau
    if (cur && ['pending', 'needs_review'].includes(cur.verificationStatus)) Object.assign(patch, { verificationStatus: 'verified', verificationDecidedAt: new Date(), verificationDecidedBy: me.id });
    if (Object.keys(patch).length) await db.update(contacts).set(patch).where(eq(contacts.id, id));
    return id;
  }
  const [row] = await db
    .insert(contacts)
    .values({ ...patch, workspaceId: me.workspaceId, ownerUserId: me.dataScope === 'workspace' ? null : me.id, source: sourceLabel, verificationStatus: 'verified', verificationDecidedAt: new Date(), verificationDecidedBy: me.id })
    .returning({ id: contacts.id });
  return row!.id;
}

async function labelsToTags(workspaceId: string, contactId: string, labels: string[]) {
  for (const raw of labels.slice(0, 10)) {
    const name = raw.trim().slice(0, 40);
    if (!name) continue;
    await db.insert(tags).values({ workspaceId, name }).onConflictDoNothing();
    const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, workspaceId), eq(tags.name, name)));
    if (t) await db.insert(contactTags).values({ contactId, tagId: t.id }).onConflictDoNothing();
  }
}

export interface ApplyOptions extends PlanOptions {
  labelsAsTags: boolean;
  provider?: ContactProvider;
  /** label di penyedia untuk kontak yang dikirim */
  pushLabel?: string | null;
}

export async function applyPlan(me: AuthUser, incoming: SyncContact[], decisions: Decision[], o: ApplyOptions): Promise<ApplyResult> {
  const plan = await buildPlan(me, incoming, o); // dihitung ulang: keputusan hanya berlaku pada hasil terbaru
  const dec = new Map(decisions.map((d) => [d.key, d]));
  const res: ApplyResult = { created: 0, updated: 0, linked: 0, pushedCreated: 0, pushedUpdated: 0, skipped: 0, errors: [] };
  const byKey = new Map(incoming.map((c, i) => [c.externalId && o.account ? `x:${c.externalId}` : `i:${i}`, c]));
  const src = o.source === 'vcard' ? 'import:vcard' : o.source === 'csv' ? 'import:csv' : `sync:${o.source}`;

  for (const it of plan.items) {
    const d = dec.get(it.key);
    if (!d?.apply) {
      res.skipped++;
      continue;
    }
    try {
      const rc = byKey.get(it.key);
      const sel = fieldsOfKind(it.changes, d, o);
      const take = (r: Resolution) => Object.fromEntries(it.changes.filter((c) => sel.get(c.field) === r).map((c) => [c.field, r === 'remote' ? c.remote : c.local])) as Partial<SyncValues>;
      const remoteTake = take('remote');
      const localTake = take('local');

      if (it.kind === 'create_local') {
        const vals = Object.fromEntries(it.changes.filter((c) => sel.get(c.field) === 'remote').map((c) => [c.field, c.remote])) as Partial<SyncValues>;
        // nomor/email tambahan tetap dipakai agar duplikat berikutnya terdeteksi? tidak: CRM menyimpan satu utama
        const dup = vals.phone || vals.email ? await findExisting(me.workspaceId, vals) : null;
        if (dup) throw new Error('Nomor/email baru saja dipakai kontak lain — buat pratinjau ulang');
        const id = await writeLocal(me, null, vals, src);
        if (o.labelsAsTags && rc?.labels.length) await labelsToTags(me.workspaceId, id, rc.labels);
        if (o.account && rc?.externalId) {
          const full = Object.fromEntries(it.changes.map((c) => [c.field, c.remote]));
          await db.insert(contactExternalLinks).values({ workspaceId: me.workspaceId, accountId: o.account.id, contactId: id, externalId: rc.externalId, etag: rc.etag ?? null, base: full }).onConflictDoNothing();
        }
        res.created++;
      } else if (it.kind === 'link' || it.kind === 'update_local') {
        const id = it.local!.id;
        if (Object.keys(remoteTake).length) {
          if (remoteTake.phone) {
            const clash = await findExisting(me.workspaceId, { phone: remoteTake.phone }, id);
            if (clash) delete remoteTake.phone;
          }
          if (remoteTake.email) {
            const clash = await findExisting(me.workspaceId, { email: remoteTake.email }, id);
            if (clash) delete remoteTake.email;
          }
        }
        await writeLocal(me, id, remoteTake, src);
        if (o.labelsAsTags && rc?.labels.length) await labelsToTags(me.workspaceId, id, rc.labels);
        let etag = rc?.etag ?? null;
        if (o.provider && rc?.externalId && Object.keys(localTake).length) {
          etag = (await o.provider.update(rc.externalId, rc.etag ?? null, localTake)).etag ?? etag;
          res.pushedUpdated++;
        }
        if (o.account && rc?.externalId) {
          // Base = nilai yang disepakati kedua sisi; field yang masih berbeda mempertahankan base lama (konflik tetap terdeteksi)
          const [lc] = await db.select().from(contacts).where(eq(contacts.id, id));
          const lv = localValues(lc!);
          const remoteAfter = { ...toValues(rc, o.countryCode), ...localTake };
          const nb = Object.fromEntries(SYNC_FIELDS.map((f) => [f, (lv[f] ?? '').toLowerCase() === (remoteAfter[f] ?? '').toLowerCase() ? lv[f] : (it.changes.find((c) => c.field === f)?.base ?? null)]));
          await db
            .insert(contactExternalLinks)
            .values({ workspaceId: me.workspaceId, accountId: o.account.id, contactId: id, externalId: rc.externalId, etag, base: nb })
            .onConflictDoUpdate({ target: [contactExternalLinks.accountId, contactExternalLinks.externalId], set: { etag, base: nb, lastSyncedAt: new Date() } });
        }
        if (it.kind === 'link') res.linked++;
        else res.updated++;
      } else if (it.kind === 'push_create') {
        if (!o.provider || !o.account) throw new Error('Penyedia tidak tersedia');
        const [lc] = await db.select().from(contacts).where(eq(contacts.id, it.local!.id));
        const v = localValues(lc!);
        const sc: SyncContact = { ...emptySync(), name: v.name, phones: v.phone ? [v.phone] : [], emails: v.email ? [v.email] : [], company: v.company, birthday: v.birthday, street: v.alamat, city: v.kota, region: v.provinsi, postal: v.kode_pos };
        const made = await o.provider.create(sc, o.pushLabel ?? null);
        await db.insert(contactExternalLinks).values({ workspaceId: me.workspaceId, accountId: o.account.id, contactId: lc!.id, externalId: made.externalId, etag: made.etag, base: v }).onConflictDoNothing();
        res.pushedCreated++;
      } else res.skipped++;
    } catch (err) {
      res.errors.push({ key: it.key, reason: (err as Error).message.slice(0, 200) });
    }
  }
  const actor = { workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName };
  await audit(actor, 'contact.sync', 'contact_sync', o.account?.id ?? null, null, { source: o.source, mode: o.mode, created: res.created, updated: res.updated, linked: res.linked, pushedCreated: res.pushedCreated, pushedUpdated: res.pushedUpdated, skipped: res.skipped, errors: res.errors.length });
  return res;
}

async function findExisting(workspaceId: string, v: Partial<SyncValues>, exceptId?: string) {
  const conds = [v.phone ? eq(contacts.phone, v.phone) : undefined, v.email ? sql`lower(${contacts.email}) = ${v.email.toLowerCase()}` : undefined].filter(Boolean) as SQL[];
  if (!conds.length) return null;
  const [r] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), exceptId ? sql`${contacts.id} <> ${exceptId}` : undefined, sql`(${sql.join(conds, sql` or `)})`))
    .limit(1);
  return r ?? null;
}

// ── Ekspor ───────────────────────────────────────────────────────────────────────────
export async function exportContacts(me: AuthUser, sel: { ids?: string[]; tagId?: string | null }, format: 'vcf' | 'csv') {
  assertCanSync(me);
  if (!sel.ids?.length && !sel.tagId) throw new HttpError(400, 'Pilih kontak atau tag yang akan diekspor — ekspor tanpa pilihan tidak diizinkan');
  const conds: (SQL | undefined)[] = [eq(contacts.workspaceId, me.workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), eq(contacts.isGroup, false), eq(contacts.verificationStatus, 'verified'), await contactScope(me)];
  if (sel.ids?.length) conds.push(inArray(contacts.id, sel.ids.slice(0, 5000)));
  if (sel.tagId) conds.push(sql`exists (select 1 from ${contactTags} ct where ct.contact_id = ${contacts.id} and ct.tag_id = ${sel.tagId})`);
  const rows = await db.select().from(contacts).where(and(...conds)).limit(5000);
  const tagRows = rows.length ? await db.select({ contactId: contactTags.contactId, name: tags.name }).from(contactTags).innerJoin(tags, eq(tags.id, contactTags.tagId)).where(inArray(contactTags.contactId, rows.map((r) => r.id))) : [];
  const out: SyncContact[] = rows.map((c) => {
    const v = localValues(c);
    return { ...emptySync(), externalId: c.id, name: v.name, phones: v.phone ? [v.phone] : [], emails: v.email ? [v.email] : [], company: v.company, birthday: v.birthday, street: v.alamat, city: v.kota, region: v.provinsi, postal: v.kode_pos, country: (c.countryCode ?? '') === 'ID' ? 'Indonesia' : null, labels: tagRows.filter((t) => t.contactId === c.id).map((t) => t.name) };
  });
  // NIK, catatan internal, deal & data sensitif lain TIDAK pernah ikut ekspor
  const text = format === 'vcf' ? out.map((c) => buildVcard(c, c.externalId!)).join('') : contactsToCsv(out);
  return { text, count: out.length };
}

export { normalizePhone };
