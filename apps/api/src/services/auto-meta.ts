import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { contactFieldDefs } from '@omni/db';
import { eq } from 'drizzle-orm';
import { db, log } from '../context.ts';

/**
 * Metadata model "Aksi Otomatis" (ADR-0026).
 * Sumber kebenaran = SKEMA DATABASE (introspeksi), diperkaya registri label di bawah.
 * Konsekuensi: tabel/modul/kolom BARU otomatis muncul sebagai model yang bisa diberi aturan — tanpa mengubah kode ini.
 */

export type FieldType = 'text' | 'number' | 'currency' | 'boolean' | 'datetime' | 'date' | 'select' | 'multiselect' | 'uuid' | 'json' | 'array' | 'region';
/** Konvensi: kolom bernama `region_code` / `*_region_code` di tabel mana pun = kode wilayah (ADR-0029). */
export const REGION_COLUMN = /(^|_)region_code$/;
export interface FieldMeta {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  editable: boolean;
  relation?: string;
  virtual?: boolean;
  group?: string;
}
export interface ModelMeta {
  key: string;
  label: string;
  group: string;
  fields: FieldMeta[];
  relations: { key: string; label: string; table: string; column: string }[];
  pk: string[];
  source: 'registry' | 'auto';
  /** Cara menentukan workspace baris (kolom sendiri atau lewat tabel induk) */
  workspace: { column: string } | { via: { column: string; table: string } };
  dateFields: string[];
  contactPath: string | null;
}

/** Tabel yang TIDAK boleh diberi aturan: rahasia, volume sangat tinggi, atau infrastruktur sistem. */
export const DENY_TABLES = new Set([
  'sessions', 'wa_auth_keys', 'ai_oauth_tokens', 'audit_logs', 'api_keys', 'api_request_log', 'webhooks', 'webhook_deliveries', 'ai_requests', 'ai_sources', 'ai_policies', 'ai_price_book',
  'kb_chunks', 'auto_events', 'auto_runs', 'auto_rules', 'workspaces', 'users', 'roles', 'divisions', 'governance_settings', 'orchestration_settings', 'spam_feeds', 'ai_feedback_events', 'agent_style_profiles',
  'agent_style_examples', 'channel_members', 'team_members', 'ai_suggestions', 'ai_suggestion_sets', 'wa_links_unused', 'regions', 'region_meta',
  // Notifikasi (ADR-0030): milik pribadi staf, berisi kunci push, dan rawan loop dengan aksi `notify`
  // Smart CRM (ADR-0031): turunan sistem; alamat & perusahaan hanya lewat services/address.ts
  'contact_insights', 'contact_addresses', 'companies',
  // Filter kata kasar (ADR-0042): daftar kata kustom hanya diubah lewat rute /profanity (audit & izin profanity.manage)
  'profanity_terms',
  // Label WhatsApp (ADR-0048): cermin data HP, dikelola mesin sinkron; aturan cukup memakai tag kontak
  'wa_labels', 'wa_label_chats',
  // Outbox webhook /api/v1 (ADR-0049): infrastruktur sistem
  'webhook_events',
  // Sinkron kontak (ADR-0040): kredensial terenkripsi & tautan penyedia
  'contact_sync_accounts', 'contact_external_links',
  // Kalender & booking (ADR-0032): kredensial, token, dan jadwal pribadi; perubahan booking hanya lewat services/booking.ts
  'calendar_connections', 'external_calendars', 'external_busy_blocks', 'booking_external_events', 'calendar_feeds', 'booking_links', 'bookings', 'event_types', 'event_type_hosts', 'event_type_resources', 'booking_resources',
  'notifications', 'notification_prefs', 'notification_mutes', 'notification_settings', 'notification_events', 'push_subscriptions',
]);
const isDenied = (t: string) => DENY_TABLES.has(t) || t.startsWith('kb_vec_') || t.startsWith('__') || t.startsWith('drizzle');
/** Kolom yang tidak pernah disalin ke outbox/ditampilkan. */
export const SENSITIVE_COL = /(hash|secret|token|password|_enc$|api_key|private_key|signature)/i;
const SYSTEM_COLS = new Set(['id', 'workspace_id', 'created_at', 'updated_at']);

