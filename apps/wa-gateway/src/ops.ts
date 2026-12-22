import { jidNormalizedUser, type WASocket } from 'baileys';
import type { WaOp } from '@omni/shared';
import { storage } from './context.ts';
import { fetchCatalog, rereadLabels, saveCatalogImage } from './wa-business.ts';

/**
 * Operasi WhatsApp lewat RPC (ADR-0016). Hanya nama di WA_OPS yang bisa dipanggil;
 * argumen divalidasi di API sebelum sampai ke sini.
 */
type Args = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Key = { remoteJid: string; id: string; fromMe: boolean; participant?: string };

const jid = (x: string) => (x.includes('@') ? x : `${x.replace(/\D/g, '')}@s.whatsapp.net`);
const lastMsg = (a: Args) => (a.lastKey ? [{ key: a.lastKey as Key, messageTimestamp: Math.floor((a.lastTimestamp ?? Date.now()) / 1000) }] : []);

async function picture(sock: WASocket, target: string) {
  const url = await sock.profilePictureUrl(target, 'image').catch(() => undefined);
  if (!url) return null;
  // Simpan salinan: URL foto profil WhatsApp kedaluwarsa dalam beberapa jam
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 5 * 1024 * 1024) return null;
  const { key } = await storage.put(buf, { filename: 'avatar.jpg', mime: 'image/jpeg' });
  return key;
}

