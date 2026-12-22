import type { ChannelRuntime, HttpChannelAdapter, ParsedWebhook } from '@omni/channels';
import type { Attachment } from '@omni/shared';
import { emitEvent, log } from './context.ts';

/** Unduh media, simpan ke storage, lalu kirim event ternormalisasi ke core (ADR-0003). */
export async function emitParsed(adapter: HttpChannelAdapter, rt: ChannelRuntime, parsed: ParsedWebhook) {
  for (const draft of parsed.inbound) {
    const { media, ...rest } = draft;
    const attachments: Attachment[] = [];
    let text = rest.text;
    for (const ref of media ?? []) {
      try {
        const file = ref.data
          ? { data: ref.data, mime: ref.mime ?? 'application/octet-stream' }
          : adapter.downloadMedia
            ? await adapter.downloadMedia(ref, rt)
            : (() => {
                throw new Error('adapter tidak mendukung unduh media');
              })();
        const ext = file.mime.split('/')[1]?.split(';')[0] ?? 'bin';
        const name = ref.name ?? `${ref.kind}-${draft.externalId}.${ext}`.replace(/[^\w.\-]/g, '_');
        const saved = await rt.storage.put(file.data, { filename: name, mime: file.mime });
        attachments.push({ kind: ref.kind, key: saved.key, mime: file.mime, name, size: saved.size });
      } catch (err) {
        log.warn({ err: (err as Error).message, channel: rt.channelId }, 'unduh media gagal');
        text = `${text ? text + '\n' : ''}[media tidak dapat diunduh]`;
      }
    }
    await emitEvent({ type: 'message.inbound', payload: { ...rest, text, attachments, channelId: rt.channelId } });
  }
  for (const r of parsed.reactions ?? []) {
    if (r.targetExternalId) await emitEvent({ type: 'message.reaction', payload: { channelId: rt.channelId, targetExternalId: r.targetExternalId, emoji: r.emoji, fromMe: false } });
  }
  for (const s of parsed.statuses) {
    await emitEvent({ type: 'message.status', payload: { channelId: rt.channelId, externalId: s.externalId, status: s.status, error: s.error } });
  }
}
