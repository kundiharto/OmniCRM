import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

/**
 * Abstraksi penyimpanan file. Driver "local" untuk MVP; driver S3/MinIO bisa ditambahkan
 * dengan interface yang sama tanpa mengubah pemanggil.
 */
export interface Storage {
  put(data: Buffer, opts: { filename?: string; mime?: string }): Promise<{ key: string; size: number }>;
  get(key: string): Promise<Buffer>;
  stream(key: string): Promise<{ stream: Readable; size: number }>;
}

function safeName(name: string) {
  return name.replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
}

export function createLocalStorage(root = process.env.STORAGE_DIR ?? '.data/uploads'): Storage {
  const base = path.resolve(root);
  const resolve = (key: string) => {
    const full = path.resolve(base, key);
    if (!full.startsWith(base + path.sep)) throw new Error('Kunci storage tidak valid');
    return full;
  };
  return {
    async put(data, { filename }) {
      const now = new Date();
      const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}-${safeName(filename ?? 'file')}`;
      const full = resolve(key);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, data);
      return { key, size: data.length };
    },
    get: (key) => readFile(resolve(key)),
    async stream(key) {
      const full = resolve(key);
      const s = await stat(full);
      return { stream: createReadStream(full), size: s.size };
    },
  };
}
