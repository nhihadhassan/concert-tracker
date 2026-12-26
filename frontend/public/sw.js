const CACHE_NAME = 'encore-shell-v5'
const SHELL = ['/', '/manifest.webmanifest', '/favicon.svg']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
  )))
  self.clients.claim()
})

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'encore-cache') return
  const files = new Set(event.data.files.filter((path) => path.startsWith('/assets/')))
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    // Drop what earlier releases left behind, then add whatever this one is still missing.
    for (const request of await cache.keys()) {
      const path = new URL(request.url).pathname
      if (path.startsWith('/assets/') && !files.has(path)) await cache.delete(request)
    }
    await Promise.all([...files].map(async (path) => {
      if (!await cache.match(path, { ignoreVary: true })) await cache.add(path).catch(() => undefined)
    }))
  }))
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/assets/list.json' || url.pathname === '/privacy.html' || url.pathname === '/terms.html') return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request)
      .then((response) => {
        if (response.ok && url.pathname === '/') {
          const copy = response.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put('/', copy))
        }
        return response
      })
      .catch(() => caches.match('/')))
    return
  }

  // These are our own public files, so a header such as "Vary: Origin" must not hide a saved copy.
  event.respondWith(caches.match(request, { ignoreVary: true }).then((cached) => {
    const fresh = fetch(request).then((response) => {
      if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()))
      return response
    })
    return cached ?? fresh
  }))
})
