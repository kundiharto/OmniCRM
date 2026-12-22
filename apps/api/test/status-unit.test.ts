/** Status/Story WhatsApp: ID job BullMQ valid & pesan galat ramah (tanpa DB/Redis/WhatsApp). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Job } from 'bullmq';
import { friendlyStatusError, queueJobId } from '../src/services/status-helpers.ts';

const q = { opts: {}, toKey: (k: string) => k, keys: {}, closing: undefined, waitUntilReady: async () => undefined, redisVersion: '7.0.0', get client() { return Promise.resolve({}); } };
// validateOptions dipanggil BullMQ di Job.create → queue.add; di sini dipanggil langsung pada instance
const validate = (jobId: string) => (Object.getPrototypeOf(Job.prototype) && (Job.prototype as never as { validateOptions(d: unknown): void }).validateOptions.call({ opts: { jobId }, queue: q }, {}));

test('jobId "sts:<uuid>" ditolak BullMQ — akar masalah Status stuck di "posting"', () => {
  assert.throws(() => validate('sts:3f2c9a1e-0000-4000-8000-000000000001'), /cannot contain :/);
});

test('queueJobId menghasilkan jobId yang diterima BullMQ', () => {
  const id = queueJobId('sts:3f2c9a1e-0000-4000-8000-000000000001');
  assert.equal(id, 'sts-3f2c9a1e-0000-4000-8000-000000000001');
  assert.doesNotThrow(() => validate(id));
  assert.doesNotThrow(() => validate(queueJobId('crg:abc')));
});

test('friendlyStatusError: galat teknis jadi kalimat yang jelas', () => {
  assert.match(friendlyStatusError('Custom Id cannot contain :'), /Antrean/);
  assert.match(friendlyStatusError('Pengiriman WhatsApp macet: tidak ada respons dalam 120 detik'), /tidak merespons/);
  assert.match(friendlyStatusError('WhatsApp belum terhubung'), /Hubungkan dulu/);
  assert.match(friendlyStatusError('ENOENT: no such file'), /tidak ditemukan/);
  assert.match(friendlyStatusError('boom'), /Status gagal diposting/);
  assert.match(friendlyStatusError(undefined), /Coba lagi/);
});
