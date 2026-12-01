const CACHE = 'yomi-v4';
const FONTS = 'yomi-fonts-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== FONTS).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/** Download a new deploy's scripts and styles before telling the page, so the switch is instant. */
async function prefetchAssets(html, cache) {
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(m => m[1]);
  await Promise.all(urls.map(async u => {
    if (await cache.match(u)) return;
    try {
      const res = await fetch(u);
      if (res.ok) await cache.put(u, res);
    } catch {}
  }));
}

/** Serve from cache at once; refresh the cached copy in the background. */
function staleWhileRevalidate(e, cacheName) {
  const network = fetch(e.request).then(res => {
    if (res.ok || res.type === 'opaque') {
      const copy = res.clone();
      caches.open(cacheName).then(c => c.put(e.request, copy));
    }
    return res;
  });
  e.respondWith(caches.match(e.request).then(cached => cached ?? network));
  e.waitUntil(network.catch(() => {}));
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Google Fonts: keep a local copy so text never waits for the network
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    staleWhileRevalidate(e, FONTS);
    return;
  }
  if (url.origin !== location.origin) return;

  // HTML navigation: show the cached app instantly, refresh the cache in the background
  if (e.request.mode === 'navigate') {
    const network = fetch(e.request).then(async res => {
      if (res.ok) {
        const fresh = await res.clone().text();
        const cache = await caches.open(CACHE);
        const old = await cache.match('/');
        const oldText = old ? await old.text() : null;
        if (oldText !== null && oldText !== fresh) {
          // A new deploy: fetch its files first, then switch the cached page and tell the app
          await prefetchAssets(fresh, cache);
          await cache.put('/', res.clone());
          const clients = await self.clients.matchAll({ type: 'window' });
          clients.forEach(c => c.postMessage({ type: 'yomi-new-version' }));
        } else {
          await cache.put('/', res.clone());
        }
      }
      return res;
    });
    e.respondWith(
      caches.match('/').then(cached => cached ?? network.catch(() => Response.error()))
    );
    e.waitUntil(network.catch(() => {}));
    return;
  }

  // Hashed assets (/assets/...): cache first, immutable
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(e.request).then(cached =>
        cached ?? fetch(e.request).then(res => {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, copy));
          return res;
        })
      )
    );
    return;
  }

  // Everything else (logos, icons, manifest): instant from cache, refreshed in the background
  staleWhileRevalidate(e, CACHE);
});
