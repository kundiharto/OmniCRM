import { hint, type Hint, type HintCode } from '@omni/shared';
import { Queue } from 'bullmq';
import type { Server } from 'socket.io';
import { createDb, createSettingsService } from '@omni/db';
import { createLocalStorage, createLogger, createRedis } from '@omni/server';
import { QUEUES, type ChannelControl, type OutboundJob } from '@omni/shared';

export const { db, client: pgClient } = createDb();
/** Konfigurasi terpusat per workspace (ADR-0036): `await settings.get(workspaceId, 'modul.nama')` */
export const settings = createSettingsService(db);
export const redis = createRedis();
export const bullConnection = createRedis({ forBullmq: true });
export const storage = createLocalStorage();
export const log = createLogger('api');

export const waControlQueue = new Queue<ChannelControl>(QUEUES.waControl, { connection: bullConnection });

/** Pengiriman channel berbasis HTTP (Cloud API, Telegram, Meta, Email) — dikonsumsi apps/worker */
export const channelOutQueue = new Queue<OutboundJob>(QUEUES.channelOut, {
  connection: bullConnection,
  defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 3000 }, removeOnComplete: 1000, removeOnFail: 5000 },
});

/** Payload webhook terverifikasi — diparse & diunduh medianya oleh apps/worker */
export const webhookRawQueue = new Queue<{ channelId: string; payload: unknown }>(QUEUES.webhookRaw, {
  connection: bullConnection,
  defaultJobOptions: { attempts: 8, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 2000, removeOnFail: 5000 },
});

const outboundQueues = new Map<string, Queue<OutboundJob>>();

/** Satu antrian per nomor WA → rate-limit & urutan kirim dijaga per nomor oleh gateway. */
export function waOutboundQueue(channelId: string) {
  let q = outboundQueues.get(channelId);
  if (!q) {
    q = new Queue<OutboundJob>(QUEUES.waOutbound(channelId), {
      connection: bullConnection,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });
    outboundQueues.set(channelId, q);
  }
  return q;
}

let ioRef: Server | undefined;
export function setIo(io: Server) {
  ioRef = io;
}
export function io(): Server {
  if (!ioRef) throw new Error('Socket.IO belum siap');
  return ioRef;
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    /** Aksi yang bisa diklik di web (ADR-0034); hanya dikirim ke pengguna yang login. */
    public hint?: Hint,
    /** Data tambahan yang aman dikirim ke klien (mis. kontak duplikat yang ditemukan) */
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const hintError = (statusCode: number, code: HintCode, params?: Record<string, string | undefined>, message?: string) => {
  const h = hint(code, params);
  return new HttpError(statusCode, message ?? h.message, h);
};

/** Pelanggaran unique constraint Postgres (Drizzle membungkus error asli di `cause`). */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}
