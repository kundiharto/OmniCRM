/** Uji perilaku service worker (public/sw.js) dengan lingkungan tiruan — tanpa browser. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';

function load(windows: { focused: boolean; visibilityState: string; focus?: () => Promise<void>; postMessage?: (m: unknown) => void }[] = []) {
  const handlers: Record<string, (e: any) => void> = {};
  const shown: { title: string; options: any }[] = [];
  const opened: string[] = [];
  const self = {
    addEventListener: (name: string, fn: (e: any) => void) => (handlers[name] = fn),
    skipWaiting: () => undefined,
    clients: { matchAll: async () => windows, openWindow: async (l: string) => opened.push(l), claim: async () => undefined },
    registration: { showNotification: async (title: string, options: unknown) => void shown.push({ title, options }) },
  };
  runInNewContext(readFileSync(new URL('../../web/public/sw.js', import.meta.url), 'utf8'), { self });
  const fire = async (name: string, event: object) => {
    let work: Promise<unknown> = Promise.resolve();
    handlers[name]!({ ...event, waitUntil: (p: Promise<unknown>) => (work = p) });
    await work;
  };
  return { fire, shown, opened };
}
const push = (data: object) => ({ data: { json: () => data } });

describe('Service worker', () => {
  test('menampilkan notifikasi; tautan luar diganti beranda', async () => {
    const sw = load();
    await sw.fire('push', push({ title: 'Halo', body: 'isi', link: 'https://jahat.example/x', tag: 'a', urgent: true }));
    assert.equal(sw.shown[0]!.title, 'Halo');
    assert.equal(sw.shown[0]!.options.data.link, '/');
    assert.equal(sw.shown[0]!.options.requireInteraction, true);
    await sw.fire('push', push({ title: 'B', link: '//jahat.example' }));
    assert.equal(sw.shown[1]!.options.data.link, '/');
  });

  test('diam bila aplikasi sedang difokuskan', async () => {
    const sw = load([{ focused: true, visibilityState: 'visible' }]);
    await sw.fire('push', push({ title: 'Halo', tag: 'x' }));
    assert.equal(sw.shown.length, 0);
  });

  test('klik: fokus jendela yang ada dan kirim navigasi, atau buka baru', async () => {
    const sent: any[] = [];
    const sw = load([{ focused: false, visibilityState: 'hidden', focus: async () => undefined, postMessage: (m) => sent.push(m) }]);
    const note = { close: () => undefined, data: { link: '/inbox/abc' } };
    await sw.fire('notificationclick', { notification: note });
    assert.equal(sent[0].type, 'omni:navigate');
    assert.equal(sent[0].link, '/inbox/abc');
    const none = load();
    await none.fire('notificationclick', { notification: note });
    assert.deepEqual(none.opened, ['/inbox/abc']);
  });
});
