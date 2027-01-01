// Kartet som kort på «I dag» på den samlede siden (hofstadnet/app, docs/produkt.md, kort med kind «map»). Skallet
// laster denne fila fra /vaeret/ og kaller mount(boks, { ids }) med favorittene fra kortet.
//
// - Samme bakgrunnskart, zoom, fullskjerm og vindmerker som kartet i Været (map.js, map-marks.css). Ikke et eget kart.
// - Favorittene og stasjonene rundt dem, med vinden nå. Alt hentes fra API-et her, med samme synlighet som ellers.
// - Et trykk på en stasjon åpner den i vinduet oppå siden (overlay.js), som fra kortet med favorittene.
// - Hentes på nytt hvert minutt mens siden er synlig, og stopper når kortet tas bort.

import { el, get } from './lib.js';
import { baseMap, markerEl } from './map.js';
import { setSources } from './wind.js';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HERE = new URL('./', import.meta.url).pathname;
const BASE = HERE === '/' ? '' : HERE;
const MAX_NEAR = 40;
const EVERY_MS = 60e3;

let css = null;
function styles() {
  css ??= Promise.all(['vendor/leaflet/leaflet.css', 'map-marks.css', 'mapcard.css'].map((f) => new Promise((done) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${HERE}${f}`;
    link.addEventListener('load', () => done(), { once: true });
    link.addEventListener('error', () => done(), { once: true });
    document.head.append(link);
  })));
  return css;
}

let sources = null;
const loadSources = () => (sources ??= get(`${BASE}api/v1/sources`).then((r) => { if (Array.isArray(r?.sources)) setSources(r.sources); }).catch(() => { sources = null; }));

const km = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371;
};

/**
 * Stasjonene på kortet: favorittene, og de nærmeste andre innenfor utsnittet rundt dem (høyst MAX_NEAR). Gir
 * { favs, near }. Stasjoner uten posisjon tas ikke med.
 */
export function pickStations(list, ids, max = MAX_NEAR) {
  const ok = (s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon);
  const byId = new Map(list.filter(ok).map((s) => [s.id, s]));
  const favs = ids.map((id) => byId.get(id)).filter(Boolean);
  if (!favs.length) return { favs, near: [] };
  const lat = favs.map((s) => s.lat), lon = favs.map((s) => s.lon);
  const pad = 0.25;
  const box = { s: Math.min(...lat) - pad, n: Math.max(...lat) + pad, w: Math.min(...lon) - pad * 2, e: Math.max(...lon) + pad * 2 };
  const mid = { lat: (box.s + box.n) / 2, lon: (box.w + box.e) / 2 };
  const fav = new Set(favs.map((s) => s.id));
  const near = [...byId.values()]
    .filter((s) => !fav.has(s.id) && s.lat >= box.s && s.lat <= box.n && s.lon >= box.w && s.lon <= box.e)
    .sort((a, b) => km(mid, a) - km(mid, b))
    .slice(0, max);
  return { favs, near };
}

/** Lager kartet i box. opts.ids: favorittene (id-er fra kortet). Gir en funksjon som stopper oppdateringen. */
export async function mount(box, { ids = [] } = {}) {
  const want = [...new Set(ids.filter((x) => typeof x === 'string' && ID.test(x)))].slice(0, 20);
  box.classList.add('wxmc');
  const wrap = el('div', 'wxmc-wrap');
  const div = el('div', 'wxmc-map');
  div.setAttribute('role', 'region');
  div.setAttribute('aria-label', 'Kart med favorittene og vinden nå');
  const credit = el('p', 'map-credit');
  wrap.append(div, credit);
  box.replaceChildren(wrap);
  await styles();
  const [{ L, map }] = await Promise.all([baseMap(div), loadSources()]);
  const layer = L.layerGroup().addTo(map);
  let fitted = false;
  let timer = 0;
  const viewer = import('./overlay.js').catch(() => null);

  const openStation = async (s) => {
    const href = `${BASE}#/stasjon/${encodeURIComponent(s.id)}`;
    const mod = await viewer;
    if (!(await mod?.open({ kind: 'station', id: s.id, href }))) location.href = href;
  };

  const draw = (list) => {
    const { favs, near } = pickStations(list, want);
    layer.clearLayers();
    for (const [s, fav] of [...near.map((s) => [s, false]), ...favs.map((s) => [s, true])]) {
      const mk = markerEl(s);
      if (fav) mk.classList.add('wxmc-fav');
      const m = L.marker([s.lat, s.lon], { icon: L.divIcon({ html: mk, className: 'mk-wrap', iconSize: [40, 40], iconAnchor: [20, 20] }), keyboard: true, riseOnHover: true, zIndexOffset: fav ? 1000 : 0 });
      m.on('click', () => openStation(s));
      m.on('add', () => { const e = m.getElement(); if (e) { e.setAttribute('aria-label', s.name || 'Stasjon'); e.setAttribute('role', 'button'); } });
      m.addTo(layer);
    }
    if (!fitted && favs.length) {
      fitted = true;
      if (favs.length === 1) map.setView([favs[0].lat, favs[0].lon], 10);
      else map.fitBounds(L.latLngBounds(favs.map((s) => [s.lat, s.lon])), { padding: [40, 40], maxZoom: 11 });
    }
    box.dataset.count = String(favs.length + near.length);
  };

  const load = async () => {
    if (!box.isConnected) { clearInterval(timer); map.remove(); return; }
    if (document.visibilityState !== 'visible') return;
    try { draw(await get(`${BASE}api/v1/stations`, { revalidate: true })); } catch { /* beholder det som vises */ }
  };
  if (!fitted) map.setView([64, 12], 4);
  await load();
  timer = setInterval(load, EVERY_MS);
  return () => { clearInterval(timer); map.remove(); };
}
