/* FunReminder service worker. Must be served from the site root (same level as index.html).
 *
 * 1. Web Push for cloud reminders (unchanged behaviour).
 * 2. Offline shell: static files are cached so the app opens without a network.
 *    Only same-origin GET requests for our own files are cached.
 *    The reminder API, Cognito and every other cross-origin request are NOT touched,
 *    so private API responses are never stored here.
 */
const VERSION = 'fr-v2.16.0';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const ICON = 'icons/icon-192.png';

// Basketball (Classic + shared core): the whole static import graph of js/basketball/classic/hoopMode.js,
// so the court works offline and one version's modules are never mixed with another's.
// The Immersive (3D) modules and vendored Three.js are deliberately NOT here: they load only when the
// player picks Immersive, and are then cached at runtime like any other static file.
// Phase 12: the court model (assets/models/basketball/court.glb, ~3.4 MB) is neither precached nor kept at
// runtime: .glb is not in the static-file pattern below, so only the browser's HTTP cache holds it, and only
// once a player has picked Immersive. Chat and Classic never request it. Phase 13/14: the same for the shooter
// (assets/models/basketball/shooter.glb?v=N, ~2 MB, the clips of tools/basketball/shots.json), fetched once when the
// 3D court opens; N is the manifest's asset.urlVersion, so a cached older shooter is never reused.
// Phase 11: the court's sound modules (the js/basketball/audio modules, a few KB) are part of that graph; the
// manifest (assets/audio/audio-manifest.json) and the 19 MP3/WAV files (~4 MB) are NOT precached: the court
// fetches them when it opens, and they are kept at runtime below (whole-file GETs only, never an error).
// tools/basketball/sw.test.mjs checks this list against the real import graph.
const BASKETBALL = [
  'js/basketball/classic/hoopMode.js', 'js/basketball/classic/court2d.js', 'js/basketball/classic/aim.js',
  'js/basketball/classic/view2d.js', 'js/basketball/classic/powerMeter.js', 'js/basketball/classic/aimBar.js', 'js/basketball/adapters/reminderSubmit.js',
  'js/basketball/core/assist.js', 'js/basketball/core/colliders.js', 'js/basketball/core/courtSpec.js',
  'js/basketball/core/difficulty.js', 'js/basketball/core/movingHoop.js', 'js/basketball/core/physics.js',
  'js/basketball/core/positions.js', 'js/basketball/core/prankRules.js', 'js/basketball/core/scoring.js', 'js/basketball/core/shotLifecycle.js',
  'js/basketball/core/themes.js', 'js/basketball/core/units.js',
  'js/basketball/core/rules/challenge.js', 'js/basketball/core/rules/stats.js',
  'js/basketball/audio/hoopAudio.js', 'js/basketball/audio/soundDirector.js', 'js/basketball/audio/shotEvents.js',
  'js/basketball/audio/audioOutput.js', 'js/basketball/audio/manifestFallback.js'
];

const PRECACHE = [
  './', 'index.html',
  'offline.html', 'manifest.webmanifest', 'kangaroo.png',
  'icons/icon-192.png', 'icons/icon-512.png',
  'css/app.css',
  'js/main.js', 'js/pwa.js',
  'js/storage/storageConfig.js', 'js/storage/localStorageAdapter.js', 'js/storage/indexedDBAdapter.js',
  'js/storage/storageMigration.js', 'js/storage/localDataManager.js',
  'js/core/ui.js', 'js/core/icons.js', 'js/core/time.js',
  'js/audio/audioManager.js',
  'js/features/clock.js', 'js/features/scenes.js', 'js/features/sceneKit.js', 'js/features/sceneLakeside.js',
  'js/features/sceneFireflies.js', 'js/features/sceneGifs.js', 'js/features/sceneVideos.js',
  'js/features/clockmode.js', 'js/features/hidemode.js', 'js/features/sceneFrames.js',
  'js/features/rooLines.js', 'js/features/tasks.js', 'js/features/focus.js',
  'js/features/stats.js', 'js/features/countdowns.js', 'js/features/settings.js',
  'js/features/today.js', 'js/features/mascot.js', 'js/features/greeting.js',
  'js/features/clockface.js', 'js/features/views.js', 'js/features/navmenus.js', 'js/features/checkin.js', 'js/features/tour.js',
  'cameos/cameo-core.js', 'cameos/cheer.js', 'cameos/hello.js', 'cameos/plumber.js', 'cameos/dunk.js', 'cameos/pirate.js',
  'cameos/roo-head.webp', 'cameos/roo-shades.webp', 'cameos/roo-hello-head.webp',
  ...BASKETBALL
];

/* Look a request up in THIS version's caches only. A bare caches.match() also searches the caches of a newer
 * worker that is installing next to this one, which can hand an old page a newer module (mixed versions). */
async function fromOwnCaches(req, opts) {
  for (const name of [SHELL, RUNTIME]) {
    const c = await caches.open(name);
    const hit = await c.match(req, opts);
    if (hit) return hit;
  }
  return undefined;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // one missing file must not break the install (and with it, push)
    await Promise.all(PRECACHE.map(u => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    // first install takes over at once; updates wait for the page's "Reload" prompt
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('fr-') && !k.startsWith(VERSION)).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;              // API, auth, CDN, fonts: browser default
  if (url.search.includes('code=') || url.search.includes('state=')) return;   // OAuth callback: never cache

  // pages: network first (always fresh when online), cached copy or offline page when not
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) { const c = await caches.open(RUNTIME); c.put(url.pathname, res.clone()); }
        return res;
      } catch (e) {
        return (await fromOwnCaches(url.pathname)) || (await fromOwnCaches('offline.html')) || Response.error();
      }
    })());
    return;
  }

  // a range request (the browser streaming a video) must reach the network untouched:
  // the Cache API cannot serve the 206 Partial Content it expects
  if (req.headers.has('range')) return;

  // the GIF backgrounds are far too big to keep in a cache: always straight from the network
  if (url.pathname.endsWith('.gif')) return;

  // same for the video backgrounds: megabytes each, and only one of them is ever in use
  if (/\.(mp4|webm|mov|m4v)$/i.test(url.pathname)) return;

  // our static files: serve from cache, refresh in the background (stale-while-revalidate)
  if (/\.(js|css|png|webp|svg|jpg|jpeg|mp3|wav|webmanifest|json|woff2?)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cached = await fromOwnCaches(req, { ignoreSearch: true });
      const network = fetch(req).then(async res => {
        if (res.ok && res.type === 'basic') { const c = await caches.open(RUNTIME); c.put(req, res.clone()); }
        return res;
      }).catch(() => null);
      return cached || (await network) || Response.error();
    })());
  }
});

/* ---------------- Web Push (cloud reminders) ---------------- */
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { body: event.data && event.data.text() }; }

  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A visible tab already fires the reminder itself (polling + sound): don't double up.
    if (wins.some(c => c.visibilityState === 'visible')) {
      wins.forEach(c => c.postMessage({ type: 'push-reminder', id: d.id }));
      return;
    }
    await self.registration.showNotification(d.title || '⏰ Reminder', {
      body: d.body || 'Your reminder just went off.',
      icon: ICON,
      badge: ICON,
      tag: d.id || 'reminder',          // same tag as the in-page notification => replaced, not duplicated
      renotify: true,
      requireInteraction: true,
      data: { url: d.url || './' }
    });
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow(url);
  })());
});
