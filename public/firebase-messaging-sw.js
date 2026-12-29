importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyBepoBwbh7MDTkCzwfQ0SBSXkXehiUvnLY",
  authDomain: "pvg-rgv.firebaseapp.com",
  projectId: "pvg-rgv",
  storageBucket: "pvg-rgv.firebasestorage.app",
  messagingSenderId: "364850782485",
  appId: "1:364850782485:web:56a3bcb8f941d11de6891c"
};

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const n = payload.notification || {};
  const data = payload.data || {};
  const title = n.title || 'PVG Scheduler';
  const options = {
    body: n.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: data.url || '/', shiftId: data.shiftId || '', type: data.type || '' }
  };
  self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) return client.focus();
      }
      if (clients.openWindow) return clients.openWindow(url);
    })
  );
});

const CACHE_NAME = 'pvg-shell-v5';
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(k => caches.delete(k)));
    await clients.claim();
  })());
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== location.origin) return;
  event.respondWith(
    fetch(event.request, { cache: 'no-store' }).then((res) => {
      if (res && res.status === 200 && (url.pathname === '/' || url.pathname === '/index.html')) {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put('/index.html', copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match('/index.html'))
  );
});