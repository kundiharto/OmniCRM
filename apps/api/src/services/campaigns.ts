import { and, asc, count, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import {
  campaignRecipients,
  campaigns,
  contactIdentities,
  contacts,
  messages,
  sequenceEnrollments,
  sequences,
  statusPosts,
  workspaces,
} from '@omni/db';
import { renderVariables, salutationOf } from '@omni/shared';
import { HttpError, db, log, redis, settings, waOutboundQueue } from '../context.ts';
import { emitWebhook } from './webhooks.ts';
import { onOptOut } from './automation.ts';
import { nextAllowed } from './quiet-hours.ts';
import { ensureConversation } from './conversation-start.ts';
import { massSendBlock } from './wa-business.ts';
import { getChannel } from './ingest.ts';
import { friendlyStatusError, queueJobId } from './status-helpers.ts';
import { optOutState } from './opt-out.ts';
import { sendMessage } from './outbound.ts';

type Campaign = typeof campaigns.$inferSelect;
type Recipient = typeof campaignRecipients.$inferSelect;

/** Prioritas antrian kirim: balasan Inbox tanpa prioritas (diproses lebih dulu), kampanye 10 (ADR-0015 §4). */
export const CAMPAIGN_PRIORITY = 10;
// Batas frekuensi & jam tenang: menu Konfigurasi (campaign.freqCapPerWeek / quietStartHour / quietEndHour)

async function workspaceTz(workspaceId: string) {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return (w?.settings as { timezone?: string } | undefined)?.timezone ?? 'Asia/Jakarta';
}

async function pause(c: Campaign, reason: string) {
  await db.update(campaigns).set({ status: 'paused', statusReason: reason }).where(eq(campaigns.id, c.id));
  log.warn({ campaign: c.id, reason }, 'kampanye dijeda otomatis');
}

/** Persetujuan efektif: permintaan berhenti (di kontak, identitas, atau kontak ganda) selalu menang; lalu override identitas; lalu kontak (ADR-0015 §2, ADR-0050). */
export async function effectiveConsent(contactId: string, identityId?: string) {
  const [c] = await db.select({ s: contacts.consentStatus, ws: contacts.workspaceId }).from(contacts).where(eq(contacts.id, contactId));
  if (c && (await optOutState(c.ws, { contactId, identityId })).marketing) return 'opted_out' as const;
  if (identityId) {
    const [i] = await db.select({ s: contactIdentities.consentStatus }).from(contactIdentities).where(eq(contactIdentities.id, identityId));
    if (i?.s) return i.s;
  }
  return c?.s ?? 'unknown';
}

async function recentCampaignMessages(contactId: string) {
  const [r] = await db
    .select({ n: count() })
    .from(messages)
    .innerJoin(sql`conversations v`, sql`v.id = ${messages.conversationId}`)
    .where(and(sql`v.contact_id = ${contactId}`, isNotNull(sql`${messages.meta}->>'campaignId'`), gte(messages.createdAt, new Date(Date.now() - 7 * 86400_000))));
  return Number(r?.n ?? 0);
}

async function skip(c: Campaign, r: Recipient, reason: string) {
  await db.update(campaignRecipients).set({ status: 'skipped', skipReason: reason }).where(eq(campaignRecipients.id, r.id));
  await emitWebhook(c.workspaceId, 'campaign.recipient.updated', { campaignId: c.id, recipientId: r.id, address: r.address, status: 'skipped', reason });
}

/** Kirim ke SATU penerima — semua pemeriksaan dilakukan tepat saat kirim (ADR-0015 §3). */
async function processRecipient(c: Campaign, r: Recipient) {
  const channel = await getChannel(c.channelId);
  if (!channel) return pause(c, 'Channel tidak ditemukan');
  if (channel.type === 'wa_baileys' && channel.connStatus !== 'connected') return pause(c, 'WhatsApp tidak terhubung');
  const blocked = await massSendBlock(channel);
  if (blocked) return pause(c, blocked);
  const vars = { nama: r.name ?? '', name: r.name ?? '', ...r.vars };
  const text = renderVariables(c.body, vars);

  if (r.kind === 'group') {
    await waOutboundQueue(c.channelId).add('campaign', { messageId: `crg:${r.id}`, channelId: c.channelId, to: r.address, text, attachments: c.attachments }, { priority: CAMPAIGN_PRIORITY, jobId: queueJobId(`crg:${r.id}`) });
    await db.update(campaignRecipients).set({ status: 'queued', sentAt: new Date() }).where(eq(campaignRecipients.id, r.id));
    return;
  }

  let target;
  try {
    target = await ensureConversation(c.workspaceId, channel, { ...(r.address.includes('@') ? { email: r.address } : { phone: r.address }), contactId: r.contactId ?? undefined, name: r.name ?? undefined }, { source: 'campaign' });
  } catch (err) {
    const msg = (err as Error).message;
    return skip(c, r, /tidak terdaftar di WhatsApp/.test(msg) ? 'not_on_whatsapp' : /tidak valid/.test(msg) ? 'invalid_address' : `error: ${msg.slice(0, 120)}`);
  }
  const { conv, contact, identity } = target;
  // Atestasi consent dari impor kampanye — tidak pernah menimpa opt-out
  if (r.vars.__consent === '1' && contact.consentStatus === 'unknown') {
    await db.update(contacts).set({ consentStatus: 'opted_in', consentSource: 'campaign_import', consentAt: new Date() }).where(eq(contacts.id, contact.id));
  }
  const consent = await effectiveConsent(contact.id, identity.id);
  // Berhenti total juga berlaku untuk kampanye transaksional
  if ((await optOutState(c.workspaceId, { contactId: contact.id, identityId: identity.id })).transactional) return skip(c, r, 'hard_dnc');
  if (c.category === 'marketing') {
    // Calon kontak / kontak belum diverifikasi tidak pernah menerima kampanye (ADR-0040)
    if (contact.verificationStatus !== 'verified') return skip(c, r, 'belum_diverifikasi');
    if (consent === 'opted_out') return skip(c, r, 'opted_out');
    if (consent !== 'opted_in') return skip(c, r, 'no_consent');
    if ((await recentCampaignMessages(contact.id)) >= (await settings.get(c.workspaceId, 'campaign.freqCapPerWeek'))) return skip(c, r, 'frequency_cap');
  }
  // Dedup: penerima yang sama tidak menerima kampanye yang sama dua kali
  const [dup] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.conversationId, conv.id), sql`${messages.meta}->>'campaignId' = ${c.id}`)).limit(1);
  if (dup) return skip(c, r, 'duplicate');

  const params = c.template?.params.map((p) => renderVariables(p, vars));
  const msg = await sendMessage(
    { type: 'system' },
    conv,
    c.template ? { template: { id: c.template.id, params } } : { body: text, attachments: c.attachments },
    { priority: CAMPAIGN_PRIORITY, meta: { campaignId: c.id } },
  );
  await db.update(campaignRecipients).set({ status: 'sent', messageId: msg.id, contactId: contact.id, sentAt: new Date() }).where(eq(campaignRecipients.id, r.id));
  await emitWebhook(c.workspaceId, 'campaign.recipient.updated', { campaignId: c.id, recipientId: r.id, address: r.address, status: 'sent', messageId: msg.id, contactId: contact.id });
}

