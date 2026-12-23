import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { Attachment, NotificationPrefs, NotificationWorkspaceSettings, Recurrence, WaLimits, WorkHours } from '@omni/shared';

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();
const ts = (name: string) => timestamp(name, { withTimezone: true });

// ── Enum ────────────────────────────────────────────────────────────────────
export const roleEnum = pgEnum('role', ['admin', 'supervisor', 'agent']);
export const availabilityEnum = pgEnum('availability', ['online', 'away', 'offline']);
export const channelTypeEnum = pgEnum('channel_type', [
  'wa_baileys',
  'wa_cloud',
  'telegram',
  'messenger',
  'instagram',
  'email',
  'simulator',
  'web',
  'tiktok',
  'custom',
]);
export const convStatusEnum = pgEnum('conversation_status', ['open', 'pending', 'resolved']);
export const aiModeEnum = pgEnum('ai_mode', ['auto', 'copilot', 'off']);
export const handledByEnum = pgEnum('handled_by', ['ai', 'human', 'none']);
export const directionEnum = pgEnum('message_direction', ['in', 'out']);
export const senderTypeEnum = pgEnum('sender_type', ['contact', 'user', 'ai', 'system', 'external']);
export const messageKindEnum = pgEnum('message_kind', ['text', 'media', 'note', 'event', 'template']);
export const deliveryStatusEnum = pgEnum('delivery_status', [
  'pending',
  'sent',
  'delivered',
  'read',
  'failed',
]);
export const stageKindEnum = pgEnum('stage_kind', ['open', 'won', 'lost']);
export const consentStatusEnum = pgEnum('consent_status', ['unknown', 'opted_in', 'opted_out']);
export const taskStatusEnum = pgEnum('task_status', ['open', 'done', 'cancelled']);
export const productTypeEnum = pgEnum('product_type', ['physical', 'digital', 'service']);

// ── Identitas & tim ─────────────────────────────────────────────────────────
export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  settings: jsonb('settings').$type<Record<string, unknown>>().default({}).notNull(),
  createdAt: createdAt(),
});

export const users = pgTable(
  'users',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: roleEnum('role').notNull().default('agent'),
    availability: availabilityEnum('availability').notNull().default('offline'),
    maxConcurrentChats: integer('max_concurrent_chats').notNull().default(20),
    /** junior → balasan dapat ditahan gerbang persetujuan (ADR-0024 §9) */
    seniority: text('seniority').notNull().default('regular'),
    aiDefaultMode: aiModeEnum('ai_default_mode').notNull().default('copilot'),
    active: boolean('active').notNull().default(true),
    // ── Organisasi & akses (ADR-0027). `role` di atas = peran dasar, selalu disinkronkan dengan roles.base_role ──
    roleId: uuid('role_id').references((): AnyPgColumn => roles.id),
    divisionId: uuid('division_id').references((): AnyPgColumn => divisions.id, { onDelete: 'set null' }),
    /** Atasan langsung (garis pelaporan) */
    managerId: uuid('manager_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    jobTitle: text('job_title'),
    workHours: jsonb('work_hours').$type<WorkHours>(),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    passwordChangedAt: ts('password_changed_at').defaultNow().notNull(),
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabledAt: ts('totp_enabled_at'),
    /** SHA-256 kode pemulihan 2FA yang belum dipakai */
    totpRecovery: jsonb('totp_recovery').$type<string[]>().default([]).notNull(),
    /** SHA-256 token undangan / tautan atur sandi */
    inviteTokenHash: text('invite_token_hash'),
    inviteExpiresAt: ts('invite_expires_at'),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_uq').on(sql`lower(${t.email})`), index('users_division_idx').on(t.divisionId)],
);

/** Divisi/departemen bertingkat (ADR-0027) */
export const divisions = pgTable(
  'divisions',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references((): AnyPgColumn => divisions.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description'),
    /** Kepala divisi */
    headUserId: uuid('head_user_id').references((): AnyPgColumn => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('divisions_ws_idx').on(t.workspaceId)],
);

/** Peran & izin. `key` terisi untuk peran sistem; `permissions` NULL = ikut bawaan katalog. */
export const roles = pgTable(
  'roles',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    key: roleEnum('key'),
    name: text('name').notNull(),
    description: text('description'),
    baseRole: roleEnum('base_role').notNull().default('agent'),
    level: integer('level').notNull().default(10),
    permissions: jsonb('permissions').$type<string[]>(),
    dataScope: text('data_scope').notNull().default('workspace'),
    includeUnassigned: boolean('include_unassigned').notNull().default(true),
    channelAccess: text('channel_access').notNull().default('assigned'),
    channelIds: jsonb('channel_ids').$type<string[]>().default([]).notNull(),
    maskedFields: jsonb('masked_fields').$type<string[]>().default([]).notNull(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('roles_ws_name_uq').on(t.workspaceId, sql`lower(${t.name})`), uniqueIndex('roles_ws_key_uq').on(t.workspaceId, t.key)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(), // sha256 dari token cookie
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    lastSeenAt: ts('last_seen_at').defaultNow().notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ── Channel ─────────────────────────────────────────────────────────────────
export interface ChannelSettings {
  autoAssign?: boolean;
  /** Rate limit kirim (Baileys) */
  rateLimitPerMinute?: number;
  /** Simulasi jeda ketik natural (Baileys) */
  typingSimulation?: boolean;
  /** Kirim tanda dibaca ke pelanggan saat staf membuka chat */
  sendReadReceipts?: boolean;
  /** Teruskan indikator mengetik staf ke pelanggan */
  forwardTyping?: boolean;
  /** Ikutkan percakapan grup ke Inbox (ADR-0018) */
  includeGroups?: boolean;
  /** Anti-Spam Gatekeeper (ADR-0019) */
  gatekeeper?: GatekeeperSettings;
  /** Live Chat Website (channel `web`, Fase 30) */
  livechat?: { title?: string; greeting?: string; color?: string; position?: 'left' | 'right'; requireName?: boolean; allowedOrigins?: string[] };
}

export interface GatekeeperSettings {
  enabled?: boolean;
  /** Skor minimum untuk dianggap spam (default 70) */
  threshold?: number;
  /** Chat pribadi: karantina saja, atau karantina + blokir pengirim (Baileys) */
  dmAction?: 'quarantine' | 'quarantine_block';
  /** Lindungi grup tempat nomor ini admin */
  groupProtection?: boolean;
  groupActions?: ('delete' | 'warn' | 'kick')[];
  /** Peringatan grup terhapus otomatis setelah N detik (0 = tidak dihapus) */
  warnDeleteAfterSec?: number;
  warnText?: string;
}

export const channels = pgTable('channels', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  type: channelTypeEnum('type').notNull(),
  name: text('name').notNull(),
  /** Nomor/username/email yang tampil ke staf */
  displayIdentifier: text('display_identifier'),
  connStatus: text('conn_status').notNull().default('disconnected'),
  connDetail: text('conn_detail'),
  /** Kredensial channel (token API, dsb.), terenkripsi AES-GCM */
  configEncrypted: text('config_encrypted'),
  settings: jsonb('settings').$type<ChannelSettings>().default({}).notNull(),
  aiDefaultMode: aiModeEnum('ai_default_mode').notNull().default('copilot'),
  /** Pembatasan nomor dari WhatsApp (ADR-0048) */
  waLimits: jsonb('wa_limits').$type<WaLimits | null>(),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const channelMembers = pgTable(
  'channel_members',
  {
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
);

/** Kredensial sesi Baileys (creds + signal keys), terenkripsi */
export const waAuthKeys = pgTable(
  'wa_auth_keys',
  {
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    key: text('key').notNull(), // "creds" atau "<type>:<id>"
    value: text('value').notNull(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.key] })],
);

// ── Kontak & CRM ────────────────────────────────────────────────────────────
/** Multi-pipeline (ADR-0020) — pipeline default "Penjualan" dicerminkan ke contacts.pipeline_stage_id */
export const pipelines = pgTable('pipelines', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: integer('position').notNull().default(0),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: createdAt(),
});

export const pipelineStages = pgTable('pipeline_stages', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  pipelineId: uuid('pipeline_id').references(() => pipelines.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  kind: stageKindEnum('kind').notNull().default('open'),
  color: text('color').notNull().default('#64748b'),
});

/** Status prospek (Baru/Cold/Warm/Hot/Pelanggan) — terpisah dari tahap pipeline deal, dapat diatur admin */
export const leadStatuses = pgTable('lead_statuses', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  color: text('color').notNull().default('#64748b'),
  position: integer('position').notNull(),
  isCustomer: boolean('is_customer').notNull().default(false),
});

// ── Referensi wilayah (ADR-0029) — data GLOBAL (tanpa workspace_id, tanpa RLS), diisi importer ─
export const regions = pgTable(
  'regions',
  {
    /** Kode Kemendagri bertitik: 32 · 32.73 · 32.73.02 · 32.73.02.1001 (hierarkis → filter pakai awalan) */
    code: text('code').primaryKey(),
    parentCode: text('parent_code'),
    level: smallint('level').notNull(),
    name: text('name').notNull(),
    /** provinsi | kabupaten | kota | kecamatan | kelurahan | desa */
    kind: text('kind').notNull(),
    /** Nama ternormalisasi untuk pencarian & pencocokan (regionKey) */
    search: text('search').notNull(),
    postalCode: text('postal_code'),
    /** false = kode sudah tidak ada pada versi data terbaru (tidak dihapus karena bisa masih dirujuk) */
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    index('regions_parent_idx').on(t.parentCode, t.name),
    index('regions_postal_idx').on(t.postalCode),
    index('regions_search_trgm').using('gin', sql`${t.search} gin_trgm_ops`),
    index('regions_level_search_idx').on(t.level, t.search),
  ],
);

export const regionMeta = pgTable('region_meta', {
  id: text('id').primaryKey(),
  version: text('version').notNull(),
  meta: jsonb('meta').$type<Record<string, unknown>>().notNull(),
  importedAt: ts('imported_at').defaultNow().notNull(),
});

export interface FirstTouch {
  type: 'ctwa' | 'link' | 'organic';
  /** id iklan/tautan: ctwa → source_id Meta; link → kode tautan */
  sourceId?: string;
  headline?: string;
  url?: string;
  /** ID klik iklan Click-to-WhatsApp (untuk CAPI) */
  ctwaClid?: string;
  utm?: LinkUtm;
  at: string;
}
export interface LinkUtm { source?: string; medium?: string; campaign?: string; content?: string; term?: string }

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name'),
    phone: text('phone'),
    email: text('email'),
    company: text('company'),
    notes: text('notes'),
    avatarKey: text('avatar_key'),
    customAttrs: jsonb('custom_attrs').$type<Record<string, unknown>>().default({}).notNull(),
    /** Alamat (ADR-0029): kode wilayah + kode pos; nama kanonik & jalan ada di custom_attrs */
    countryCode: text('country_code'),
    regionCode: text('region_code').references(() => regions.code),
    postalCode: text('postal_code'),
    /** Teks alamat asli sebelum dipetakan / yang tidak cocok dengan referensi — tidak pernah dibuang */
    addressLegacy: jsonb('address_legacy').$type<{ values: Record<string, string>; unmatched: string[]; at: string } | null>(),
    pipelineStageId: uuid('pipeline_stage_id').references(() => pipelineStages.id, { onDelete: 'set null' }),
    leadStatusId: uuid('lead_status_id').references(() => leadStatuses.id, { onDelete: 'set null' }),
    dealValue: integer('deal_value'),
    source: text('source'),
    /** Sentuhan pertama (Fase 29): iklan CTWA, tautan bersumber, atau organik — diisi sekali */
    firstTouch: jsonb('first_touch').$type<FirstTouch | null>(),
    /** Persetujuan default untuk semua channel (ADR-0015); identitas dapat menimpa */
    consentStatus: consentStatusEnum('consent_status').notNull().default('unknown'),
    consentSource: text('consent_source'),
    consentAt: ts('consent_at'),
    optedOutAt: ts('opted_out_at'),
    /** Berhenti total / hard DNC (ADR-0050): blokir semua pesan otomatis & ERP. consent_status = 'opted_out' saja = berhenti promosi. Trigger menjaga true ⇒ opted_out */
    transactionalOptOut: boolean('transactional_opt_out').notNull().default(false),
    transactionalOptOutAt: ts('transactional_opt_out_at'),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    mergedIntoId: uuid('merged_into_id'),
    /** Kontak ini mewakili grup WhatsApp (ADR-0018) */
    isGroup: boolean('is_group').notNull().default(false),
    /** Soft delete / anonimisasi (ADR-0023) */
    deletedAt: ts('deleted_at'),
    deletedBy: uuid('deleted_by'),
    deletionReason: text('deletion_reason'),
    anonymizedAt: ts('anonymized_at'),
    // ── Smart Contact (ADR-0031) ──
    salutation: text('salutation'),
    /** Tanggal lahir parsial; disinkronkan dengan custom_attrs.tanggal_lahir oleh trigger contacts_dob_sync */
    dobDay: smallint('dob_day'),
    dobMonth: smallint('dob_month'),
    dobYear: smallint('dob_year'),
    partnerSince: date('partner_since'),
    isVip: boolean('is_vip').notNull().default(false),
    /** decision_maker | technical | finance | admin */
    decisionRole: text('decision_role'),
    referredByContactId: uuid('referred_by_contact_id').references((): AnyPgColumn => contacts.id, { onDelete: 'set null' }),
    companyId: uuid('company_id').references((): AnyPgColumn => companies.id, { onDelete: 'set null' }),
    nikEnc: text('nik_enc'),
    npwp: text('npwp'),
    /** Titik koordinat (ADR-0032), diisi manual dari tautan Maps */
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    /**
     * Verifikasi kontak (ADR-0040): verified (bawaan; semua kontak lama) | pending (calon kontak dari chat baru, menunggu keputusan)
     * | needs_review (dibuat otomatis, ditandai perlu ditinjau) | ignored (abaikan/spam) | not_customer (bukan pelanggan).
     */
    verificationStatus: text('verification_status').notNull().default('verified'),
    /** Nama profil dari channel (push-name WA, nama Telegram/IG, From email) — terpisah dari nama resmi `name` */
    channelDisplayName: text('channel_display_name'),
    verificationDecidedAt: ts('verification_decided_at'),
    verificationDecidedBy: uuid('verification_decided_by'),
    /** ID dari sistem luar (API /api/v1, ADR-0049) */
    externalId: text('external_id'),
    createdAt: createdAt(),
    /** Diisi trigger tiap perubahan (ADR-0050); null = belum berubah sejak kolom ini ada */
    updatedAt: ts('updated_at'),
  },
  (t) => [
    uniqueIndex('contacts_ws_external_uq').on(t.workspaceId, t.externalId).where(sql`external_id is not null`),
    index('contacts_verification_idx').on(t.workspaceId, t.verificationStatus).where(sql`verification_status <> 'verified'`),
    index('contacts_company_idx').on(t.companyId),
    index('contacts_dob_idx').on(t.workspaceId, t.dobMonth, t.dobDay),
    index('contacts_ws_phone_idx').on(t.workspaceId, t.phone),
    index('contacts_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('contacts_region_idx').on(t.workspaceId, t.regionCode.op('text_pattern_ops')),
  ],
);

/** Satu kontak bisa punya banyak identitas (WA, IG, TG, email) → dasar contact unification */
export const contactIdentities = pgTable(
  'contact_identities',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    identifier: text('identifier').notNull(),
    replyAddress: text('reply_address').notNull(),
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}).notNull(),
    /** Override persetujuan per channel (null = ikut kontak) — ADR-0015 */
    consentStatus: consentStatusEnum('consent_status'),
    optedOutAt: ts('opted_out_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('identity_channel_identifier_uq').on(t.channelId, t.identifier),
    index('identity_contact_idx').on(t.contactId),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color').notNull().default('#6366f1'),
  },
  (t) => [uniqueIndex('tags_ws_name_uq').on(t.workspaceId, t.name)],
);

