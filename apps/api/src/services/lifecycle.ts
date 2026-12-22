import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { contactRelationships, contacts, conversations, lifecycleRules, lifecycleRuns, messages, orderItems, orders, segments, workspaces } from '@omni/db';
import { loadPolicy, parseJsonLoose, run } from '@omni/ai';
import { renderVariables, salutationOf } from '@omni/shared';
import { db, log, redis } from '../context.ts';
import { CAMPAIGN_PRIORITY, effectiveConsent } from './campaigns.ts';
import { ensureConversation } from './conversation-start.ts';
import { todayIn, workspaceTz } from './extraction.ts';
import { getChannel } from './ingest.ts';
import { sendMessage } from './outbound.ts';
import { inSegment } from './segments.ts';
import { fieldVars } from './contact-fields.ts';

/**
 * Kampanye berbasis peristiwa (ADR-0022): evaluasi harian → draf (AI/template) → persetujuan/auto → safe delivery.
 */
type Rule = typeof lifecycleRules.$inferSelect;
interface Candidate {
  contactId: string;
  occasionKey: string;
  label: string;
  vars: Record<string, string>;
}

const addDays = (isoDate: string, n: number) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const mmdd = (iso: string) => iso.slice(5);
const REL_LABEL: Record<string, string> = { pasangan: 'pasangan', anak: 'anak', orang_tua: 'orang tua', saudara: 'saudara', lainnya: 'keluarga' };

export async function deliveryHours(workspaceId: string) {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const h = (w?.settings as { deliveryHours?: { start?: number; end?: number } } | undefined)?.deliveryHours;
  return { start: h?.start ?? 8, end: h?.end ?? 20 };
}
const localHour = (tz: string) => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(new Date())) % 24;

