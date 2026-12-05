// Service Worker: يجعل التطبيق يعمل دون اتصال بعد أول تحميل. لا يخزّن /api أبداً (بيانات مرضى).
const VERSION = 'v3';
const SHELL = `station-shell-${VERSION}`;
const RUNTIME = `station-rt-${VERSION}`;
const SHELL_URLS = ['/', '/index.html', '/styles.css', '/lib/station.js', '/lib/validation.js', '/lib/ble-parsers.js', '/manifest.webmanifest', '/icon.svg',
  '/vendor/fontawesome/css/all.min.css', '/vendor/fontawesome/webfonts/fa-solid-900.woff2', '/vendor/fontawesome/webfonts/fa-regular-400.woff2', '/vendor/fontawesome/webfonts/fa-brands-400.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_URLS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => ![SHELL, RUNTIME].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(req);
  const network = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

// ملفات التطبيق: الشبكة أولاً كي يصل التحديث فور نشره، والمخزَّن عند انقطاع الاتصال فقط.
async function networkFirst(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return (await cache.match(req)) || Response.error();
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.startsWith('/api/')) return; // شبكة فقط

  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(() => caches.match('/index.html')));
    return;
  }
  // خطوط وأيقونات CDN: ثابتة بنسخ محددة فلا بأس بالمخزَّن أولاً
  e.respondWith(url.origin === location.origin ? networkFirst(req) : staleWhileRevalidate(req, RUNTIME));
});
