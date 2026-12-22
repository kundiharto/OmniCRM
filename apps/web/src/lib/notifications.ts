import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { NotificationEvent, NotificationView } from '@omni/shared';
import { api } from './api';

/** Sisi browser notifikasi (ADR-0030): hitungan belum dibaca, suara, judul tab, Web Push. */
export type NotificationItem = NotificationView & { snoozedUntil: string | null };

export function useUnreadCount() {
  const q = useQuery({ queryKey: ['notifications', 'unread'], queryFn: () => api<{ unread: number }>('/notifications/unread-count'), refetchInterval: 120_000 });
  return q.data?.unread ?? 0;
}

export function useTabBadge(unread: number) {
  useEffect(() => {
    document.title = unread ? `(${unread > 99 ? '99+' : unread}) Omni CRM` : 'Omni CRM';
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    void (unread ? nav.setAppBadge?.(unread) : nav.clearAppBadge?.())?.catch(() => undefined);
    return () => void (document.title = 'Omni CRM');
  }, [unread]);
}

export const useRefreshNotifications = () => {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: ['notifications'] });
};

// ── Suara ────────────────────────────────────────────────────────────────────
let audio: AudioContext | undefined;
export function playSound(urgent: boolean) {
  // Beberapa tab terbuka: cukup satu yang berbunyi
  const last = Number(localStorage.getItem('omni.notif.sound') ?? 0);
  if (Date.now() - last < 1500) return;
  localStorage.setItem('omni.notif.sound', String(Date.now()));
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const tones = urgent ? [880, 660, 880] : [660, 880];
    tones.forEach((f, i) => {
      const osc = audio!.createOscillator();
      const gain = audio!.createGain();
      const t = audio!.currentTime + i * 0.12;
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
      osc.connect(gain).connect(audio!.destination);
      osc.start(t);
      osc.stop(t + 0.12);
    });
  } catch {
    /* autoplay diblokir sebelum ada interaksi */
  }
}

// ── Web Push ─────────────────────────────────────────────────────────────────
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function registerServiceWorker() {
  if (!pushSupported()) return undefined;
  return navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    return (await reg?.pushManager.getSubscription()) ?? null;
  } catch {
    return null; // mis. mode privat / service worker diblokir
  }
}

const toBytes = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (a: ArrayBuffer | null, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i]);

async function sendSubscription(sub: PushSubscription) {
  const json = sub.toJSON();
  await api('/notifications/push/subscribe', { body: { endpoint: sub.endpoint, keys: json.keys } });
}

/** Akun yang menyalakan push di perangkat ini — akun lain di perangkat yang sama tidak ikut terdaftar. */
const PUSH_OWNER = 'omni.push.user';

export async function enablePush(userId: string) {
  if (!pushSupported()) throw new Error('Browser ini tidak mendukung notifikasi push. Di iPhone/iPad: tambahkan dulu aplikasi ke Layar Utama.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Izin notifikasi ditolak. Ubah lewat pengaturan situs di browser.');
  // Tanpa pemeriksaan ini `ready` menunggu selamanya bila pendaftaran ditolak browser
  if (!(await registerServiceWorker())) throw new Error('Service worker tidak bisa didaftarkan di browser ini (butuh HTTPS atau localhost, bukan mode privat).');
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api<{ publicKey: string }>('/notifications/push');
  const key = toBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await sendSubscription(sub);
  localStorage.setItem(PUSH_OWNER, userId);
}

export async function disablePush() {
  localStorage.removeItem(PUSH_OWNER);
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/notifications/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => undefined);
  await sub.unsubscribe();
}

/** Setelah login ulang: langganan yang masih ada di perangkat didaftarkan lagi ke sesi baru. */
export async function resyncPush(userId: string) {
  await registerServiceWorker();
  const sub = await currentSubscription();
  if (!sub) return;
  if (localStorage.getItem(PUSH_OWNER) !== userId) await sub.unsubscribe().catch(() => false);
  else if (Notification.permission === 'granted') await sendSubscription(sub).catch(() => undefined);
}

/** Popup browser untuk tab tersembunyi bila perangkat ini belum berlangganan push. */
export async function browserPopup(e: NotificationEvent) {
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (await currentSubscription()) return;
  try {
    new Notification(e.notification.title, { body: e.notification.body ?? '', tag: e.notification.id });
  } catch {
    /* Android Chrome hanya mengizinkan lewat service worker */
  }
}