// ── Registri label (Indonesia). Tabel/kolom yang tidak ada di sini tetap muncul dengan label otomatis. ──
const MODEL_LABELS: Record<string, [string, string]> = {
  contacts: ['Kontak', 'CRM'], contact_relationships: ['Keluarga & momen kontak', 'CRM'], contact_tags: ['Tag pada kontak', 'CRM'], contact_identities: ['Identitas kontak per channel', 'CRM'], contact_field_defs: ['Definisi field kontak', 'CRM'], tags: ['Tag', 'CRM'], lead_statuses: ['Status prospek', 'CRM'],
  conversations: ['Percakapan', 'Inbox'], messages: ['Pesan', 'Inbox'], assignment_log: ['Riwayat penugasan', 'Inbox'], canned_responses: ['Template balasan', 'Inbox'], macros: ['Macro', 'Inbox'], message_templates: ['Template WhatsApp resmi', 'Inbox'],
  orders: ['Pesanan', 'Penjualan'], order_items: ['Item pesanan', 'Penjualan'], deals: ['Deal', 'Penjualan'], products: ['Produk', 'Penjualan'], product_variants: ['Varian produk', 'Penjualan'], pipelines: ['Pipeline', 'Penjualan'], pipeline_stages: ['Tahap pipeline', 'Penjualan'],
  tasks: ['Tugas & pengingat', 'Tim'], teams: ['Tim', 'Tim'], segments: ['Segmen', 'Kampanye'],
  campaigns: ['Kampanye (blast)', 'Kampanye'], campaign_recipients: ['Penerima kampanye', 'Kampanye'], sequences: ['Sequence follow-up', 'Kampanye'], sequence_enrollments: ['Peserta sequence', 'Kampanye'], status_posts: ['Status WhatsApp', 'Kampanye'], lifecycle_rules: ['Aturan siklus hidup', 'Kampanye'], lifecycle_runs: ['Kiriman siklus hidup', 'Kampanye'],
  service_forms: ['Formulir layanan', 'Otomasi'], service_records: ['Data formulir / pesanan layanan', 'Otomasi'], automation_rules: ['Auto-reply kata kunci', 'Otomasi'], flows: ['Alur percakapan', 'Otomasi'], flow_sessions: ['Sesi alur', 'Otomasi'], automation_runs: ['Log keputusan otomasi', 'Otomasi'],
  ai_extractions: ['Temuan AI dari chat', 'AI'], ai_fact_corrections: ['Koreksi fakta AI', 'AI'], kb_documents: ['Dokumen pengetahuan', 'AI'], ai_simulations: ['Simulasi AI', 'AI'], ai_assistant_profiles: ['Profil asisten AI', 'AI'],
  spam_events: ['Spam ditahan', 'Keamanan'], spam_rules: ['Aturan anti-spam', 'Keamanan'], spam_lists: ['Blacklist/whitelist', 'Keamanan'], group_rules: ['Aturan anti-spam grup', 'Keamanan'], group_moderation_actions: ['Tindakan moderasi grup', 'Keamanan'], profanity_events: ['Deteksi kata kasar', 'Keamanan'], call_events: ['Panggilan WhatsApp', 'Inbox'],
  channels: ['Channel', 'Sistem'], wa_links: ['Link & widget WhatsApp', 'Sistem'],
};
const COL_LABELS: Record<string, string> = {
  name: 'Nama', title: 'Judul', body: 'Isi pesan', status: 'Status', phone: 'Telepon', email: 'Email', company: 'Perusahaan', notes: 'Catatan', total: 'Total', subtotal: 'Subtotal', discount: 'Diskon', shipping: 'Ongkir',
  price: 'Harga', stock: 'Stok', qty: 'Jumlah', value: 'Nilai', source: 'Sumber', priority: 'Prioritas', sentiment: 'Sentimen', intent: 'Niat', due_at: 'Tenggat', done_at: 'Selesai pada', created_at: 'Dibuat', updated_at: 'Diubah',
  assignee_id: 'Penangani', owner_user_id: 'Pemilik', owner_id: 'Pemilik', contact_id: 'Kontak', conversation_id: 'Percakapan', channel_id: 'Channel', direction: 'Arah (in/out)', sender_type: 'Pengirim', delivery_status: 'Status kirim',
  consent_status: 'Persetujuan promosi', lead_status_id: 'Status prospek', pipeline_stage_id: 'Tahap pipeline', deal_value: 'Nilai deal', custom_attrs: 'Field tambahan', quarantined: 'Karantina spam', is_private_note: 'Catatan internal',
  sla_due_at: 'Tenggat SLA', snoozed_until: 'Ditunda sampai', last_message_at: 'Pesan terakhir', last_customer_message_at: 'Pesan pelanggan terakhir', unread_count: 'Belum dibaca', ai_mode: 'Mode AI', handled_by: 'Ditangani oleh',
  paid_at: 'Dibayar pada', completed_at: 'Selesai pada', deleted_at: 'Dihapus pada', opted_out_at: 'Berhenti pada', consent_at: 'Persetujuan pada', scheduled_at: 'Dijadwalkan', sent_at: 'Terkirim pada', number: 'Nomor', kind: 'Jenis',
  active: 'Aktif', score: 'Skor', label: 'Label', description: 'Deskripsi', category: 'Kategori', sku: 'SKU', currency: 'Mata uang', address: 'Alamat', country_code: 'Negara (kode)', region_code: 'Wilayah', postal_code: 'Kode pos', address_legacy: 'Alamat lama (belum cocok)', shipping_country_code: 'Negara pengiriman', shipping_region_code: 'Wilayah pengiriman', shipping_postal_code: 'Kode pos pengiriman', shipping_address: 'Alamat pengiriman', stage_id: 'Tahap', pipeline_id: 'Pipeline', order_id: 'Pesanan', product_id: 'Produk',
};
const humanize = (s: string) => s.replace(/_id$/, '').replace(/_at$/, ' (waktu)').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