/** Cari kandidat untuk satu aturan pada tanggal lokal `today`. */
export async function candidates(rule: Rule, today: string): Promise<Candidate[]> {
  const t = rule.trigger;
  const ws = rule.workspaceId;
  const before = Math.max(0, t.daysBefore ?? 0);
  const target = addDays(today, before); // tanggal peristiwa yang disambut hari ini
  const [tm, td] = mmdd(target).split('-').map(Number) as [number, number];
  const base = sql`${contacts.workspaceId} = ${ws} and ${contacts.mergedIntoId} is null and ${contacts.deletedAt} is null and not ${contacts.isGroup} and ${contacts.verificationStatus} = 'verified'`;
  switch (t.type) {
    case 'birthday_contact': {
      const key = t.fieldKey || 'tanggal_lahir';
      const byField = sql`substr(${contacts.customAttrs} ->> ${key}, 6, 5) = ${mmdd(target)}`;
      // Field bawaan juga mencakup tanggal lahir tanpa tahun (kolom dob_*, ADR-0031)
      const match = key === 'tanggal_lahir' ? sql`(${byField} or (${contacts.dobMonth} = ${tm} and ${contacts.dobDay} = ${td}))` : byField;
      const rows = await db.select({ id: contacts.id, name: contacts.name }).from(contacts).where(sql`${base} and ${match}`);
      return rows.map((r) => ({ contactId: r.id, occasionKey: `bday:${target}`, label: `Ulang tahun ${r.name ?? 'pelanggan'} (${target})`, vars: { acara: 'ulang tahun' } }));
    }
    case 'birthday_relation':
    case 'moment_relation': {
      const isB = t.type === 'birthday_relation';
      const rows = await db
        .select({ r: contactRelationships, name: contacts.name })
        .from(contactRelationships)
        .innerJoin(contacts, eq(contacts.id, contactRelationships.contactId))
        .where(
          sql`${base} and ${isB ? sql`${contactRelationships.birthMonth} = ${tm} and ${contactRelationships.birthDay} = ${td}` : sql`${contactRelationships.momentMonth} = ${tm} and ${contactRelationships.momentDay} = ${td}`} ${t.relations?.length ? sql`and ${contactRelationships.relation} in ${t.relations}` : sql``}`,
        );
      return rows.map(({ r }) => ({
        contactId: r.contactId,
        occasionKey: `${isB ? 'rbday' : 'moment'}:${r.id}:${target}`,
        label: isB ? `Ulang tahun ${REL_LABEL[r.relation] ?? ''} ${r.name} (${target})` : `${r.momentLabel ?? 'Momen'} — ${r.name} (${target})`,
        vars: { relasi_nama: r.name, relasi: REL_LABEL[r.relation] ?? r.relation, acara: isB ? 'ulang tahun' : (r.momentLabel ?? 'momen spesial'), umur: isB && r.birthYear ? String(Number(target.slice(0, 4)) - r.birthYear) : '' },
      }));
    }
    case 'customer_anniversary': {
      const rows = await db.execute<{ contact_id: string; first: string }>(
        sql`select o.contact_id, min(o.created_at)::date::text as first from ${orders} o join ${contacts} on ${contacts.id} = o.contact_id where ${base} and o.status in ('paid','shipped','completed') group by o.contact_id having to_char(min(o.created_at), 'MM-DD') = ${mmdd(target)} and extract(year from min(o.created_at)) < ${Number(target.slice(0, 4))}`,
      );
      return rows.map((r) => ({ contactId: r.contact_id, occasionKey: `anniv:${target}`, label: `Anniversary pelanggan (sejak ${r.first})`, vars: { tahun: String(Number(target.slice(0, 4)) - Number(r.first.slice(0, 4))), acara: 'anniversary' } }));
    }
    case 'post_purchase':
    case 'repeat_order': {
      const day = addDays(today, -(t.days ?? (t.type === 'post_purchase' ? 3 : 30)));
      const field = t.type === 'post_purchase' ? sql`o.completed_at` : sql`o.created_at`;
      const rows = await db.execute<{ id: string; contact_id: string; number: string; total: number }>(
        sql`select o.id, o.contact_id, o.number, o.total from ${orders} o join ${contacts} on ${contacts.id} = o.contact_id where ${base} and ${t.type === 'post_purchase' ? sql`o.status = 'completed'` : sql`o.status in ('paid','shipped','completed') and not exists (select 1 from ${orders} o2 where o2.contact_id = o.contact_id and o2.status in ('paid','shipped','completed') and o2.created_at > o.created_at)`} and (${field} at time zone 'UTC')::date = ${day}::date`,
      );
      const items = rows.length ? await db.select({ orderId: orderItems.orderId, name: orderItems.name }).from(orderItems).where(sql`${orderItems.orderId} in ${rows.map((r) => r.id)}`) : [];
      return rows.map((r) => ({
        contactId: r.contact_id,
        occasionKey: `${t.type}:${r.id}`,
        label: `${t.type === 'post_purchase' ? 'Tanya kepuasan' : 'Pengingat order ulang'} — ${r.number}`,
        vars: { nomor_pesanan: r.number, produk_terakhir: items.filter((i) => i.orderId === r.id).map((i) => i.name).join(', '), total_terakhir: `Rp${Number(r.total).toLocaleString('id-ID')}` },
      }));
    }
    case 'winback': {
      const days = t.days ?? 60;
      const rows = await db.execute<{ id: string; last: string }>(
        sql`select ${contacts.id} as id, max(v.last_customer_message_at)::date::text as last from ${contacts} join ${conversations} v on v.contact_id = ${contacts.id} where ${base} group by ${contacts.id} having max(v.last_customer_message_at)::date = ${addDays(today, -days)}::date`,
      );
      return rows.map((r) => ({ contactId: r.id, occasionKey: `winback:${r.last}`, label: `Pasif ${days} hari (terakhir ${r.last})`, vars: { hari_pasif: String(days) } }));
    }
  }
  return [];
}

async function lastChatSnippet(contactId: string) {
  const rows = await db
    .select({ d: messages.direction, b: messages.body })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.contactId, contactId), eq(messages.isPrivateNote, false), sql`${messages.body} is not null`))
    .orderBy(desc(messages.createdAt))
    .limit(6);
  return rows.reverse().map((r) => `${r.d === 'in' ? 'Pelanggan' : 'CS'}: ${(r.b ?? '').slice(0, 200)}`).join('\n');
}

