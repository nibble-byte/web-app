// The build script replaces these values with an immutable build-specific cache
// name and the exact paths emitted by Vite. Never cache API or authenticated data.
const CACHE_NAME = '__CACHE_NAME__'
const PRECACHE_URLS = __PRECACHE_URLS__
const CACHE_PREFIX = 'nibble-byte-shell-'
const APP_ROUTES = new Set(['/', '/weather', '/weather/'])
const assets = new Set(PRECACHE_URLS)

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME)
    // Install atomically; a failed download doesn't activate an incomplete shell.
    await cache.addAll(PRECACHE_URLS.map(url => new Request(new URL(url, self.location.origin), { cache: 'reload', redirect: 'error' })))
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await Promise.all((await caches.keys())
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

// Keep the HTML and hashed assets from the same release. A new worker waits for
// old tabs to close; the browser checks for updates when the app is opened again.
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  const isNavigation = request.mode === 'navigate'
  if (isNavigation ? !APP_ROUTES.has(url.pathname) : !assets.has(url.pathname) || url.search) return

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME)
    const path = isNavigation ? '/index.html' : url.pathname
    return (await cache.match(new URL(path, self.location.origin))) ?? fetch(request)
  })())
})
