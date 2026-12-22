/** Penyedia kontak Simulator (hanya pengembangan/uji): "akun Google/Apple" tiruan di Redis. Tidak menghubungi vendor mana pun. */
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { applyPatchValues, type SyncContact, type SyncValues } from '@omni/shared';
import type { ContactProvider } from './types.ts';

const key = (accountId: string) => `contactsim:${accountId}`;
type Stored = SyncContact & { externalId: string; etag: string };

async function load(redis: Redis, accountId: string): Promise<Stored[]> {
  return Object.values(await redis.hgetall(key(accountId))).map((v) => JSON.parse(v) as Stored);
}
const save = (redis: Redis, accountId: string, c: Stored) => redis.hset(key(accountId), c.externalId, JSON.stringify(c));
const nextEtag = (prev?: string) => `"${Number(prev?.replace(/\D/g, '') || 0) + 1}"`;

export async function simulatorSeed(redis: Redis, accountId: string, list: Partial<SyncContact>[]) {
  for (const c of list) {
    const full: Stored = { name: null, phones: [], emails: [], company: null, birthday: null, street: null, city: null, region: null, postal: null, country: null, labels: [], ...c, externalId: c.externalId ?? `sim/${randomUUID()}`, etag: c.etag ?? '"1"' };
    await save(redis, accountId, full);
  }
}
export const simulatorDump = (redis: Redis, accountId: string) => load(redis, accountId);
export const simulatorClear = (redis: Redis, accountId: string) => redis.del(key(accountId));

export function simulatorContacts(redis: Redis, accountId: string): ContactProvider {
  return {
    async labels() {
      const names = new Set((await load(redis, accountId)).flatMap((c) => c.labels));
      return [...names].map((n) => ({ id: n, name: n }));
    },
    async list(label) {
      return (await load(redis, accountId)).filter((c) => !label || c.labels.includes(label));
    },
    async ensureLabel(name) {
      return name;
    },
    async create(c, label) {
      const s: Stored = { ...c, labels: label ? [...new Set([...c.labels, label])] : c.labels, externalId: `sim/${randomUUID()}`, etag: '"1"' };
      await save(redis, accountId, s);
      return { externalId: s.externalId, etag: s.etag };
    },
    async update(externalId, etag, v: Partial<SyncValues>) {
      const raw = await redis.hget(key(accountId), externalId);
      if (!raw) throw Object.assign(new Error('Kontak tidak ada lagi di penyedia'), { code: 'GONE' });
      const cur = JSON.parse(raw) as Stored;
      if (etag && cur.etag !== etag) throw Object.assign(new Error('Kontak berubah di penyedia sejak pratinjau — buat pratinjau ulang'), { code: 'STALE' });
      const next: Stored = { ...applyPatchValues(cur, v), externalId, etag: nextEtag(cur.etag) };
      await save(redis, accountId, next);
      return { etag: next.etag };
    },
  };
}
