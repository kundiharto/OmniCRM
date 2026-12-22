import { isLidUser, jidDecode, jidNormalizedUser, type BinaryNode, type WACallEvent } from 'baileys';
import { CALL_STATUSES, type CallEventPayload, type CallStatus } from '@omni/shared';

/**
 * Event `call` Baileys → payload netral (ADR-0047). undefined = diabaikan: sinyal teknis (ringing, transport, …)
 * dan panggilan yang kita mulai sendiri dari HP.
 */
export function callPayload(channelId: string, c: WACallEvent, selfId?: string): CallEventPayload | undefined {
  if (!c.id || !c.from || !(CALL_STATUSES as readonly string[]).includes(c.status)) return undefined;
  const caller = jidNormalizedUser(c.from);
  if (selfId && (caller === jidNormalizedUser(selfId) || (c.callerPn && jidNormalizedUser(c.callerPn) === jidNormalizedUser(selfId)))) return undefined;
  const pn = c.callerPn ?? (isLidUser(caller) ? undefined : caller);
  const phone = pn ? jidDecode(pn)?.user : undefined;
  return {
    channelId, callId: c.id, status: c.status as CallStatus, from: c.from,
    identifier: phone ?? caller, phone, replyAddress: caller,
    isVideo: !!c.isVideo, isGroup: !!c.isGroup, groupJid: c.groupJid, at: c.date.getTime(), offline: !!c.offline,
  };
}

/**
 * Baileys meratakan semua `<terminate>` menjadi satu status dan membuang alasannya. Alasan `*_elsewhere` berarti
 * panggilan ditangani perangkat lain (HP) — tanpa ini, panggilan yang dijawab di HP tercatat sebagai tak terjawab.
 */
export function endedElsewhere(node: BinaryNode): { callId: string; status: 'accept' | 'reject' } | undefined {
  const info = Array.isArray(node.content) ? node.content[0] : undefined;
  const callId = info?.attrs['call-id'];
  if (info?.tag !== 'terminate' || !callId) return undefined;
  if (info.attrs.reason === 'accepted_elsewhere') return { callId, status: 'accept' };
  if (info.attrs.reason === 'rejected_elsewhere') return { callId, status: 'reject' };
  return undefined;
}
