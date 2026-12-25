// Keeps the pages and code of matches that were opened, so the last scorecard
// still opens offline. Live data never goes through here.
const CACHE = 'krikbuzz-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const save = async (request, response) => {
  if (response.ok) (await caches.open(CACHE)).put(request, response.clone());
  return response;
};

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/_next/static/')) {
    // These file names change with their content.
    event.respondWith(
      caches.match(request).then((hit) => hit ?? fetch(request).then((r) => save(request, r))),
    );
  } else if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((r) => save(request, r))
        .catch(async () => (await caches.match(request)) ?? Response.error()),
    );
  }
});