export const contactTags = pgTable(
  'contact_tags',
  {
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id').notNull().references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.tagId] })],
);

// ── Percakapan ──────────────────────────────────────────────────────────────
export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    identityId: uuid('identity_id').notNull().references(() => contactIdentities.id, { onDelete: 'cascade' }),
    status: convStatusEnum('status').notNull().default('open'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    aiMode: aiModeEnum('ai_mode').notNull().default('copilot'),
    handledBy: handledByEnum('handled_by').notNull().default('none'),
    unreadCount: integer('unread_count').notNull().default(0),
    lastMessageAt: ts('last_message_at').defaultNow().notNull(),
    lastMessagePreview: text('last_message_preview'),
    lastCustomerMessageAt: ts('last_customer_message_at'),
    /** Data spesifik channel, mis. header thread email (subject, messageId terakhir) */
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}).notNull(),
    /** Ditahan Anti-Spam Gatekeeper (ADR-0019): tidak tampil di antrean staf */
    quarantined: boolean('quarantined').notNull().default(false),
    /** Awal siklus terbuka & waktu selesai (trigger DB) — untuk metrik waktu penyelesaian */
    openedAt: ts('opened_at').defaultNow(),
    resolvedAt: ts('resolved_at'),
    /** Orkestrasi (ADR-0024): prioritas & tenggat SLA, snooze, niat/sentimen dari klasifikasi */
    priority: text('priority').notNull().default('normal'), // normal | high | urgent
    slaDueAt: ts('sla_due_at'),
    snoozedUntil: ts('snoozed_until'),
    snoozeUntilReply: boolean('snooze_until_reply').notNull().default(false),
    intent: text('intent'),
    sentiment: text('sentiment'),
    /** Soft delete → Sampah (ADR-0023) */
    deletedAt: ts('deleted_at'),
    deletedBy: uuid('deleted_by'),
    deletionReason: text('deletion_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('conv_channel_identity_uq').on(t.channelId, t.identityId),
    index('conv_ws_status_last_idx').on(t.workspaceId, t.status, t.lastMessageAt),
    index('conv_assignee_idx').on(t.assigneeId, t.status),
    index('conv_contact_idx').on(t.contactId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    direction: directionEnum('direction').notNull(),
    senderType: senderTypeEnum('sender_type').notNull(),
    senderId: uuid('sender_id'),
    kind: messageKindEnum('kind').notNull().default('text'),
    body: text('body'),
    attachments: jsonb('attachments').$type<Attachment[]>().default([]).notNull(),
    isPrivateNote: boolean('is_private_note').notNull().default(false),
    externalId: text('external_id'),
    deliveryStatus: deliveryStatusEnum('delivery_status').notNull().default('sent'),
    error: text('error'),
    /** Template / interaktif / header email / jawaban tombol */
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}).notNull(),
    /** Pesan yang dibalas/dikutip */
    replyToMessageId: uuid('reply_to_message_id'),
    /** Reaksi emoji: { by: 'contact' | userId, name, emoji } */
    reactions: jsonb('reactions').$type<{ by: string; name?: string; emoji: string }[]>().default([]).notNull(),
    editedAt: ts('edited_at'),
    /** Ditarik / dihapus untuk semua di channel (isi asli tetap untuk audit) */
    deletedAt: ts('deleted_at'),
    /** Staf yang menarik pesan (ADR-0023) */
    revokedBy: uuid('revoked_by'),
    /** Soft delete ke Sampah oleh supervisor/admin (ADR-0023) */
    trashedAt: ts('trashed_at'),
    trashedBy: uuid('trashed_by'),
    trashReason: text('trash_reason'),
    /** Gerbang persetujuan: null | pending | approved | rejected (ADR-0024 §9) */
    approvalStatus: text('approval_status'),
    /** Pesan lewat /api/v1 (ADR-0050): klien pengirim & Idempotency-Key-nya, untuk deduplikasi permanen & rekonsiliasi */
    apiClientId: uuid('api_client_id'),
    idempotencyKey: text('idempotency_key'),
    /** Waktu status, diisi trigger dari delivery_status sehingga semua jalur tercatat */
    sentAt: ts('sent_at'),
    deliveredAt: ts('delivered_at'),
    readAt: ts('read_at'),
    failedAt: ts('failed_at'),
    /** Balasan pertama pelanggan atas pesan API ini */
    repliedAt: ts('replied_at'),
    repliedByMessageId: uuid('replied_by_message_id'),
    statusUpdatedAt: ts('status_updated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('messages_api_idempotency_uq').on(t.workspaceId, t.apiClientId, t.idempotencyKey).where(sql`idempotency_key is not null`),
    index('messages_api_status_idx').on(t.workspaceId, t.statusUpdatedAt).where(sql`api_client_id is not null`),
    index('messages_conv_created_idx').on(t.conversationId, t.createdAt),
    uniqueIndex('messages_channel_external_uq').on(t.channelId, t.externalId),
    index('messages_body_trgm').using('gin', sql`${t.body} gin_trgm_ops`),
  ],
);

export const cannedResponses = pgTable('canned_responses', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  /** null = milik bersama tim */
  ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
  shortcode: text('shortcode').notNull(),
  body: text('body').notNull(),
  /** Lampiran template (dipakai di Inbox maupun kampanye) */
  attachments: jsonb('attachments').$type<Attachment[]>().default([]).notNull(),
  createdAt: createdAt(),
});

