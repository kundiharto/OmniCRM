import type { ChannelType } from '@omni/shared';
import { emailAdapter } from './adapters/email.ts';
import { instagramAdapter, messengerAdapter } from './adapters/meta-messaging.ts';
import { telegramAdapter } from './adapters/telegram.ts';
import { tiktokAdapter } from './adapters/tiktok.ts';
import { waCloudAdapter } from './adapters/wa-cloud.ts';
import type { HttpChannelAdapter } from './types.ts';

export * from './types.ts';
export * from './http.ts';
export { mailToDraft, stripQuoted } from './adapters/email.ts';
export { verifyTiktokSignature } from './adapters/tiktok.ts';

/** Registry adapter channel berbasis HTTP. Menambah channel = satu adapter + satu baris di sini. */
const adapters: Partial<Record<ChannelType, HttpChannelAdapter>> = {
  wa_cloud: waCloudAdapter,
  telegram: telegramAdapter,
  messenger: messengerAdapter,
  instagram: instagramAdapter,
  email: emailAdapter,
  tiktok: tiktokAdapter,
};

export function getAdapter(type: string): HttpChannelAdapter | undefined {
  return adapters[type as ChannelType];
}

export function adapterTypes(): ChannelType[] {
  return Object.keys(adapters) as ChannelType[];
}

import { decrypt, encrypt } from '@omni/server';

/** Dekripsi & validasi konfigurasi channel. */
export function decodeConfig<Cfg>(adapter: HttpChannelAdapter<Cfg>, encrypted: string | null): Cfg {
  if (!encrypted) throw new Error('Channel belum dikonfigurasi');
  return adapter.configSchema.parse(JSON.parse(decrypt(encrypted)));
}

export function encodeConfig(cfg: unknown): string {
  return encrypt(JSON.stringify(cfg));
}

/** Konfigurasi aman untuk browser: field rahasia diganti penanda. */
export function publicConfig(adapter: HttpChannelAdapter, cfg: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (adapter.secretFields.includes(k)) out[k] = v ? `••••${String(v).slice(-4)}` : '';
    else out[k] = v;
  }
  return out;
}
