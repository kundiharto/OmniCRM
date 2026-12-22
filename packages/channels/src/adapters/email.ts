import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import nodemailer, { type Transporter } from 'nodemailer';
import { z } from 'zod';
import { attachmentKindFromMime } from '@omni/shared';
import { ChannelError, type ChannelRuntime, type HttpChannelAdapter, type InboundDraft } from '../types.ts';

/** Email lewat IMAP (masuk) + SMTP (keluar); percakapan dikelompokkan per alamat pengirim, header thread dijaga. */
export const emailConfig = z.object({
  fromAddress: z.email('Alamat pengirim tidak valid'),
  fromName: z.string().max(80).default(''),
  imapHost: z.string().min(3),
  imapPort: z.coerce.number().int().min(1).max(65535).default(993),
  imapSecure: z.coerce.boolean().default(true),
  imapUser: z.string().min(1),
  imapPassword: z.string().min(1),
  smtpHost: z.string().min(3),
  smtpPort: z.coerce.number().int().min(1).max(65535).default(587),
  smtpSecure: z.coerce.boolean().default(false),
  smtpUser: z.string().min(1),
  smtpPassword: z.string().min(1),
  mailbox: z.string().default('INBOX'),
  pollIntervalSec: z.coerce.number().int().min(15).max(3600).default(60),
});
export type EmailConfig = z.infer<typeof emailConfig>;
type Rt = ChannelRuntime<EmailConfig>;

const transports = new Map<string, Transporter>();
function smtp(cfg: EmailConfig) {
  const key = `${cfg.smtpHost}|${cfg.smtpPort}|${cfg.smtpUser}|${cfg.smtpPassword}`;
  let t = transports.get(key);
  if (!t) {
    t = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpSecure,
      auth: { user: cfg.smtpUser, pass: cfg.smtpPassword },
      connectionTimeout: 15_000,
    });
    transports.set(key, t);
  }
  return t;
}

const imap = (cfg: EmailConfig) =>
  new ImapFlow({
    host: cfg.imapHost,
    port: cfg.imapPort,
    secure: cfg.imapSecure,
    auth: { user: cfg.imapUser, pass: cfg.imapPassword },
    logger: false,
  });

/** Buang kutipan balasan sebelumnya agar chat tetap ringkas. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) break;
    if (/^(On|Pada) .{6,200}(wrote|menulis):\s*$/i.test(line.trim())) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim())) break;
    if (/^_{10,}$/.test(line.trim())) break;
    out.push(line);
  }
  return out.join('\n').trim() || text.trim();
}

const normSubject = (s: string) => s.replace(/^\s*((re|fw|fwd|bls|balas)\s*:\s*)+/i, '').trim();
const toList = (v: string | string[] | undefined) => (Array.isArray(v) ? v : v ? v.split(/\s+/).filter(Boolean) : []);

/** Ubah email terparse menjadi draft pesan masuk (diekspor agar dapat diuji tanpa server IMAP). */
export function mailToDraft(mail: ParsedMail, cfg: Pick<EmailConfig, 'fromAddress'>): InboundDraft | null {
  const from = mail.from?.value?.[0];
  const address = from?.address?.toLowerCase();
  if (!address || address === cfg.fromAddress.toLowerCase()) return null;
  const auto = String(mail.headers.get('auto-submitted') ?? 'no').toLowerCase();
  const precedence = String(mail.headers.get('precedence') ?? '').toLowerCase();
  if (auto !== 'no' || ['bulk', 'junk', 'auto_reply', 'list'].includes(precedence)) return null; // cegah loop auto-reply

  const messageId = mail.messageId ?? `<generated-${Date.now()}@omni>`;
  const subject = mail.subject ?? '(tanpa subjek)';
  const body = stripQuoted(mail.text ?? '');
  const references = [...toList(mail.references), ...toList(mail.inReplyTo)].filter((v, i, a) => a.indexOf(v) === i);
  return {
    externalId: messageId,
    identifier: address,
    replyAddress: address,
    email: address,
    displayName: from?.name || undefined,
    fromMe: false,
    text: body,
    meta: { subject },
    timestamp: (mail.date ?? new Date()).getTime(),
    conversationMeta: { subject: normSubject(subject), lastMessageId: messageId, references: [...references, messageId].slice(-10) },
    media: (mail.attachments ?? [])
      .filter((a) => a.contentDisposition !== 'inline' || !a.contentId)
      .slice(0, 10)
      .map((a) => ({
        kind: attachmentKindFromMime(a.contentType),
        ref: a.checksum ?? a.filename ?? 'lampiran',
        mime: a.contentType,
        name: a.filename ?? 'lampiran',
        data: a.content,
      })),
  };
}

export const emailAdapter: HttpChannelAdapter<EmailConfig> = {
  type: 'email',
  label: 'Email (IMAP/SMTP)',
  configSchema: emailConfig,
  secretFields: ['imapPassword', 'smtpPassword'],
  usesWebhook: () => false,
  needsPolling: () => true,

  async poll(ctx) {
    const client = imap(ctx.config);
    await client.connect();
    try {
      while (!ctx.signal.aborted) {
        const lock = await client.getMailboxLock(ctx.config.mailbox);
        try {
          const box = client.mailbox;
          if (!box) throw new Error('Mailbox tidak dapat dibuka');
          const validity = String(box.uidValidity);
          const saved = (await ctx.cursor.get())?.split(':');
          // Cursor baru / mailbox berubah: mulai dari email berikutnya (tanpa impor riwayat lama).
          let lastUid = saved && saved[0] === validity ? Number(saved[1]) : box.uidNext - 1;
          if (!saved || saved[0] !== validity) await ctx.cursor.set(`${validity}:${lastUid}`);
          if (box.uidNext - 1 > lastUid) {
            for await (const msg of client.fetch(`${lastUid + 1}:*`, { uid: true, source: true }, { uid: true })) {
              if (msg.uid <= lastUid || !msg.source) continue;
              const draft = mailToDraft(await simpleParser(msg.source), ctx.config);
              if (draft) await ctx.emit({ inbound: [draft], statuses: [] });
              lastUid = msg.uid;
              await ctx.cursor.set(`${validity}:${lastUid}`);
            }
          }
        } finally {
          lock.release();
        }
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ctx.config.pollIntervalSec * 1000);
          ctx.signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
        });
      }
    } finally {
      await client.logout().catch(() => undefined);
    }
  },

  async send(job, rt) {
    if (!job.email) throw new ChannelError('Header email (subjek/thread) tidak tersedia', false);
    const attachments = await Promise.all(
      (job.attachments ?? []).map(async (a) => ({ filename: a.name ?? 'lampiran', contentType: a.mime, content: await rt.storage.get(a.key) })),
    );
    try {
      const info = await smtp(rt.config).sendMail({
        from: rt.config.fromName ? { name: rt.config.fromName, address: rt.config.fromAddress } : rt.config.fromAddress,
        to: job.to,
        subject: job.email.subject,
        text: job.text ?? '',
        inReplyTo: job.email.inReplyTo,
        references: job.email.references,
        attachments,
      });
      return { externalId: info.messageId };
    } catch (err) {
      const e = err as { responseCode?: number; message: string };
      throw new ChannelError(`SMTP: ${e.message}`.slice(0, 300), !e.responseCode || e.responseCode >= 400 && e.responseCode < 500);
    }
  },

  async testConnection(rt) {
    await smtp(rt.config).verify();
    const client = imap(rt.config);
    await client.connect();
    await client.logout();
    return { ok: true, identity: rt.config.fromAddress, detail: 'IMAP & SMTP terhubung' };
  },
};