export const assignmentLog = pgTable('assignment_log', {
  id: id(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  fromUserId: uuid('from_user_id'),
  toUserId: uuid('to_user_id'),
  reason: text('reason').notNull(), // round_robin | manual | ai_handover
  actorId: uuid('actor_id'),
  /** Serah terima terstruktur (ADR-0049); kosong untuk penugasan biasa. Kode: HANDOVER_REASONS di @omni/shared */
  reasonCode: text('reason_code'),
  reasonLabel: text('reason_label'),
  fromActorType: text('from_actor_type'), // ai | bot | agent
  toTeamId: uuid('to_team_id').references((): AnyPgColumn => teams.id, { onDelete: 'set null' }),
  needSummary: text('need_summary'),
  lastStatusSummary: text('last_status_summary'),
  sentiment: text('sentiment'), // positif | netral | negatif | frustrasi | tidak_diketahui
  metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
  /** Diisi saat staf mengaktifkan AI lagi; selama kosong AI tidak membalas (ADR-0049) */
  releasedAt: ts('released_at'),
  createdAt: createdAt(),
}, (t) => [index('assignment_log_conv_idx').on(t.conversationId, t.createdAt)]);

/** Template pesan resmi WhatsApp Cloud API (disinkronkan dari WABA) */
export const messageTemplates = pgTable(
  'message_templates',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    name: text('name').notNull(),
    language: text('language').notNull(),
    category: text('category'),
    status: text('status').notNull(),
    components: jsonb('components').$type<unknown[]>().default([]).notNull(),
    syncedAt: ts('synced_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('templates_channel_name_lang_uq').on(t.channelId, t.name, t.language)],
);

/** Tugas & pengingat tindak lanjut */
export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    notes: text('notes'),
    dueAt: ts('due_at'),
    status: taskStatusEnum('status').notNull().default('open'),
    remindedAt: ts('reminded_at'),
    doneAt: ts('done_at'),
    // ── Smart Task (ADR-0031). "Menunggu pihak lain" = status tetap open + waiting_since terisi ──
    type: text('type'),
    priority: text('priority').notNull().default('normal'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    snoozeCount: integer('snooze_count').notNull().default(0),
    originalDueAt: ts('original_due_at'),
    waitingSince: ts('waiting_since'),
    waitingOnContactId: uuid('waiting_on_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    waitingOnLabel: text('waiting_on_label'),
    waitingUntil: ts('waiting_until'),
    blockedByTaskId: uuid('blocked_by_task_id').references((): AnyPgColumn => tasks.id, { onDelete: 'set null' }),
    recurrence: jsonb('recurrence').$type<Recurrence | null>(),
    /** Asal tugas: order | deal | occasion | followup | recurrence */
    sourceKind: text('source_kind'),
    sourceId: uuid('source_id'),
    /** Mencegah pemicu otomatis membuat tugas ganda */
    dedupeKey: text('dedupe_key'),
    /** Jam pengerjaan spesifik (ADR-0032): menutup slot booking milik penanggung jawab */
    scheduledStart: ts('scheduled_start'),
    scheduledEnd: ts('scheduled_end'),
    // ── Tugas lanjutan: rujukan sumber non-UUID (mis. transaksi sistem eksternal), departemen, status kerja, SLA ──
    sourceSystem: text('source_system'),
    sourceModel: text('source_model'),
    sourceRef: text('source_ref'),
    sourceUrl: text('source_url'),
    departmentId: uuid('department_id').references(() => divisions.id, { onDelete: 'set null' }),
    /** Status papan kerja: todo | doing | blocked | review (selesai tetap lewat `status`) */
    workflowStatus: text('workflow_status'),
    slaDueAt: ts('sla_due_at'),
    createdAt: createdAt(),
  },
  (t) => [index('tasks_dept_idx').on(t.workspaceId, t.departmentId), index('tasks_scheduled_idx').on(t.assigneeId, t.scheduledStart).where(sql`${t.scheduledStart} is not null`), uniqueIndex('tasks_dedupe_uq').on(t.workspaceId, t.dedupeKey), index('tasks_blocked_idx').on(t.blockedByTaskId), index('tasks_assignee_status_due_idx').on(t.assigneeId, t.status, t.dueAt), index('tasks_contact_idx').on(t.contactId)],
);

/** Katalog produk fisik, digital, maupun layanan */
export const products = pgTable(
  'products',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    sku: text('sku'),
    name: text('name').notNull(),
    type: productTypeEnum('type').notNull().default('physical'),
    price: integer('price').notNull().default(0),
    currency: text('currency').notNull().default('IDR'),
    description: text('description'),
    images: jsonb('images').$type<Attachment[]>().default([]).notNull(),
    stock: integer('stock'),
    /** Berat kirim per unit (gram) untuk hitung ongkir */
    weightGrams: integer('weight_grams'),
    attributes: jsonb('attributes').$type<Record<string, string>>().default({}).notNull(),
    /** Kategori/merek/kata kunci/satuan (ADR-0043): bahan pencarian & konteks AI */
    category: text('category'),
    brand: text('brand'),
    /** Istilah awam & sinonim yang dipakai pelanggan, pisahkan koma (mis. "moisture meter, pengukur kadar air, tester gabah") */
    keywords: text('keywords'),
    unit: text('unit'),
    active: boolean('active').notNull().default(true),
    /** ID produk di katalog WhatsApp (ADR-0048) */
    waProductId: text('wa_product_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
    /** Teks pencarian gabungan (huruf kecil) + nama/SKU tanpa tanda baca ("mc7825g" cocok "MC-7825G"); diindeks trigram */
    searchText: text('search_text').generatedAlwaysAs(
      sql`lower(coalesce(name,'') || ' ' || coalesce(sku,'') || ' ' || coalesce(category,'') || ' ' || coalesce(brand,'') || ' ' || coalesce(keywords,'') || ' ' || coalesce(description,'') || ' ' || regexp_replace(lower(coalesce(name,'') || coalesce(sku,'')), '[^a-z0-9]', '', 'g'))`,
    ),
  },
  (t) => [
    index('products_name_trgm').using('gin', sql`${t.name} gin_trgm_ops`),
    index('products_search_trgm').using('gin', sql`${t.searchText} gin_trgm_ops`),
    index('products_ws_category_idx').on(t.workspaceId, t.category),
    uniqueIndex('products_ws_sku_uq').on(t.workspaceId, t.sku),
    uniqueIndex('products_ws_wa_uq').on(t.workspaceId, t.waProductId),
  ],
);

/** Log penggabungan kontak — menyimpan apa saja yang dipindah agar bisa dibatalkan */
export const contactMergeLog = pgTable('contact_merge_log', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  survivorId: uuid('survivor_id').notNull(),
  mergedId: uuid('merged_id').notNull(),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  actorId: uuid('actor_id'),
  undoneAt: ts('undone_at'),
  createdAt: createdAt(),
});

// ── Lapisan AI (Fase 5 — ADR-0007…0014) ──────────────────────────────────────
export const aiSourceTypeEnum = pgEnum('ai_source_type', ['byok', 'custom_endpoint', 'official_subscription']);

/** Sumber AI milik user (owner_user_id) atau workspace (NULL) — ADR-0008 */
export const aiSources = pgTable(
  'ai_sources',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    sourceType: aiSourceTypeEnum('source_type').notNull(),
    adapterKind: text('adapter_kind').notNull(),
    connectorKind: text('connector_kind').notNull(),
    name: text('name').notNull(),
    baseUrl: text('base_url'),
    apiKeyEnc: text('api_key_enc'),
    modelId: text('model_id').notNull(),
    customHeadersEnc: text('custom_headers_enc'),
    timeoutMs: integer('timeout_ms').notNull().default(30_000),
    priority: integer('priority').notNull().default(100),
    purposes: jsonb('purposes').$type<string[]>().default(['copilot', 'simulate', 'autopilot', 'classify', 'summarize', 'extract', 'compose']).notNull(),
    enabled: boolean('enabled').notNull().default(true),
    disabledByAdmin: boolean('disabled_by_admin').notNull().default(false),
    /** Tier model (ADR-0035): 'utility' = model ringan/murah untuk tugas latar; 'standard' = model utama */
    tier: text('tier').notNull().default('standard'),
    attestations: jsonb('attestations').$type<Record<string, boolean>>().default({}).notNull(),
    health: jsonb('health').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [index('ai_sources_owner_idx').on(t.workspaceId, t.ownerUserId, t.priority)],
);

/** Token OAuth untuk connector langganan resmi — hanya dipakai connector yang lolos gerbang ADR-0014 */
export const aiOauthTokens = pgTable('ai_oauth_tokens', {
  sourceId: uuid('source_id').primaryKey().references(() => aiSources.id, { onDelete: 'cascade' }),
  accessTokenEnc: text('access_token_enc').notNull(),
  refreshTokenEnc: text('refresh_token_enc'),
  expiresAt: ts('expires_at'),
  grantedScopes: jsonb('granted_scopes').$type<string[]>().default([]).notNull(),
  providerAccountRef: text('provider_account_ref'),
  connectedAt: createdAt(),
  revokedAt: ts('revoked_at'),
});

export interface AiPolicyData {
  routingMode: 'individual' | 'workspace' | 'hybrid';
  allowedSourceTypes: string[];
  networkMode: 'allowlist' | 'open' | 'public_only';
  allowedHosts: string[];
  deniedHosts: string[];
  allowPlainHttp: 'always' | 'private_only' | 'never';
  maxResponseBytes: number;
  defaultTimeoutMs: number;
  purposeDeadlinesMs: Record<string, number>;
  userDailyBudget: { tokens?: number; usd?: number } | null;
  workspaceMonthlyBudget: { tokens?: number; usd?: number } | null;
  logRetentionDays: number;
  includeInternalNotes: boolean;
  /** Fitur AI latar belakang (default aktif bila ada sumber AI yang mengizinkan purpose-nya) */
  features?: { extraction?: boolean; intentRouting?: boolean; handoverSummary?: boolean; lifecycleComposer?: boolean };
  /** Token Efficiency & Cost-Control Engine (ADR-0035) — sebagian; default dilengkapi packages/ai/src/efficiency/config.ts */
  efficiency?: Record<string, unknown>;
}

export const aiPolicies = pgTable('ai_policies', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<AiPolicyData>().notNull(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

export const aiPriceBook = pgTable('ai_price_book', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  sourceId: uuid('source_id').references(() => aiSources.id, { onDelete: 'cascade' }),
  modelId: text('model_id').notNull(),
  inputPerMtok: integer('input_per_mtok_micro').notNull().default(0), // dalam micro-USD per 1 juta token
  outputPerMtok: integer('output_per_mtok_micro').notNull().default(0),
  cachedInputPerMtok: integer('cached_input_per_mtok_micro').notNull().default(0),
});

/** Audit & usage setiap percobaan request AI / koneksi keluar — tanpa isi prompt (ADR-0011) */
export const aiRequests = pgTable(
  'ai_requests',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    requestKey: text('request_key').notNull(),
    attemptNo: integer('attempt_no').notNull().default(1),
    purpose: text('purpose').notNull(),
    actorUserId: uuid('actor_user_id'),
    conversationId: uuid('conversation_id'),
    sourceId: uuid('source_id'),
    sourceType: text('source_type'),
    ownerScope: text('owner_scope'),
    adapterKind: text('adapter_kind'),
    host: text('host'),
    resolvedIp: text('resolved_ip'),
    egressPolicy: text('egress_policy'),
    modelRequested: text('model_requested'),
    modelServed: text('model_served'),
    status: text('status').notNull(), // ok | error | blocked | deduplicated | unavailable
    errorClass: text('error_class'),
    errorMessage: text('error_message'),
    httpStatus: integer('http_status'),
    latencyMs: integer('latency_ms'),
    ttfbMs: integer('ttfb_ms'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    costMicroUsd: integer('cost_micro_usd'),
    costSource: text('cost_source'),
    fallbackFromAttempt: integer('fallback_from_attempt'),
    /** Tier sumber yang melayani (standard | utility) — ADR-0035 */
    tier: text('tier'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_requests_ws_created_idx').on(t.workspaceId, t.createdAt), index('ai_requests_source_idx').on(t.sourceId, t.createdAt)],
);

/** Profil asisten (persona, gaya, panjang jawaban, instruksi) — draft → terbit, berversi */
export const aiAssistantProfiles = pgTable('ai_assistant_profiles', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  status: text('status').notNull(), // draft | published | archived
  name: text('name').notNull().default('Asisten'),
  persona: text('persona').notNull().default(''),
  tone: text('tone').notNull().default('ramah'),
  language: text('language').notNull().default('id'),
  replyLength: text('reply_length').notNull().default('short'),
  instructions: text('instructions').notNull().default(''),
  forbiddenTopics: text('forbidden_topics').notNull().default(''),
  handoverRules: text('handover_rules').notNull().default(''),
  publishedBy: uuid('published_by'),
  publishedAt: ts('published_at'),
  createdAt: createdAt(),
});

export const kbDocuments = pgTable('kb_documents', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // faq | policy | guide | product_info | file | url
  title: text('title').notNull(),
  body: text('body').notNull(),
  sourceRef: text('source_ref'),
  status: text('status').notNull().default('draft'), // draft | in_review | published | archived
  version: integer('version').notNull().default(1),
  authorId: uuid('author_id'),
  reviewerId: uuid('reviewer_id'),
  reviewedAt: ts('reviewed_at'),
  reviewNote: text('review_note'),
  publishedBody: text('published_body'),
  publishedAt: ts('published_at'),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

/** Potongan dokumen untuk retrieval. `variant`: published | draft (draft hanya untuk simulasi). */
export const kbChunks = pgTable(
  'kb_chunks',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    documentId: uuid('document_id').notNull().references(() => kbDocuments.id, { onDelete: 'cascade' }),
    variant: text('variant').notNull(),
    seq: integer('seq').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
  },
  (t) => [
    index('kb_chunks_fts').using('gin', sql`to_tsvector('simple', ${t.title} || ' ' || ${t.content})`),
    index('kb_chunks_trgm').using('gin', sql`${t.content} gin_trgm_ops`),
    index('kb_chunks_doc_idx').on(t.documentId, t.variant),
  ],
);

export const aiSuggestionSets = pgTable('ai_suggestion_sets', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  triggerMessageId: uuid('trigger_message_id'),
  userId: uuid('user_id'),
  requestKey: text('request_key'),
  servedBySourceId: uuid('served_by_source_id'),
  servedByName: text('served_by_name'),
  fallbackUsed: boolean('fallback_used').notNull().default(false),
  knowledgeRefs: jsonb('knowledge_refs').$type<{ type: string; id: string; title: string }[]>().default([]).notNull(),
  createdAt: createdAt(),
});

export const aiSuggestions = pgTable('ai_suggestions', {
  id: id(),
  setId: uuid('set_id').notNull().references(() => aiSuggestionSets.id, { onDelete: 'cascade' }),
  variant: text('variant').notNull(),
  text: text('text').notNull(),
  rank: integer('rank').notNull(),
});

/** Feedback pilihan kartu & editan — bahan pembelajaran gaya per user (ADR-0013) */
export const aiFeedbackEvents = pgTable(
  'ai_feedback_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    userId: uuid('user_id').notNull(),
    suggestionId: uuid('suggestion_id').references(() => aiSuggestions.id, { onDelete: 'set null' }),
    variant: text('variant'),
    action: text('action').notNull(), // picked | edited | ignored | regenerated | typed_own
    originalText: text('original_text'),
    finalText: text('final_text'),
    editDelta: jsonb('edit_delta').$type<Record<string, unknown>>(),
    editDistance: integer('edit_distance'),
    lengthRatio: integer('length_ratio_pct'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_feedback_user_idx').on(t.userId, t.createdAt)],
);

export const aiSimulations = pgTable('ai_simulations', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull(),
  profileMode: text('profile_mode').notNull().default('published'),
  kbScope: text('kb_scope').notNull().default('published'),
  messages: jsonb('messages').$type<Record<string, unknown>[]>().default([]).notNull(),
  createdAt: createdAt(),
});

// ── Otomasi (Fase 6) ─────────────────────────────────────────────────────────
export interface KeywordMatch {
  mode: 'contains' | 'exact' | 'starts_with' | 'regex';
  keywords: string[];
}

/** Auto-reply berbasis kata kunci */
export const automationRules = pgTable('automation_rules', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  channelIds: jsonb('channel_ids').$type<string[]>().default([]).notNull(),
  match: jsonb('match').$type<KeywordMatch>().notNull(),
  replyText: text('reply_text').notNull(),
  replyAttachments: jsonb('reply_attachments').$type<Attachment[]>().default([]).notNull(),
  onlyUnassigned: boolean('only_unassigned').notNull().default(false),
  cooldownMinutes: integer('cooldown_minutes').notNull().default(60),
  priority: integer('priority').notNull().default(100),
  active: boolean('active').notNull().default(true),
  hits: integer('hits').notNull().default(0),
  createdAt: createdAt(),
});

type FlowNodeBase =
  | { id: string; type: 'message'; text: string; next?: string }
  | { id: string; type: 'choice'; text: string; buttonLabel?: string; options: { id: string; label: string; next?: string }[]; invalidText?: string }
  | { id: string; type: 'collect'; prompt: string; field: string; validate: 'text' | 'email' | 'phone' | 'number' | 'date'; next?: string }
  | { id: string; type: 'form'; formId: string; next?: string }
  | { id: string; type: 'tag'; tag: string; next?: string }
  | { id: string; type: 'handover'; note?: string }
  | { id: string; type: 'ai' }
  | { id: string; type: 'end'; text?: string };
/** `pos` = posisi pada kanvas editor visual (Fase 31); tidak memengaruhi eksekusi alur */
export type FlowNode = FlowNodeBase & { pos?: { x: number; y: number } };

export const flows = pgTable('flows', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  trigger: jsonb('trigger').$type<{ type: 'keyword'; match: KeywordMatch } | { type: 'new_conversation' }>().notNull(),
  channelIds: jsonb('channel_ids').$type<string[]>().default([]).notNull(),
  nodes: jsonb('nodes').$type<FlowNode[]>().default([]).notNull(),
  startNodeId: text('start_node_id').notNull(),
  active: boolean('active').notNull().default(true),
  timeoutMinutes: integer('timeout_minutes').notNull().default(30),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

export const flowSessions = pgTable(
  'flow_sessions',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
    flowId: uuid('flow_id').notNull().references(() => flows.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    vars: jsonb('vars').$type<Record<string, unknown>>().default({}).notNull(),
    status: text('status').notNull().default('active'), // active | done | cancelled | expired
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [index('flow_sessions_conv_idx').on(t.conversationId, t.status)],
);

export interface FormField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'email' | 'phone' | 'select' | 'product' | 'region';
  required: boolean;
  options?: string[];
}

/** Formulir layanan / pesanan (booking, pendaftaran, konsultasi, survei, order) */
export const serviceForms = pgTable('service_forms', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('booking'), // order | booking | registration | consultation | survey
  fields: jsonb('fields').$type<FormField[]>().default([]).notNull(),
  confirmText: text('confirm_text').notNull().default('Mohon cek kembali data berikut. Balas YA untuk konfirmasi atau BATAL untuk membatalkan.'),
  doneText: text('done_text').notNull().default('Terima kasih, data Anda sudah kami catat ✅'),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const serviceRecords = pgTable(
  'service_records',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    formId: uuid('form_id').references(() => serviceForms.id, { onDelete: 'set null' }),
    formName: text('form_name').notNull(),
    kind: text('kind').notNull(),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    data: jsonb('data').$type<Record<string, unknown>>().default({}).notNull(),
    items: jsonb('items').$type<{ productId: string; name: string; qty: number; price: number }[]>().default([]).notNull(),
    total: integer('total'),
    status: text('status').notNull().default('pending_confirmation'), // pending_confirmation | confirmed | cancelled | done
    createdBy: text('created_by').notNull().default('flow'), // flow | ai | user
    confirmedAt: ts('confirmed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('service_records_ws_status_idx').on(t.workspaceId, t.status, t.createdAt)],
);

/** Satu keputusan otomasi/AI per pesan masuk (idempotensi Auto-Pilot, ADR-0009 §5) */
export const automationRuns = pgTable(
  'automation_runs',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    triggerMessageId: uuid('trigger_message_id').notNull(),
    handler: text('handler').notNull(), // stop | flow | keyword | autopilot | none
    outcome: text('outcome').notNull(), // replied | handover | skipped | failed
    detail: jsonb('detail').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('automation_runs_trigger_uq').on(t.triggerMessageId)],
);

// ── Kampanye (Fase 7 — ADR-0015) ────────────────────────────────────────────
export const campaigns = pgTable(
  'campaigns',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    category: text('category').notNull().default('marketing'), // marketing | transactional
    status: text('status').notNull().default('draft'), // draft | scheduled | running | paused | completed | cancelled
    statusReason: text('status_reason'),
    body: text('body').notNull().default(''),
    attachments: jsonb('attachments').$type<Attachment[]>().default([]).notNull(),
    /** Cloud API: template resmi + pemetaan parameter {{n}} → nama variabel */
    template: jsonb('template').$type<{ id: string; params: string[] } | null>(),
    scheduledAt: ts('scheduled_at'),
    minDelaySec: integer('min_delay_sec').notNull().default(8),
    maxDelaySec: integer('max_delay_sec').notNull().default(25),
    dailyCap: integer('daily_cap').notNull().default(200),
    respectQuietHours: boolean('respect_quiet_hours').notNull().default(true),
    approvedBy: uuid('approved_by'),
    createdBy: uuid('created_by'),
    startedAt: ts('started_at'),
    completedAt: ts('completed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('campaigns_ws_status_idx').on(t.workspaceId, t.status, t.scheduledAt)],
);

export const campaignRecipients = pgTable(
  'campaign_recipients',
  {
    id: id(),
    campaignId: uuid('campaign_id').notNull().references(() => campaigns.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('person'), // person | group
    address: text('address').notNull(), // nomor (digit) / email / JID grup
    name: text('name'),
    contactId: uuid('contact_id'),
    vars: jsonb('vars').$type<Record<string, string>>().default({}).notNull(),
    status: text('status').notNull().default('pending'), // pending | queued | sent | failed | skipped
    skipReason: text('skip_reason'),
    messageId: uuid('message_id'),
    error: text('error'),
    sentAt: ts('sent_at'),
  },
  (t) => [uniqueIndex('campaign_recipient_uq').on(t.campaignId, t.address), index('campaign_recipient_status_idx').on(t.campaignId, t.status)],
);

export const sequences = pgTable('sequences', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  category: text('category').notNull().default('marketing'),
  steps: jsonb('steps').$type<{ delayHours: number; body: string; attachments?: Attachment[] }[]>().default([]).notNull(),
  stopOnReply: boolean('stop_on_reply').notNull().default(true),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const sequenceEnrollments = pgTable(
  'sequence_enrollments',
  {
    id: id(),
    sequenceId: uuid('sequence_id').notNull().references(() => sequences.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    stepIndex: integer('step_index').notNull().default(0),
    nextAt: ts('next_at').notNull(),
    status: text('status').notNull().default('active'), // active | completed | stopped
    stoppedReason: text('stopped_reason'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('sequence_enrollment_uq').on(t.sequenceId, t.contactId), index('sequence_enrollment_due_idx').on(t.status, t.nextAt)],
);

/** Status / Story WhatsApp (Baileys) */
export const statusPosts = pgTable('status_posts', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // text | image | video
  text: text('text'),
  backgroundColor: text('background_color').default('#4f46e5'),
  attachment: jsonb('attachment').$type<Attachment | null>(),
  scheduledAt: ts('scheduled_at'),
  status: text('status').notNull().default('scheduled'), // scheduled | posting | posted | failed | cancelled
  audienceCount: integer('audience_count'),
  error: text('error'),
  postedAt: ts('posted_at'),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

// ── Fase 8: Integrasi & grup (ADR-0017, ADR-0018) ───────────────────────────
export const apiKeys = pgTable('api_keys', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** Bagian awal key yang aman ditampilkan, mis. "omni_live_ab12cd" */
  prefix: text('prefix').notNull(),
  /** SHA-256 dari key penuh; key asli hanya ditampilkan sekali */
  hash: text('hash').notNull().unique(),
  scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),
  ipAllowlist: text('ip_allowlist').array().notNull().default(sql`'{}'::text[]`),
  rateLimitPerMinute: integer('rate_limit_per_minute').notNull().default(120),
  expiresAt: ts('expires_at'),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  /** creator = bertindak sebagai pembuatnya; assertion = kunci integrasi, tiap permintaan wajib membawa bukti user bertanda tangan (ADR-0050) */
  actorMode: text('actor_mode').$type<'creator' | 'assertion'>().notNull().default('creator'),
  /** Pengenal integrasi yang tetap sama saat kunci diganti (`iss` pada bukti user); null = kunci biasa */
  clientId: uuid('client_id'),
  /** Rahasia penanda tangan bukti user, terenkripsi (AES-256-GCM) */
  assertionSecretEnc: text('assertion_secret_enc'),
  createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
});

export const apiRequestLog = pgTable(
  'api_request_log',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    keyId: uuid('key_id'),
    method: text('method').notNull(),
    path: text('path').notNull(),
    status: integer('status').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('api_request_log_ws_idx').on(t.workspaceId, t.createdAt)],
);

export const webhooks = pgTable('webhooks', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  /** Rahasia HMAC terenkripsi (AES-256-GCM) */
  secretEnc: text('secret_enc').notNull(),
  events: text('events').array().notNull().default(sql`'{}'::text[]`),
  active: boolean('active').notNull().default(true),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  disabledReason: text('disabled_reason'),
  /** legacy = katalog & header lama (/public/v1); v1 = katalog & tanda tangan /api/v1 (ADR-0049) */
  apiVersion: text('api_version').notNull().default('legacy'),
  description: text('description'),
  createdAt: createdAt(),
});

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: id(),
    webhookId: uuid('webhook_id').notNull().references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'), // pending | delivered | failed
    attempts: integer('attempts').notNull().default(0),
    responseStatus: integer('response_status'),
    error: text('error'),
    deliveredAt: ts('delivered_at'),
    latencyMs: integer('latency_ms'),
    /** Potongan awal respons penerima (maks. 1000 karakter) */
    responseBody: text('response_body'),
    lastAttemptAt: ts('last_attempt_at'),
    /** Pengiriman asal bila baris ini hasil kirim ulang (replay) */
    replayOf: uuid('replay_of'),
    createdAt: createdAt(),
  },
  (t) => [index('webhook_deliveries_hook_idx').on(t.webhookId, t.createdAt)],
);

/** Outbox webhook v1 (ADR-0049): diisi trigger DB hanya bila workspace punya webhook v1 aktif. Hanya id, tanpa isi record. */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    event: text('event').notNull(),
    rowId: uuid('row_id').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('webhook_events_created_idx').on(t.createdAt)],
);

/** Link wa.me + widget dengan kode sumber prospek */
export const waLinks = pgTable(
  'wa_links',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').references(() => channels.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    code: text('code').notNull(),
    phone: text('phone').notNull(),
    text: text('text').notNull().default(''),
    widget: jsonb('widget').$type<{ position?: 'left' | 'right'; color?: string; greeting?: string }>().default({}).notNull(),
    /** Parameter UTM untuk pelacakan sumber (Fase 29) */
    utm: jsonb('utm').$type<LinkUtm>().default({}).notNull(),
    leads: integer('leads').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('wa_links_code_uq').on(t.workspaceId, t.code)],
);

