// Run once per service worker activation, after replacing the worker that used this cache.
self.addEventListener('activate', (event) => {
  event.waitUntil(self.caches.delete('supabase-rest').catch(() => {}));
});
