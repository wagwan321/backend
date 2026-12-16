// Keeps the app itself on the device, so the till opens with no internet. Shop data is never cached here.
const CACHE = 'envision-shop-1';

async function store() {
  const cache = await caches.open(CACHE);
  const page = await fetch('/', { cache: 'no-store' });
  if (!page.ok) return;
  const html = await page.clone().text();
  const js = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(m => m[1]);
  // Fonts are named inside the stylesheets.
  const css = await Promise.all(js.filter(u => u.endsWith('.css')).map(u => fetch(u).then(r => r.text())));
  const fonts = css.flatMap(c => [...c.matchAll(/url\((\/assets\/[^)]+\.woff2)\)/g)].map(m => m[1]));
  const wanted = [...new Set([...js, ...fonts, '/logo-ev.png'])];
  await Promise.all(wanted.map(async u => { if (!(await cache.match(u))) await cache.add(u); }));
  await cache.put('/', page);
  for (const r of await cache.keys()) { const { pathname } = new URL(r.url); if (pathname.startsWith('/assets/') && !wanted.includes(pathname)) await cache.delete(r); }
}

self.addEventListener('install', e => e.waitUntil(store().then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    // Newest version when online; the saved one after 3 seconds or when offline.
    e.respondWith((async () => {
      const saved = await caches.match('/');
      const fresh = fetch(e.request).then(r => { if (r.ok) e.waitUntil(store().catch(() => {})); return r; });
      if (!saved) return fresh;
      fresh.catch(() => {});
      return Promise.race([fresh.catch(() => saved), new Promise(done => setTimeout(() => done(saved), 3000))]);
    })());
  } else e.respondWith(caches.match(e.request).then(hit => hit ?? fetch(e.request)));
});
