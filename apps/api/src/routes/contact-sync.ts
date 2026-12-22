/** Impor/ekspor vCard & CSV, serta sinkron Google Contacts / Apple iCloud (ADR-0040). */
import { and, count, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { contactExternalLinks, contactSyncAccounts, tags } from '@omni/db';
import { SYNC_FIELDS, csvToContacts, parseCsv, parseVcards, type FieldPolicy, type SyncContact, type SyncMode } from '@omni/shared';
import { newToken, sha256 } from '@omni/server';
import { requirePerm } from '../auth.ts';
import { HttpError, db, redis } from '../context.ts';
import { audit } from '../services/audit.ts';
import { webBaseUrl } from '../services/booking-token.ts';
import { CalendarAuthError, CalendarError } from '../services/calendar-providers/types.ts';
import { ICLOUD_CARDDAV, carddavProvider } from '../services/contact-providers/carddav.ts';
import { simulatorClear, simulatorDump, simulatorSeed } from '../services/contact-providers/simulator.ts';
import { describeError, exchangeGoogleCode, googleAuthorizeUrl, googleClient, googleRedirectUri, providerFor, safeAccount, saveCredentials, simulatorAllowed, type Account } from '../services/contact-accounts.ts';
import { applyPlan, assertCanSync, buildPlan, exportContacts, type SyncSource } from '../services/contact-sync.ts';
import { http } from '../services/calendar-sync.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idOf = (req: FastifyRequest) => {
  const id = (req.params as { id: string }).id;
  if (!UUID.test(id)) throw new HttpError(404, 'Data tidak ditemukan');
  return id;
};
const MAX_TEXT = 8_000_000;
const fileBody = z.object({ source: z.enum(['vcard', 'csv']), text: z.string().min(1).max(MAX_TEXT), defaultCountryCode: z.string().regex(/^\d{1,4}$/).default('62') });
const decisions = z.array(z.object({ key: z.string().max(400), apply: z.boolean(), fields: z.partialRecord(z.enum(SYNC_FIELDS), z.enum(['remote', 'local', 'skip'])).optional() })).max(6000);
const policySchema = z.partialRecord(z.enum(SYNC_FIELDS), z.enum(['ask', 'crm', 'remote']));

function parseFile(b: z.infer<typeof fileBody>) {
  if (b.source === 'vcard') {
    const p = parseVcards(b.text);
    return { contacts: p.contacts, skipped: p.skipped, unmapped: [] as string[] };
  }
  const p = csvToContacts(parseCsv(b.text));
  if (!p.contacts.length && !p.skipped.length) throw new HttpError(400, 'CSV kosong atau tidak punya baris data');
  if (!p.mapping.cols.name && !p.mapping.cols.given && !p.mapping.cols.phone && !p.mapping.cols.email) throw new HttpError(400, 'Kolom tidak dikenali: butuh minimal kolom nama, nomor, atau email pada baris pertama');
  return { contacts: p.contacts, skipped: p.skipped, unmapped: p.mapping.unmapped };
}

async function ownAccount(workspaceId: string, id: string) {
  const [a] = await db.select().from(contactSyncAccounts).where(and(eq(contactSyncAccounts.id, id), eq(contactSyncAccounts.workspaceId, workspaceId)));
  if (!a) throw new HttpError(404, 'Akun sinkron tidak ditemukan');
  return a;
}
const accountsView = async (workspaceId: string) => {
  const list = await db.select().from(contactSyncAccounts).where(eq(contactSyncAccounts.workspaceId, workspaceId)).orderBy(contactSyncAccounts.createdAt);
  const counts = await db.select({ accountId: contactExternalLinks.accountId, n: count() }).from(contactExternalLinks).where(eq(contactExternalLinks.workspaceId, workspaceId)).groupBy(contactExternalLinks.accountId);
  return list.map((a) => safeAccount(a, Number(counts.find((c) => c.accountId === a.id)?.n ?? 0)));
};

