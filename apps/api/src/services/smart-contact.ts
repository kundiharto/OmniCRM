/** Smart Contact (ADR-0031): turunan deterministik — kesehatan relasi, lencana, momen, perusahaan. Tanpa AI. */
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { companies, contactInsights, contactNotes, contacts, orders, workspaces } from '@omni/db';
import {
  SMART_CRM_DEFAULTS,
  ageOn,
  companyDomain,
  companyNameKey,
  completeness,
  contactBadges,
  daysUntilAnnual,
  needsFollowUp,
  salutationOf,
  timezoneOfRegion,
  type SmartCrmSettings,
} from '@omni/shared';
import { db } from '../context.ts';
import { todayIn, workspaceTz } from './extraction.ts';
import { ensureLeadStatuses } from '../routes/contacts.ts';

const PAID = sql`('paid','shipped','completed')`;

export async function smartSettings(workspaceId: string): Promise<SmartCrmSettings> {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { ...SMART_CRM_DEFAULTS, ...((w?.settings as { smartCrm?: Partial<SmartCrmSettings> } | undefined)?.smartCrm ?? {}) };
}

export async function saveSmartSettings(workspaceId: string, patch: Partial<SmartCrmSettings>) {
  const next = { ...(await smartSettings(workspaceId)), ...patch };
  await db.update(workspaces).set({ settings: sql`jsonb_set(coalesce(${workspaces.settings}, '{}'::jsonb), '{smartCrm}', ${JSON.stringify(next)}::jsonb)` }).where(eq(workspaces.id, workspaceId));
  return next;
}

/** Status prospek yang dihitung "Prospek/Aktif". Bawaan: semua kecuali Cold. */
export async function activeStatusIds(workspaceId: string, s: SmartCrmSettings) {
  return s.activeLeadStatusIds ?? (await ensureLeadStatuses(workspaceId)).filter((l) => l.name.toLowerCase() !== 'cold').map((l) => l.id);
}

// ── Syarat SQL (dipakai tab & saran). Semua mengacu pada tabel contacts tanpa alias. ──
const activeSql = (ids: string[]): SQL => (ids.length ? sql`contacts.lead_status_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})` : sql`false`);
export const vipSql = (s: SmartCrmSettings): SQL =>
  s.vipMinSpend == null
    ? sql`contacts.is_vip`
    : sql`(contacts.is_vip or (select coalesce(sum(o.total), 0) from orders o where o.contact_id = contacts.id and o.status in ${PAID}) >= ${s.vipMinSpend})`;
export const lastInteractionSql = sql`(select i.last_interaction_at from contact_insights i where i.contact_id = contacts.id)`;
export const followUpSql = (ids: string[], days: number): SQL =>
  sql`(${activeSql(ids)} and coalesce(${lastInteractionSql}, contacts.created_at) < now() - make_interval(days => ${days}))`;

/** Pasangan (bulan, hari) untuk hari ini s.d. H+7; 29 Feb ikut dirayakan 28 Feb pada tahun biasa. */
function upcomingDays(today: string, span = 7) {
  const base = Date.parse(`${today}T00:00:00Z`);
  const out: [number, number][] = [];
  for (let i = 0; i <= span; i++) {
    const d = new Date(base + i * 86400_000);
    const [m, day, y] = [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCFullYear()];
    out.push([m, day]);
    if (m === 2 && day === 28 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1) out.push([2, 29]);
  }
  return out;
}
const pairs = (list: [number, number][]) => sql.join(list.map(([m, d]) => sql`(${m}::int, ${d}::int)`), sql`, `);
const anniversaryDate = sql`coalesce(contacts.partner_since, (select min(o.created_at)::date from orders o where o.contact_id = contacts.id and o.status in ${PAID}))`;

/** VIP/aktif yang berulang tahun atau anniversary dalam H-7 … Hari-H. */
export function occasionSql(ids: string[], s: SmartCrmSettings, today: string): SQL {
  const list = pairs(upcomingDays(today));
  return sql`((${vipSql(s)} or ${activeSql(ids)}) and (
    (contacts.dob_month::int, contacts.dob_day::int) in (${list})
    or exists (select 1 from (select ${anniversaryDate} as d) a where a.d < ${today}::date - 300 and (extract(month from a.d)::int, extract(day from a.d)::int) in (${list}))
  ))`;
}

export const duplicateSql = sql`exists (
  select 1 from contacts d where d.workspace_id = contacts.workspace_id and d.id <> contacts.id and d.merged_into_id is null and d.deleted_at is null and not d.is_group
    and ((contacts.phone is not null and d.phone = contacts.phone) or (contacts.email is not null and lower(d.email) = lower(contacts.email)) or (length(contacts.name) > 3 and lower(d.name) = lower(contacts.name)))
)`;

