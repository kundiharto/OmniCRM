import type { z } from 'zod';
import type { Logger, Storage } from '@omni/server';
import type { AttachmentKind, ChannelType, DeliveryStatus, NormalizedInbound, OutboundJob } from '@omni/shared';

/** Konteks yang diberikan ke adapter saat bekerja untuk satu channel. */
export interface ChannelRuntime<Cfg = Record<string, unknown>> {
  channelId: string;
  workspaceId: string;
  config: Cfg;
  storage: Storage;
  log: Logger;
  /** URL publik bertanda tangan untuk lampiran (bila PUBLIC_BASE_URL diset) — dibutuhkan channel yang mengirim media lewat URL */
  publicFileUrl?: (key: string) => string | undefined;
}

export interface MediaRef {
  kind: AttachmentKind;
  ref: string;
  mime?: string;
  name?: string;
  /** Isi file yang sudah tersedia (mis. lampiran email) — tidak perlu diunduh lagi */
  data?: Buffer;
}

export type InboundDraft = Omit<NormalizedInbound, 'channelId' | 'attachments'> & { media?: MediaRef[] };

export interface StatusUpdate {
  externalId: string;
  status: DeliveryStatus;
  error?: string;
}

export interface ParsedWebhook {
  inbound: InboundDraft[];
  statuses: StatusUpdate[];
  reactions?: { targetExternalId: string; emoji: string }[];
}

export interface WebhookRequest {
  query: Record<string, string | undefined>;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: Buffer;
}

export interface TemplateInfo {
  externalId?: string;
  name: string;
  language: string;
  category?: string;
  status: string;
  components: unknown[];
}

export interface PollContext<Cfg> extends ChannelRuntime<Cfg> {
  signal: AbortSignal;
  emit: (parsed: ParsedWebhook) => Promise<void>;
  /** Penyimpanan kursor (offset Telegram, UID IMAP) yang bertahan antar-restart */
  cursor: { get(): Promise<string | null>; set(v: string): Promise<void> };
}

/**
 * Adapter untuk channel berbasis HTTP/protokol standar (ADR-0003).
 * Core CRM tidak pernah mengenal detail channel — hanya memanggil fungsi-fungsi ini.
 */
export interface HttpChannelAdapter<Cfg = any> {
  type: ChannelType;
  label: string;
  configSchema: z.ZodType<Cfg>;
  /** Field rahasia: tidak pernah dikirim ke browser */
  secretFields: string[];
  /** Field yang dihasilkan server bila kosong (mis. verify token) */
  generatedFields?: string[];
  /** Apakah channel memakai webhook masuk (butuh URL publik) */
  usesWebhook: (cfg: Cfg) => boolean;
  verifyHandshake?(req: WebhookRequest, cfg: Cfg): string | null;
  verifySignature?(req: WebhookRequest, cfg: Cfg): boolean;
  parseWebhook?(payload: unknown, rt: ChannelRuntime<Cfg>): Promise<ParsedWebhook> | ParsedWebhook;
  downloadMedia?(ref: MediaRef, rt: ChannelRuntime<Cfg>): Promise<{ data: Buffer; mime: string; name?: string }>;
  send(job: OutboundJob, rt: ChannelRuntime<Cfg>): Promise<{ externalId: string }>;
  sendTyping?(to: string, rt: ChannelRuntime<Cfg>): Promise<void>;
  /** Tandai pesan masuk sudah dibaca di sisi pelanggan */
  markRead?(externalId: string, rt: ChannelRuntime<Cfg>): Promise<void>;
  testConnection(rt: ChannelRuntime<Cfg>): Promise<{ ok: boolean; identity?: string; detail?: string }>;
  /** Siapkan sisi provider setelah konfigurasi disimpan (mis. setWebhook Telegram) */
  setup?(rt: ChannelRuntime<Cfg>, ctx: { webhookUrl?: string }): Promise<void>;
  listTemplates?(rt: ChannelRuntime<Cfg>): Promise<TemplateInfo[]>;
  /** Loop polling (Telegram long-poll, IMAP) — berjalan di apps/worker */
  poll?(ctx: PollContext<Cfg>): Promise<void>;
  needsPolling?: (cfg: Cfg) => boolean;
}

export class ChannelError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super(message);
  }
}
