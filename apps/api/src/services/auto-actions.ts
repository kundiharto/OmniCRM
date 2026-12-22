import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { contactTags, contacts, conversations, leadStatuses, pipelineStages, tags, tasks, users } from '@omni/db';
import { decrypt, egressRequest } from '@omni/server';
import { db } from '../context.ts';
import { coerceField, fieldDefs } from './contact-fields.ts';
import { isAddressKey } from '@omni/shared';
import { addressOf, applyResolved, patchAddress, resolveAddress, type ContactAddressState } from './address.ts';
import { getRegion } from './regions.ts';
import { type AutoCtx, getPath, renderTpl } from './auto-eval.ts';
import { SENSITIVE_COL, type FieldMeta, type ModelMeta, modelsFor } from './auto-meta.ts';
import { effectiveConsent } from './campaigns.ts';
import { ensureConversation } from './conversation-start.ts';
import { getChannel } from './ingest.ts';
import { routeConversation } from './orchestration.ts';
import { sendMessage } from './outbound.ts';
import { sign, webhookPolicy } from './webhooks.ts';
import { NOTIFICATION_PRIORITIES, NOTIFICATION_TYPE_KEYS, type NotificationPriority, type NotificationType } from '@omni/shared';
import { notify as sendNotification } from './notifications.ts';

/**
 * Aksi yang dapat dijalankan Aksi Otomatis (ADR-0026). Setiap aksi mendukung dry-run (uji tanpa efek).
 * Tidak ada "jalankan kode bebas": hanya aksi tetap dengan parameter divalidasi.
 */
export interface ActionEnv {
  dry: boolean;
  ruleId: string;
}
export interface ActionResult {
  message: string;
  output?: unknown;
  /** skipped = syarat tidak terpenuhi (bukan error) */
  skipped?: boolean;
}
type P = Record<string, unknown>;
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : v == null ? d : String(v));

export const ACTION_TYPES = [
  { type: 'update_record', label: 'Ubah data', icon: '✏️', hint: 'Isi/ubah field pada record ini atau record terkait (kontak, percakapan, …)' },
  { type: 'create_record', label: 'Buat data baru', icon: '➕', hint: 'Buat record di model mana pun (tugas, pesanan, catatan, …)' },
  { type: 'send_message', label: 'Kirim pesan', icon: '💬', hint: 'Kirim pesan ke pelanggan (menghormati STOP & persetujuan promosi)' },
  { type: 'internal_note', label: 'Catatan internal', icon: '🔒', hint: 'Tulis catatan pada percakapan (tidak terlihat pelanggan)' },
  { type: 'notify', label: 'Kirim notifikasi', icon: '🔔', hint: 'Notifikasi di aplikasi untuk staf, tim, atau peran' },
  { type: 'assign', label: 'Alihkan percakapan', icon: '👤', hint: 'Ke staf tertentu, tim, round-robin, atau lepas' },
  { type: 'tag', label: 'Tambah/hapus tag', icon: '🏷️', hint: 'Pada kontak terkait' },
  { type: 'set_lead_status', label: 'Ubah status prospek', icon: '🔥', hint: 'Baru / Cold / Warm / Hot / Pelanggan' },
  { type: 'set_stage', label: 'Pindah tahap pipeline', icon: '📊', hint: 'Tahap di pipeline utama' },
  { type: 'create_task', label: 'Buat tugas follow-up', icon: '✅', hint: 'Tugas dengan tenggat & penanggung jawab' },
  { type: 'webhook_out', label: 'Panggil webhook', icon: '🌐', hint: 'POST JSON ke sistem lain (bertanda tangan HMAC, lewat Egress Layer)' },
  { type: 'wait', label: 'Tunggu', icon: '⏳', hint: 'Jeda N menit/jam/hari, lalu lanjut ke aksi berikutnya' },
  { type: 'stop', label: 'Berhenti', icon: '⛔', hint: 'Hentikan aturan di sini (dipakai bersama syarat "hanya jika")' },
] as const;