/** Draf pesan: AI (purpose compose) bila diizinkan, selain itu template + variabel. */
export async function composeDraft(rule: Rule, contact: typeof contacts.$inferSelect, c: Candidate): Promise<{ text: string; by: 'ai' | 'template' }> {
  const vars = { ...fieldVars(contact.customAttrs), sapaan: salutationOf(contact), nama: contact.name ?? 'Kak', ...c.vars };
  const fallback = renderVariables(rule.template, vars);
  const policy = await loadPolicy(rule.workspaceId);
  if (!rule.useAi || policy.features?.lifecycleComposer === false) return { text: fallback, by: 'template' };
  try {
    const out = await run({
      workspaceId: rule.workspaceId,
      purpose: 'compose',
      actor: { type: 'system' },
      idempotencySalt: `${rule.id}:${c.contactId}:${c.occasionKey}`,
      request: {
        system: 'Anda menulis pesan WhatsApp personal, hangat, singkat (maks 3 kalimat), bahasa Indonesia natural, dari bisnis ke pelanggannya. Jangan mengarang fakta, harga, atau promo yang tidak disebut.',
        context: `Nama pelanggan: ${vars.nama}\nPeristiwa: ${c.label}\nData: ${JSON.stringify(c.vars)}\nPanduan bisnis: ${rule.guidance ?? '-'}\nContoh/template dasar: ${fallback}\nPercakapan terakhir:\n${(await lastChatSnippet(contact.id)) || '-'}`,
        messages: [{ role: 'user', content: 'Tulis satu pesan. Balas JSON: {"message":"..."}' }],
        json: true,
        maxTokens: 300,
      },
    });
    const msg = parseJsonLoose<{ message?: string }>(out.result.text)?.message?.trim();
    if (msg && msg.length >= 10 && msg.length <= 1000) return { text: msg, by: 'ai' };
  } catch (err) {
    log.info({ err: (err as Error).message, rule: rule.id }, 'composer AI tidak tersedia — pakai template');
  }
  return { text: fallback, by: 'template' };
}

/** Evaluasi satu aturan untuk hari ini (idempoten — run unik per kontak & kejadian). */
export async function evaluateRule(rule: Rule, opts: { dryRun?: boolean } = {}) {
  const tz = await workspaceTz(rule.workspaceId);
  const today = todayIn(tz);
  const list = await candidates(rule, today);
  const seg = rule.segmentId ? (await db.select().from(segments).where(eq(segments.id, rule.segmentId)))[0] : undefined;
  let created = 0;
  const preview: { contactId: string; label: string }[] = [];
  for (const c of list) {
    if (seg && !(await inSegment(rule.workspaceId, seg.filters, c.contactId))) continue;
    if (opts.dryRun) {
      preview.push({ contactId: c.contactId, label: c.label });
      continue;
    }
    const [exists] = await db.select({ id: lifecycleRuns.id }).from(lifecycleRuns).where(and(eq(lifecycleRuns.ruleId, rule.id), eq(lifecycleRuns.contactId, c.contactId), eq(lifecycleRuns.occasionKey, c.occasionKey)));
    if (exists) continue;
    const [contact] = await db.select().from(contacts).where(eq(contacts.id, c.contactId));
    if (!contact) continue;
    const draft = await composeDraft(rule, contact, c);
    const [row] = await db
      .insert(lifecycleRuns)
      .values({ workspaceId: rule.workspaceId, ruleId: rule.id, contactId: c.contactId, occasionKey: c.occasionKey, occasionLabel: c.label, status: rule.mode === 'auto' ? 'queued' : 'pending_approval', draft: draft.text, composedBy: draft.by })
      .onConflictDoNothing()
      .returning({ id: lifecycleRuns.id });
    if (row) created++;
  }
  return { date: today, candidates: list.length, created, preview };
}

