/* Service worker: ให้แอปเปิดได้เร็วและใช้ออฟไลน์ได้
   - ไฟล์แอป: แสดงจากแคชทันที แล้วอัปเดตเบื้องหลัง (stale-while-revalidate)
   - ข้อมูล (data/): ดึงจากเน็ตก่อน ถ้าไม่ได้ใช้ข้อมูลล่าสุดที่เก็บไว้ (network-first)
   - ฟอนต์ Google: เก็บแคชครั้งแรกแล้วใช้ต่อ */
const VERSION = 'v1';
const SHELL = `shell-${VERSION}`, DATA = 'data', FONTS = 'fonts';
const ASSETS = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(Promise.all([
    caches.open(SHELL).then(c => c.addAll(ASSETS)),
    // เก็บข้อมูลล่าสุดไว้ตั้งแต่ครั้งแรก เพื่อให้เปิดแบบออฟไลน์ได้ทันที
    caches.open(DATA).then(c => fetch('./data/latest.json', { cache: 'no-store' })
      .then(r => r.ok && c.put(new URL('./data/latest.json', self.location).pathname, r))).catch(() => {})
  ]).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k.startsWith('shell-') && k !== SHELL).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === location.origin && url.pathname.includes('/data/')) {
    e.respondWith((async () => {
      const cache = await caches.open(DATA);
      try {
        const res = await fetch(req);
        if (res.ok) cache.put(url.pathname, res.clone());
        return res;
      } catch (err) {
        const hit = await cache.match(url.pathname);
        if (hit) return hit;
        throw err;
      }
    })());
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONTS).then(async cache => {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    }));
    return;
  }

  if (url.origin === location.origin) {
    e.respondWith(caches.open(SHELL).then(async cache => {
      const key = req.mode === 'navigate' ? './index.html' : req;
      const hit = await cache.match(key, { ignoreSearch: true });
      const net = fetch(req).then(res => {
        if (res.ok) cache.put(key, res.clone());
        return res;
      }).catch(() => hit);
      return hit || net;
    }));
  }
});