// ── Helper konversi nilai untuk kolom ────────────────────────────────────────
function relativeDate(raw: string): Date | null {
  const m = /^([+-])(\d+)([mhdw])$/.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[2]) * (m[1] === '-' ? -1 : 1);
  const ms = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[m[3] as 'm'];
  return new Date(Date.now() + n * ms);
}

function coerceColumn(f: FieldMeta, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const s = typeof raw === 'string' ? raw.trim() : raw;
  if (s === '' || s === 'null') return null;
  switch (f.type) {
    case 'number':
    case 'currency': {
      const n = Number(String(s).replace(/[^\d.,-]/g, '').replace(',', '.'));
      if (!Number.isFinite(n)) throw new Error(`${f.label}: harus angka`);
      return n;
    }
    case 'boolean':
      return /^(true|ya|1|y|yes)$/i.test(String(s));
    case 'datetime':
    case 'date': {
      const d = relativeDate(String(s)) ?? new Date(String(s));
      if (Number.isNaN(d.getTime())) throw new Error(`${f.label}: tanggal tidak valid (gunakan 2026-12-31 atau +3d / +2h)`);
      return f.type === 'date' ? d.toISOString().slice(0, 10) : d.toISOString();
    }
    case 'select': {
      const o = f.options?.find((x) => x.toLowerCase() === String(s).toLowerCase());
      if (!o) throw new Error(`${f.label}: pilihan tidak valid (${f.options?.slice(0, 8).join(', ')})`);
      return o;
    }
    case 'array':
    case 'multiselect':
      return String(s).split(',').map((x) => x.trim()).filter(Boolean);
    case 'uuid':
      if (!/^[0-9a-f-]{36}$/i.test(String(s))) throw new Error(`${f.label}: harus berupa ID (UUID)`);
      return String(s);
    default:
      return String(s);
  }
}

async function renderValues(values: unknown, ctx: AutoCtx) {
  const out: { field: string; value: string }[] = [];
  for (const v of (Array.isArray(values) ? values : []) as { field?: string; value?: unknown }[]) {
    if (!v?.field) continue;
    out.push({ field: v.field, value: typeof v.value === 'string' ? await renderTpl(v.value, ctx) : String(v.value ?? '') });
  }
  return out;
}

/** Tabel & baris target: "record" atau nama relasi (contact, conversation, …). */
async function resolveTarget(ctx: AutoCtx, target: string, models: Map<string, ModelMeta>) {
  if (!ctx.record) throw new Error('Tidak ada record (aturan ini tidak punya konteks data)');
  if (!target || target === 'record') return { table: ctx.model, row: ctx.record };
  const m = models.get(ctx.model);
  const rel = m?.relations.find((r) => r.key === target);
  if (!rel) throw new Error(`Relasi "${target}" tidak ada pada ${ctx.model}`);
  const row = (await getPath(ctx, target)) as Record<string, unknown> | null;
  if (!row || typeof row !== 'object') throw new Error(`Relasi "${target}" kosong pada record ini`);
  return { table: rel.table, row };
}

