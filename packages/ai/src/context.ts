import type { Db } from '@omni/db';
import type { Logger, Redis } from '@omni/server';

interface AiDeps {
  db: Db;
  redis: Redis;
  log: Logger;
  /** Kirim notifikasi ke user (mis. sumber AI miliknya perlu diperbaiki) */
  notify?: (n: { userId: string; type: string; title: string; body?: string; link?: string }) => Promise<unknown>;
}

let deps: AiDeps | undefined;

/** Dipanggil sekali oleh proses pemakai (apps/api, apps/worker). */
export function configureAi(d: AiDeps) {
  deps = d;
}

export function ai(): AiDeps {
  if (!deps) throw new Error('Lapisan AI belum dikonfigurasi (configureAi)');
  return deps;
}
