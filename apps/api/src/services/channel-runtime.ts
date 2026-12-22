import { randomBytes } from 'node:crypto';
import { channels } from '@omni/db';
import { decodeConfig, getAdapter, type ChannelRuntime, type HttpChannelAdapter } from '@omni/channels';
import { signedFileUrl } from '@omni/server';
import { HttpError, log, storage } from '../context.ts';

type ChannelRow = typeof channels.$inferSelect;

export function requireAdapter(type: string): HttpChannelAdapter {
  const adapter = getAdapter(type);
  if (!adapter) throw new HttpError(400, 'Jenis channel ini tidak memakai konfigurasi adapter');
  return adapter;
}

export function runtimeFor(row: ChannelRow): { adapter: HttpChannelAdapter; rt: ChannelRuntime } {
  const adapter = requireAdapter(row.type);
  return {
    adapter,
    rt: {
      channelId: row.id,
      workspaceId: row.workspaceId,
      config: decodeConfig(adapter, row.configEncrypted),
      storage,
      log: log.child({ channel: row.id }),
      publicFileUrl: (key) => signedFileUrl(key),
    },
  };
}

/** Isi field yang dihasilkan server (verify token, webhook secret) bila kosong. */
export function fillGenerated(adapter: HttpChannelAdapter, cfg: Record<string, unknown>) {
  for (const f of adapter.generatedFields ?? []) {
    if (!cfg[f]) cfg[f] = randomBytes(24).toString('base64url');
  }
  return cfg;
}

export function webhookUrl(row: Pick<ChannelRow, 'id' | 'type'>) {
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, '');
  return base ? `${base}/api/webhooks/${row.type}/${row.id}` : undefined;
}
