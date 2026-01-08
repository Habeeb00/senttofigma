const CACHE_NAME = 'send-to-figma-v2';
const ASSETS = [
    '/',
    '/index.html',
    '/style.css',
    '/main.js'
];

// Install
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
    );
    self.skipWaiting();
});

// Activate
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        )
    );
    self.clients.claim();
});

// Fetch
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Handle share target POST
    if (event.request.method === 'POST' && url.pathname === '/') {
        event.respondWith(Response.redirect('/?shared=true'));
        event.waitUntil(handleShare(event.request));
        return;
    }

    // Network first, fallback to cache
    event.respondWith(
        fetch(event.request)
            .then((response) => {
                const clone = response.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                return response;
            })
            .catch(() => caches.match(event.request))
    );
});

// Handle shared files
async function handleShare(request) {
    const formData = await request.formData();
    const files = formData.getAll('media');

    if (files.length > 0) {
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
            client.postMessage({ type: 'shared-files', files });
        }
    }
}