async function tickCampaign(c: Campaign) {
  const lock = `camp:lock:${c.id}`;
  if (!(await redis.set(lock, '1', 'PX', 60_000, 'NX'))) return;
  try {
    const nextKey = `camp:next:${c.id}`;
    const next = Number(await redis.get(nextKey));
    if (next && next > Date.now()) return;
    const tz = await workspaceTz(c.workspaceId);
    if (c.respectQuietHours && c.category === 'marketing') {
      const allowed = nextAllowed(tz, await settings.get(c.workspaceId, 'campaign.quietStartHour'), await settings.get(c.workspaceId, 'campaign.quietEndHour'));
      if (allowed.getTime() > Date.now() + 1000) return void (await redis.set(nextKey, String(allowed.getTime())));
    }
    // Batas harian per nomor/channel
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [{ n: today }] = await db
      .select({ n: count() })
      .from(campaignRecipients)
      .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
      .where(and(eq(campaigns.channelId, c.channelId), inArray(campaignRecipients.status, ['sent', 'queued']), gte(campaignRecipients.sentAt, startOfDay)));
    if (Number(today) >= c.dailyCap) {
      const tomorrow = new Date(startOfDay.getTime() + 86400_000 + (await settings.get(c.workspaceId, 'campaign.quietEndHour')) * 3600_000);
      return void (await redis.set(nextKey, String(tomorrow.getTime())));
    }
    const [r] = await db.select().from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.status, 'pending'))).orderBy(asc(campaignRecipients.id)).limit(1);
    if (!r) {
      await db.update(campaigns).set({ status: 'completed', completedAt: new Date() }).where(eq(campaigns.id, c.id));
      return;
    }
    try {
      await processRecipient(c, r);
    } catch (err) {
      await db.update(campaignRecipients).set({ status: 'failed', error: (err as Error).message.slice(0, 300) }).where(eq(campaignRecipients.id, r.id));
    }
    // Penghentian otomatis bila tingkat gagal tinggi (20 terakhir)
    const last = await db.select({ status: campaignRecipients.status }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, c.id), inArray(campaignRecipients.status, ['sent', 'queued', 'failed']))).orderBy(sql`${campaignRecipients.sentAt} desc nulls first`).limit(20);
    const failed = last.filter((x) => x.status === 'failed').length;
    const deliveryFailed = await db
      .select({ n: count() })
      .from(campaignRecipients)
      .innerJoin(messages, eq(messages.id, campaignRecipients.messageId))
      .where(and(eq(campaignRecipients.campaignId, c.id), eq(messages.deliveryStatus, 'failed')));
    if (last.length >= 10 && failed + Number(deliveryFailed[0]?.n ?? 0) >= last.length / 2) return pause(c, 'Tingkat gagal tinggi — dijeda otomatis untuk melindungi nomor');
    const delay = (c.minDelaySec + Math.random() * Math.max(0, c.maxDelaySec - c.minDelaySec)) * 1000;
    await redis.set(nextKey, String(Date.now() + delay));
  } finally {
    await redis.del(lock);
  }
}

