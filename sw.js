const CACHE = 'wait-v14';
const ASSETS = ['./', './index.html', './games.js', './charades-art.js', './family.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Notify on every detected change — the page's toast is idempotent
// (single #update-toast element), so repeats are harmless. The old
// once-per-SW-session flag silently swallowed later updates.
function notifyClients() {
  self.clients.matchAll({ type: 'window' }).then(clients => {
    clients.forEach(c => c.postMessage({ type: 'content-updated' }));
  });
}

// Compare two responses by content-length + last-modified + etag
function hasChanged(cached, fresh) {
  if (!cached) return false; // first fetch, not an "update"
  return ['content-length', 'last-modified', 'etag']
    .some(h => cached.headers.get(h) !== fresh.headers.get(h));
}

// Conditional revalidation (2026-12-07): ask the server "changed since the
// copy I have?" using the CACHED copy's own validators, so an unchanged file
// costs a 304 with no body instead of a full download. The headers are set by
// hand and the HTTP cache is bypassed (no-store), so fetch hands us the 304
// itself and the browser's HTTP cache can't poison anything (see below).
// A server that ignores the headers just answers 200, which works as before.
function revalidate(request, cached) {
  const headers = new Headers();
  if (cached) {
    const etag = cached.headers.get('etag');
    const mod = cached.headers.get('last-modified');
    if (etag) headers.set('If-None-Match', etag);
    if (mod) headers.set('If-Modified-Since', mod);
  }
  return fetch(request.url, { headers, cache: 'no-store', credentials: 'same-origin' });
}

self.addEventListener('fetch', e => {
  // Only handle this app's own files. A page's fetch events fire for EVERY
  // URL it requests, not just ones under the SW scope — without this the
  // authenticated /while-we-wait-family/ fetch was cached here (Cache match
  // ignores the Authorization header) and served stale, even after a lock.
  // family.js keeps its own offline copy; let it talk to the network.
  if (!e.request.url.startsWith(self.registration.scope)) return;
  // Navigations: NETWORK-FIRST. The old always-cached-first behavior could get
  // permanently stuck: revalidation went through the browser HTTP cache (no
  // Cache-Control headers from the server), a stale copy compared "unchanged"
  // and got written back into this cache — poisoning it. A page reload then
  // served the stale copy forever. Online navigations now always hit the
  // network; the cache is only the offline fallback.
  // Still network-first, but conditional: a 304 means our copy is current.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      caches.open(CACHE).then(cache => cache.match(e.request).then(cached =>
        revalidate(e.request, cached)
          .then(response => {
            if (response.status === 304 && cached) return cached;
            if (response.ok) cache.put(e.request, response.clone());
            return response;
          })
          .catch(() => cached)
      ))
    );
    return;
  }
  e.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(e.request).then(cached => {
        // cache:'no-store' — the browser's HTTP cache can otherwise serve a
        // stale copy here, making hasChanged() see identical headers and
        // silently miss real updates.
        // Update-probe fetches from the manual "Check for updates" button
        // (?ck= param) must not be served from or written into the cache.
        const isProbe = new URL(e.request.url).searchParams.has('ck');
        if (isProbe) return fetch(e.request, {cache:'no-store'});
        const fetchPromise = revalidate(e.request, cached).then(response => {
          if (response.status === 304 && cached) return cached; // unchanged
          if (response.ok) {
            if (hasChanged(cached, response)) notifyClients();
            cache.put(e.request, response.clone());
          }
          return response;
        }).catch(() => cached);

        return cached || fetchPromise;
      })
    )
  );
});

// Allow the page to tell us to skip waiting
self.addEventListener('message', e => {
  if (e.data === 'skip-waiting') self.skipWaiting();
});
