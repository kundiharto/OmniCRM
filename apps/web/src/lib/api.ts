import type { Recurrence, TaskPriority, TaskTab, TaskType } from '@omni/shared';
import type {
  AiMode,
  ChannelCapabilities,
  Attachment,
  Availability,
  ChannelType,
  DataScope,
  Hint,
  MaskableField,
  Permission,
  SecurityPolicy,
  ConversationStatus,
  DeliveryStatus,
  HandledBy,
  Role,
  SenderType,
} from '@omni/shared';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Aksi yang bisa diklik, dikirim server (ADR-0034). */
    public hint?: Hint,
    /** Data tambahan dari server, mis. kontak duplikat yang ditemukan (ADR-0040) */
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T>(
  path: string,
  opts: { method?: string; body?: unknown; form?: FormData } = {},
): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body || opts.form ? 'POST' : 'GET'),
    headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    credentials: 'same-origin',
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string; hint?: Hint; data?: Record<string, unknown> };
    throw new ApiError(res.status, data.error ?? res.statusText, data.hint, data.data);
  }
  return res.json() as Promise<T>;
}

export async function uploadFile(file: File): Promise<Attachment> {
  const form = new FormData();
  form.append('file', file);
  return api<Attachment>('/uploads', { form });
}

export const fileUrl = (key: string) => `/api/files/${key.split('/').map(encodeURIComponent).join('/')}`;

// ── Tipe respons API ─────────────────────────────────────────────────────────
export type VerificationStatus = 'verified' | 'pending' | 'needs_review' | 'ignored' | 'not_customer';
export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  availability: Availability;
  workspaceId: string;
  roleName: string;
  level: number;
  permissions: Permission[];
  dataScope: DataScope;
  maskedFields: MaskableField[];
  pending: 'password' | '2fa' | null;
  jobTitle: string | null;
  divisionName: string | null;
  twoFactor: boolean;
  passwordPolicy: SecurityPolicy;
}

/** Hanya untuk menampilkan/menyembunyikan UI — penegakan sebenarnya ada di API (ADR-0027). */
export const can = (me: Me | undefined | null, permission: Permission) => !!me?.permissions.includes(permission);

export interface Conversation {
  id: string;
  status: ConversationStatus;
  aiMode: AiMode;
  handledBy: HandledBy;
  unreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string | null;
  lastCustomerMessageAt: string | null;
  createdAt: string;
  channel: { id: string; type: ChannelType; name: string };
  contact: { id: string; name: string | null; phone: string | null; avatarKey?: string | null; verificationStatus?: VerificationStatus; channelDisplayName?: string | null };
  meta?: { isGroup?: boolean; waArchived?: boolean; waMutedUntil?: number | null; waPinned?: boolean; waDisappearing?: number; waBlocked?: boolean; [k: string]: unknown };
  assignee: { id: string; name: string | null } | null;
  quarantined?: boolean;
  priority?: 'normal' | 'high' | 'urgent';
  slaDueAt?: string | null;
  snoozedUntil?: string | null;
  snoozeUntilReply?: boolean;
  intent?: string | null;
  sentiment?: string | null;
}

export interface Message {
  id: string;
  approvalStatus?: 'pending' | 'approved' | 'rejected' | null;
  conversationId: string;
  direction: 'in' | 'out';
  senderType: SenderType;
  senderId: string | null;
  senderName: string | null;
  kind: string;
  body: string | null;
  attachments: Attachment[];
  isPrivateNote: boolean;
  deliveryStatus: DeliveryStatus;
  error: string | null;
  meta: { subject?: string; template?: { name: string }; interactive?: { options: { title: string }[] }; interactiveReplyId?: string; originalBody?: string; [k: string]: unknown };
  replyToMessageId: string | null;
  replyTo: { id: string; body: string | null; direction: 'in' | 'out' } | null;
  reactions: { by: string; name?: string; emoji: string }[];
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
}

export interface ChannelSettings {
  autoAssign?: boolean;
  rateLimitPerMinute?: number;
  typingSimulation?: boolean;
  sendReadReceipts?: boolean;
  forwardTyping?: boolean;
  includeGroups?: boolean;
}

export interface Channel {
  id: string;
  type: ChannelType;
  capabilities: ChannelCapabilities;
  name: string;
  displayIdentifier: string | null;
  connStatus: string;
  connDetail: string | null;
  settings: ChannelSettings;
  aiDefaultMode: AiMode;
  active: boolean;
  memberIds: string[];
}