// ── Sequence follow-up ──────────────────────────────────────────────────────
async function tickSequences() {
  const due = await db
    .select({ e: sequenceEnrollments, s: sequences })
    .from(sequenceEnrollments)
    .innerJoin(sequences, eq(sequences.id, sequenceEnrollments.sequenceId))
    .where(and(eq(sequenceEnrollments.status, 'active'), sql`${sequenceEnrollments.nextAt} <= now()`, eq(sequences.active, true)))
    .limit(50);
  for (const { e, s } of due) {
    const lock = `seq:lock:${e.id}`;
    if (!(await redis.set(lock, '1', 'PX', 60_000, 'NX'))) continue;
    try {
      const step = s.steps[e.stepIndex];
      if (!step) {
        await db.update(sequenceEnrollments).set({ status: 'completed' }).where(eq(sequenceEnrollments.id, e.id));
        continue;
      }
      const channel = await getChannel(s.channelId);
      const [contact] = await db.select().from(contacts).where(eq(contacts.id, e.contactId));
      if (!channel || !contact) continue;
      if (await massSendBlock(channel)) continue; // ditunda: dicoba lagi setelah pembatasan selesai
      if (s.category === 'marketing' && contact.verificationStatus !== 'verified') {
        await db.update(sequenceEnrollments).set({ status: 'stopped', stoppedReason: 'belum_diverifikasi' }).where(eq(sequenceEnrollments.id, e.id));
        continue;
      }
      const optOut = await optOutState(contact.workspaceId, { contactId: contact.id });
      if (optOut.transactional || (s.category === 'marketing' && optOut.marketing)) {
        await db.update(sequenceEnrollments).set({ status: 'stopped', stoppedReason: optOut.transactional ? 'hard_dnc' : 'opted_out' }).where(eq(sequenceEnrollments.id, e.id));
        continue;
      }
      if (s.category === 'marketing' && contact.consentStatus !== 'opted_in') {
        await db.update(sequenceEnrollments).set({ status: 'stopped', stoppedReason: contact.consentStatus === 'opted_out' ? 'opted_out' : 'no_consent' }).where(eq(sequenceEnrollments.id, e.id));
        continue;
      }
      try {
        const { conv } = await ensureConversation(contact.workspaceId, channel, { contactId: contact.id }, { source: 'sequence' });
        await sendMessage({ type: 'system' }, conv, { body: renderVariables(step.body, { nama: contact.name ?? '', name: contact.name ?? '', sapaan: salutationOf(contact) }), attachments: step.attachments ?? [] }, { priority: CAMPAIGN_PRIORITY, meta: { sequenceId: s.id, step: e.stepIndex } });
      } catch (err) {
        await db.update(sequenceEnrollments).set({ status: 'stopped', stoppedReason: `gagal: ${(err as Error).message.slice(0, 100)}` }).where(eq(sequenceEnrollments.id, e.id));
        continue;
      }
      const nextStep = s.steps[e.stepIndex + 1];
      await db
        .update(sequenceEnrollments)
        .set(nextStep ? { stepIndex: e.stepIndex + 1, nextAt: new Date(Date.now() + nextStep.delayHours * 3600_000) } : { stepIndex: e.stepIndex + 1, status: 'completed' })
        .where(eq(sequenceEnrollments.id, e.id));
    } finally {
      await redis.del(lock);
    }
  }
}

