// Injected at build time. Only the exact public assets ever enter Cache Storage.
declare const assets: string[]
declare const cacheName: string
const worker = globalThis as unknown as ServiceWorkerGlobalScope
worker.addEventListener('install', (event) => {
  // A failed download must leave the previous app usable.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      try {
        await cache.addAll(assets.map((path) => new Request(path, { cache: 'reload' })))
      } catch (error) {
        // Remove an aborted installation before selecting a fallback for a
        // second tab. Never retain a partial shell in place of a usable one.
        await caches.delete(cacheName)
        throw error
      }
    })(),
  )
})
worker.addEventListener('message', (event) => {
  if (event.data?.type === 'APPLY_UPDATE') event.waitUntil(worker.skipWaiting())
})
worker.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const open = await worker.clients.matchAll({ includeUncontrolled: true, type: 'window' })
      // A second open window might still need an older lazy-loaded chunk.
      const old = (await caches.keys()).filter(
        (key) => /^piteser-[0-9a-f]{12}$/.test(key) && key !== cacheName,
      )
      if (open.length > 1) old.pop()
      await Promise.all(old.map((key) => caches.delete(key)))
      await worker.clients.claim()
    })(),
  )
})
worker.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== worker.location.origin || url.search) return
  if (!assets.includes(url.pathname)) {
    if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(url.pathname)) {
      event.respondWith(caches.match(request).then((found) => found ?? fetch(request)))
    }
    return
  }
  event.respondWith(
    (async () => {
      const match = await (await caches.open(cacheName)).match(request)
      return match ?? fetch(request)
    })(),
  )
})
worker.addEventListener('push', (event) => {
  const tag = event.data?.json()?.tag
  const approval = tag === 'piteser-approval'
  const board = tag === 'piteser-board'
  const mention = tag === 'piteser-mention'
  const digest = tag === 'piteser-digest'
  let body = 'A reply is ready.'
  if (approval) body = 'A request needs your approval.'
  if (mention) body = 'A Slack request needs review.'
  if (board) body = 'A discussion is complete.'
  if (digest) body = 'Your morning digest is ready.'
  if (tag === 'piteser-test') body = 'Notifications are on.'
  event.waitUntil(
    worker.registration.showNotification('Piteser', {
      icon: '/icon-192.png',
      body,
      tag: typeof tag === 'string' ? tag : 'piteser',
      data: { approval, board, mention, digest },
    }),
  )
})
worker.addEventListener('notificationclick', (event) => {
  const data = event.notification.data
  const target = data?.digest
    ? 'inbox'
    : data?.mention
      ? 'brief'
      : data?.board
        ? 'board'
        : data?.approval
          ? 'approvals'
          : 'latest'
  event.notification.close()
  event.waitUntil(
    (async () => {
      const clients = await worker.clients.matchAll({ type: 'window' })
      const current = clients[0]
      if (current) {
        await current.focus()
        current.postMessage({ open: target })
      } else await worker.clients.openWindow('/#' + target)
    })(),
  )
})
