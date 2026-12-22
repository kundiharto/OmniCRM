import { eq } from 'drizzle-orm';
import { spamFeeds } from '@omni/db';
import { DEFAULT_EGRESS_POLICY, decrypt, egressRequest } from '@omni/server';
import { db, log, redis } from '../context.ts';
import { K } from './gatekeeper.ts';

/**
 * Threat intelligence (ADR-0019 §4): unduh daftar domain berbahaya publik → Redis Set.
 * Lewat Egress Security Layer (hanya alamat publik, tanpa redirect, batas ukuran & waktu).
 */
export const BUILTIN_FEEDS = [
  {
    name: 'URLhaus (abuse.ch) — URL malware terbaru',
    url: 'https://urlhaus-api.abuse.ch/v2/files/exports/{AUTH_KEY}/recent.csv',
    enabled: false,
    licenseNote: 'Data CC0. Sejak 21 Okt 2026 butuh Auth-Key gratis dari auth.abuse.ch — masukkan key Anda untuk mengaktifkan.',
  },
  {
    name: 'OpenPhish Community — URL phishing',
    url: 'https://openphish.com/feed.txt',
    enabled: false,
    licenseNote: 'Community feed: periksa ketentuan OpenPhish; penggunaan komersial dapat memerlukan lisensi berbayar. Aktifkan hanya bila Anda berhak.',
  },
];

const feedKey = (id: string) => `spam:feed:${id}`;
const policy = () => ({ ...DEFAULT_EGRESS_POLICY, mode: 'public_only' as const, allowPlainHttp: 'never' as const, maxResponseBytes: 80 * 1024 * 1024, defaultTimeoutMs: 90_000 });

/** hosts ("0.0.0.0 domain"), daftar URL, atau domain per baris → domain unik. */
export function parseFeed(body: string) {
  const out = new Set<string>();
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    let host = line;
    const hosts = /^(?:0\.0\.0\.0|127\.0\.0\.1|::1?)\s+(\S+)/.exec(line);
    const url = /https?:\/\/[^\s",']+/i.exec(line); // daftar URL & CSV (mis. URLhaus)
    if (hosts) host = hosts[1]!;
    else if (url) {
      try {
        host = new URL(url[0]).hostname;
      } catch {
        continue;
      }
    } else host = line.split(/[\s/,;"]/)[0]!;
    host = host.toLowerCase().replace(/^\*\./, '').replace(/^www\./, '').replace(/\.$/, '');
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) && host !== 'localhost') out.add(host);
  }
  return [...out];
}

export async function ensureBuiltinFeeds() {
  for (const f of BUILTIN_FEEDS) await db.insert(spamFeeds).values({ ...f, builtin: true }).onConflictDoNothing();
}

async function rebuildUnion() {
  const ids = (await db.select({ id: spamFeeds.id }).from(spamFeeds).where(eq(spamFeeds.enabled, true))).map((r) => r.id);
  if (!ids.length) return void (await redis.del(K.threat));
  await redis.sunionstore(`${K.threat}:tmp`, ...ids.map(feedKey));
  const exists = await redis.exists(`${K.threat}:tmp`);
  if (exists) await redis.rename(`${K.threat}:tmp`, K.threat);
  else await redis.del(K.threat);
}

export async function syncFeed(id: string) {
  const [f] = await db.select().from(spamFeeds).where(eq(spamFeeds.id, id));
  if (!f) return;
  try {
    if (f.url.includes('{AUTH_KEY}') && !f.secretEnc) throw new Error('Auth-Key belum diisi');
    const url = f.url.replace('{AUTH_KEY}', f.secretEnc ? encodeURIComponent(decrypt(f.secretEnc)) : '');
    const res = await egressRequest(url, { method: 'GET', policy: policy(), headers: { 'user-agent': 'OmniCRM-ThreatFeed/1' } });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const domains = parseFeed(res.body.toString('utf8'));
    const tmp = `${feedKey(f.id)}:tmp`;
    await redis.del(tmp);
    for (let i = 0; i < domains.length; i += 5000) await redis.sadd(tmp, ...domains.slice(i, i + 5000));
    if (domains.length) await redis.rename(tmp, feedKey(f.id));
    await db.update(spamFeeds).set({ lastSyncAt: new Date(), domainCount: domains.length, lastError: null }).where(eq(spamFeeds.id, f.id));
    log.info({ feed: f.name, domains: domains.length }, 'threat feed tersinkron');
  } catch (err) {
    await db.update(spamFeeds).set({ lastError: (err as Error).message.slice(0, 300), lastSyncAt: new Date() }).where(eq(spamFeeds.id, f.id));
    log.warn({ feed: f.name, err: (err as Error).message }, 'threat feed gagal');
  }
}

export async function syncAllFeeds() {
  if (!(await redis.set('spam:feeds:lock', '1', 'EX', 1800, 'NX'))) return;
  try {
    const feeds = await db.select().from(spamFeeds).where(eq(spamFeeds.enabled, true));
    for (const f of feeds) await syncFeed(f.id);
    await rebuildUnion();
  } finally {
    await redis.del('spam:feeds:lock');
  }
}

export async function setFeedEnabled(id: string, enabled: boolean) {
  await db.update(spamFeeds).set({ enabled }).where(eq(spamFeeds.id, id));
  if (enabled) await syncFeed(id);
  await rebuildUnion();
}

export function startThreatFeeds() {
  const hours = Math.min(24, Math.max(1, Number(process.env.THREAT_FEED_SYNC_HOURS ?? 6)));
  void ensureBuiltinFeeds()
    .then(async () => {
      // Sinkron awal bila Redis belum punya data
      if (!(await redis.exists(K.threat))) await syncAllFeeds();
    })
    .catch((err) => log.error({ err }, 'inisialisasi threat feed gagal'));
  setInterval(() => void syncAllFeeds().catch((err) => log.error({ err }, 'sinkron threat feed gagal')), hours * 3600_000);
}