/** Eksekusi tulis dalam transaksi yang menandai rantai aturan (anti-loop). */
async function writeTx(ctx: AutoCtx, ruleId: string, fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>) {
  const chain = [...ctx.chain, ruleId].join('>');
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('omni.auto_ctx', ${chain}, true)`);
    await fn(tx);
  });
}

async function refs(ctx: AutoCtx) {
  const r = ctx.record;
  let contactId: string | null = null;
  let conversationId: string | null = null;
  if (r) {
    if (ctx.model === 'contacts') contactId = str(r.id);
    else if (ctx.model === 'conversations') {
      conversationId = str(r.id);
      contactId = str(r.contact_id) || null;
    } else {
      conversationId = str(r.conversation_id) || null;
      contactId = str(r.contact_id) || null;
    }
  }
  let conv: typeof conversations.$inferSelect | null = null;
  if (conversationId) conv = (await db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, ctx.workspaceId))))[0] ?? null;
  if (!contactId && conv) contactId = conv.contactId;
  return { contactId, conversationId: conv?.id ?? null, conv };
}

// ── Handler per tipe ─────────────────────────────────────────────────────────
type Handler = (p: P, ctx: AutoCtx, env: ActionEnv) => Promise<ActionResult>;

type ColumnSet = { col: string; val: unknown }[];
const JSON_COLS = new Set(['custom_attrs', 'address_legacy', 'shipping_address']);
const put = (set: ColumnSet, col: string, val: unknown) => {
  const at = set.findIndex((s) => s.col === col);
  const v = JSON_COLS.has(col) && val != null ? JSON.stringify(val) : val;
  if (at >= 0) set[at] = { col, val: v };
  else set.push({ col, val: v });
};
const rowState = (row: Record<string, unknown>, customAttrs: Record<string, unknown>): ContactAddressState => ({
  customAttrs,
  countryCode: (row.country_code as string) ?? null,
  regionCode: (row.region_code as string) ?? null,
  postalCode: (row.postal_code as string) ?? null,
  addressLegacy: (row.address_legacy as ContactAddressState['addressLegacy']) ?? null,
});
const CONTACT_ADDRESS_COLS = ['country_code', 'region_code', 'postal_code', 'address_legacy'];

/** Kolom turunan alamat pesanan agar kode, kode pos, dan nama kanonik selalu selaras. */
async function shippingSet(set: ColumnSet, row: Record<string, unknown>) {
  const code = set.find((s) => s.col === 'shipping_region_code');
  const postal = set.find((s) => s.col === 'shipping_postal_code');
  if (!code && !postal) return;
  const old = (row.shipping_address as Record<string, string>) ?? {};
  const r = await resolveAddress({ regionCode: (code?.val as string) ?? null, postalCode: (postal?.val as string) ?? null, street: old.alamat, landmark: old.patokan });
  put(set, 'shipping_country_code', r.countryCode);
  put(set, 'shipping_region_code', r.regionCode);
  put(set, 'shipping_postal_code', r.postalCode);
  put(set, 'shipping_address', Object.keys(r.text).length ? r.text : null);
}

async function assertRegion(f: FieldMeta, val: unknown) {
  if (f.type === 'region' && val != null && !(await getRegion(String(val)))) throw new Error(`${f.label}: kode wilayah "${String(val)}" tidak ada di referensi`);
}

const updateRecord: Handler = async (p, ctx, env) => {
  const models = await modelsFor(ctx.workspaceId);
  const { table, row } = await resolveTarget(ctx, str(p.target, 'record'), models);
  const m = models.get(table);
  if (!m) throw new Error(`Model ${table} tidak dapat diubah otomatis`);
  const vals = await renderValues(p.values, ctx);
  if (!vals.length) throw new Error('Belum ada field yang diisi');
  const set: { col: string; val: unknown }[] = [];
  let customPatch: Record<string, unknown> | null = null;
  const addressPatch: Record<string, unknown> = {};
  const addressCols: Record<string, string | null> = {};
  for (const { field, value } of vals) {
    if (table === 'contacts' && (field === 'region_code' || field === 'postal_code')) {
      addressCols[field] = value.trim() || null;
      continue;
    }
    if (table === 'contacts' && (field === 'country_code' || field === 'address_legacy')) throw new Error('Isi negara lewat field kontak "negara"');
    if (field.startsWith('custom_attrs.') && table === 'contacts') {
      const key = field.slice(13);
      if (isAddressKey(key)) {
        addressPatch[key] = value.trim() || null;
        continue;
      }
      const def = (await fieldDefs(ctx.workspaceId)).find((d) => d.key === key);
      if (!def) throw new Error(`Field kontak "${key}" tidak dikenal`);
      customPatch = { ...(customPatch ?? {}), [key]: coerceField(def, value === '' ? null : def.type === 'multiselect' ? value.split(',').map((x) => x.trim()) : value) };
      continue;
    }
    const f = m.fields.find((x) => x.key === field);
    if (!f || !f.editable || SENSITIVE_COL.test(field)) throw new Error(`Field "${field}" tidak dapat diubah otomatis`);
    const val = coerceColumn(f, value);
    await assertRegion(f, val);
    set.push({ col: field, val });
  }
  if (table === 'orders') await shippingSet(set, row);
  if (Object.keys(addressPatch).length || Object.keys(addressCols).length) {
    const base = { ...((row.custom_attrs as Record<string, unknown>) ?? {}) };
    for (const [k, v] of Object.entries(customPatch ?? {})) {
      if (v === null) delete base[k];
      else base[k] = v;
    }
    let state = await patchAddress(rowState(row, base), addressPatch);
    if (Object.keys(addressCols).length) {
      const text = addressOf(state.customAttrs);
      state = applyResolved(state, await resolveAddress({ regionCode: addressCols.region_code, postalCode: addressCols.postal_code, street: text.alamat, landmark: text.patokan }));
    }
    put(set, 'custom_attrs', state.customAttrs);
    put(set, 'country_code', state.countryCode);
    put(set, 'region_code', state.regionCode);
    put(set, 'postal_code', state.postalCode);
    put(set, 'address_legacy', state.addressLegacy);
  } else if (customPatch) {
    const merged = { ...((row.custom_attrs as Record<string, unknown>) ?? {}) };
    for (const [k, v] of Object.entries(customPatch)) {
      if (v === null) delete merged[k];
      else merged[k] = v;
    }
    set.push({ col: 'custom_attrs', val: JSON.stringify(merged) });
  }
  const desc = set.map((s) => `${s.col}=${typeof s.val === 'string' ? s.val.slice(0, 40) : JSON.stringify(s.val)}`).join(', ');
  if (env.dry) return { message: `Akan mengubah ${m.label} (${str(row.id).slice(0, 8)}): ${desc}` };
  const pk = m.pk[0]!;
  if (m.pk.length !== 1 || row[pk] == null) throw new Error('Model ini tidak punya kunci tunggal');
  await writeTx(ctx, env.ruleId, async (tx) => {
    const sets = sql.join(set.map((s) => (JSON_COLS.has(s.col) ? sql`${sql.identifier(s.col)} = ${s.val}::jsonb` : sql`${sql.identifier(s.col)} = ${s.val}`)), sql`, `);
    const wsCond = 'column' in m.workspace ? sql` and workspace_id = ${ctx.workspaceId}` : sql``;
    await tx.execute(sql`update ${sql.identifier(table)} set ${sets} where ${sql.identifier(pk)} = ${row[pk] as string}${wsCond}`);
  });
  for (const s of set) row[s.col] = JSON_COLS.has(s.col) && s.val != null ? JSON.parse(s.val as string) : s.val; // konteks langkah berikutnya melihat nilai baru
  return { message: `Mengubah ${m.label}: ${desc}` };
};

const createRecord: Handler = async (p, ctx, env) => {
  const models = await modelsFor(ctx.workspaceId);
  const m = models.get(str(p.model));
  if (!m) throw new Error(`Model "${str(p.model)}" tidak ditemukan`);
  const vals = await renderValues(p.values, ctx);
  const cols: { col: string; val: unknown }[] = [];
  for (const { field, value } of vals) {
    const f = m.fields.find((x) => x.key === field);
    if (!f || !f.editable) throw new Error(`Field "${field}" pada ${m.label} tidak dapat diisi otomatis`);
    if (m.key === 'contacts' && CONTACT_ADDRESS_COLS.includes(field) && field !== 'region_code' && field !== 'postal_code') throw new Error(`Field "${field}" diturunkan dari wilayah`);
    const val = coerceColumn(f, value);
    await assertRegion(f, val);
    cols.push({ col: field, val });
  }
  if (m.key === 'orders') await shippingSet(cols, {});
  if (m.key === 'contacts' && cols.some((c) => c.col === 'region_code' || c.col === 'postal_code')) {
    const r = await resolveAddress({ regionCode: cols.find((c) => c.col === 'region_code')?.val as string, postalCode: cols.find((c) => c.col === 'postal_code')?.val as string });
    put(cols, 'country_code', r.countryCode);
    put(cols, 'region_code', r.regionCode);
    put(cols, 'postal_code', r.postalCode);
    put(cols, 'custom_attrs', r.text);
  }
  const missing = m.fields.filter((f) => f.required && f.editable && !cols.some((c) => c.col === f.key && c.val != null)).map((f) => f.label);
  if (missing.length) throw new Error(`Field wajib belum diisi: ${missing.join(', ')}`);
  if (!('column' in m.workspace)) throw new Error('Model ini dibuat lewat induknya — tidak dapat dibuat langsung');
  const desc = cols.map((c) => `${c.col}=${typeof c.val === 'string' ? c.val.slice(0, 30) : JSON.stringify(c.val)}`).join(', ');
  if (env.dry) return { message: `Akan membuat ${m.label}: ${desc}` };
  let id = '';
  await writeTx(ctx, env.ruleId, async (tx) => {
    const names = sql.join([sql.identifier('workspace_id'), ...cols.map((c) => sql.identifier(c.col))], sql`, `);
    const values = sql.join([sql`${ctx.workspaceId}`, ...cols.map((c) => sql`${Array.isArray(c.val) ? sql`${c.val}::text[]` : JSON_COLS.has(c.col) ? sql`${c.val}::jsonb` : c.val}`)], sql`, `);
    const rows = await tx.execute<Record<string, string>>(sql`insert into ${sql.identifier(m.key)} (${names}) values (${values}) returning ${sql.identifier(m.pk[0]!)} as id`);
    id = rows[0]?.id ?? '';
  });
  return { message: `Membuat ${m.label}: ${desc}`, output: { id } };
};

const sendMsg: Handler = async (p, ctx, env) => {
  const body = (await renderTpl(str(p.body), ctx)).trim();
  if (!body) throw new Error('Isi pesan kosong');
  const category = str(p.category, 'service');
  const r = await refs(ctx);
  if (!r.contactId) throw new Error('Tidak dapat menentukan kontak dari record ini');
  const [c] = await db.select().from(contacts).where(eq(contacts.id, r.contactId));
  if (!c || c.deletedAt || c.isGroup) return { message: 'Dilewati: kontak tidak tersedia', skipped: true };
  if (c.consentStatus === 'opted_out') return { message: 'Dilewati: kontak berhenti berlangganan (STOP)', skipped: true };
  if (category === 'marketing' && c.consentStatus !== 'opted_in') return { message: 'Dilewati: pesan promosi butuh persetujuan (opt-in)', skipped: true };
  let conv = r.conv;
  if (str(p.to, 'conversation') === 'contact' || !conv) {
    if (!p.channelId) throw new Error('Pilih channel pengiriman');
    const ch = await getChannel(str(p.channelId));
    if (!ch || ch.workspaceId !== ctx.workspaceId) throw new Error('Channel tidak ditemukan');
    if (env.dry) return { message: `Akan mengirim ke ${c.name ?? c.phone} lewat ${ch.name}: "${body.slice(0, 80)}"` };
    const t = await ensureConversation(ctx.workspaceId, ch, { contactId: c.id }, { source: 'automation' });
    conv = t.conv;
    const consent = await effectiveConsent(c.id, t.identity.id);
    if (consent === 'opted_out') return { message: 'Dilewati: identitas channel ini berhenti berlangganan', skipped: true };
  } else if (env.dry) return { message: `Akan mengirim ke ${c.name ?? c.phone} (percakapan yang sama): "${body.slice(0, 80)}"` };
  if ((conv.meta as { isGroup?: boolean }).isGroup) return { message: 'Dilewati: percakapan grup', skipped: true };
  const sent = await sendMessage({ type: 'system' }, conv, { body }, { meta: { autoRuleChain: [...ctx.chain, env.ruleId], via: 'auto_rule', ruleId: env.ruleId }, skipApproval: true });
  return { message: `Pesan terkirim ke ${c.name ?? c.phone}`, output: { messageId: sent.id } };
};

const internalNote: Handler = async (p, ctx, env) => {
  const body = (await renderTpl(str(p.body), ctx)).trim();
  if (!body) throw new Error('Isi catatan kosong');
  const r = await refs(ctx);
  if (!r.conv) throw new Error('Catatan butuh percakapan (record ini tidak terkait percakapan)');
  if (env.dry) return { message: `Akan menulis catatan internal: "${body.slice(0, 80)}"` };
  await sendMessage({ type: 'system' }, r.conv, { body: `🤖 ${body}`, isPrivateNote: true }, { meta: { autoRuleChain: [...ctx.chain, env.ruleId], via: 'auto_rule' } });
  return { message: 'Catatan internal ditulis' };
};

async function userIds(ctx: AutoCtx, to: string): Promise<string[]> {
  const ws = ctx.workspaceId;
  if (to === 'admins') return (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, ws), eq(users.active, true), eq(users.role, 'admin')))).map((u) => u.id);
  if (to === 'supervisors') return (await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, ws), eq(users.active, true), inArray(users.role, ['admin', 'supervisor'])))).map((u) => u.id);
  if (to.startsWith('user:')) return [to.slice(5)];
  if (to.startsWith('team:')) {
    const rows = await db.execute<{ user_id: string }>(sql`select tm.user_id from team_members tm join users u on u.id = tm.user_id where tm.team_id = ${to.slice(5)} and u.workspace_id = ${ws} and u.active`);
    return rows.map((r) => r.user_id);
  }
  if (to === 'assignee' || to === 'owner') {
    const r = await refs(ctx);
    const rec = ctx.record ?? {};
    const id = to === 'assignee' ? (r.conv?.assigneeId ?? (rec.assignee_id as string | undefined)) : ((rec.owner_user_id ?? rec.owner_id ?? rec.assignee_id) as string | undefined);
    return id ? [id] : [];
  }
  return [];
}

/** Aksi `notify` memakai mesin notifikasi (ADR-0030): preferensi, cakupan data, dedup & jam tenang berlaku. */
const notify: Handler = async (p, ctx, env) => {
  const title = (await renderTpl(str(p.title, 'Aksi otomatis'), ctx)).slice(0, 140);
  const body = (await renderTpl(str(p.body), ctx)).slice(0, 300);
  const ids = [...new Set(await userIds(ctx, str(p.to, 'supervisors')))];
  if (!ids.length) return { message: 'Dilewati: tidak ada penerima notifikasi', skipped: true };
  if (env.dry) return { message: `Akan memberi notifikasi ke ${ids.length} orang: "${title}"` };
  const r = await refs(ctx);
  const link = str(p.link) || (r.conversationId ? `/inbox/${r.conversationId}` : r.contactId ? `/contacts?id=${r.contactId}` : undefined);
  const type = str(p.type, 'automation');
  const priority = str(p.priority);
  // Record yang sudah dihapus tidak bisa dicek cakupannya
  const alive = !!ctx.record;
  const recordId = (ctx.record?.id ?? ctx.old?.id ?? '') as string;
  const res = await sendNotification({
    workspaceId: ctx.workspaceId,
    type: NOTIFICATION_TYPE_KEYS.includes(type as NotificationType) ? (type as NotificationType) : 'automation',
    priority: (NOTIFICATION_PRIORITIES as readonly string[]).includes(priority) ? (priority as NotificationPriority) : undefined,
    userIds: ids,
    title,
    body,
    link,
    conversationId: alive ? r.conversationId : null,
    contactId: alive ? r.contactId : null,
    groupKey: `auto:${env.ruleId}:${recordId}:${type}`,
  });
  const skipped = Object.keys(res.skipped).length;
  return { message: `Notifikasi ke ${res.delivered.length} orang${skipped ? ` (${skipped} dilewati: preferensi/cakupan data)` : ''}`, skipped: !res.delivered.length };
};

const assign: Handler = async (p, ctx, env) => {
  const r = await refs(ctx);
  if (!r.conv) throw new Error('Mengalihkan butuh percakapan');
  const to = str(p.to, 'round_robin');
  if (env.dry) return { message: `Akan mengalihkan percakapan → ${to}` };
  let target: string | null = null;
  if (to === 'unassign') target = null;
  else if (to === 'round_robin') {
    await db.update(conversations).set({ assigneeId: null }).where(eq(conversations.id, r.conv.id));
    const res = await routeConversation({ id: r.conv.id, workspaceId: r.conv.workspaceId, channelId: r.conv.channelId, contactId: r.conv.contactId, intent: r.conv.intent }, null);
    return { message: res ? `Dialihkan (${res.by})` : 'Tidak ada staf online yang tersedia — dibiarkan belum diambil' };
  } else if (to.startsWith('user:')) target = to.slice(5);
  else if (to.startsWith('team:')) {
    const ids = await userIds(ctx, to);
    if (!ids.length) return { message: 'Dilewati: tim kosong', skipped: true };
    const loads = await db.select({ a: conversations.assigneeId, n: count() }).from(conversations).where(and(inArray(conversations.assigneeId, ids), eq(conversations.status, 'open'))).groupBy(conversations.assigneeId);
    target = [...ids].sort((a, b) => Number(loads.find((l) => l.a === a)?.n ?? 0) - Number(loads.find((l) => l.a === b)?.n ?? 0))[0]!;
  } else throw new Error(`Tujuan "${to}" tidak dikenal`);
  await writeTx(ctx, env.ruleId, async (tx) => {
    await tx.execute(sql`update conversations set assignee_id = ${target}, handled_by = ${target ? 'human' : 'none'}::handled_by where id = ${r.conv!.id}`);
    await tx.execute(sql`insert into assignment_log (conversation_id, from_user_id, to_user_id, reason) values (${r.conv!.id}, ${r.conv!.assigneeId}, ${target}, 'manual')`);
  });
  if (ctx.record && ctx.model === 'conversations') ctx.record.assignee_id = target;
  return { message: target ? 'Percakapan dialihkan' : 'Penugasan dilepas' };
};

const tagAction: Handler = async (p, ctx, env) => {
  const names = (await Promise.all((Array.isArray(p.names) ? p.names : str(p.names).split(',')).map((n) => renderTpl(str(n), ctx)))).map((n) => n.trim().slice(0, 40)).filter(Boolean);
  if (!names.length) throw new Error('Isi nama tag');
  const r = await refs(ctx);
  if (!r.contactId) throw new Error('Tag butuh kontak terkait');
  const op = str(p.op, 'add');
  if (env.dry) return { message: `Akan ${op === 'add' ? 'menambah' : 'menghapus'} tag: ${names.join(', ')}` };
  for (const n of names) {
    if (op === 'add') {
      await db.insert(tags).values({ workspaceId: ctx.workspaceId, name: n }).onConflictDoNothing();
      const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.name, n)));
      await db.insert(contactTags).values({ contactId: r.contactId, tagId: t!.id }).onConflictDoNothing();
    } else {
      const [t] = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.name, n)));
      if (t) await db.delete(contactTags).where(and(eq(contactTags.contactId, r.contactId), eq(contactTags.tagId, t.id)));
    }
  }
  return { message: `${op === 'add' ? 'Menambah' : 'Menghapus'} tag: ${names.join(', ')}` };
};

const setLead: Handler = async (p, ctx, env) => {
  const r = await refs(ctx);
  if (!r.contactId) throw new Error('Butuh kontak terkait');
  const name = (await renderTpl(str(p.name), ctx)).trim();
  const [ls] = await db.select().from(leadStatuses).where(and(eq(leadStatuses.workspaceId, ctx.workspaceId), sql`lower(${leadStatuses.name}) = lower(${name})`));
  if (!ls) throw new Error(`Status prospek "${name}" tidak ada`);
  if (env.dry) return { message: `Akan mengubah status prospek → ${ls.name}` };
  await writeTx(ctx, env.ruleId, async (tx) => void (await tx.execute(sql`update contacts set lead_status_id = ${ls.id} where id = ${r.contactId!} and workspace_id = ${ctx.workspaceId}`)));
  return { message: `Status prospek → ${ls.name}` };
};

const setStage: Handler = async (p, ctx, env) => {
  const r = await refs(ctx);
  if (!r.contactId) throw new Error('Butuh kontak terkait');
  const name = (await renderTpl(str(p.name), ctx)).trim();
  const [st] = await db.select().from(pipelineStages).where(and(eq(pipelineStages.workspaceId, ctx.workspaceId), sql`lower(${pipelineStages.name}) = lower(${name})`));
  if (!st) throw new Error(`Tahap "${name}" tidak ada`);
  if (env.dry) return { message: `Akan memindah tahap pipeline → ${st.name}` };
  await writeTx(ctx, env.ruleId, async (tx) => void (await tx.execute(sql`update contacts set pipeline_stage_id = ${st.id} where id = ${r.contactId!} and workspace_id = ${ctx.workspaceId}`)));
  return { message: `Tahap pipeline → ${st.name}` };
};

const createTask: Handler = async (p, ctx, env) => {
  const title = (await renderTpl(str(p.title), ctx)).trim().slice(0, 200);
  if (!title) throw new Error('Judul tugas kosong');
  const notes = (await renderTpl(str(p.notes), ctx)).slice(0, 1000) || null;
  const r = await refs(ctx);
  const due = Number(p.dueMinutes) > 0 ? new Date(Date.now() + Number(p.dueMinutes) * 60_000) : null;
  const who = str(p.assignee, 'assignee');
  const assigneeId = who === 'none' ? null : (await userIds(ctx, who))[0] ?? null;
  if (env.dry) return { message: `Akan membuat tugas "${title}"${due ? ` (tenggat ${due.toLocaleString('id-ID')})` : ''}` };
  const [t] = await db.insert(tasks).values({ workspaceId: ctx.workspaceId, contactId: r.contactId, conversationId: r.conversationId, assigneeId, title, notes, dueAt: due }).returning({ id: tasks.id });
  return { message: `Tugas dibuat: ${title}`, output: { id: t!.id } };
};

const webhookOut: Handler = async (p, ctx, env) => {
  const url = str(p.url);
  if (!/^https?:\/\//i.test(url)) throw new Error('URL webhook tidak valid');
  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries((p.extra as Record<string, string>) ?? {})) extra[k] = await renderTpl(str(v), ctx);
  const payload = { event: 'automation', rule: env.ruleId, model: ctx.model, record: p.includeRecord === false ? undefined : ctx.record, old: p.includeRecord === false ? undefined : ctx.old, changed: ctx.changed, extra, at: new Date().toISOString() };
  if (env.dry) return { message: `Akan POST ke ${new URL(url).host} (${JSON.stringify(payload).length} byte)` };
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const secret = p.secretEnc ? decrypt(str(p.secretEnc)) : '';
  const res = await egressRequest(url, { method: 'POST', policy: webhookPolicy(), headers: { 'content-type': 'application/json', 'user-agent': 'OmniCRM-Automation/1', 'x-omni-timestamp': String(ts), ...(secret ? { 'x-omni-signature': `v1=${sign(secret, ts, body)}` } : {}) }, body });
  if (res.status < 200 || res.status >= 300) throw new Error(`Webhook membalas HTTP ${res.status}`);
  return { message: `Webhook terkirim (HTTP ${res.status})` };
};

export const HANDLERS: Record<string, Handler> = {
  update_record: updateRecord,
  create_record: createRecord,
  send_message: sendMsg,
  internal_note: internalNote,
  notify,
  assign,
  tag: tagAction,
  set_lead_status: setLead,
  set_stage: setStage,
  create_task: createTask,
  webhook_out: webhookOut,
};

