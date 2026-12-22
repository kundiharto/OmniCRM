import { Redis } from 'ioredis';

export function redisUrl() {
  return process.env.REDIS_URL ?? 'redis://localhost:6380';
}

/** Koneksi Redis. BullMQ mewajibkan maxRetriesPerRequest = null untuk worker. */
export function createRedis(opts: { forBullmq?: boolean } = {}) {
  return new Redis(redisUrl(), opts.forBullmq ? { maxRetriesPerRequest: null } : {});
}

export { Redis };
