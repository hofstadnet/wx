// Service worker: lar siden åpne uten dekning, også når mobilen har kastet fanen. Henter alltid fra nettet først, så
// en ny versjon brukes straks, og faller tilbake på siste lagrede kopi når nettet ikke svarer. Målingene (/api/)
// lagres aldri her; siden har sin egen siste liste i localStorage. Bare vanlige svar fra egen opprinnelse lagres, aldri
// en videresending til innloggingen.

// Adressene er relative til omfanget (mappen sw.js ligger i), så det samme virker på egen adresse og under en sti på en
// samlet side. Der deler flere sider opphav, så bare egne mellomlagre (PREFIX) ryddes, og bare egen sti håndteres.
const PREFIX = 'wx-shell-';
const CACHE = `${PREFIX}v28`;
const BASE = new URL('./', self.registration?.scope || self.location.href).pathname;
const SHELL = ['', 'app.js', 'card.js', 'camera.js', 'detail.js', 'accuracy.js', 'learn.js', 'lib.js', 'trace.js', 'wind.js', 'theme.js', 'sso.js', 'shell.js', 'style.css', 'camera.css', 'map-marks.css', 'icon.svg',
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

// Varsler i nettleseren (src/webpush.js): varselet er tomt, så teksten hentes fra Været med innloggingen. Svarer ikke
// Været (utløpt innlogging, ikke nett), vises en nøytral tekst, fordi nettleseren krever at noe vises.
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let m = { title: 'Flyvær', body: 'En av favorittene dine kan passe. Åpne Flyvær for å se hvilken dag.', url: 'flyvaer.html' };
    try {
      const r = await fetch(`${BASE}api/push/melding`, { credentials: 'include', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (r.ok) { const j = await r.json(); if (j && typeof j.title === 'string' && typeof j.body === 'string') m = { ...m, ...j }; }
    } catch { /* nøytral tekst */ }
    const url = /^[a-z0-9-]{1,40}\.html$/.test(m.url) ? m.url : 'flyvaer.html';
    await self.registration.showNotification(m.title.slice(0, 80), { body: m.body.slice(0, 300), tag: 'flyvaer-kvelden-for', icon: `${BASE}icon.svg`, data: { url: BASE + url } });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || `${BASE}flyvaer.html`;
  e.waitUntil((async () => {
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(c.url).pathname.startsWith(BASE) && 'focus' in c) { await c.navigate(url).catch(() => {}); return c.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});