export interface GroupRuleSet {
  links?: { enabled: boolean; allowDomains: string[] };
  repeat?: { enabled: boolean; windowMinutes: number; maxSame: number };
  flood?: { enabled: boolean; perMinute: number };
  forwarded?: { enabled: boolean };
  keywords?: { enabled: boolean; words: string[] };
  /** Filter kata kasar (ADR-0042): daftar & tingkat dari Pengaturan → Kata kasar / Konfigurasi */
  profanity?: { enabled: boolean };
  newMember?: { enabled: boolean; hours: number };
}

export const groupRules = pgTable(
  'group_rules',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    groupJid: text('group_jid').notNull(),
    groupName: text('group_name'),
    mode: text('mode').notNull().default('monitor'), // monitor | enforce
    rules: jsonb('rules').$type<GroupRuleSet>().default({}).notNull(),
    /** Tindakan saat melanggar (enforce): delete | warn | remove (urutan eskalasi) */
    actions: text('actions').array().notNull().default(sql`'{delete,warn}'::text[]`),
    whitelist: text('whitelist').array().notNull().default(sql`'{}'::text[]`),
    warningText: text('warning_text').notNull().default('Pesan Anda dihapus karena melanggar aturan grup.'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('group_rules_uq').on(t.channelId, t.groupJid)],
);

export const groupModerationActions = pgTable(
  'group_moderation_actions',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    groupJid: text('group_jid').notNull(),
    participant: text('participant').notNull(),
    participantName: text('participant_name'),
    rule: text('rule').notNull(),
    evidence: text('evidence'),
    action: text('action').notNull(), // logged | delete | warn | remove | reinvite
    mode: text('mode').notNull(),
    status: text('status').notNull().default('done'), // done | failed | skipped
    error: text('error'),
    actorId: uuid('actor_id'),
    externalMessageId: text('external_message_id'),
    createdAt: createdAt(),
  },
  (t) => [index('group_mod_ws_idx').on(t.workspaceId, t.createdAt)],
);

// ── Fase 9: Isolated per-user learning (ADR-0013) ───────────────────────────
export interface StyleTraits {
  greeting?: string | null;
  addressTerm?: string | null;
  signOff?: string | null;
  medianLength?: number;
  lengthVsAiPct?: number | null;
  emojiRate?: number;
  topEmojis?: string[];
  tone?: 'santai' | 'netral' | 'formal';
  exclaimRate?: number;
  particles?: string[];
}

