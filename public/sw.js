// Service worker: lar siden åpne uten dekning, også når mobilen har kastet fanen. Henter alltid fra nettet først, så
// en ny versjon brukes straks, og faller tilbake på siste lagrede kopi når nettet ikke svarer. Målingene (/api/)
// lagres aldri her; siden har sin egen siste liste i localStorage. Bare vanlige svar fra egen opprinnelse lagres, aldri
// en videresending til innloggingen.

// Adressene er relative til omfanget (mappen sw.js ligger i), så det samme virker på egen adresse og under en sti på en
// samlet side. Der deler flere sider opphav, så bare egne mellomlagre (PREFIX) ryddes, og bare egen sti håndteres.
const PREFIX = 'wx-shell-';
const CACHE = `${PREFIX}v25`;
const BASE = new URL('./', self.registration?.scope || self.location.href).pathname;
const SHELL = ['', 'app.js', 'card.js', 'camera.js', 'detail.js', 'learn.js', 'lib.js', 'trace.js', 'wind.js', 'theme.js', 'sso.js', 'shell.js', 'style.css', 'icon.svg',
  'vendor/fonts/fonts.css', 'map.js', 'notamtime.js', 'table.js', 'sync.js', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css'].map((p) => BASE + p);
const TIMEOUT_MS = 6000;

const storable = (r) => r && r.ok && r.type === 'basic' && !r.redirected;

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(SHELL.map(async (u) => {
      try { const r = await fetch(u, { cache: 'no-store', redirect: 'manual' }); if (storable(r)) await c.put(u, r); } catch { /* neste besøk prøver igjen */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function networkFirst(req) {
  const url = new URL(req.url);
  const key = req.mode === 'navigate' && (url.pathname === BASE || url.pathname === `${BASE}index.html`) ? BASE : url.pathname + url.search;
  const c = await caches.open(CACHE);
  try {
    const r = await fetch(req, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (storable(r)) await c.put(key, r.clone());
    return r;
  } catch (err) {
    const hit = (await c.match(key)) || (req.mode === 'navigate' ? await c.match(BASE) : null);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(BASE) || url.pathname.startsWith(`${BASE}api/`)
    || url.pathname.startsWith('/cdn-cgi/')) return;
  e.respondWith(networkFirst(req));
});