let cache: { at: number; models: Map<string, ModelMeta>; version: string } | null = null;
const TTL = 60_000;

function mapType(dt: string, udt: string, col: string): FieldType {
  if (dt === 'ARRAY') return 'array';
  if (dt === 'USER-DEFINED') return 'select';
  if (dt === 'boolean') return 'boolean';
  if (dt === 'jsonb' || dt === 'json') return 'json';
  if (dt === 'uuid') return 'uuid';
  if (dt.startsWith('timestamp')) return 'datetime';
  if (dt === 'date') return 'date';
  if (['integer', 'bigint', 'smallint', 'numeric', 'double precision', 'real'].includes(dt)) return /(price|total|subtotal|discount|shipping|amount|value|limit|cost)/.test(col) ? 'currency' : 'number';
  void udt;
  return 'text';
}

export async function introspect(force = false): Promise<Map<string, ModelMeta>> {
  if (!force && cache && Date.now() - cache.at < TTL) return cache.models;
  const [cols, enums, fks, pks] = await Promise.all([
    db.execute<{ table_name: string; column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null; is_generated: string }>(
      sql`select table_name, column_name, data_type, udt_name, is_nullable, column_default, is_generated from information_schema.columns where table_schema = 'public' order by table_name, ordinal_position`,
    ),
    db.execute<{ typname: string; enumlabel: string }>(sql`select t.typname, e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid order by e.enumsortorder`),
    db.execute<{ tbl: string; col: string; ref: string }>(
      sql`select c.conrelid::regclass::text as tbl, a.attname as col, c.confrelid::regclass::text as ref from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1] where c.contype = 'f' and array_length(c.conkey, 1) = 1 and c.connamespace = 'public'::regnamespace`,
    ),
    db.execute<{ tbl: string; col: string }>(
      sql`select i.indrelid::regclass::text as tbl, a.attname as col from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey) where i.indisprimary and i.indrelid::regclass::text in (select table_name from information_schema.tables where table_schema = 'public')`,
    ),
  ]);
  const enumMap = new Map<string, string[]>();
  for (const e of enums) enumMap.set(e.typname, [...(enumMap.get(e.typname) ?? []), e.enumlabel]);
  const byTable = new Map<string, Array<(typeof cols)[number]>>();
  for (const c of cols) byTable.set(c.table_name, [...(byTable.get(c.table_name) ?? []), c]);
  const wsTables = new Set([...byTable.entries()].filter(([, cs]) => cs.some((c) => c.column_name === 'workspace_id')).map(([t]) => t));
  const fkOf = new Map<string, { col: string; ref: string }[]>();
  for (const f of fks) fkOf.set(f.tbl, [...(fkOf.get(f.tbl) ?? []), { col: f.col, ref: f.ref }]);
  const pkOf = new Map<string, string[]>();
  for (const p of pks) pkOf.set(p.tbl, [...(pkOf.get(p.tbl) ?? []), p.col]);

  const models = new Map<string, ModelMeta>();
  for (const [table, cs] of byTable) {
    if (isDenied(table) || !/^[a-z_][a-z0-9_]*$/.test(table)) continue;
    let workspace: ModelMeta['workspace'] | null = null;
    if (wsTables.has(table)) workspace = { column: 'workspace_id' };
    else {
      const parent = (fkOf.get(table) ?? []).find((f) => wsTables.has(f.ref));
      if (parent) workspace = { via: { column: parent.col, table: parent.ref } };
    }
    const pk = pkOf.get(table) ?? [];
    if (!workspace || !pk.length) continue; // tidak dapat dipetakan ke workspace / tanpa kunci → tidak otomatis
    const rels = (fkOf.get(table) ?? []).filter((f) => !isDenied(f.ref) || f.ref === 'users').map((f) => ({ key: f.col.replace(/_id$/, ''), label: COL_LABELS[f.col] ?? humanize(f.col), table: f.ref, column: f.col }));
    const fields: FieldMeta[] = cs
      .filter((c) => !SENSITIVE_COL.test(c.column_name))
      .map((c) => {
        const type: FieldType = REGION_COLUMN.test(c.column_name) ? 'region' : mapType(c.data_type, c.udt_name, c.column_name);
        const rel = (fkOf.get(table) ?? []).find((f) => f.col === c.column_name);
        return {
          key: c.column_name,
          label: COL_LABELS[c.column_name] ?? humanize(c.column_name),
          type,
          options: type === 'select' ? enumMap.get(c.udt_name) : undefined,
          required: c.is_nullable === 'NO' && c.column_default == null && c.is_generated !== 'ALWAYS',
          editable: !SYSTEM_COLS.has(c.column_name) && c.is_generated !== 'ALWAYS' && !pk.includes(c.column_name) && type !== 'json',
          relation: type === 'region' ? undefined : rel?.ref,
        };
      });
    const [label, group] = MODEL_LABELS[table] ?? [humanize(table.replace(/s$/, '')), 'Lainnya'];
    const contactCol = cs.find((c) => c.column_name === 'contact_id') ? 'contact' : table === 'contacts' ? '' : null;
    models.set(table, {
      key: table,
      label,
      group,
      fields,
      relations: rels,
      pk,
      source: MODEL_LABELS[table] ? 'registry' : 'auto',
      workspace,
      dateFields: fields.filter((f) => f.type === 'datetime' || f.type === 'date').map((f) => f.key),
      contactPath: contactCol,
    });
  }

  cache = { at: Date.now(), models, version: createHash('md5').update([...models.keys()].sort().join(',')).digest('hex').slice(0, 8) };
  return models;
}