/** Pelanggan membalas apa pun → sequence berhenti (ADR-0015 §3). */
export async function stopSequencesOnReply(contactId: string) {
  await db.execute(sql`
    update sequence_enrollments e set status = 'stopped', stopped_reason = 'replied'
    from sequences s where s.id = e.sequence_id and s.stop_on_reply and e.contact_id = ${contactId} and e.status = 'active'`);
}

// ── Status WhatsApp ─────────────────────────────────────────────────────────
export async function publishStatus(postId: string) {
  const [p] = await db.select().from(statusPosts).where(eq(statusPosts.id, postId));
  if (!p || p.status !== 'scheduled') return;
  const channel = await getChannel(p.channelId);
  if (channel?.type !== 'wa_baileys' || channel.connStatus !== 'connected') {
    await db.update(statusPosts).set({ status: 'failed', error: friendlyStatusError('WhatsApp tidak terhubung') }).where(eq(statusPosts.id, p.id));
    return;
  }
  // Penonton: kontak channel ini (hanya yang menyimpan nomor bisnis yang dapat melihat — aturan WhatsApp)
  const ids = await db.select({ jid: contactIdentities.replyAddress }).from(contactIdentities).where(and(eq(contactIdentities.channelId, p.channelId), sql`${contactIdentities.replyAddress} like '%@s.whatsapp.net' or ${contactIdentities.replyAddress} like '%@lid'`));
  const jidList = [...new Set(ids.map((i) => i.jid))].slice(0, 5000);
  if (!jidList.length) {
    await db.update(statusPosts).set({ status: 'failed', error: 'Belum ada kontak WhatsApp untuk melihat status' }).where(eq(statusPosts.id, p.id));
    return;
  }
  await db.update(statusPosts).set({ status: 'posting', audienceCount: jidList.length }).where(eq(statusPosts.id, p.id));
  try {
    await waOutboundQueue(p.channelId).add(
      'status',
      { messageId: `sts:${p.id}`, channelId: p.channelId, to: 'status@broadcast', text: p.text ?? undefined, attachments: p.attachment ? [p.attachment] : [], status: { jidList, backgroundColor: p.backgroundColor ?? undefined }, noTyping: true },
      { priority: CAMPAIGN_PRIORITY, jobId: queueJobId(`sts:${p.id}`) },
    );
  } catch (err) {
    // Jangan biarkan status menggantung di "posting" bila antrean menolak pekerjaan
    log.error({ err, post: p.id }, 'antre status WhatsApp gagal');
    await db.update(statusPosts).set({ status: 'failed', error: friendlyStatusError(err instanceof Error ? err.message : String(err)) }).where(eq(statusPosts.id, p.id));
  }
}