export interface TeamUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  availability: Availability;
  maxConcurrentChats: number;
  active: boolean;
  online: boolean;
  roleId: string | null;
  roleName: string | null;
  divisionId: string | null;
  divisionName: string | null;
  jobTitle: string | null;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface PipelineStage {
  id: string;
  name: string;
  position: number;
  kind: 'open' | 'won' | 'lost';
  color: string;
}

export interface ContactDetail {
  id: string;
  verificationStatus?: VerificationStatus;
  channelDisplayName?: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  notes: string | null;
  pipelineStageId: string | null;
  leadStatusId: string | null;
  dealValue: number | null;
  /** Berhenti total: semua pesan otomatis & ERP diblokir */
  transactionalOptOut: boolean;
  consentStatus: 'unknown' | 'opted_in' | 'opted_out';
  source: string | null;
  createdAt: string;
  smart: SmartProfile;
  salutation: string | null;
  dobDay: number | null;
  dobMonth: number | null;
  dobYear: number | null;
  partnerSince: string | null;
  isVip: boolean;
  decisionRole: string | null;
  referredByContactId: string | null;
  companyId: string | null;
  npwp: string | null;
  customAttrs?: Record<string, unknown>;
  identities: { id: string; identifier: string; channelId: string; channelType: ChannelType; channelName: string }[];
  tags: Tag[];
  conversations: {
    id: string;
    status: ConversationStatus;
    lastMessageAt: string;
    lastMessagePreview: string | null;
    channelType: ChannelType;
    channelName: string;
  }[];
}

export interface Canned {
  id: string;
  ownerId: string | null;
  shortcode: string;
  body: string;
  attachments?: Attachment[];
}

export interface ChannelSetup {
  config: Record<string, unknown>;
  secretFields: string[];
  usesWebhook: boolean;
  webhookUrl: string | null;
  verifyToken: string | null;
  publicBaseUrlMissing: boolean;
}

export interface MessageTemplate {
  id: string;
  name: string;
  language: string;
  category: string | null;
  status: string;
  components: { type: string; text?: string }[];
}

export interface ComposeInfo {
  channelType: ChannelType;
  capabilities: ChannelCapabilities;
  windowOpen: boolean;
  windowClosesAt: string | null;
}

export interface LeadStatus {
  id: string;
  name: string;
  color: string;
  position: number;
  isCustomer: boolean;
}

export interface ContactRow {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  leadStatusId: string | null;
  pipelineStageId: string | null;
  dealValue: number | null;
  consentStatus: 'unknown' | 'opted_in' | 'opted_out';
  source: string | null;
  createdAt: string;
  tags: Tag[];
  // Smart Contact (ADR-0031)
  isVip?: boolean;
  salutation?: string | null;
  needsFollowUp?: boolean;
  birthdayInDays?: number | null;
  completeness?: number;
  preferredChannel?: PreferredChannel;
  badges?: ContactBadge[];
  lastInteractionAt?: string | null;
  timezone?: string | null;
}

export type PreferredChannel = 'whatsapp' | 'email' | 'phone' | null;
export type ContactBadge = 'vip' | 'loyal';
export interface SmartProfile {
  salutation: string;
  hasNik: boolean;
  lastInteractionAt: string | null;
  needsFollowUp: boolean;
  badges: ContactBadge[];
  completeness: { percent: number; missing: string[] };
  age: number | null;
  birthdayInDays: number | null;
  anniversaryInDays: number | null;
  timezone: { label: string; iana: string; differs: boolean } | null;
  waStatus: 'ok' | 'none' | null;
  emailStatus: 'ok' | 'bounced' | null;
  preferredChannel: PreferredChannel;
  pinnedNotes: { id: string; body: string; createdAt: string }[];
  company: { id: string; name: string; domain: string | null; npwp: string | null } | null;
  referredBy: { id: string; name: string | null } | null;
  npwpWarning: boolean;
  aiSummary: string | null;
  aiSummaryAt: string | null;
}

