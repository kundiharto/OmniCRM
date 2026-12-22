import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';

/**
 * Egress Security Layer (ADR-0010).
 * Semua koneksi keluar ke URL yang dapat dipengaruhi pengguna WAJIB lewat modul ini:
 * validasi kebijakan → resolusi DNS sendiri → validasi setiap IP → koneksi dipaku ke IP tervalidasi
 * (anti DNS-rebinding) → tanpa redirect → timeout & batas ukuran → audit.
 */

export type NetworkMode = 'allowlist' | 'open' | 'public_only';

export interface EgressPolicy {
  mode: NetworkMode;
  /** hostname, hostname:port, *.domain, IP, CIDR */
  allowedHosts: string[];
  deniedHosts: string[];
  allowPlainHttp: 'always' | 'private_only' | 'never';
  maxResponseBytes: number;
  defaultTimeoutMs: number;
}

export const DEFAULT_EGRESS_POLICY: EgressPolicy = {
  mode: 'allowlist',
  allowedHosts: [],
  deniedHosts: [],
  allowPlainHttp: 'private_only',
  maxResponseBytes: 2 * 1024 * 1024,
  defaultTimeoutMs: 30_000,
};

export type AddressClass = 'blocked' | 'loopback' | 'private' | 'public';

export interface EgressAuditEntry {
  url: string;
  host: string;
  port: number;
  ips: string[];
  decision: 'allow' | 'deny';
  reason?: string;
  status?: number;
  latencyMs?: number;
  ttfbMs?: number;
  bytes?: number;
  error?: string;
}

export class EgressBlockedError extends Error {
  constructor(public readonly reason: string) {
    super(`Koneksi diblokir kebijakan jaringan: ${reason}`);
  }
}
export class EgressNetworkError extends Error {
  constructor(
    message: string,
    public readonly kind: 'timeout' | 'connect' | 'too_large' | 'redirect' | 'other',
  ) {
    super(message);
  }
}

// ── Klasifikasi alamat ───────────────────────────────────────────────────────
const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['169.254.0.0', 16], // link-local — termasuk metadata cloud 169.254.169.254
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['fe80::', 10],
  ['ff00::', 8],
  ['::', 128],
] as const)
  blocked.addSubnet(net, bits, 'ipv6');
blocked.addAddress('fd00:ec2::254', 'ipv6'); // metadata AWS (IPv6)

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

const privateNets = new BlockList();
for (const [net, bits] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10], // CGNAT
] as const)
  privateNets.addSubnet(net, bits, 'ipv4');
privateNets.addSubnet('fc00::', 7, 'ipv6');

const METADATA_HOSTS = new Set(['metadata.google.internal', 'metadata', 'metadata.goog', 'instance-data', 'instance-data.ec2.internal']);

function unmapV4(ip: string) {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return m ? m[1]! : ip;
}

export function classifyAddress(rawIp: string): AddressClass {
  const ip = unmapV4(rawIp);
  const type = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  if (blocked.check(ip, type)) return 'blocked';
  if (loopback.check(ip, type)) return 'loopback';
  if (privateNets.check(ip, type)) return 'private';
  return 'public';
}

/** Cocokkan entri allow/deny dengan host, IP hasil resolve, dan port. */
export function matchesHostEntry(entry: string, host: string, ips: string[], port: number): boolean {
  const e = entry.trim().toLowerCase();
  if (!e) return false;
  if (e.includes('/')) {
    const [net, bitsStr] = e.split('/');
    const bits = Number(bitsStr);
    const type = isIP(net!) === 6 ? 'ipv6' : 'ipv4';
    if (!isIP(net!) || !Number.isInteger(bits)) return false;
    const list = new BlockList();
    list.addSubnet(net!, bits, type);
    return ips.some((ip) => {
      const v = unmapV4(ip);
      return (isIP(v) === 6 ? 'ipv6' : 'ipv4') === type && list.check(v, type);
    });
  }
  const portMatch = /^(.*):(\d+)$/.exec(e);
  const hostPart = portMatch && !e.includes('::') ? portMatch[1]! : e;
  if (portMatch && !e.includes('::') && Number(portMatch[2]) !== port) return false;
  const h = host.toLowerCase();
  if (hostPart.startsWith('*.')) return h.endsWith(hostPart.slice(1));
  return hostPart === h || ips.map(unmapV4).includes(hostPart);
}

export type PolicyDecision = { allow: true; classes: AddressClass[] } | { allow: false; reason: string };

/** Fungsi murni — dapat diuji tanpa jaringan. */
export function evaluatePolicy(url: URL, ips: string[], policy: EgressPolicy): PolicyDecision {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { allow: false, reason: 'skema_tidak_diizinkan' };
  if (url.username || url.password) return { allow: false, reason: 'url_berisi_kredensial' };
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (METADATA_HOSTS.has(host)) return { allow: false, reason: 'host_metadata_cloud' };
  if (!ips.length) return { allow: false, reason: 'dns_tidak_terselesaikan' };
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const classes = ips.map(classifyAddress);
  if (classes.includes('blocked')) return { allow: false, reason: 'alamat_diblokir_permanen' };
  if (policy.deniedHosts.some((d) => matchesHostEntry(d, host, ips, port))) return { allow: false, reason: 'host_dalam_denylist' };
  const internal = classes.some((c) => c !== 'public');
  if (internal) {
    if (policy.mode === 'public_only') return { allow: false, reason: 'jaringan_privat_dilarang' };
    if (policy.mode === 'allowlist' && !policy.allowedHosts.some((a) => matchesHostEntry(a, host, ips, port))) {
      return { allow: false, reason: 'host_privat_tidak_ada_di_allowlist' };
    }
  }
  if (url.protocol === 'http:') {
    if (policy.allowPlainHttp === 'never') return { allow: false, reason: 'http_tanpa_tls_dilarang' };
    if (policy.allowPlainHttp === 'private_only' && !internal) return { allow: false, reason: 'http_tanpa_tls_hanya_untuk_host_privat' };
  }
  return { allow: true, classes };
}