/** Status kiriman non-pesan (grup kampanye & Status WA) dari event gateway. */
export async function applySpecialStatus(messageId: string, status: string, error?: string) {
  if (messageId.startsWith('crg:')) {
    await db.update(campaignRecipients).set(status === 'failed' ? { status: 'failed', error: error ?? null } : { status: 'sent' }).where(eq(campaignRecipients.id, messageId.slice(4)));
    return true;
  }
  if (messageId.startsWith('sts:')) {
    await db.update(statusPosts).set(status === 'failed' ? { status: 'failed', error: friendlyStatusError(error) } : { status: 'posted', postedAt: new Date() }).where(eq(statusPosts.id, messageId.slice(4)));
    return true;
  }
  return false;
}

// ── Penjadwal ────────────────────────────────────────────────────────────────
export function startCampaignScheduler() {
  onOptOut(async (contactId, level) => {
    // Berhenti promosi hanya membatalkan yang promosi; berhenti total membatalkan semuanya (ADR-0050)
    const promo = level === 'marketing';
    const why = promo ? 'opted_out' : 'hard_dnc';
    await db.update(sequenceEnrollments).set({ status: 'stopped', stoppedReason: why }).where(and(eq(sequenceEnrollments.contactId, contactId), eq(sequenceEnrollments.status, 'active'), promo ? inArray(sequenceEnrollments.sequenceId, db.select({ id: sequences.id }).from(sequences).where(eq(sequences.category, 'marketing'))) : undefined));
    await db.update(campaignRecipients).set({ status: 'skipped', skipReason: why }).where(and(eq(campaignRecipients.contactId, contactId), eq(campaignRecipients.status, 'pending'), promo ? inArray(campaignRecipients.campaignId, db.select({ id: campaigns.id }).from(campaigns).where(eq(campaigns.category, 'marketing'))) : undefined));
  });
  const tick = async () => {
    // Kampanye terjadwal yang sudah waktunya → berjalan
    await db.update(campaigns).set({ status: 'running', startedAt: sql`coalesce(${campaigns.startedAt}, now())` }).where(and(eq(campaigns.status, 'scheduled'), sql`coalesce(${campaigns.scheduledAt}, now()) <= now()`));
    const running = await db.select().from(campaigns).where(eq(campaigns.status, 'running'));
    for (const c of running) await tickCampaign(c).catch((err) => log.error({ err, campaign: c.id }, 'tick kampanye gagal'));
    await tickSequences().catch((err) => log.error({ err }, 'tick sequence gagal'));
    const posts = await db.select({ id: statusPosts.id }).from(statusPosts).where(and(eq(statusPosts.status, 'scheduled'), sql`coalesce(${statusPosts.scheduledAt}, now()) <= now()`));
    for (const p of posts) await publishStatus(p.id).catch((err) => log.error({ err }, 'posting status gagal'));
    // Status yang tidak mendapat konfirmasi gateway > 10 menit → gagal (bukan menggantung selamanya)
    await db.update(statusPosts).set({ status: 'failed', error: 'Tidak ada konfirmasi dari WhatsApp. Pastikan nomor tersambung lalu posting ulang.' }).where(and(eq(statusPosts.status, 'posting'), sql`${statusPosts.createdAt} < now() - interval '10 minutes' and coalesce(${statusPosts.scheduledAt}, ${statusPosts.createdAt}) < now() - interval '10 minutes'`));
  };
  const timer = setInterval(() => void tick().catch((err) => log.error({ err }, 'penjadwal kampanye gagal')), 3000);
  return () => clearInterval(timer);
}

export function assertEditable(c: Campaign) {
  if (!['draft', 'scheduled', 'paused'].includes(c.status)) throw new HttpError(400, 'Kampanye yang sedang berjalan/selesai tidak dapat diubah');
}
