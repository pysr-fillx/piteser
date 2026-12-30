// Retire the previous paired app's cache-first worker. Browsers check this URL
// for updates even when the cached app is still handling the first navigation.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      const names = await caches.keys()
      await Promise.all(
        names
          .filter((name) => /^piteser-[0-9a-f]{12}$/.test(name))
          .map((name) => caches.delete(name)),
      )
      await self.registration.unregister()
    })(),
  )
})