const optsOf = (a: Account) => ({ source: a.provider as SyncSource, mode: a.mode as SyncMode, policy: a.fieldPolicy as Partial<Record<(typeof SYNC_FIELDS)[number], FieldPolicy>>, countryCode: '62', account: a, crmTagId: a.scope.crmTagId ?? null });

export async function contactSyncRoutes(app: FastifyInstance) {
  // ── Impor berkas (vCard / CSV) ──
  app.post('/contacts/sync/preview', async (req) => {
    const me = requirePerm(req, 'contacts.import');
    assertCanSync(me);
    const b = fileBody.parse(req.body);
    const parsed = parseFile(b);
    const plan = await buildPlan(me, parsed.contacts, { source: b.source, mode: 'import_only', policy: {}, countryCode: b.defaultCountryCode });
    return { parsed: parsed.contacts.length, skipped: parsed.skipped, unmappedColumns: parsed.unmapped, plan };
  });

  app.post('/contacts/sync/apply', async (req) => {
    const me = requirePerm(req, 'contacts.import');
    assertCanSync(me);
    const b = fileBody.extend({ decisions, consentAttested: z.boolean(), labelsAsTags: z.boolean().default(false) }).parse(req.body);
    // UU PDP: pengguna menyatakan punya dasar hukum/persetujuan untuk memasukkan kontak ini; dicatat di audit
    if (!b.consentAttested) throw new HttpError(400, 'Centang pernyataan dasar hukum/persetujuan (UU PDP) sebelum mengimpor');
    const parsed = parseFile(b);
    const result = await applyPlan(me, parsed.contacts, b.decisions, { source: b.source, mode: 'import_only', policy: {}, countryCode: b.defaultCountryCode, labelsAsTags: b.labelsAsTags });
    return result;
  });

  // ── Ekspor terpilih (VCF/CSV) ──
  app.post('/contacts/export-selected', async (req, reply) => {
    const me = requirePerm(req, 'contacts.export');
    const b = z.object({ format: z.enum(['vcf', 'csv']), ids: z.array(z.string().uuid()).max(5000).optional(), tagId: z.string().uuid().optional() }).parse(req.body);
    const { text, count: n } = await exportContacts(me, b, b.format);
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.export', 'contact', null, null, { rows: n, format: b.format, via: 'selected' }, req.ip);
    return reply
      .header('content-type', b.format === 'vcf' ? 'text/vcard; charset=utf-8' : 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="kontak.${b.format}"`)
      .header('x-export-count', String(n))
      .send(text);
  });

  // ── Akun terhubung ──
  app.get('/contact-sync/accounts', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    return {
      providers: { google: !!googleClient(), apple: true, simulator: simulatorAllowed() },
      redirectUris: { google: googleRedirectUri() },
      accounts: await accountsView(me.workspaceId),
      tags: await db.select({ id: tags.id, name: tags.name }).from(tags).where(eq(tags.workspaceId, me.workspaceId)).orderBy(tags.name),
    };
  });

  app.post('/contact-sync/google/start', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    const b = z.object({ consentAttested: z.literal(true) }).parse(req.body);
    void b;
    const state = newToken(24);
    const url = googleAuthorizeUrl(state);
    await redis.set(`csync:oauth:${sha256(state)}`, me.id, 'EX', 600);
    return { url };
  });

  app.get('/contact-sync/google/callback', { logLevel: 'warn' }, async (req, reply) => {
    const me = requirePerm(req, 'contacts.sync');
    const q = z.object({ code: z.string().max(4000).optional(), state: z.string().max(200).default('') }).parse(req.query);
    const key = `csync:oauth:${sha256(q.state)}`;
    const expected = await redis.get(key);
    await redis.del(key);
    const back = (p: string) => reply.redirect(`${webBaseUrl()}/settings/contact-sync?${p}`);
    if (expected !== me.id || !q.code) return back('error=1');
    try {
      const { credentials, email } = await exchangeGoogleCode(q.code);
      const [acc] = await db.insert(contactSyncAccounts).values({ workspaceId: me.workspaceId, provider: 'google', label: `Google${email ? ` · ${email}` : ''}`, accountEmail: email, credentialsEnc: saveCredentials(credentials), consentAttestedAt: new Date(), consentAttestedBy: me.id, createdBy: me.id }).returning();
      await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.sync.connect', 'contact_sync', acc!.id, null, { provider: 'google' }, req.ip);
    } catch {
      return back('error=1');
    }
    return back('connected=1');
  });

  app.post('/contact-sync/apple', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    const b = z.object({ username: z.string().trim().min(3).max(200), password: z.string().min(4).max(200), serverUrl: z.url({ protocol: /^https$/ }).max(500).optional(), label: z.string().max(100).optional(), consentAttested: z.literal(true) }).parse(req.body);
    const creds = { serverUrl: b.serverUrl ?? ICLOUD_CARDDAV, username: b.username, password: b.password };
    try {
      // Dicoba dulu: kredensial salah tidak disimpan
      await carddavProvider(creds, http).labels();
    } catch (err) {
      throw new HttpError(400, err instanceof CalendarAuthError ? 'Apple/CardDAV menolak. Pakai app-specific password, bukan password Apple ID.' : err instanceof CalendarError ? err.message : 'Server CardDAV tidak dapat dihubungi');
    }
    const [acc] = await db.insert(contactSyncAccounts).values({ workspaceId: me.workspaceId, provider: 'apple', label: (b.label || (b.serverUrl ? 'CardDAV' : 'Apple iCloud')).slice(0, 100), accountEmail: b.username, credentialsEnc: saveCredentials(creds), consentAttestedAt: new Date(), consentAttestedBy: me.id, createdBy: me.id }).returning();
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.sync.connect', 'contact_sync', acc!.id, null, { provider: 'apple' }, req.ip);
    return { accounts: await accountsView(me.workspaceId) };
  });

  app.post('/contact-sync/simulator', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    if (!simulatorAllowed()) throw new HttpError(404, 'Simulator tidak tersedia');
    const b = z.object({ label: z.string().max(100).default('Akun Simulator'), consentAttested: z.literal(true) }).parse(req.body);
    const [acc] = await db.insert(contactSyncAccounts).values({ workspaceId: me.workspaceId, provider: 'simulator', label: b.label, credentialsEnc: saveCredentials({}), consentAttestedAt: new Date(), consentAttestedBy: me.id, createdBy: me.id }).returning();
    return { id: acc!.id, accounts: await accountsView(me.workspaceId) };
  });

  app.patch('/contact-sync/accounts/:id', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    const acc = await ownAccount(me.workspaceId, idOf(req));
    const b = z.object({ label: z.string().trim().min(1).max(100).optional(), mode: z.enum(['import_only', 'export_only', 'two_way']).optional(), scope: z.object({ remoteLabel: z.string().max(300).nullable().optional(), crmTagId: z.string().uuid().nullable().optional() }).optional(), fieldPolicy: policySchema.optional() }).parse(req.body);
    // Mengirim ke penyedia hanya untuk tag CRM yang dipilih eksplisit
    const scope = { ...acc.scope, ...b.scope };
    if ((b.mode ?? acc.mode) !== 'import_only' && !scope.crmTagId) throw new HttpError(400, 'Mode kirim/dua arah wajib memilih tag CRM yang boleh dikirim ke penyedia');
    await db.update(contactSyncAccounts).set({ ...(b.label ? { label: b.label } : {}), ...(b.mode ? { mode: b.mode } : {}), ...(b.scope ? { scope } : {}), ...(b.fieldPolicy ? { fieldPolicy: b.fieldPolicy } : {}) }).where(eq(contactSyncAccounts.id, acc.id));
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.sync.config', 'contact_sync', acc.id, null, { mode: b.mode ?? acc.mode }, req.ip);
    return { accounts: await accountsView(me.workspaceId) };
  });

  app.delete('/contact-sync/accounts/:id', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    const acc = await ownAccount(me.workspaceId, idOf(req));
    // Kontak yang sudah diimpor TETAP di CRM; hanya tautan & kredensial yang dihapus
    await db.delete(contactSyncAccounts).where(eq(contactSyncAccounts.id, acc.id));
    if (acc.provider === 'simulator') await simulatorClear(redis, acc.id);
    await audit({ workspaceId: me.workspaceId, id: me.id, name: me.name, role: me.roleName }, 'contact.sync.disconnect', 'contact_sync', acc.id, null, { provider: acc.provider }, req.ip);
    return { accounts: await accountsView(me.workspaceId) };
  });

  app.get('/contact-sync/accounts/:id/labels', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    const acc = await ownAccount(me.workspaceId, idOf(req));
    try {
      return { labels: await providerFor(acc).labels() };
    } catch (err) {
      throw new HttpError(502, describeError(err));
    }
  });

  async function remoteList(acc: Account) {
    try {
      return await providerFor(acc).list(acc.scope.remoteLabel ?? null);
    } catch (err) {
      await db.update(contactSyncAccounts).set({ status: err instanceof CalendarAuthError ? 'error' : acc.status, lastError: describeError(err) }).where(eq(contactSyncAccounts.id, acc.id));
      throw new HttpError(502, describeError(err));
    }
  }

  app.post('/contact-sync/accounts/:id/preview', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    assertCanSync(me);
    const acc = await ownAccount(me.workspaceId, idOf(req));
    // Tanpa cakupan label, akun dua arah menarik SELURUH buku alamat — wajib memilih label (hanya kontak yang dipilih)
    if (!acc.scope.remoteLabel && acc.provider !== 'simulator') throw new HttpError(400, 'Pilih label/grup yang akan disinkronkan lebih dulu (kontak di luar label tidak dibaca)');
    const remote = await remoteList(acc);
    return { remoteCount: remote.length, plan: await buildPlan(me, remote, optsOf(acc)) };
  });

  app.post('/contact-sync/accounts/:id/apply', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    assertCanSync(me);
    const acc = await ownAccount(me.workspaceId, idOf(req));
    const b = z.object({ decisions, labelsAsTags: z.boolean().default(false) }).parse(req.body);
    if (!acc.scope.remoteLabel && acc.provider !== 'simulator') throw new HttpError(400, 'Pilih label/grup yang akan disinkronkan lebih dulu');
    const remote: SyncContact[] = await remoteList(acc);
    const provider = providerFor(acc);
    let pushLabel: string | null = null;
    if (acc.mode !== 'import_only' && provider.ensureLabel) pushLabel = acc.scope.remoteLabel ?? (await provider.ensureLabel('Omni CRM'));
    const result = await applyPlan(me, remote, b.decisions, { ...optsOf(acc), labelsAsTags: b.labelsAsTags, provider: acc.mode === 'import_only' ? undefined : provider, pushLabel });
    await db.update(contactSyncAccounts).set({ lastSyncAt: new Date(), status: 'active', lastError: null }).where(eq(contactSyncAccounts.id, acc.id));
    return { result, accounts: await accountsView(me.workspaceId) };
  });

  // ── Hanya dev/uji: isi & lihat "akun" tiruan ──
  app.post('/contact-sync/accounts/:id/simulator/seed', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    if (!simulatorAllowed()) throw new HttpError(404, 'Simulator tidak tersedia');
    const acc = await ownAccount(me.workspaceId, idOf(req));
    if (acc.provider !== 'simulator') throw new HttpError(400, 'Bukan akun simulator');
    const b = z.object({ contacts: z.array(z.record(z.string(), z.unknown())).max(500) }).parse(req.body);
    await simulatorSeed(redis, acc.id, b.contacts as Partial<SyncContact>[]);
    return { ok: true };
  });
  app.get('/contact-sync/accounts/:id/simulator/dump', async (req) => {
    const me = requirePerm(req, 'contacts.sync');
    if (!simulatorAllowed()) throw new HttpError(404, 'Simulator tidak tersedia');
    const acc = await ownAccount(me.workspaceId, idOf(req));
    if (acc.provider !== 'simulator') throw new HttpError(400, 'Bukan akun simulator');
    return { contacts: await simulatorDump(redis, acc.id) };
  });
}