/** Profil gaya milik SATU staf. Dilindungi RLS: hanya terbaca dalam scope user tersebut. */
export const agentStyleProfiles = pgTable('agent_style_profiles', {
  userId: uuid('user_id').primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  manualNotes: text('manual_notes'),
  traits: jsonb('traits').$type<StyleTraits>().default({}).notNull(),
  /** Thompson sampling per varian kartu: { informative: {a,b}, … } */
  variantStats: jsonb('variant_stats').$type<Record<string, { a: number; b: number }>>().default({}).notNull(),
  sampleCount: integer('sample_count').notNull().default(0),
  /** Ringkasan gaya bahasa ringkas (maks. 60 token) untuk prompt — ADR-0035 */
  aiStyleSummary: text('ai_style_summary'),
  aiStyleSummaryAt: ts('ai_style_summary_at'),
  /** Jumlah pesan terkirim staf sejak ringkasan terakhir diperbarui */
  sentSinceSummary: integer('sent_since_summary').notNull().default(0),
  computedAt: ts('computed_at'),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

export const agentStyleExamples = pgTable(
  'agent_style_examples',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** Contoh kalimat staf dengan angka/harga/kontak disamarkan */
    text: text('text').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('agent_style_examples_user_idx').on(t.userId, t.createdAt)],
);

/** Editan yang mengubah fakta (harga, angka, tanggal) → antrian tinjauan admin untuk KB, bukan profil gaya. */
export const aiFactCorrections = pgTable(
  'ai_fact_corrections',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    userId: uuid('user_id').notNull(),
    suggestionId: uuid('suggestion_id'),
    conversationId: uuid('conversation_id'),
    originalText: text('original_text').notNull(),
    finalText: text('final_text').notNull(),
    changes: jsonb('changes').$type<{ removed: string[]; added: string[] }>().notNull(),
    status: text('status').notNull().default('pending'), // pending | accepted | dismissed
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: ts('reviewed_at'),
    kbDocumentId: uuid('kb_document_id'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_fact_corrections_ws_idx').on(t.workspaceId, t.status, t.createdAt)],
);

// ── Fase 11: Anti-Spam Gatekeeper (ADR-0019) ────────────────────────────────
/** Aturan kata kunci / regex kustom (dicocokkan pada teks ternormalisasi) */
export const spamRules = pgTable('spam_rules', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(), // keyword | regex
  pattern: text('pattern').notNull(),
  weight: integer('weight').notNull().default(40),
  note: text('note'),
  active: boolean('active').notNull().default(true),
  hits: integer('hits').notNull().default(0),
  createdAt: createdAt(),
});

/** Daftar domain berbahaya dari sumber publik (global untuk instalasi ini) */
export const spamFeeds = pgTable('spam_feeds', {
  id: id(),
  name: text('name').notNull(),
  url: text('url').notNull().unique(),
  builtin: boolean('builtin').notNull().default(false),
  enabled: boolean('enabled').notNull().default(false),
  licenseNote: text('license_note'),
  /** Auth-Key terenkripsi; disisipkan ke {AUTH_KEY} di URL saat sinkron (tidak pernah dikirim ke UI) */
  secretEnc: text('secret_enc'),
  lastSyncAt: ts('last_sync_at'),
  domainCount: integer('domain_count').notNull().default(0),
  lastError: text('last_error'),
  createdAt: createdAt(),
});

/** Blacklist & whitelist bersama workspace (dicerminkan ke Redis) */
export const spamLists = pgTable(
  'spam_lists',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // block_sender | block_domain | allow_sender
    value: text('value').notNull(),
    reason: text('reason'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('spam_lists_uq').on(t.workspaceId, t.kind, t.value)],
);

export const spamEvents = pgTable(
  'spam_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    channelId: uuid('channel_id').notNull(),
    conversationId: uuid('conversation_id'),
    messageId: uuid('message_id'),
    sender: text('sender').notNull(),
    senderName: text('sender_name'),
    groupJid: text('group_jid'),
    score: integer('score').notNull(),
    signals: jsonb('signals').$type<{ code: string; points: number; detail?: string }[]>().notNull(),
    actions: jsonb('actions').$type<{ action: string; status: string; error?: string }[]>().default([]).notNull(),
    excerpt: text('excerpt'),
    status: text('status').notNull().default('held'), // held | restored
    restoredBy: uuid('restored_by'),
    restoredAt: ts('restored_at'),
    createdAt: createdAt(),
  },
  (t) => [index('spam_events_ws_idx').on(t.workspaceId, t.createdAt)],
);

// ── Fase 12: CRM proaktif — data (ADR-0020) ─────────────────────────────────
export const contactFieldDefs = pgTable(
  'contact_field_defs',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** text | textarea | number | currency | date | select | multiselect | boolean | url | email | phone | social */
    type: text('type').notNull(),
    options: text('options').array().notNull().default(sql`'{}'::text[]`),
    required: boolean('required').notNull().default(false),
    position: integer('position').notNull().default(0),
    /** Kelompok tampilan di panel kontak, mis. Identitas, Alamat, Bisnis */
    group: text('group').notNull().default('Lainnya'),
    helpText: text('help_text'),
    placeholder: text('placeholder'),
    showInList: boolean('show_in_list').notNull().default(false),
    showInPanel: boolean('show_in_panel').notNull().default(true),
    /** Berasal dari preset bawaan (kunci tidak boleh diubah) */
    preset: boolean('preset').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('contact_field_defs_uq').on(t.workspaceId, t.key)],
);

