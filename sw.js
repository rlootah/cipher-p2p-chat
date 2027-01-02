/*
 * Cipher alerts for the iPhone home screen app.
 *
 * Alerts arrive already encrypted by the person who wrote the message; the
 * browser decrypts them before this runs. There is deliberately no fetch
 * handler: the page always loads fresh from the server.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

self.addEventListener('push', (ev) => {
  let d = {};
  try { d = ev.data.json(); } catch {}
  // iOS revokes the permission if a push shows nothing, so always show one.
  ev.waitUntil((async () => {
    await self.registration.showNotification(String(d.title || 'Cipher'), {
      body: String(d.body || 'New activity in your room'),
      icon: '/icons/icon-192.png',
      ...(d.tag ? { tag: String(d.tag) } : {}),
    });
    try { await self.navigator.setAppBadge((await self.registration.getNotifications()).length || 1); } catch {}
  })());
});

self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  ev.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A cold start needs no address: the page remembers its room.
    return open ? open.focus() : self.clients.openWindow('/');
  })());
});