/** Metadata untuk satu workspace: ditambah field kustom kontak (dinamis per workspace). */
export async function modelsFor(workspaceId: string) {
  const base = await introspect();
  const defs = await db.select().from(contactFieldDefs).where(eq(contactFieldDefs.workspaceId, workspaceId));
  const out = new Map<string, ModelMeta>();
  for (const [k, m] of base) {
    if (k !== 'contacts' || !defs.length) {
      out.set(k, m);
      continue;
    }
    const virtual: FieldMeta[] = defs.map((d) => ({
      key: `custom_attrs.${d.key}`,
      label: d.label,
      type: d.type === 'multiselect' ? 'multiselect' : d.type === 'select' ? 'select' : d.type === 'boolean' ? 'boolean' : d.type === 'date' ? 'date' : d.type === 'number' || d.type === 'currency' ? 'number' : 'text',
      options: d.options.length ? d.options : undefined,
      editable: true,
      virtual: true,
      group: d.group,
    }));
    out.set(k, { ...m, fields: [...m.fields, ...virtual], dateFields: [...m.dateFields, ...virtual.filter((v) => v.type === 'date').map((v) => v.key)] });
  }
  return out;
}

// ── Trigger database generik (outbox) ────────────────────────────────────────
const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`identifier tidak valid: ${s}`);
  return s;
};

