// Overgangen til den samlede siden (docs/flytting.md og beslutning 0002 i hofstadnet/app). Når APP_REDIRECT er satt
// (navnet på delen, «vaeret»), sender wx.hofstad.net sidene videre til samme sti under app.hofstad.net/vaeret/.
// Å ta bort APP_REDIRECT i wrangler.jsonc og publisere setter alt tilbake.
//
// Aldri videre: API-et (også token-API, MCP og innloggingen), mottak og helsesjekken, /cdn-cgi/, sidene som bare
// brukes her (stasjoner, tokener, drift), filer (skript, stilark, bilder) og forespørsler fra
// den samlede siden selv (overskriften X-HN-App over bindingen). /sw.js svarer med en service worker som tømmer egne
// mellomlagre og avregistrerer seg, så en gammel kopi på wx.hofstad.net ikke viser siden fra lageret i stedet.

export const APP_HEADER = 'X-HN-App';

const KEEP = [/^\/api\//, /^\/ingest(\/|$)/, /^\/health$/, /^\/cdn-cgi\//];
// Sidene som bare brukes på egen adresse (ownSiteOnly i public/lib.js): administrasjon, tokener og drift, og Admin og
// Tokener i Konto (den samlede siden slipper ikke gjennom /api/konto/admin og /api/konto/tokens)
const OWN_PAGES = /^\/(?:(stasjoner|tokener|status)(\.html)?|konto\/(admin|tokener))$/;
// Bare sider sendes videre (uten filendelse eller .html). Skript, stilark, bilder og skrifter hentes fortsatt her, så
// sidene som blir på egen adresse, virker.
const PAGE = /^\/(?:[^.]*|[^/]+\.html)$/;

/** Adressen på den samlede siden, eller null når overgangen ikke er slått på. */
export function appBase(env) {
  const part = String(env.APP_REDIRECT || '').trim();
  const origin = String(env.APP_ORIGINS || '').split(',')[0].trim();
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(part) || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) return null;
  return `${origin}/${part}`;
}

/** 302 til den samlede siden, en service worker som rydder, eller null når forespørselen behandles som før. */
export function appRedirect(req, env) {
  const base = appBase(env);
  if (!base || req.headers.get(APP_HEADER)) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  const url = new URL(req.url);
  if (url.pathname === '/sw.js') return new Response(KILL_SW, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (KEEP.some((r) => r.test(url.pathname)) || OWN_PAGES.test(url.pathname) || !PAGE.test(url.pathname)) return null;
  return new Response(null, { status: 302, headers: { Location: `${base}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' } });
}

export const KILL_SW = `// Været har flyttet til den samlede siden. Denne service workeren tømmer sine egne mellomlagre og avregistrerer seg.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('wx-')) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
})()));
`;