export const TABS = ['follow_up', 'occasion', 'new', 'duplicate', 'review'] as const;
/** Kontak yang tampil di daftar utama: calon kontak / diabaikan / bukan pelanggan ada di tab "Perlu keputusan" (ADR-0040) */
export const listedSql = sql`contacts.verification_status in ('verified','needs_review')`;
export type ContactTab = (typeof TABS)[number];

export async function tabConditions(workspaceId: string): Promise<Record<ContactTab, SQL>> {
  const s = await smartSettings(workspaceId);
  const ids = await activeStatusIds(workspaceId, s);
  const today = todayIn(await workspaceTz(workspaceId));
  return {
    follow_up: followUpSql(ids, s.followUpDays),
    occasion: occasionSql(ids, s, today),
    new: sql`contacts.created_at > now() - interval '24 hours'`,
    duplicate: duplicateSql,
    review: sql`contacts.verification_status in ('pending','needs_review')`,
  };
}

export async function paidStats(contactId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`, first: sql<string | null>`min(${orders.createdAt})::date::text` })
    .from(orders)
    .where(and(eq(orders.contactId, contactId), sql`${orders.status} in ${PAID}`));
  return { paidOrders: r?.n ?? 0, totalSpent: Number(r?.total ?? 0), firstPaid: r?.first ?? null };
}

export interface RowSignalInput {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  company: string | null;
  salutation: string | null;
  regionCode: string | null;
  dobDay: number | null;
  dobMonth: number | null;
  isVip: boolean;
  leadStatusId: string | null;
  createdAt: Date;
}

/** Isyarat per baris daftar (menentukan tombol aksi). Satu kueri tambahan untuk seluruh halaman. */
export async function rowSignals(workspaceId: string, rows: RowSignalInput[]) {
  const out = new Map<string, { needsFollowUp: boolean; birthdayInDays: number | null; completeness: number; preferredChannel: 'whatsapp' | 'email' | 'phone' | null; badges: ('vip' | 'loyal')[]; lastInteractionAt: Date | null }>();
  if (!rows.length) return out;
  const settings = await smartSettings(workspaceId);
  const ids = rows.map((r) => r.id);
  const [activeIds, tz, insights, stats] = await Promise.all([
    activeStatusIds(workspaceId, settings),
    workspaceTz(workspaceId),
    db.select().from(contactInsights).where(inArray(contactInsights.contactId, ids)),
    db
      .select({ id: orders.contactId, n: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${orders.total}), 0)::bigint` })
      .from(orders)
      .where(and(inArray(orders.contactId, ids), sql`${orders.status} in ${PAID}`))
      .groupBy(orders.contactId),
  ]);
  const today = todayIn(tz);
  const now = new Date();
  for (const r of rows) {
    const i = insights.find((x) => x.contactId === r.id);
    const o = stats.find((x) => x.id === r.id);
    out.set(r.id, {
      needsFollowUp: needsFollowUp({ active: !!r.leadStatusId && activeIds.includes(r.leadStatusId), lastInteractionAt: i?.lastInteractionAt ?? null, createdAt: r.createdAt, now, days: settings.followUpDays }),
      birthdayInDays: r.dobDay && r.dobMonth ? daysUntilAnnual(r.dobDay, r.dobMonth, today) : null,
      completeness: completeness(r).percent,
      preferredChannel: preferredChannel(r, i),
      badges: contactBadges({ isVip: r.isVip, paidOrders: o?.n ?? 0, totalSpent: Number(o?.total ?? 0) }, settings),
      lastInteractionAt: i?.lastInteractionAt ?? null,
    });
  }
  return out;
}

/** Saluran cadangan: WA → email → telepon */
export function preferredChannel(c: { phone: string | null; email: string | null }, i?: { waStatus: string | null; emailStatus: string | null }) {
  return c.phone && i?.waStatus !== 'none' ? ('whatsapp' as const) : c.email && i?.emailStatus !== 'bounced' ? ('email' as const) : c.phone ? ('phone' as const) : null;
}