export interface Task {
  id: string;
  sourceSystem?: string | null;
  sourceModel?: string | null;
  sourceRef?: string | null;
  sourceUrl?: string | null;
  workflowStatus?: string | null;
  departmentId?: string | null;
  title: string;
  notes: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  dueAt: string | null;
  status: 'open' | 'done' | 'cancelled';
  contactId: string | null;
  conversationId: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  contactName: string | null;
  contactPhone: string | null;
  doneAt: string | null;
  createdAt: string;
  // Smart Task (ADR-0031)
  type?: TaskType | null;
  priority?: TaskPriority;
  tags?: string[];
  snoozeCount: number;
  waitingSince?: string | null;
  waitingOnLabel?: string | null;
  waitingUntil?: string | null;
  blockedByTaskId?: string | null;
  blockedByTitle?: string | null;
  blocked?: boolean;
  recurrence?: Recurrence | null;
  tabs?: TaskTab[];
  lateDays?: number;
  contactEmail?: string | null;
  contactPreferredChannel?: PreferredChannel;
  contactCity?: string | null;
  companyName?: string | null;
  contactVip?: boolean;
  pinnedNote?: string | null;
}

export interface Product {
  id: string;
  sku: string | null;
  name: string;
  type: 'physical' | 'digital' | 'service';
  price: number;
  currency: string;
  description: string | null;
  images: Attachment[];
  stock: number | null;
  weightGrams?: number | null;
  attributes: Record<string, string>;
  category?: string | null;
  brand?: string | null;
  keywords?: string | null;
  unit?: string | null;
  active: boolean;
}

export const rupiah = (n: number | null | undefined, currency = 'IDR') =>
  n == null ? '—' : new Intl.NumberFormat('id-ID', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n);

// ── AI (Fase 5) ──────────────────────────────────────────────────────────────
export interface AiAdapterInfo {
  kind: string;
  label: string;
  defaultBaseUrl: string | null;
  capabilities: { json: boolean; embeddings: boolean };
}
export interface AiMeta {
  adapters: AiAdapterInfo[];
  routingMode: 'individual' | 'workspace' | 'hybrid';
  allowedSourceTypes: string[];
  personalAllowed: boolean;
  presets: { label: string; adapterKind: string; baseUrl: string | null }[];
}
export interface AiSource {
  id: string;
  ownerUserId: string | null;
  ownerName: string | null;
  sourceType: 'byok' | 'custom_endpoint' | 'official_subscription';
  adapterKind: string;
  name: string;
  baseUrl: string | null;
  modelId: string;
  timeoutMs: number;
  priority: number;
  purposes: string[];
  /** 'utility' = model ringan untuk tugas latar (ADR-0035) */
  tier?: 'standard' | 'utility';
  enabled: boolean;
  disabledByAdmin: boolean;
  attestations: Record<string, boolean>;
  health: { ok?: boolean; latencyMs?: number; errorClass?: string; error?: string; checkedAt?: string; needsAttention?: boolean };
  hasApiKey: boolean;
  apiKeyHint: string | null;
  headerNames: string[];
  stats24h: { n: number; errors: number; p50: number | null; p95: number | null };
}
export interface AiTestResult {
  ok: boolean;
  stages: { name: string; ok: boolean; ms: number; detail?: string }[];
  latencyMs?: number;
  ttfbMs?: number | null;
  modelFound?: boolean | null;
  modelServed?: string;
  resolvedIp?: string | null;
  error?: string;
  errorClass?: string;
}
export interface AiPolicy {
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
}
export interface AssistantProfile {
  id: string;
  version: number;
  status: string;
  name: string;
  persona: string;
  tone: string;
  language: string;
  replyLength: 'short' | 'medium' | 'long';
  instructions: string;
  forbiddenTopics: string;
  handoverRules: string;
  publishedAt: string | null;
}
export interface KbDocument {
  id: string;
  kind: string;
  title: string;
  body: string;
  publishedBody: string | null;
  status: 'draft' | 'in_review' | 'published' | 'archived';
  version: number;
  sourceRef: string | null;
  reviewNote: string | null;
  authorName: string | null;
  publishedAt: string | null;
  updatedAt: string;
}
export interface SuggestionSet {
  setId: string;
  suggestions: { id: string; variant: string; text: string }[];
  servedBy: string;
  fallbackUsed: boolean;
  knowledgeRefs: { type: string; id: string; title: string }[];
  triggerMessageId: string | null;
}
export interface SimReply {
  hint?: Hint;
  simulationId: string;
  text: string;
  handover: boolean;
  reason: string | null;
  sources: { type: string; id: string; title: string }[];
  servedBy: string;
  fallbackUsed: boolean;
  unavailable?: boolean;
  message?: string;
}