async function deliverOne(run_: typeof lifecycleRuns.$inferSelect, rule: Rule) {
  const skip = (reason: string) => db.update(lifecycleRuns).set({ status: 'skipped', reason }).where(eq(lifecycleRuns.id, run_.id));
  const channel = await getChannel(rule.channelId);
  if (!channel) return skip('Channel tidak ditemukan');
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, run_.contactId));
  if (!contact || contact.deletedAt) return skip('Kontak tidak ada');
  let target;
  try {
    target = await ensureConversation(rule.workspaceId, channel, { contactId: contact.id }, { source: 'lifecycle' });
  } catch (err) {
    return skip((err as Error).message.slice(0, 200));
  }
  const consent = await effectiveConsent(contact.id, target.identity.id);
  if (consent === 'opted_out') return skip('Kontak berhenti berlangganan (STOP)');
  if (rule.category === 'marketing' && consent !== 'opted_in') return skip('Promosi butuh persetujuan (opt-in)');
  try {
    const msg = await sendMessage({ type: 'system' }, target.conv, { body: run_.draft }, { priority: CAMPAIGN_PRIORITY, meta: { lifecycleRuleId: rule.id, lifecycleRunId: run_.id } });
    await db.update(lifecycleRuns).set({ status: 'sent', messageId: msg.id, sentAt: new Date() }).where(eq(lifecycleRuns.id, run_.id));
  } catch (err) {
    await db.update(lifecycleRuns).set({ status: 'failed', reason: (err as Error).message.slice(0, 200) }).where(eq(lifecycleRuns.id, run_.id));
  }
}

/** Safe delivery: jam kirim, jeda acak per aturan, kuota harian per channel, satu pesan per tick per aturan. */
async function deliveryTick() {
  const queued = await db.select({ r: lifecycleRuns, rule: lifecycleRules }).from(lifecycleRuns).innerJoin(lifecycleRules, eq(lifecycleRules.id, lifecycleRuns.ruleId)).where(and(eq(lifecycleRuns.status, 'queued'), eq(lifecycleRules.active, true))).orderBy(asc(lifecycleRuns.createdAt)).limit(200);
  const doneRules = new Set<string>();
  for (const { r, rule } of queued) {
    if (doneRules.has(rule.id)) continue;
    const tz = await workspaceTz(rule.workspaceId);
    const hours = await deliveryHours(rule.workspaceId);
    const h = localHour(tz);
    if (h < hours.start || h >= hours.end) continue;
    const nextKey = `lc:next:${rule.id}`;
    const next = Number((await redis.get(nextKey)) ?? 0);
    if (Date.now() < next) continue;
    const capKey = `lc:cap:${rule.channelId}:${todayIn(tz)}`;
    const used = Number((await redis.get(capKey)) ?? 0);
    if (used >= rule.dailyCap) continue;
    if (!(await redis.set(`lc:lock:${r.id}`, '1', 'EX', 120, 'NX'))) continue;
    doneRules.add(rule.id);
    await redis.multi().incr(capKey).expire(capKey, 2 * 86400).exec();
    const delay = (rule.minDelaySec + Math.random() * Math.max(0, rule.maxDelaySec - rule.minDelaySec)) * 1000;
    await redis.set(nextKey, String(Date.now() + delay), 'PX', Math.ceil(delay) + 60_000);
    await deliverOne(r, rule);
  }
}

/** Cron harian: evaluasi setiap aturan aktif sekali per tanggal lokal (mulai pukul 07.00). */
async function evaluationTick() {
  const rules = await db.select().from(lifecycleRules).where(eq(lifecycleRules.active, true));
  for (const rule of rules) {
    const tz = await workspaceTz(rule.workspaceId);
    if (localHour(tz) < 7) continue;
    const key = `lc:eval:${rule.id}:${todayIn(tz)}`;
    if (!(await redis.set(key, '1', 'EX', 2 * 86400, 'NX'))) continue;
    const r = await evaluateRule(rule).catch((err) => (log.error({ err, rule: rule.id }, 'evaluasi lifecycle gagal'), null));
    if (r?.created) log.info({ rule: rule.name, ...r, preview: undefined }, 'lifecycle: draf dibuat');
  }
}

export function startLifecycle() {
  setInterval(() => void evaluationTick().catch((err) => log.error({ err }, 'tick evaluasi lifecycle')), 10 * 60_000);
  setInterval(() => void deliveryTick().catch((err) => log.error({ err }, 'tick kirim lifecycle')), 15_000);
  setTimeout(() => void evaluationTick().catch(() => undefined), 20_000);
}
