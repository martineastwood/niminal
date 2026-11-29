// Offline cache for niminal studio: pre-caches the engine (WASM, worker, worklet) and starter pieces so an iPad
// added to the Home Screen opens and makes sound without Wi-Fi.
const CACHE = 'niminal-studio-v1';

const PRECACHE = [
  '/studio/',
  '/favicon.svg',
  '/apple-touch-icon.png',
  '/studio-icon-192.png',
  '/studio-manifest.webmanifest',
  '/web/niminal_web.wasm',
  '/web/niminal.js',
  '/web/worker.js',
  '/web/playback-worklet.js',
  '/web/studio/house.nml',
  '/web/studio/ambient.nml',
  '/web/studio/kit.nml',
  '/web/studio/samples.nml',
  '/web/studio/blank.nml',
  '/web/examples/functions.nml',
  '/web/examples/kernels.nml',
  '/web/examples/acid.nml',
  '/web/examples/physical_models.nml',
  '/web/examples/modal.nml',
  '/web/examples/array_bank.nml',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.allSettled(PRECACHE.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Content-hashed Astro assets: cache-first for instant offline loads.
  if (url.pathname.startsWith('/_astro/')) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) cache.put(request, response.clone());
        return response;
      }),
    );
    return;
  }

  // Studio shell, WASM, workers, and starter pieces: network-first so updates land when online,
  // falling back to cache when offline.
  if (
    url.pathname === '/studio' ||
    url.pathname === '/studio/' ||
    url.pathname.startsWith('/web/') ||
    url.pathname === '/favicon.svg' ||
    url.pathname === '/studio-manifest.webmanifest'
  ) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        try {
          const response = await fetch(request);
          if (response.ok) cache.put(request, response.clone());
          return response;
        } catch {
          const hit = await cache.match(request);
          if (hit) return hit;
          if (request.mode === 'navigate') {
            const fallback = await cache.match('/studio/');
            if (fallback) return fallback;
          }
          throw new Error('Offline and not cached');
        }
      }),
    );
  }
});