/** Semua yang ditampilkan di drawer kontak, dihitung saat dibaca. */
export async function smartProfile(c: typeof contacts.$inferSelect) {
  const settings = await smartSettings(c.workspaceId);
  const [activeIds, tz, stats, [insight], pinned, [company], [referrer]] = await Promise.all([
    activeStatusIds(c.workspaceId, settings),
    workspaceTz(c.workspaceId),
    paidStats(c.id),
    db.select().from(contactInsights).where(eq(contactInsights.contactId, c.id)),
    db.select({ id: contactNotes.id, body: contactNotes.body, createdAt: contactNotes.createdAt }).from(contactNotes).where(and(eq(contactNotes.contactId, c.id), eq(contactNotes.isPinned, true))).orderBy(desc(contactNotes.updatedAt)),
    c.companyId ? db.select().from(companies).where(eq(companies.id, c.companyId)) : Promise.resolve([]),
    c.referredByContactId ? db.select({ id: contacts.id, name: contacts.name }).from(contacts).where(eq(contacts.id, c.referredByContactId)) : Promise.resolve([]),
  ]);
  const today = todayIn(tz);
  const anniversary = c.partnerSince ?? stats.firstPaid;
  const zone = (c.countryCode ?? 'ID') === 'ID' ? timezoneOfRegion(c.regionCode) : null;
  const business = !!(c.companyId || c.company || ['Korporat / Instansi', 'Distributor'].includes(String(c.customAttrs.tipe_pelanggan ?? '')));
  return {
    salutation: salutationOf(c),
    hasNik: !!c.nikEnc,
    lastInteractionAt: insight?.lastInteractionAt ?? null,
    needsFollowUp: needsFollowUp({ active: !!c.leadStatusId && activeIds.includes(c.leadStatusId), lastInteractionAt: insight?.lastInteractionAt ?? null, createdAt: c.createdAt, now: new Date(), days: settings.followUpDays }),
    badges: contactBadges({ isVip: c.isVip, ...stats }, settings),
    completeness: completeness(c),
    age: ageOn({ day: c.dobDay, month: c.dobMonth, year: c.dobYear }, today),
    birthdayInDays: c.dobDay && c.dobMonth ? daysUntilAnnual(c.dobDay, c.dobMonth, today) : null,
    anniversaryInDays: anniversary ? daysUntilAnnual(Number(anniversary.slice(8, 10)), Number(anniversary.slice(5, 7)), today) : null,
    timezone: zone ? { label: zone.label, iana: zone.iana, differs: zone.iana !== tz } : null,
    waStatus: insight?.waStatus ?? null,
    emailStatus: insight?.emailStatus ?? null,
    preferredChannel: preferredChannel(c, insight),
    pinnedNotes: pinned,
    company: company ? { id: company.id, name: company.name, domain: company.domain, npwp: company.npwp, address: company.address, regionCode: company.regionCode } : null,
    referredBy: referrer ?? null,
    npwpWarning: business && !c.npwp && !company?.npwp,
    aiSummary: insight?.aiSummary ?? null,
    aiSummaryAt: insight?.aiSummaryAt ?? null,
  };
}

/** Jam paling responsif: jam lokal kontak yang paling sering dipakai mengirim pesan (90 hari). */
export async function bestContactTime(c: typeof contacts.$inferSelect) {
  const zone = timezoneOfRegion(c.regionCode)?.iana ?? (await workspaceTz(c.workspaceId));
  const rows = await db.execute<{ h: number; n: number }>(sql`
    select extract(hour from m.created_at at time zone ${zone})::int as h, count(*)::int as n
    from messages m join conversations v on v.id = m.conversation_id
    where v.contact_id = ${c.id} and m.direction = 'in' and m.created_at > now() - interval '90 days'
    group by 1 order by 2 desc, 1 limit 1`);
  const top = rows[0];
  if (top && top.n >= 3) return { hour: top.h, timezone: zone, basis: 'riwayat' as const, samples: top.n };
  const prefs = Array.isArray(c.customAttrs.waktu_dihubungi) ? (c.customAttrs.waktu_dihubungi as string[]) : [];
  const pref = ({ Pagi: 9, Siang: 13, Sore: 16, Malam: 19 } as Record<string, number>)[prefs[0] ?? ''];
  return pref ? { hour: pref, timezone: zone, basis: 'preferensi' as const, samples: 0 } : { hour: 10, timezone: zone, basis: 'bawaan' as const, samples: 0 };
}

/**
 * Pengelompokan otomatis: domain email non-publik yang sama pada ≥ 2 kontak (ADR-0031).
 * Nama perusahaan yang mirip hanya disarankan (companySuggestions).
 */
export async function linkCompanies(workspaceId: string) {
  const rows = await db
    .select({ id: contacts.id, email: contacts.email, company: contacts.company, companyId: contacts.companyId })
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), isNull(contacts.mergedIntoId), isNull(contacts.deletedAt), isNull(contacts.anonymizedAt), eq(contacts.isGroup, false), sql`${contacts.email} is not null`))
    .orderBy(asc(contacts.createdAt));
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const d = companyDomain(r.email);
    if (d) groups.set(d, [...(groups.get(d) ?? []), r]);
  }
  let linked = 0;
  for (const [domain, members] of groups) {
    const free = members.filter((m) => !m.companyId);
    if (members.length < 2 || !free.length) continue;
    const name = members.find((m) => m.company)?.company ?? domain;
    await db.insert(companies).values({ workspaceId, domain, name, nameKey: companyNameKey(name) }).onConflictDoNothing();
    const [co] = await db.select({ id: companies.id }).from(companies).where(and(eq(companies.workspaceId, workspaceId), eq(companies.domain, domain)));
    await db.update(contacts).set({ companyId: co!.id }).where(inArray(contacts.id, free.map((m) => m.id)));
    linked += free.length;
  }
  return linked;
}
