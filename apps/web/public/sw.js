/* Service worker Omni CRM (ADR-0030): hanya Web Push. Sengaja tanpa cache offline agar tidak menyajikan versi lama. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const internal = (link) => (typeof link === 'string' && /^\/(?![/\\])/.test(link) ? link : '/');

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch {
    /* payload kosong/rusak → notifikasi generik */
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Aplikasi sedang di depan mata: toast & suara di halaman sudah cukup
      if (windows.some((w) => w.focused && w.visibilityState === 'visible') && data.tag !== 'test') return;
      await self.registration.showNotification(data.title || 'Omni CRM', {
        body: data.body || '',
        tag: data.tag || undefined,
        renotify: !!data.tag,
        requireInteraction: !!data.urgent,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        data: { link: internal(data.link) },
      });
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = internal(event.notification.data && event.notification.data.link);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows[0];
      if (open) {
        await open.focus();
        open.postMessage({ type: 'omni:navigate', link });
      } else await self.clients.openWindow(link);
    })(),
  );
});
