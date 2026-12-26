// Minimal service worker: lets phones install the app and opens it quickly.
// Data always comes live from Firebase; only the app's own files are cached.
const CACHE = 'tee-times-v74';
const FILES = ['./', './index.html', './app.js', './logic.js', './config.js', './manifest.webmanifest', './icons/icon-192.png',
  './icons/birds/bluebird.webp', './icons/birds/eagle.webp',
  './icons/trophies/ace.webp', './icons/trophies/bag.webp', './icons/trophies/ball10.webp', './icons/trophies/ball25.webp', './icons/trophies/ball50.webp', './icons/trophies/birds.webp', './icons/trophies/bluebird.webp', './icons/trophies/chart.webp', './icons/trophies/compass.webp', './icons/trophies/crown.webp', './icons/trophies/cup-turn.webp', './icons/trophies/cup.webp', './icons/trophies/eagle.webp', './icons/trophies/flag100.webp', './icons/trophies/flag70.webp', './icons/trophies/flag80.webp', './icons/trophies/flag90.webp', './icons/trophies/hat.webp', './icons/trophies/map.webp', './icons/trophies/soap.webp', './icons/trophies/spring.webp', './icons/trophies/tee.webp', './icons/trophies/train.webp',
  './js/birds.js', './js/celebrate.js', './js/core.js', './js/courses.js', './js/data.js', './js/find.js', './js/group.js', './js/groups.js', './js/help.js', './js/hills.js', './js/holes.js', './js/invites.js', './js/joke-list.js', './js/live.js', './js/jokes.js', './js/organizer.js',
  './js/pairings.js', './js/photo.js', './js/profile.js', './js/qr.js', './js/render.js', './js/rounds.js', './js/satellite.js', './js/scores.js', './js/signin.js', './js/stats.js', './js/tees.js', './js/trophies.js', './js/weather.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== 'alert-tap').map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network first, so updates show up right away; fall back to the cache when offline.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // no-cache: always check with the server, so a new version shows up right away instead of after
  // GitHub Pages' 10-minute browser cache runs out.
  e.respondWith(
    fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request))
  );
});

// Phone alerts sent by the alerts job: show them, and open the app (on the right round) when tapped.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Tee Times', {
    body: d.body || '', tag: d.tag || undefined, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', data: { url: d.url || './' },
  }));
});
// iPhone often ignores the address when an alert opens the app, and an app already open in the background
// wouldn't look at it anyway. So the round to open is also saved here and sent to any open window; the app
// picks it up when it opens or comes to the front.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const box = await caches.open('alert-tap');
    await box.put('./alert-tap', new Response(JSON.stringify({ url, at: Date.now() })));
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) if ('focus' in c) { c.postMessage({ type: 'alert-tap', url }); return c.focus(); }
    return self.clients.openWindow(url);
  })());
});