function triggerSql(m: ModelMeta, allCols: string[]) {
  const t = ident(m.key);
  const sensitive = allCols.filter((c) => SENSITIVE_COL.test(c));
  const strip = sensitive.map((c) => ` - '${ident(c)}'`).join('');
  const wsExpr = (rec: 'NEW' | 'OLD') => ('column' in m.workspace ? `${rec}.${ident(m.workspace.column)}` : `(select workspace_id from ${ident(m.workspace.via.table)} where id = ${rec}.${ident(m.workspace.via.column)})`);
  const idExpr = (rec: 'NEW' | 'OLD') => m.pk.map((c) => `${rec}.${ident(c)}::text`).join(` || ':' || `);
  return `
CREATE OR REPLACE FUNCTION auto_capture_${t}() RETURNS trigger AS $fn$
DECLARE ws uuid; rid text; chg text[]; ctx text;
BEGIN
  IF TG_OP = 'DELETE' THEN ws := ${wsExpr('OLD')}; rid := ${idExpr('OLD')};
  ELSE ws := ${wsExpr('NEW')}; rid := ${idExpr('NEW')}; END IF;
  IF ws IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM auto_rules r WHERE r.workspace_id = ws AND r.model = '${t}' AND r.active) THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(n.key) INTO chg FROM jsonb_each(to_jsonb(NEW)) n, jsonb_each(to_jsonb(OLD)) o
      WHERE n.key = o.key AND n.value IS DISTINCT FROM o.value AND n.key <> 'updated_at';
    IF chg IS NULL THEN RETURN NULL; END IF;
  END IF;
  ctx := current_setting('omni.auto_ctx', true);
  INSERT INTO auto_events (workspace_id, table_name, op, row_id, old_row, new_row, changed, run_ctx)
  VALUES (ws, '${t}', TG_OP, rid,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD)${strip} END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW)${strip} END,
    coalesce(chg, '{}'), nullif(ctx, ''));
  RETURN NULL;
END $fn$ LANGUAGE plpgsql;`;
}

/**
 * Pasang trigger capture di SEMUA tabel yang dapat diotomasi (idempoten; fungsi diperbarui bila definisi berubah).
 * Dipanggil saat boot dan berkala — tabel baru dari migrasi mana pun otomatis ikut terpasang.
 */
export async function ensureTriggers() {
  const models = await introspect(true);
  const colsByTable = new Map<string, string[]>();
  const all = await db.execute<{ table_name: string; column_name: string }>(sql`select table_name, column_name from information_schema.columns where table_schema = 'public'`);
  for (const c of all) colsByTable.set(c.table_name, [...(colsByTable.get(c.table_name) ?? []), c.column_name]);
  const existing = await db.execute<{ tgrelid: string; comment: string | null }>(
    sql`select c.relname as tgrelid, obj_description(p.oid, 'pg_proc') as comment from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid where t.tgname = 'auto_capture' and not t.tgisinternal`,
  );
  const have = new Map(existing.map((e) => [e.tgrelid, e.comment]));
  let installed = 0;
  for (const m of models.values()) {
    const ddl = triggerSql(m, colsByTable.get(m.key) ?? []);
    const ver = createHash('md5').update(ddl).digest('hex').slice(0, 10);
    if (have.get(m.key) === `v:${ver}`) continue;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(7260001)`);
        await tx.execute(sql.raw(ddl));
        await tx.execute(sql.raw(`COMMENT ON FUNCTION auto_capture_${ident(m.key)}() IS 'v:${ver}'`));
        await tx.execute(sql.raw(`DROP TRIGGER IF EXISTS auto_capture ON ${ident(m.key)}`));
        await tx.execute(sql.raw(`CREATE TRIGGER auto_capture AFTER INSERT OR UPDATE OR DELETE ON ${ident(m.key)} FOR EACH ROW EXECUTE FUNCTION auto_capture_${ident(m.key)}()`));
      });
      installed++;
    } catch (err) {
      log.error({ err, table: m.key }, 'gagal memasang trigger aksi otomatis');
    }
  }
  // Tabel yang sudah tidak dapat diotomasi (dihapus/di-deny) → lepas trigger lama
  for (const t of have.keys()) {
    if (!models.has(t)) await db.execute(sql.raw(`DROP TRIGGER IF EXISTS auto_capture ON ${ident(t)}`)).catch(() => undefined);
  }
  if (installed) log.info({ installed, models: models.size }, 'trigger aksi otomatis terpasang');
  return { models: models.size, installed };
}

export function startAutoTriggerSync() {
  void ensureTriggers().catch((err) => log.error({ err }, 'ensureTriggers gagal'));
  // Modul/tabel baru (mis. dari migrasi saat deploy) terdeteksi otomatis tanpa restart
  setInterval(() => void ensureTriggers().catch((err) => log.error({ err }, 'ensureTriggers gagal')), 5 * 60_000);
}