const FORBIDDEN_HEADERS = /^(host|content-length|connection|transfer-encoding|upgrade|te|trailer|keep-alive|proxy-.*)$/i;
/** Validasi header kustom pengguna (ADR-0010 #9). */
export function validateCustomHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  let size = 0;
  for (const [k, v] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k)) throw new Error(`Nama header tidak valid: ${k}`);
    if (FORBIDDEN_HEADERS.test(k)) throw new Error(`Header "${k}" tidak boleh diatur`);
    const val = String(v);
    if (/[\r\n]/.test(val)) throw new Error(`Nilai header "${k}" tidak valid`);
    size += k.length + val.length;
    out[k] = val;
  }
  if (size > 8192) throw new Error('Total header kustom melebihi 8 KB');
  return out;
}

async function resolve(host: string): Promise<{ address: string; family: number }[]> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return [{ address: bare, family: isIP(bare) }];
  try {
    return await dns.lookup(bare, { all: true, verbatim: true });
  } catch {
    return [];
  }
}

function pinnedAgent(ip: string, family: number): Dispatcher {
  return new Agent({
    connect: {
      timeout: 5_000,
      // Paku koneksi ke IP yang sudah divalidasi — SNI & Host tetap memakai hostname asli.
      lookup: (_hostname: string, opts: { all?: boolean }, cb: (err: Error | null, address: any, family?: number) => void) => {
        if (opts?.all) cb(null, [{ address: ip, family }]);
        else cb(null, ip, family);
      },
    },
  });
}

export interface EgressResponse {
  status: number;
  headers: Headers;
  body: Buffer;
  latencyMs: number;
  ttfbMs: number;
  ip: string;
}

export interface EgressRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | Uint8Array;
  timeoutMs?: number;
  policy: EgressPolicy;
  audit?: (entry: EgressAuditEntry) => void;
}

export async function egressRequest(rawUrl: string, opts: EgressRequestOptions): Promise<EgressResponse> {
  const url = new URL(rawUrl);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const addrs = await resolve(url.hostname);
  const ips = addrs.map((a) => a.address);
  const decision = evaluatePolicy(url, ips, opts.policy);
  const base = { url: `${url.protocol}//${url.host}${url.pathname}`, host: url.hostname, port, ips };
  if (!decision.allow) {
    opts.audit?.({ ...base, decision: 'deny', reason: decision.reason });
    throw new EgressBlockedError(decision.reason);
  }
  const target = addrs[0]!;
  const dispatcher = pinnedAgent(target.address, target.family);
  const timeoutMs = Math.min(opts.timeoutMs ?? opts.policy.defaultTimeoutMs, 120_000);
  const started = Date.now();
  let ttfb = 0;
  try {
    const res = await undiciFetch(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body as any,
      redirect: 'manual',
      dispatcher,
      signal: AbortSignal.timeout(timeoutMs),
    });
    ttfb = Date.now() - started;
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new EgressNetworkError('Redirect tidak diizinkan', 'redirect');
    }
    const chunks: Buffer[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > opts.policy.maxResponseBytes) {
          throw new EgressNetworkError('Respons melebihi batas ukuran', 'too_large');
        }
        chunks.push(Buffer.from(chunk));
      }
    }
    const latency = Date.now() - started;
    opts.audit?.({ ...base, ips: [target.address], decision: 'allow', status: res.status, latencyMs: latency, ttfbMs: ttfb, bytes: size });
    return { status: res.status, headers: res.headers as unknown as Headers, body: Buffer.concat(chunks), latencyMs: latency, ttfbMs: ttfb, ip: target.address };
  } catch (err) {
    const e = err as Error & { name?: string; cause?: { code?: string } };
    const wrapped =
      err instanceof EgressNetworkError
        ? err
        : e.name === 'TimeoutError' || e.name === 'AbortError'
          ? new EgressNetworkError(`Timeout setelah ${timeoutMs} ms`, 'timeout')
          : new EgressNetworkError(`Gagal terhubung: ${e.cause?.code ?? e.message}`, 'connect');
    opts.audit?.({ ...base, ips: [target.address], decision: 'allow', latencyMs: Date.now() - started, error: wrapped.message });
    throw wrapped;
  } finally {
    void dispatcher.close();
  }
}

/** Fetch-kompatibel (untuk SDK vendor yang menerima custom fetch) — tetap lewat semua pengaman di atas. */
export function egressFetch(policy: EgressPolicy, audit?: (e: EgressAuditEntry) => void, timeoutMs?: number) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const body = typeof init?.body === 'string' || init?.body instanceof Uint8Array ? (init.body as string | Uint8Array) : undefined;
    const res = await egressRequest(url, { method: init?.method, headers, body, policy, audit, timeoutMs });
    return new Response(new Uint8Array(res.body), { status: res.status, headers: res.headers });
  };
}

/** Host:port infrastruktur CRM sendiri — default masuk denylist (ADR-0010 #5). */
export function infraDenyEntries(): string[] {
  const out: string[] = [];
  for (const v of [process.env.DATABASE_URL, process.env.REDIS_URL]) {
    try {
      if (!v) continue;
      const u = new URL(v);
      out.push(`${u.hostname}:${u.port || (u.protocol.startsWith('postgres') ? 5432 : 6379)}`);
    } catch {
      /* abaikan */
    }
  }
  return out;
}