export async function runOp(sock: WASocket, op: WaOp, a: Args): Promise<unknown> {
  switch (op) {
    // ── Pesan & chat ──
    case 'pinMessage':
      return sock.sendMessage(a.jid, { pin: a.key as Key, type: a.pin ? 1 : 2, time: a.seconds ?? 604800 } as never);
    case 'starMessage':
      return sock.chatModify({ star: { messages: [{ id: a.key.id, fromMe: a.key.fromMe }], star: !!a.star } }, a.jid);
    case 'deleteForMe':
      return sock.chatModify({ deleteForMe: { deleteMedia: true, key: a.key as Key, timestamp: Math.floor((a.timestamp ?? Date.now()) / 1000) } }, a.jid);
    case 'chatArchive':
      return sock.chatModify({ archive: !!a.archive, lastMessages: lastMsg(a) }, a.jid);
    case 'chatMute':
      return sock.chatModify({ mute: a.until ? Number(a.until) : null }, a.jid);
    case 'chatPin':
      return sock.chatModify({ pin: !!a.pin }, a.jid);
    case 'chatMarkUnread':
      return sock.chatModify({ markRead: false, lastMessages: lastMsg(a) }, a.jid);
    case 'chatMarkRead':
      return sock.chatModify({ markRead: true, lastMessages: lastMsg(a) }, a.jid);
    case 'chatDisappearing':
      return sock.sendMessage(a.jid, { disappearingMessagesInChat: a.seconds ? Number(a.seconds) : false });
    case 'presenceSubscribe':
      return sock.presenceSubscribe(a.jid);

    // ── Panggilan (ADR-0047)  ──
    case 'rejectCall':
      await sock.rejectCall(String(a.callId), String(a.from));
      return { ok: true };

    // ── WhatsApp Business (ADR-0048) ──
    case 'chatLabel':
      await (a.labeled ? sock.addChatLabel(a.jid, String(a.labelId)) : sock.removeChatLabel(a.jid, String(a.labelId)));
      return { ok: true };
    case 'labelsReread':
      await rereadLabels(sock);
      return { ok: true };
    case 'catalog':
      return fetchCatalog(sock);
    case 'catalogImage':
      return saveCatalogImage(String(a.url), storage);
    case 'orderDetails': {
      const d = await sock.getOrderDetails(String(a.orderId), String(a.token));
      return { total: d.price.total, currency: d.price.currency, products: d.products.map((p) => ({ id: p.id, name: p.name, quantity: p.quantity, price: p.price })) };
    }

    // ── Info kontak ──
    case 'contactProfile': {
      const target = jid(a.jid);
      const [status, business, avatarKey] = await Promise.all([
        sock.fetchStatus(target).then((r) => (r as { status?: { status?: string; setAt?: Date } }[] | undefined)?.[0]?.status ?? null).catch(() => null),
        sock.getBusinessProfile(target).catch(() => null),
        picture(sock, target).catch(() => null),
      ]);
      return { about: status?.status ?? null, aboutSetAt: status?.setAt ?? null, business, avatarKey };
    }
    case 'profilePicture':
      return { avatarKey: await picture(sock, jid(a.jid)) };
    case 'blockStatus':
      await sock.updateBlockStatus(jid(a.jid), a.block ? 'block' : 'unblock');
      return { ok: true };

    // ── Profil sendiri ──
    case 'myProfile': {
      const me = jidNormalizedUser(sock.user!.id);
      const [status, avatarKey, business] = await Promise.all([
        sock.fetchStatus(me).then((r) => (r as { status?: { status?: string } }[] | undefined)?.[0]?.status?.status ?? null).catch(() => null),
        picture(sock, me).catch(() => null),
        sock.getBusinessProfile(me).catch(() => null),
      ]);
      return { jid: me, name: sock.user?.name ?? sock.user?.notify ?? null, about: status, avatarKey, business };
    }
    case 'updateProfileName':
      await sock.updateProfileName(String(a.name));
      return { ok: true };
    case 'updateProfileStatus':
      await sock.updateProfileStatus(String(a.status));
      return { ok: true };
    case 'updateProfilePicture':
      await sock.updateProfilePicture(a.jid ? a.jid : jidNormalizedUser(sock.user!.id), await storage.get(a.key));
      return { ok: true };
    case 'removeProfilePicture':
      await sock.removeProfilePicture(a.jid ? a.jid : jidNormalizedUser(sock.user!.id));
      return { ok: true };

    // ── Privasi ──
    case 'privacySettings':
      return sock.fetchPrivacySettings(true);
    case 'blocklist':
      return (await sock.fetchBlocklist()).filter(Boolean);
    case 'updatePrivacy': {
      const v = a.value;
      switch (a.setting) {
        case 'last':
          await sock.updateLastSeenPrivacy(v);
          break;
        case 'online':
          await sock.updateOnlinePrivacy(v);
          break;
        case 'profile':
          await sock.updateProfilePicturePrivacy(v);
          break;
        case 'status':
          await sock.updateStatusPrivacy(v);
          break;
        case 'readreceipts':
          await sock.updateReadReceiptsPrivacy(v);
          break;
        case 'groupadd':
          await sock.updateGroupsAddPrivacy(v);
          break;
        default:
          throw new Error('Pengaturan privasi tidak dikenal');
      }
      return { ok: true };
    }
    case 'updateDefaultDisappearing':
      await sock.updateDefaultDisappearingMode(Number(a.seconds) || 0);
      return { ok: true };

    // ── Grup ──
    case 'groupCreate': {
      const g = await sock.groupCreate(String(a.subject), (a.participants as string[]).map(jid));
      return { jid: g.id, subject: g.subject };
    }
    case 'groupMetadata': {
      const m = await sock.groupMetadata(a.jid);
      return { ...m, participants: m.participants.map((p) => ({ id: p.id, phone: p.phoneNumber ? p.phoneNumber.split('@')[0] : p.id.endsWith('@s.whatsapp.net') ? p.id.split('@')[0] : null, admin: p.admin ?? null })) };
    }
    case 'groupParticipants':
      return sock.groupParticipantsUpdate(a.jid, (a.participants as string[]).map(jid), a.action);
    case 'groupSubject':
      await sock.groupUpdateSubject(a.jid, String(a.subject));
      return { ok: true };
    case 'groupDescription':
      await sock.groupUpdateDescription(a.jid, a.description ? String(a.description) : undefined);
      return { ok: true };
    case 'groupSetting':
      await sock.groupSettingUpdate(a.jid, a.setting);
      return { ok: true };
    case 'groupLeave':
      await sock.groupLeave(a.jid);
      return { ok: true };
    case 'groupInviteCode':
      return { code: await sock.groupInviteCode(a.jid) };
    case 'groupRevokeInvite':
      return { code: await sock.groupRevokeInvite(a.jid) };
    case 'groupAcceptInvite':
      return { jid: await sock.groupAcceptInvite(String(a.code)) };
    case 'groupInviteInfo':
      return sock.groupGetInviteInfo(String(a.code));
    case 'groupRequests':
      return sock.groupRequestParticipantsList(a.jid);
    case 'groupRequestsUpdate':
      return sock.groupRequestParticipantsUpdate(a.jid, a.participants, a.action);
    case 'groupEphemeral':
      await sock.groupToggleEphemeral(a.jid, Number(a.seconds) || 0);
      return { ok: true };
    case 'groupAddMode':
      await sock.groupMemberAddMode(a.jid, a.mode);
      return { ok: true };
    case 'groupPicture':
      return { avatarKey: await picture(sock, a.jid) };

  }
  throw new Error(`Operasi tidak dikenal: ${op}`);
}
