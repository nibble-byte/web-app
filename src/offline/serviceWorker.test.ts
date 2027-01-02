import template from './service-worker.js?raw'

const origin = 'https://nibble-byte.com'
const name = 'nibble-byte-shell-current'
const paths = ['/index.html', '/assets/app-hash.js', '/assets/weather.woff2']
const source = template
  .replace('__CACHE_NAME__', name).replace('__PRECACHE_URLS__', JSON.stringify(paths))

const worker = () => {
  type WorkerEvent = {
    waitUntil?: (promise: Promise<unknown>) => void
    request?: { url: string; method: string; mode: string }
    respondWith?: (promise: Promise<Response>) => void
  }
  const listeners = new Map<string, (event: WorkerEvent) => void>()
  const cache = {
    addAll: vi.fn<(_requests: Request[]) => Promise<void>>(async () => {}),
    match: vi.fn(async (url: URL) => paths.includes(url.pathname) ? new Response(url.pathname) : undefined),
  }
  const caches = {
    open: vi.fn(async () => cache),
    keys: vi.fn(async () => [name, 'nibble-byte-shell-old', 'unrelated-cache']),
    delete: vi.fn(async () => true),
  }
  const claim = vi.fn(async () => {})
  const fetch = vi.fn(async () => new Response('network'))
  // Execute the exact worker source with a fake service-worker global, not a
  // duplicate implementation of its cache logic.
  const self = { location: { origin }, clients: { claim }, addEventListener: (type: string, cb: (event: WorkerEvent) => void) => listeners.set(type, cb) }
  new Function('self', 'caches', 'fetch', 'URL', 'Request', source)(self, caches, fetch, URL, Request)
  const lifecycle = async (type: string) => {
    let pending: Promise<unknown> | undefined
    listeners.get(type)!({ waitUntil: (promise: Promise<unknown>) => { pending = promise } })
    await pending
  }
  const request = (path: string, mode = 'cors', method = 'GET') => {
    let response: Promise<Response> | undefined
    listeners.get('fetch')!({
      request: { url: new URL(path, origin).href, method, mode },
      respondWith: (promise: Promise<Response>) => { response = promise },
    })
    return response
  }
  return { cache, caches, claim, fetch, lifecycle, request }
}

describe('offline shell worker', () => {
  it('precaches all versioned assets at installation and only deletes its own old caches', async () => {
    const w = worker()
    await w.lifecycle('install')
    const requests = w.cache.addAll.mock.calls[0][0] as Request[]
    expect(requests.map(request => new URL(request.url).pathname)).toEqual(paths)
    expect(requests.every(request => request.cache === 'reload' && request.redirect === 'error')).toBe(true)
    await w.lifecycle('activate')
    expect(w.caches.delete).toHaveBeenCalledExactlyOnceWith('nibble-byte-shell-old')
    expect(w.claim).toHaveBeenCalledTimes(1)
  })

  it('reopens the weather route from the same cached build with no network', async () => {
    const w = worker()
    expect(await (await w.request('/weather', 'navigate'))!.text()).toBe('/index.html')
    expect(await (await w.request('/', 'navigate'))!.text()).toBe('/index.html')
    expect(await (await w.request('/assets/app-hash.js'))!.text()).toBe('/assets/app-hash.js')
    expect(await (await w.request('/assets/weather.woff2'))!.text()).toBe('/assets/weather.woff2')
    expect(w.fetch).not.toHaveBeenCalled()
  })

  it('never intercepts external weather APIs, auth, arbitrary assets or non-GET requests', () => {
    const w = worker()
    expect(w.request('https://api.open-meteo.com/v1/forecast')).toBeUndefined()
    expect(w.request('/api/auth/me')).toBeUndefined()
    expect(w.request('/unknown', 'navigate')).toBeUndefined()
    expect(w.request('/assets/old-hash.js')).toBeUndefined()
    expect(w.request('/assets/app-hash.js?private=1')).toBeUndefined()
    expect(w.request('/weather', 'navigate', 'POST')).toBeUndefined()
    expect(w.cache.match).not.toHaveBeenCalled()
  })

  it('fails installation if the shell cannot be downloaded', async () => {
    const w = worker()
    w.cache.addAll.mockRejectedValueOnce(new Error('offline'))
    await expect(w.lifecycle('install')).rejects.toThrow('offline')
    expect(w.claim).not.toHaveBeenCalled()
  })
})