/** Anggota keluarga / relasi penting pelanggan beserta momen (tanggal lahir, anniversary, dll.) */
export const contactRelationships = pgTable(
  'contact_relationships',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    relatedContactId: uuid('related_contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    relation: text('relation').notNull(), // pasangan | anak | orang_tua | saudara | lainnya
    birthDay: integer('birth_day'),
    birthMonth: integer('birth_month'),
    birthYear: integer('birth_year'),
    momentLabel: text('moment_label'),
    momentDay: integer('moment_day'),
    momentMonth: integer('moment_month'),
    momentYear: integer('moment_year'),
    notes: text('notes'),
    source: text('source').notNull().default('manual'), // manual | ai
    /** Baris cermin (relasi balik, mis. orang tua ↔ anak) pada kontak terkait — ADR-0040 */
    inverseOfId: uuid('inverse_of_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('contact_rel_contact_idx').on(t.contactId),
    index('contact_rel_birth_idx').on(t.workspaceId, t.birthMonth, t.birthDay),
    index('contact_rel_related_idx').on(t.relatedContactId),
    uniqueIndex('contact_rel_pair_uq').on(t.contactId, t.relatedContactId, t.relation).where(sql`related_contact_id is not null`),
  ],
);

/** Akun sinkron kontak eksternal per workspace (ADR-0040): google | apple (CardDAV). Kredensial terenkripsi (ADR-0004). */
export const contactSyncAccounts = pgTable(
  'contact_sync_accounts',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // google | apple
    label: text('label').notNull(),
    accountEmail: text('account_email'),
    credentialsEnc: text('credentials_enc').notNull(),
    status: text('status').notNull().default('active'), // active | error
    lastError: text('last_error'),
    /** import_only | export_only | two_way */
    mode: text('mode').notNull().default('import_only'),
    /** Cakupan: label/grup di penyedia yang dibaca + tag CRM yang boleh dikirim */
    scope: jsonb('scope').$type<{ remoteLabel?: string | null; crmTagId?: string | null }>().default({}).notNull(),
    /** Sumber kebenaran per field: ask | crm | remote (bawaan ask) */
    fieldPolicy: jsonb('field_policy').$type<Record<string, 'ask' | 'crm' | 'remote'>>().default({}).notNull(),
    /** Bukti pengesahan dasar hukum/persetujuan (UU PDP) saat menghubungkan */
    consentAttestedAt: ts('consent_attested_at'),
    consentAttestedBy: uuid('consent_attested_by'),
    lastSyncAt: ts('last_sync_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('contact_sync_accounts_ws_idx').on(t.workspaceId)],
);

/** Tautan kontak CRM ↔ kontak di penyedia + snapshot dasar (base) untuk deteksi konflik tiga arah */
export const contactExternalLinks = pgTable(
  'contact_external_links',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id').notNull().references(() => contactSyncAccounts.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    etag: text('etag'),
    base: jsonb('base').$type<Record<string, string | null>>().default({}).notNull(),
    lastSyncedAt: ts('last_synced_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('contact_ext_link_remote_uq').on(t.accountId, t.externalId), uniqueIndex('contact_ext_link_local_uq').on(t.accountId, t.contactId)],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    productId: uuid('product_id').notNull().references(() => products.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sku: text('sku'),
    price: integer('price'),
    stock: integer('stock'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('product_variants_product_idx').on(t.productId)],
);

export interface Attribution {
  type: 'campaign' | 'lifecycle';
  id: string;
  messageId: string;
  at: string;
}

export interface ShippingInfo { courier: string; service: string; etd?: string; cost: number; destinationId: number; destinationLabel: string; weightGram: number }

export const orders = pgTable(
  'orders',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    number: text('number').notNull(),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'restrict' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    status: text('status').notNull().default('draft'), // draft | confirmed | paid | shipped | completed | cancelled
    currency: text('currency').notNull().default('IDR'),
    subtotal: integer('subtotal').notNull().default(0),
    discount: integer('discount').notNull().default(0),
    shipping: integer('shipping').notNull().default(0),
    total: integer('total').notNull().default(0),
    notes: text('notes'),
    /** Snapshot alamat pengiriman (ADR-0029) */
    shippingCountryCode: text('shipping_country_code'),
    shippingRegionCode: text('shipping_region_code').references(() => regions.code),
    shippingPostalCode: text('shipping_postal_code'),
    shippingAddress: jsonb('shipping_address').$type<Record<string, string> | null>(),
    /** Kurir terpilih (Fase 31): { courier, service, etd, destinationId, destinationLabel, weightGram } */
    shippingInfo: jsonb('shipping_info').$type<ShippingInfo | null>(),
    source: text('source').notNull().default('chat'), // chat | form | api | manual
    attribution: jsonb('attribution').$type<Attribution | null>(),
    createdBy: uuid('created_by'),
    paidAt: ts('paid_at'),
    completedAt: ts('completed_at'),
    /** Jatuh tempo pembayaran (ADR-0031) */
    dueDate: date('due_date'),
    /** ID dari sistem luar (API /api/v1, ADR-0049) */
    externalId: text('external_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('orders_ws_external_uq').on(t.workspaceId, t.externalId).where(sql`external_id is not null`), uniqueIndex('orders_number_uq').on(t.workspaceId, t.number), index('orders_contact_idx').on(t.contactId), index('orders_ws_created_idx').on(t.workspaceId, t.createdAt), index('orders_ship_region_idx').on(t.workspaceId, t.shippingRegionCode.op('text_pattern_ops'))],
);

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  variantId: uuid('variant_id').references(() => productVariants.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  sku: text('sku'),
  qty: integer('qty').notNull(),
  price: integer('price').notNull(),
  total: integer('total').notNull(),
});

export const deals = pgTable(
  'deals',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    pipelineId: uuid('pipeline_id').notNull().references(() => pipelines.id, { onDelete: 'cascade' }),
    stageId: uuid('stage_id').notNull().references(() => pipelineStages.id, { onDelete: 'restrict' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    title: text('title'),
    value: integer('value'),
    status: text('status').notNull().default('open'), // open | won | lost (mengikuti jenis tahap)
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    attribution: jsonb('attribution').$type<Attribution | null>(),
    closedAt: ts('closed_at'),
    externalId: text('external_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('deals_ws_external_uq').on(t.workspaceId, t.externalId).where(sql`external_id is not null`), index('deals_pipeline_stage_idx').on(t.pipelineId, t.stageId), index('deals_contact_idx').on(t.contactId)],
);

// ── Fase 16: Data governance (ADR-0023) ─────────────────────────────────────
/** Append-only: trigger DB menolak UPDATE/DELETE. Tidak ada API ubah/hapus. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    actorId: uuid('actor_id'),
    actorName: text('actor_name'),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    reason: text('reason'),
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}).notNull(),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_logs_ws_idx').on(t.workspaceId, t.createdAt), index('audit_logs_target_idx').on(t.targetType, t.targetId)],
);

export const governanceSettings = pgTable('governance_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  trashRetentionDays: integer('trash_retention_days').notNull().default(30),
  agentRevokeMinutes: integer('agent_revoke_minutes').notNull().default(60),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

// ── Fase 13: AI Passive Extraction (ADR-0021) ───────────────────────────────
export const aiExtractions = pgTable(
  'ai_extractions',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // relationship | important_date | custom_field | followup
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    label: text('label').notNull(),
    evidence: text('evidence'),
    status: text('status').notNull().default('pending'), // pending | saved | dismissed
    resolvedBy: uuid('resolved_by'),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_extractions_contact_idx').on(t.contactId, t.status)],
);

// ── Fase 14: Kampanye berbasis peristiwa (ADR-0022) ─────────────────────────
export interface SegmentFilters {
  /** Domisili: salah satu kode wilayah (level mana pun) — mencakup semua wilayah di bawahnya */
  regionCodes?: string[];
  tagIds?: string[];
  leadStatusIds?: string[];
  /** Bulan ulang tahun dari field kontak bertipe tanggal */
  birthdayMonth?: { fieldKey: string; month: number } | null;
  /** Punya relasi dengan hubungan tertentu */
  hasRelation?: string[];
  /** Ulang tahun relasi jatuh di bulan ini */
  relationBirthdayMonth?: number | null;
  /** RFM: hari sejak pesanan terakhir, jumlah pesanan, total belanja */
  recencyDaysMin?: number | null;
  recencyDaysMax?: number | null;
  frequencyMin?: number | null;
  monetaryMin?: number | null;
  /** Tidak ada pesan dari pelanggan ≥ N hari */
  inactiveDaysMin?: number | null;
  consent?: 'opted_in' | 'not_opted_out' | null;
  /** Booking: pernah booking dalam N hari terakhir / belum pernah booking sama sekali (ADR-0041) */
  bookedWithinDays?: number | null;
  neverBooked?: boolean | null;
}

export const segments = pgTable('segments', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  filters: jsonb('filters').$type<SegmentFilters>().default({}).notNull(),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

export interface LifecycleTrigger {
  type: 'birthday_contact' | 'birthday_relation' | 'moment_relation' | 'customer_anniversary' | 'post_purchase' | 'repeat_order' | 'winback';
  /** Kirim N hari SEBELUM tanggal (0 = hari H, 1 = H-1) — untuk ulang tahun/momen/anniversary */
  daysBefore?: number;
  /** Untuk post_purchase / repeat_order / winback: N hari setelah peristiwa */
  days?: number;
  /** Field tanggal lahir kontak (birthday_contact) */
  fieldKey?: string;
  /** Filter hubungan (birthday_relation / moment_relation) */
  relations?: string[];
}

export const lifecycleRules = pgTable('lifecycle_rules', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  trigger: jsonb('trigger').$type<LifecycleTrigger>().notNull(),
  segmentId: uuid('segment_id').references(() => segments.id, { onDelete: 'set null' }),
  channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
  /** relationship (ucapan/layanan) | marketing (promosi — wajib opt-in) */
  category: text('category').notNull().default('relationship'),
  mode: text('mode').notNull().default('approval'), // approval | auto
  useAi: boolean('use_ai').notNull().default(true),
  guidance: text('guidance'),
  template: text('template').notNull(),
  minDelaySec: integer('min_delay_sec').notNull().default(20),
  maxDelaySec: integer('max_delay_sec').notNull().default(60),
  dailyCap: integer('daily_cap').notNull().default(100),
  active: boolean('active').notNull().default(true),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

export const lifecycleRuns = pgTable(
  'lifecycle_runs',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    ruleId: uuid('rule_id').notNull().references(() => lifecycleRules.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    occasionKey: text('occasion_key').notNull(),
    occasionLabel: text('occasion_label'),
    status: text('status').notNull(), // pending_approval | queued | sent | skipped | rejected | failed
    draft: text('draft').notNull(),
    composedBy: text('composed_by').notNull().default('template'), // ai | template
    reason: text('reason'),
    messageId: uuid('message_id'),
    approvedBy: uuid('approved_by'),
    sentAt: ts('sent_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('lifecycle_runs_uq').on(t.ruleId, t.contactId, t.occasionKey), index('lifecycle_runs_status_idx').on(t.workspaceId, t.status)],
);

// ── Fase 17: Orkestrasi multi-agen (ADR-0024) ───────────────────────────────
export const teams = pgTable('teams', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** Kunci @mention, mis. "gudang" → @gudang */
  handle: text('handle').notNull(),
  /** Niat yang diarahkan ke tim ini: produk | grosir_b2b | komplain_teknis | konfirmasi_bayar | lainnya */
  intents: text('intents').array().notNull().default(sql`'{}'::text[]`),
  /** Tim boleh ditautkan ke divisi (opsional, ADR-0027) */
  divisionId: uuid('division_id').references((): AnyPgColumn => divisions.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: uuid('team_id').notNull().references(() => teams.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] })],
);

export interface OrchestrationSettings {
  stickyDays: number;
  intentRouting: boolean;
  /** Lepas & alihkan bila tidak dibalas N menit setelah tenggat SLA (0 = mati) */
  reassignAfterMinutes: number;
  /** Target respons (menit) per prioritas: pertama & berikutnya */
  sla: { normal: [number, number]; high: [number, number]; urgent: [number, number] };
  vipTags: string[];
  handoverSummary: boolean;
  approvalGate: { juniorAll: boolean; maxDiscountPct: number | null; patterns: string[] };
}

export const orchestrationSettings = pgTable('orchestration_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<OrchestrationSettings>().notNull(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

export interface MacroAction {
  type: 'add_tag' | 'set_lead_status' | 'set_stage' | 'create_task' | 'assign' | 'snooze' | 'resolve';
  value?: string | null;
  days?: number;
  hours?: number;
}

export const macros = pgTable(
  'macros',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'cascade' }),
    shortcode: text('shortcode').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    actions: jsonb('actions').$type<MacroAction[]>().default([]).notNull(),
    uses: integer('uses').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('macros_shortcode_uq').on(t.workspaceId, t.shortcode)],
);

// ── Fase 19: Aksi Otomatis (ADR-0026) ───────────────────────────────────────
export interface AutoCondition {
  field: string;
  op: string;
  value?: unknown;
}
export interface AutoFilter {
  mode: 'all' | 'any';
  items: (AutoCondition | AutoFilter)[];
}
export interface AutoAction {
  id: string;
  type: string;
  label?: string;
  /** Hanya jalankan aksi ini bila kondisi terpenuhi (kosong = selalu) */
  if?: AutoFilter | null;
  params: Record<string, unknown>;
}
export interface AutoTimeConfig {
  field: string;
  delayValue: number;
  delayUnit: 'minutes' | 'hours' | 'days' | 'weeks' | 'months';
  direction: 'after' | 'before';
  /** yearly = cocokkan bulan-tanggal tiap tahun (ulang tahun) */
  recurrence: 'none' | 'yearly';
  /** Toleransi keterlambatan (jam) bila server sempat mati */
  graceHours: number;
}

/** Aturan "Aksi Otomatis": model + pemicu + kondisi + daftar aksi (ala Odoo Automated Actions) */
export const autoRules = pgTable(
  'auto_rules',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    active: boolean('active').notNull().default(false),
    /** Nama tabel/model, mis. "conversations", "orders" */
    model: text('model').notNull(),
    /** on_create | on_update | on_create_or_update | on_delete | on_time | on_webhook | manual */
    trigger: text('trigger').notNull(),
    triggerFields: text('trigger_fields').array().notNull().default(sql`'{}'::text[]`),
    beforeFilter: jsonb('before_filter').$type<AutoFilter | null>(),
    filter: jsonb('filter').$type<AutoFilter | null>(),
    time: jsonb('time').$type<AutoTimeConfig | null>(),
    webhookToken: text('webhook_token').unique(),
    webhookSecretEnc: text('webhook_secret_enc'),
    webhookLookup: jsonb('webhook_lookup').$type<{ field: string; payloadPath: string } | null>(),
    actions: jsonb('actions').$type<AutoAction[]>().default([]).notNull(),
    onError: text('on_error').notNull().default('stop'), // stop | continue
    cooldownMinutes: integer('cooldown_minutes').notNull().default(0),
    maxRunsPerHour: integer('max_runs_per_hour').notNull().default(500),
    pausedReason: text('paused_reason'),
    recipe: text('recipe'),
    sortOrder: integer('sort_order').notNull().default(100),
    runCount: integer('run_count').notNull().default(0),
    failCount: integer('fail_count').notNull().default(0),
    lastRunAt: ts('last_run_at'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [index('auto_rules_lookup_idx').on(t.workspaceId, t.model, t.active)],
);

export interface AutoStep {
  actionId: string;
  type: string;
  status: 'ok' | 'skipped' | 'failed' | 'simulated' | 'waiting';
  message?: string;
  at: string;
  output?: unknown;
}
export const autoRuns = pgTable(
  'auto_runs',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    ruleId: uuid('rule_id').notNull().references(() => autoRules.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    recordId: text('record_id'),
    trigger: text('trigger').notNull(),
    status: text('status').notNull().default('running'), // running | waiting | success | partial | failed | skipped
    steps: jsonb('steps').$type<AutoStep[]>().default([]).notNull(),
    stepIndex: integer('step_index').notNull().default(0),
    resumeAt: ts('resume_at'),
    /** Snapshot konteks (record/old/payload) agar bisa dilanjutkan setelah "tunggu" */
    ctx: jsonb('ctx').$type<Record<string, unknown>>().default({}).notNull(),
    chain: text('chain').notNull().default(''),
    error: text('error'),
    /** Kunci kejadian untuk pemicu waktu (mencegah jalan dua kali untuk kejadian yang sama) */
    occasion: text('occasion'),
    startedAt: ts('started_at').defaultNow().notNull(),
    finishedAt: ts('finished_at'),
  },
  (t) => [uniqueIndex('auto_runs_occasion_uq').on(t.ruleId, t.recordId, t.occasion).where(sql`${t.occasion} is not null`), index('auto_runs_rule_idx').on(t.ruleId, t.startedAt), index('auto_runs_ws_idx').on(t.workspaceId, t.startedAt), index('auto_runs_resume_idx').on(t.status, t.resumeAt)],
);

/** Outbox perubahan data — diisi trigger database generik, diproses worker (ADR-0026) */
export const autoEvents = pgTable(
  'auto_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    tableName: text('table_name').notNull(),
    op: text('op').notNull(), // INSERT | UPDATE | DELETE
    rowId: text('row_id'),
    oldRow: jsonb('old_row').$type<Record<string, unknown> | null>(),
    newRow: jsonb('new_row').$type<Record<string, unknown> | null>(),
    changed: text('changed').array().notNull().default(sql`'{}'::text[]`),
    runCtx: text('run_ctx'),
    createdAt: createdAt(),
    claimedAt: ts('claimed_at'),
    processedAt: ts('processed_at'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
  },
  (t) => [index('auto_events_pending_idx').on(t.processedAt, t.id)],
);

// ── Fase 23: Notifikasi pintar (ADR-0030) ───────────────────────────────────
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    priority: text('priority').notNull().default('normal'),
    title: text('title').notNull(),
    body: text('body'),
    link: text('link'),
    /** Tanpa FK: dipakai menyaring ulang cakupan data & pembisuan */
    conversationId: uuid('conversation_id'),
    contactId: uuid('contact_id'),
    channelId: uuid('channel_id'),
    /** Peristiwa beruntun dengan kunci sama digabung selama belum dibaca */
    groupKey: text('group_key').notNull(),
    count: integer('count').notNull().default(1),
    /** false = hanya push/email, tidak tampil di pusat notifikasi */
    inApp: boolean('in_app').notNull().default(true),
    readAt: ts('read_at'),
    snoozedUntil: ts('snoozed_until'),
    pushDueAt: ts('push_due_at'),
    pushedAt: ts('pushed_at'),
    emailDueAt: ts('email_due_at'),
    emailedAt: ts('emailed_at'),
    escalateAt: ts('escalate_at'),
    escalatedAt: ts('escalated_at'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('notifications_group_uq').on(t.userId, t.groupKey).where(sql`${t.readAt} is null`),
    index('notifications_user_idx').on(t.userId, t.updatedAt),
    index('notifications_conv_idx').on(t.conversationId).where(sql`${t.readAt} is null`),
    index('notifications_push_idx').on(t.pushDueAt).where(sql`${t.pushDueAt} is not null`),
    index('notifications_email_idx').on(t.emailDueAt).where(sql`${t.emailDueAt} is not null`),
    index('notifications_escalate_idx').on(t.escalateAt).where(sql`${t.escalateAt} is not null`),
  ],
);

export const notificationPrefs = pgTable('notification_prefs', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Partial<NotificationPrefs>>().default({}).notNull(),
  lastDigestAt: ts('last_digest_at'),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

export const notificationMutes = pgTable(
  'notification_mutes',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    /** conversation | contact | channel */
    kind: text('kind').notNull(),
    targetId: uuid('target_id').notNull(),
    /** null = sampai dibuka lagi */
    until: ts('until'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.targetId] })],
);

/** Langganan Web Push; ikut terhapus saat sesi login-nya diakhiri */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull().references(() => sessions.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    userAgent: text('user_agent'),
    failCount: integer('fail_count').notNull().default(0),
    lastSuccessAt: ts('last_success_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('push_subscriptions_endpoint_uq').on(t.endpoint), index('push_subscriptions_user_idx').on(t.userId)],
);

export const notificationSettings = pgTable('notification_settings', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  data: jsonb('data').$type<Partial<NotificationWorkspaceSettings>>().default({}).notNull(),
  vapidPublicKey: text('vapid_public_key'),
  vapidPrivateKeyEnc: text('vapid_private_key_enc'),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

/** Outbox perubahan penting — diisi trigger database (semua jalur tulis), diproses API */
export const notificationEvents = pgTable('notification_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  tableName: text('table_name').notNull(),
  op: text('op').notNull(),
  rowId: uuid('row_id').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  createdAt: createdAt(),
});

// ── Fase 24: Smart Contact (ADR-0031) ───────────────────────────────────────
export const companies = pgTable(
  'companies',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    /** Domain email non-publik; kunci pengelompokan otomatis */
    domain: text('domain'),
    npwp: text('npwp'),
    countryCode: text('country_code'),
    regionCode: text('region_code').references(() => regions.code),
    postalCode: text('postal_code'),
    address: jsonb('address').$type<Record<string, string> | null>(),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('companies_ws_domain_uq').on(t.workspaceId, t.domain), index('companies_ws_name_idx').on(t.workspaceId, t.nameKey)],
);

/** Alamat tambahan berlabel; alamat utama tetap di contacts. Tulisan lewat services/address.ts. */
export const contactAddresses = pgTable(
  'contact_addresses',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    countryCode: text('country_code'),
    regionCode: text('region_code').references(() => regions.code),
    postalCode: text('postal_code'),
    address: jsonb('address').$type<Record<string, string>>().default({}).notNull(),
    /** Titik koordinat (ADR-0032), diisi manual dari tautan Maps */
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    createdAt: createdAt(),
  },
  (t) => [index('contact_addresses_contact_idx').on(t.contactId)],
);

export const contactNotes = pgTable(
  'contact_notes',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    isPinned: boolean('is_pinned').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [index('contact_notes_contact_idx').on(t.contactId, t.isPinned)],
);

/** Data turunan yang sering berubah — dipisah dari contacts agar tidak memicu otomasi "kontak diubah". */
export const contactInsights = pgTable(
  'contact_insights',
  {
    contactId: uuid('contact_id').primaryKey().references(() => contacts.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    lastInteractionAt: ts('last_interaction_at'),
    /** null = belum diketahui; 'ok' | 'none' */
    waStatus: text('wa_status'),
    /** null | 'ok' | 'bounced' */
    emailStatus: text('email_status'),
    aiSummary: text('ai_summary'),
    aiSummaryAt: ts('ai_summary_at'),
  },
  (t) => [index('contact_insights_ws_last_idx').on(t.workspaceId, t.lastInteractionAt)],
);

// ── Smart Calendar & Booking (ADR-0032) ─────────────────────────────────────
export const eventTypes = pgTable(
  'event_types',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    kind: text('kind').notNull().default('online'), // online | onsite | demo
    durationMin: integer('duration_min').notNull().default(30),
    bufferBeforeMin: integer('buffer_before_min').notNull().default(0),
    bufferAfterMin: integer('buffer_after_min').notNull().default(15),
    minNoticeMin: integer('min_notice_min').notNull().default(120),
    horizonDays: integer('horizon_days').notNull().default(30),
    slotStepMin: integer('slot_step_min').notNull().default(30),
    /** Dipakai bila staf tidak punya jam kerja sendiri */
    hours: jsonb('hours').$type<WorkHours>(),
    meetingProvider: text('meeting_provider').notNull().default('auto'), // auto | custom | none
    meetingUrl: text('meeting_url'),
    locationText: text('location_text'),
    contactStatusId: uuid('contact_status_id').references(() => leadStatuses.id, { onDelete: 'set null' }),
    prepTaskEnabled: boolean('prep_task_enabled').notNull().default(true),
    prepTaskTitle: text('prep_task_title'),
    prepTaskDaysBefore: integer('prep_task_days_before').notNull().default(1),
    messagesEnabled: boolean('messages_enabled').notNull().default(true),
    reminderTemplateId: uuid('reminder_template_id').references(() => messageTemplates.id, { onDelete: 'set null' }),
    publicEnabled: boolean('public_enabled').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [index('event_types_ws_idx').on(t.workspaceId, t.active)],
);

export const eventTypeHosts = pgTable(
  'event_type_hosts',
  {
    eventTypeId: uuid('event_type_id').notNull().references(() => eventTypes.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    active: boolean('active').notNull().default(true),
    lastAssignedAt: ts('last_assigned_at'),
  },
  (t) => [primaryKey({ columns: [t.eventTypeId, t.userId] })],
);

export const bookingResources = pgTable('booking_resources', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  productId: uuid('product_id').references(() => products.id, { onDelete: 'set null' }),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const eventTypeResources = pgTable(
  'event_type_resources',
  {
    eventTypeId: uuid('event_type_id').notNull().references(() => eventTypes.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id').notNull().references(() => bookingResources.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.eventTypeId, t.resourceId] })],
);

export const bookings = pgTable(
  'bookings',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    eventTypeId: uuid('event_type_id').references(() => eventTypes.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    hostUserId: uuid('host_user_id').references(() => users.id, { onDelete: 'set null' }),
    resourceId: uuid('resource_id').references(() => bookingResources.id, { onDelete: 'set null' }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    blockStart: ts('block_start').notNull(),
    blockEnd: ts('block_end').notNull(),
    /** Zona waktu pelanggan, untuk pesan & halaman publik */
    timezone: text('timezone').notNull().default('Asia/Jakarta'),
    status: text('status').notNull().default('confirmed'), // confirmed | cancelled | completed | no_show
    source: text('source').notNull().default('staff'), // staff | link | public
    locationText: text('location_text'),
    meetingUrl: text('meeting_url'),
    regionCode: text('region_code'),
    latitude: doublePrecision('latitude'),
    longitude: doublePrecision('longitude'),
    notes: text('notes'),
    /** Naikkan untuk membatalkan tautan kelola lama */
    tokenVersion: integer('token_version').notNull().default(1),
    rescheduleCount: integer('reschedule_count').notNull().default(0),
    previousStartsAt: ts('previous_starts_at'),
    cancelReason: text('cancel_reason'),
    cancelledBy: text('cancelled_by'), // customer | staff
    cancelledAt: ts('cancelled_at'),
    completedAt: ts('completed_at'),
    noShowAt: ts('no_show_at'),
    reminder24At: ts('reminder_24_at'),
    reminder1At: ts('reminder_1_at'),
    prepTaskId: uuid('prep_task_id').references(() => tasks.id, { onDelete: 'set null' }),
    followupTaskId: uuid('followup_task_id').references(() => tasks.id, { onDelete: 'set null' }),
    /** Perubahan dari kalender staf yang menunggu konfirmasi sebelum pelanggan diberi tahu */
    pendingChange: jsonb('pending_change').$type<{ type: 'moved' | 'deleted'; startsAt?: string; endsAt?: string; previousStartsAt: string; conflict?: boolean; at: string } | null>(),
    /** Perlu ditulis ulang ke kalender kerja staf */
    syncPending: boolean('sync_pending').notNull().default(false),
    syncError: text('sync_error'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('bookings_host_time_idx').on(t.hostUserId, t.startsAt),
    index('bookings_resource_time_idx').on(t.resourceId, t.startsAt),
    index('bookings_ws_time_idx').on(t.workspaceId, t.startsAt),
    index('bookings_contact_idx').on(t.contactId),
    index('bookings_sync_idx').on(t.syncPending).where(sql`${t.syncPending}`),
  ],
);

export const bookingLinks = pgTable(
  'booking_links',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    contactId: uuid('contact_id').notNull().references(() => contacts.id, { onDelete: 'cascade' }),
    eventTypeId: uuid('event_type_id').notNull().references(() => eventTypes.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    bookingId: uuid('booking_id').references(() => bookings.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: ts('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('booking_links_token_uq').on(t.tokenHash), index('booking_links_contact_idx').on(t.contactId)],
);

export const calendarConnections = pgTable(
  'calendar_connections',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // google | microsoft | caldav | simulator
    label: text('label').notNull(),
    accountEmail: text('account_email'),
    credentialsEnc: text('credentials_enc').notNull(),
    status: text('status').notNull().default('active'), // active | error
    lastError: text('last_error'),
    lastSyncedAt: ts('last_synced_at'),
    createdAt: createdAt(),
  },
  (t) => [index('calendar_connections_user_idx').on(t.userId)],
);

export const externalCalendars = pgTable(
  'external_calendars',
  {
    id: id(),
    connectionId: uuid('connection_id').notNull().references(() => calendarConnections.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    name: text('name').notNull(),
    canWrite: boolean('can_write').notNull().default(false),
    checkBusy: boolean('check_busy').notNull().default(true),
    isWriteTarget: boolean('is_write_target').notNull().default(false),
    pushChannelId: text('push_channel_id'),
    pushResourceId: text('push_resource_id'),
    pushSecretHash: text('push_secret_hash'),
    pushExpiresAt: ts('push_expires_at'),
    lastSyncedAt: ts('last_synced_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('external_calendars_conn_ext_uq').on(t.connectionId, t.externalId),
    uniqueIndex('external_calendars_target_uq').on(t.userId).where(sql`${t.isWriteTarget}`),
    index('external_calendars_push_idx').on(t.pushChannelId),
  ],
);

/** Privacy guard: hanya waktu & status. Judul, deskripsi, lokasi, dan peserta TIDAK disimpan. */
export const externalBusyBlocks = pgTable(
  'external_busy_blocks',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    calendarId: uuid('calendar_id').notNull().references(() => externalCalendars.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    startsAt: ts('starts_at').notNull(),
    endsAt: ts('ends_at').notNull(),
    allDay: boolean('all_day').notNull().default(false),
    busyStatus: text('busy_status').notNull().default('busy'), // busy | oof | tentative
    isTravel: boolean('is_travel').notNull().default(false),
    travelHandled: boolean('travel_handled').notNull().default(false),
  },
  (t) => [uniqueIndex('busy_blocks_cal_ext_uq').on(t.calendarId, t.externalId), index('busy_blocks_user_time_idx').on(t.userId, t.startsAt)],
);

export const bookingExternalEvents = pgTable(
  'booking_external_events',
  {
    bookingId: uuid('booking_id').notNull().references(() => bookings.id, { onDelete: 'cascade' }),
    calendarId: uuid('calendar_id').notNull().references(() => externalCalendars.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    syncedStart: ts('synced_start').notNull(),
    syncedEnd: ts('synced_end').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.bookingId, t.calendarId] }), index('booking_ext_events_ext_idx').on(t.calendarId, t.externalId)],
);

export const calendarFeeds = pgTable(
  'calendar_feeds',
  {
    userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    lastAccessAt: ts('last_access_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('calendar_feeds_token_uq').on(t.tokenHash)],
);

// ── Token Efficiency & Cost-Control Engine (ADR-0035) ────────────────────────
/** Semantic cache FAQ per workspace. Jawaban sudah dinetralkan dari data kontak ({{nama}}); vektor di tabel dinamis semcache_vec_*. */
export const aiSemanticCache = pgTable(
  'ai_semantic_cache',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Pertanyaan ternormalisasi (untuk kecocokan leksikal bila embedding tidak tersedia) */
    questionNorm: text('question_norm').notNull(),
    /** Cap versi pengetahuan (KB + katalog + profil asisten) saat jawaban dibuat — beda cap = kedaluwarsa */
    stamp: text('stamp').notNull(),
    suggestions: jsonb('suggestions').$type<{ variant: string; text: string }[]>().notNull(),
    knowledgeRefs: jsonb('knowledge_refs').$type<{ type: string; id: string; title: string }[]>().default([]).notNull(),
    hits: integer('hits').notNull().default(0),
    createdAt: createdAt(),
    lastHitAt: ts('last_hit_at'),
  },
  (t) => [index('ai_semantic_cache_ws_idx').on(t.workspaceId, t.createdAt)],
);

/** Peristiwa penghematan: gate/cache/batch/pemangkasan konteks. Tanpa isi prompt (ADR-0011). */
export const aiEfficiencyEvents = pgTable(
  'ai_efficiency_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull(),
    /** gate_skip | cache_hit | cache_miss | batch_skip | context_trim | format_fallback | debounce_merge | tier_utility */
    kind: text('kind').notNull(),
    purpose: text('purpose').notNull().default('copilot'),
    conversationId: uuid('conversation_id'),
    tokensAvoided: integer('tokens_avoided').notNull().default(0),
    costAvoidedMicroUsd: integer('cost_avoided_micro_usd').notNull().default(0),
    meta: jsonb('meta').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ai_efficiency_events_ws_idx').on(t.workspaceId, t.createdAt)],
);

/** Balasan cepat statis untuk basa-basi (Zero-Token Gate) */
export const aiQuickReplies = pgTable(
  'ai_quick_replies',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    /** greeting | ack | thanks | sticker */
    kind: text('kind').notNull(),
    variant: text('variant').notNull().default('friendly'),
    text: text('text').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index('ai_quick_replies_ws_idx').on(t.workspaceId, t.kind)],
);

/** Ringkasan bergulir percakapan (konteks sebelum jendela 5 pesan terakhir) */
export const aiConversationSummaries = pgTable('ai_conversation_summaries', {
  conversationId: uuid('conversation_id').primaryKey().references(() => conversations.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull(),
  summary: text('summary').notNull(),
  /** Jumlah pesan (non-catatan) yang sudah tercakup */
  coveredCount: integer('covered_count').notNull().default(0),
  source: text('source').notNull().default('extractive'), // extractive | llm
  updatedAt: ts('updated_at').defaultNow().notNull(),
});

// ── Konfigurasi terpusat (ADR-0036) ─────────────────────────────────────────
/** Nilai parameter yang DIUBAH dari bawaan registry (@omni/shared SETTINGS_REGISTRY). Tidak ada baris = pakai bawaan. */
export const appSettings = pgTable(
  'app_settings',
  {
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: jsonb('value').$type<unknown>().notNull(),
    updatedBy: uuid('updated_by'),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.key] })],
);

/** Riwayat perubahan (append-only): siapa mengubah apa, dari nilai berapa ke berapa. */
export const appSettingsHistory = pgTable(
  'app_settings_history',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    oldValue: jsonb('old_value').$type<unknown>(),
    newValue: jsonb('new_value').$type<unknown>(),
    action: text('action').notNull().default('set'), // set | reset
    changedBy: uuid('changed_by'),
    changedByName: text('changed_by_name'),
    createdAt: createdAt(),
  },
  (t) => [index('app_settings_history_ws_idx').on(t.workspaceId, t.createdAt)],
);


/** Umpan balik 👎/👍 staf pada balasan AI + antrean evaluasi (Fase 29, ADR-0037) */
export const aiReplyFeedback = pgTable(
  'ai_reply_feedback',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    userId: uuid('user_id').notNull(),
    rating: text('rating').notNull(), // down | up
    reason: text('reason'), // salah_fakta | tidak_relevan | nada | terlalu_panjang | lainnya
    aiText: text('ai_text'),
    customerText: text('customer_text'),
    correction: text('correction'),
    status: text('status').notNull().default('open'), // open | applied | dismissed
    kbDocumentId: uuid('kb_document_id'),
    createdAt: createdAt(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [index('ai_reply_feedback_ws_idx').on(t.workspaceId, t.status, t.createdAt), uniqueIndex('ai_reply_feedback_msg_user_uq').on(t.messageId, t.userId)],
);

/** Survei kepuasan (CSAT) setelah percakapan selesai (Fase 29) */
export const csatResponses = pgTable(
  'csat_responses',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    channelId: uuid('channel_id'),
    agentId: uuid('agent_id'),
    handledBy: text('handled_by'), // ai | human
    status: text('status').notNull().default('sent'), // sent | answered | expired
    score: integer('score'),
    comment: text('comment'),
    sentAt: ts('sent_at').defaultNow().notNull(),
    answeredAt: ts('answered_at'),
  },
  (t) => [index('csat_ws_idx').on(t.workspaceId, t.sentAt), index('csat_conv_idx').on(t.conversationId, t.status)],
);


/** Tiket & komplain (Fase 30, ADR-0038) */
export const tickets = pgTable(
  'tickets',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    category: text('category').notNull().default('komplain'), // komplain | permintaan | pertanyaan | lainnya
    priority: text('priority').notNull().default('normal'), // normal | high | urgent
    status: text('status').notNull().default('open'), // open | in_progress | waiting | resolved | closed
    assigneeId: uuid('assignee_id'),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'set null' }),
    source: text('source').notNull().default('auto'), // auto | manual
    dueAt: ts('due_at'),
    resolvedAt: ts('resolved_at'),
    createdBy: uuid('created_by'),
    externalId: text('external_id'),
    createdAt: createdAt(),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('tickets_ws_external_uq').on(t.workspaceId, t.externalId).where(sql`external_id is not null`), uniqueIndex('tickets_ws_seq_uq').on(t.workspaceId, t.seq), index('tickets_ws_status_idx').on(t.workspaceId, t.status, t.createdAt), index('tickets_conv_idx').on(t.conversationId)],
);

export const ticketEvents = pgTable(
  'ticket_events',
  {
    id: id(),
    ticketId: uuid('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id'),
    actorName: text('actor_name'),
    type: text('type').notNull(), // created | status | assign | priority | comment
    data: jsonb('data').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ticket_events_ticket_idx').on(t.ticketId, t.createdAt)],
);

/** Peristiwa tracker website (Fase 30): satu baris per kunjungan/klik/form/event kustom */
export const trackerEvents = pgTable(
  'tracker_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    visitorId: text('visitor_id').notNull(),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    event: text('event').notNull(), // pageview | cta_click | form_submit | <kustom>
    url: text('url'),
    path: text('path'),
    referrer: text('referrer'),
    source: text('source').notNull().default('direct'), // direct | organic | ads | utm | social | ai | referral
    utm: jsonb('utm').$type<LinkUtm>().default({}).notNull(),
    props: jsonb('props').$type<Record<string, string | number | boolean>>().default({}).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('tracker_ws_time_idx').on(t.workspaceId, t.createdAt), index('tracker_visitor_idx').on(t.workspaceId, t.visitorId)],
);

/** Agen AI spesialis (Fase 30): persona + pengetahuan + pemicu sendiri; yang tak cocok → profil utama */
export const aiAgents = pgTable('ai_agents', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role').notNull().default('custom'), // sales | support | billing | custom
  persona: text('persona').notNull().default(''),
  tone: text('tone').notNull().default('ramah, sopan, ringkas'),
  replyLength: text('reply_length').notNull().default('short'),
  instructions: text('instructions').notNull().default(''),
  forbiddenTopics: text('forbidden_topics').notNull().default(''),
  handoverRules: text('handover_rules').notNull().default(''),
  /** Pemicu: niat percakapan (INTENTS) dan/atau kata kunci pada pesan terakhir pelanggan */
  intents: text('intents').array().notNull().default(sql`'{}'::text[]`),
  keywords: text('keywords').array().notNull().default(sql`'{}'::text[]`),
  /** Pengetahuan khusus agen: id dokumen KB; kosong = semua dokumen */
  kbDocumentIds: uuid('kb_document_ids').array().notNull().default(sql`'{}'::uuid[]`),
  channelIds: uuid('channel_ids').array().notNull().default(sql`'{}'::uuid[]`),
  priority: integer('priority').notNull().default(100),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: ts('updated_at').defaultNow().notNull(),
});


/** Kredensial & pengaturan integrasi pihak ketiga per workspace (Fase 31). `config_encrypted` = JSON terenkripsi AES-GCM (ADR-0004). */
export const workspaceIntegrations = pgTable(
  'workspace_integrations',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // rajaongkir | qrisly | meta_ads | tiktok_ads | clickerp
    configEncrypted: text('config_encrypted').notNull(),
    /** Token URL webhook masuk (qrisly) — acak, tidak rahasia kriptografis tetapi tak dapat ditebak */
    webhookToken: text('webhook_token'),
    updatedBy: uuid('updated_by'),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('ws_integrations_uq').on(t.workspaceId, t.provider), uniqueIndex('ws_integrations_token_uq').on(t.webhookToken)],
);

/** Pembayaran QRIS pesanan (Fase 31) */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').notNull().references(() => orders.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    provider: text('provider').notNull().default('qrisly'),
    externalId: text('external_id').notNull(), // history_id penyedia
    amount: integer('amount').notNull(), // nominal akhir yang harus dibayar (termasuk kode unik)
    originalAmount: integer('original_amount').notNull(),
    status: text('status').notNull().default('unpaid'), // unpaid | paid | expired | cancelled
    qrisString: text('qris_string'),
    expiresAt: ts('expires_at'),
    paidAt: ts('paid_at'),
    lastCheckedAt: ts('last_checked_at'),
    sentAt: ts('sent_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('payments_provider_ext_uq').on(t.workspaceId, t.provider, t.externalId), index('payments_order_idx').on(t.orderId), index('payments_pending_idx').on(t.status, t.createdAt)],
);

/** Biaya iklan yang dimasukkan pengguna (manual / tempel CSV) untuk ROAS (Fase 31) */
export const adSpend = pgTable(
  'ad_spend',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    platform: text('platform').notNull(), // meta | tiktok | google | other
    campaign: text('campaign').notNull().default(''),
    amount: integer('amount').notNull(),
    note: text('note'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('ad_spend_uq').on(t.workspaceId, t.day, t.platform, t.campaign), index('ad_spend_ws_day_idx').on(t.workspaceId, t.day)],
);

/** Catatan pengiriman konversi ke platform iklan (CAPI / Events API): audit + dedup */
export const adConversions = pgTable(
  'ad_conversions',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(), // meta | tiktok
    eventName: text('event_name').notNull(),
    eventId: text('event_id').notNull(), // dedup: <jenis>:<id>
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    value: integer('value'),
    status: text('status').notNull(), // sent | error | skipped | test
    httpStatus: integer('http_status'),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('ad_conv_dedup_uq').on(t.workspaceId, t.platform, t.eventId), index('ad_conv_ws_idx').on(t.workspaceId, t.createdAt)],
);

/** Alat HTTP kustom yang boleh dipanggil AI (Function Calling, Fase 31) — hanya yang didaftarkan admin */
export const aiHttpTools = pgTable(
  'ai_http_tools',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(), // snake_case, dipakai AI
    description: text('description').notNull(),
    method: text('method').notNull().default('GET'), // GET | POST
    url: text('url').notNull(), // boleh memuat {param}
    headersEncrypted: text('headers_encrypted'), // JSON terenkripsi { nama: nilai }
    params: jsonb('params').$type<{ name: string; type: 'string' | 'number'; required: boolean; description: string }[]>().default([]).notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('ai_http_tools_uq').on(t.workspaceId, t.name)],
);

/**
 * Filter kata kasar (ADR-0042) — kata kustom & pengecualian per workspace. Daftar referensi global TIDAK disimpan di DB:
 * ia berasal dari paket `indonesian-badwords` (MIT) yang dikunci versinya; pembaruan = naikkan versi + tes.
 */
export const profanityTerms = pgTable(
  'profanity_terms',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // custom (tambahan) | allow (pengecualian frasa)
    term: text('term').notNull(), // huruf kecil, apa adanya (tanpa AI)
    /** custom: 1 ringan · 2 sedang · 3 berat */
    severity: integer('severity'),
    /** custom: in (pesan masuk) | out (pesan keluar, mis. nama merek/pesaing) | both */
    scope: text('scope').notNull().default('both'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('profanity_terms_uq').on(t.workspaceId, t.kind, t.term)],
);

/** Log deteksi: HANYA jenis/tingkat/jumlah — isi pesan tidak disimpan (UU PDP, ADR-0042). Juga model Aksi Otomatis (pemicu "saat dibuat"). */
export const profanityEvents = pgTable(
  'profanity_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id'),
    conversationId: uuid('conversation_id'),
    messageId: uuid('message_id'),
    contactId: uuid('contact_id'),
    /** in | out */
    direction: text('direction').notNull(),
    /** inbound | agent | ai | system | group | campaign | test */
    source: text('source').notNull(),
    /** ringan | sedang | berat */
    level: text('level').notNull(),
    severity: integer('severity').notNull(),
    matchCount: integer('match_count').notNull().default(1),
    categories: text('categories').array().notNull().default(sql`'{}'::text[]`),
    custom: boolean('custom').notNull().default(false),
    /** flag | notify | warn | block | confirmed | group:<aksi> */
    action: text('action').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('profanity_events_ws_idx').on(t.workspaceId, t.createdAt), index('profanity_events_conv_idx').on(t.conversationId)],
);

