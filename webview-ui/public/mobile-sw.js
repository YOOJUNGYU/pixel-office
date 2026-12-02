// Never store session data or pairing responses. Only the installation shell is cached.
const shell = 'pixel-mobile-' + (new URL(self.location.href).searchParams.get('v') || 'dev');
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(shell);
      const page = await fetch('/', { cache: 'reload' });
      if (!page.ok) throw new Error('Mobile shell unavailable');
      const html = await page.clone().text();
      const urls = [...html.matchAll(/(?:href|src)="([^"#]+)"/g)]
        .map((m) => new URL(m[1], self.location.origin))
        .filter((u) => u.origin === self.location.origin);
      await cache.addAll(urls.map((u) => u.href));
      await cache.put('/', page);
      await self.skipWaiting();
    })(),
  );
});
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith('pixel-mobile-') && k !== shell) await caches.delete(k);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (e.request.mode === 'navigate' && url.pathname === '/') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
  } else if (/^\/(assets|icons|fonts)\//.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});
self.addEventListener('push', (e) => {
  const { id, label, eventId, kind = 'done', title, folder, detail } = e.data?.json() || {};
  const ko = navigator.language.toLowerCase().startsWith('ko');
  const head = [label || (ko ? '세션' : 'Session'), folder].filter(Boolean).join(' · ');
  const verb = kind === 'waiting'
    ? (ko ? '응답을 기다립니다' : 'Waiting for you')
    : kind === 'error'
      ? (ko ? '오류로 멈췄습니다' : 'Stopped on an error')
      : (ko ? '작업 완료' : 'Finished');
  // Title: the session's name (else its label); body: who + what happened, then what it said.
  const heading = kind === 'test' ? 'Pixel Office' : title || head;
  const body = kind === 'test'
    ? (ko ? '세션 알림이 켜졌습니다.' : 'Session alerts are on.')
    : [(title ? head + ' — ' : '') + verb, detail].filter(Boolean).join('\n');
  e.waitUntil(
    self.registration.showNotification(heading, {
      body,
      icon: '/icons/icon-192.png',
      tag: eventId || 'session-' + id,
      data: { id },
    }),
  );
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL('/', self.location.origin);
  if (e.notification.data?.id)
    url.searchParams.set('transcript', 'usage:' + e.notification.data.id);
  e.waitUntil(
    (async () => {
      const windows = await clients.matchAll({ type: 'window' });
      if (windows[0]) {
        const w = await windows[0].navigate(url.href);
        if (w) return w.focus();
      }
      return clients.openWindow(url.href);
    })(),
  );
});
