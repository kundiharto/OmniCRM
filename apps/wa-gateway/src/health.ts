import { randomUUID } from 'node:crypto';
import { redis } from './context.ts';

/**
 * Pemantau kesehatan koneksi WhatsApp (ADR-0025):
 *  - OwnerLock : hanya SATU proses gateway yang boleh memegang socket sebuah nomor (mencegah "connectionReplaced")
 *  - withTimeout/StallError : deteksi socket yang diam-diam macet saat mengirim
 *  - riwayat & snapshot kesehatan di Redis (dibaca API/UI/metrik)
 */
export const INSTANCE_ID = `${process.pid}-${randomUUID().slice(0, 8)}`;

const LOCK_TTL_MS = 45_000;
const RENEW_MS = 15_000;
const RENEW_LUA = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end`;

export class OwnerLock {
  private timer?: NodeJS.Timeout;
  readonly key: string;
  constructor(channelId: string) {
    this.key = `wa:owner:${channelId}`;
  }

  async acquire(): Promise<boolean> {
    if ((await redis.set(this.key, INSTANCE_ID, 'PX', LOCK_TTL_MS, 'NX')) === 'OK') return true;
    return (await redis.get(this.key)) === INSTANCE_ID; // sudah milik kita (rebuild)
  }

  /** Perpanjang kunci berkala; bila hilang (proses lain mengambil alih) panggil onLost. */
  keepAlive(onLost: () => void) {
    clearInterval(this.timer);
    this.timer = setInterval(async () => {
      try {
        const ok = await redis.eval(RENEW_LUA, 1, this.key, INSTANCE_ID, String(LOCK_TTL_MS));
        if (!ok) {
          clearInterval(this.timer);
          onLost();
        }
      } catch {
        /* Redis sesaat tidak tersedia: coba lagi di putaran berikutnya */
      }
    }, RENEW_MS);
  }

  async release() {
    clearInterval(this.timer);
    await redis.eval(RELEASE_LUA, 1, this.key, INSTANCE_ID).catch(() => undefined);
  }
}

export class StallError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} macet: tidak ada respons dalam ${ms >= 10_000 ? Math.round(ms / 1000) : (ms / 1000).toFixed(1)} detik`);
    this.name = 'StallError';
  }
}

export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, rej) => {
      t = setTimeout(() => rej(new StallError(label, ms)), ms);
    }),
  ]).finally(() => clearTimeout(t)) as Promise<T>;
}

export type HistoryKind = 'open' | 'close' | 'stall' | 'rebuild' | 'replaced' | 'unstable' | 'manual';
export interface HistoryEntry {
  at: number;
  kind: HistoryKind;
  reason?: string;
  detail?: string;
  throttled?: boolean;
}

export async function pushHistory(channelId: string, e: Omit<HistoryEntry, 'at'>) {
  const k = `wa:hist:${channelId}`;
  await redis.multi().lpush(k, JSON.stringify({ at: Date.now(), ...e })).ltrim(k, 0, 49).expire(k, 30 * 86400).exec().catch(() => undefined);
}

export interface HealthSnapshot {
  instance: string;
  status: string;
  openedAt: number | null;
  lastRecvAt: number;
  lastSendOkAt: number | null;
  consecutiveStalls: number;
  retry: number;
  updatedAt: number;
}
export const saveSnapshot = (channelId: string, s: HealthSnapshot) => redis.set(`wa:health:${channelId}`, JSON.stringify(s), 'EX', 90).catch(() => undefined);

export const STALL_LABEL: Record<string, string> = {
  send_stall: 'pengiriman macet',
  no_traffic: 'tidak ada lalu lintas data',
  stuck_connecting: 'macet saat menyambung',
  manual: 'diminta manual',
  lock_lost: 'sesi diambil proses lain',
};