/**
 * Riwayat panggilan WhatsApp masuk (ADR-0047). Hanya metadata; tidak ada audio/video.
 * Juga model Aksi Otomatis (pemicu "saat dibuat"/"saat diubah": outcome, is_video, auto_rejected, reply_sent, …).
 */
export const callEvents = pgTable(
  'call_events',
  {
    id: id(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    contactId: uuid('contact_id'),
    conversationId: uuid('conversation_id'),
    /** pesan "📞 Panggilan…" di thread */
    messageId: uuid('message_id'),
    /** ID panggilan dari WhatsApp (unik per channel) */
    callId: text('call_id').notNull(),
    isVideo: boolean('is_video').notNull().default(false),
    isGroup: boolean('is_group').notNull().default(false),
    /** ringing | missed | cancelled | rejected_auto | declined | answered */
    outcome: text('outcome').notNull().default('ringing'),
    /** Sistem berhasil/mencoba menolak panggilan */
    autoRejected: boolean('auto_rejected').notNull().default(false),
    rejectError: text('reject_error'),
    replySent: boolean('reply_sent').notNull().default(false),
    /** Alasan keputusan (audit singkat), mis. "Tolak: di luar jam kerja" */
    decision: text('decision'),
    /** Tim sudah diberi tahu (sekali per panggilan) */
    notifiedAt: ts('notified_at'),
    /** Staf menandai sudah ditindaklanjuti */
    handledAt: ts('handled_at'),
    handledBy: uuid('handled_by'),
    /** Diterima setelah koneksi pulih (panggilan lama) */
    offline: boolean('offline').notNull().default(false),
    startedAt: ts('started_at').notNull().defaultNow(),
    endedAt: ts('ended_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('call_events_channel_call_uq').on(t.channelId, t.callId), index('call_events_ws_idx').on(t.workspaceId, t.startedAt), index('call_events_conv_idx').on(t.conversationId)],
);

/** Label WhatsApp Business per nomor (ADR-0048), dipasangkan ke satu tag CRM. */
export const waLabels = pgTable(
  'wa_labels',
  {
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    labelId: text('label_id').notNull(),
    /** null = pernah dipakai tetapi namanya belum diterima dari WhatsApp */
    name: text('name'),
    deleted: boolean('deleted').notNull().default(false),
    tagId: uuid('tag_id').references(() => tags.id, { onDelete: 'set null' }),
    /** false = pasangan diatur/dilepas manual, jangan dipasangkan otomatis */
    autoLink: boolean('auto_link').notNull().default(true),
    updatedAt: ts('updated_at').defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.labelId] }), uniqueIndex('wa_labels_channel_tag_uq').on(t.channelId, t.tagId)],
);

/**
 * Keadaan label per chat menurut HP. `applied` = tag-nya sudah disamakan di CRM; dipakai membedakan
 * "baru diberi label di HP" dari "tag dilepas di CRM".
 */
export const waLabelChats = pgTable(
  'wa_label_chats',
  {
    channelId: uuid('channel_id').notNull().references(() => channels.id, { onDelete: 'cascade' }),
    labelId: text('label_id').notNull(),
    identifier: text('identifier').notNull(),
    labeled: boolean('labeled').notNull(),
    applied: boolean('applied').notNull().default(false),
    /** Waktu event terakhir; event lama yang datang terlambat diabaikan */
    at: ts('at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.labelId, t.identifier] })],
);
