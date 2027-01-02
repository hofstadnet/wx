// Kartet som kort på «I dag» på den samlede siden (hofstadnet/app, docs/produkt.md, kort med kind «map»). Skallet
// laster denne fila fra /vaeret/ og kaller mount(boks, { ids }) med favorittene fra kortet.
//
// - Samme bakgrunnskart, zoom, fullskjerm og vindmerker som kartet i Været (map.js, map-marks.css). Ikke et eget kart.
// - Favorittene og alle de andre stasjonene i utsnittet, som på kartet i Været: tegnes på nytt når kartet flyttes eller
//   zoomes, og tynnes ut på samme måte der det er tett (thinMarks). Favorittene har en ring og vises først. Alt hentes
//   fra API-et her, med samme synlighet som ellers.
// - Et trykk på en stasjon åpner den i vinduet oppå siden (overlay.js), som fra kortet med favorittene.
// - Hentes på nytt hvert minutt mens siden er synlig, og stopper når kortet tas bort.

import { el, get } from './lib.js';
import { baseMap, markerEl, rank, thinMarks } from './map.js';
import { setSources, mergePlaces } from './wind.js';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HERE = new URL('./', import.meta.url).pathname;
const BASE = HERE === '/' ? '' : HERE;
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
const FAR_KM = 60;

/** Om posisjonen er så langt fra alle favorittene (over FAR_KM) at kartet heller skal starte der (på ferie). */
export const farFrom = (here, favs) => !!here && favs.length > 0 && favs.every((s) => km(here, s) > FAR_KM);

/**
 * Stasjonene på kortet: favorittene først, så alle de andre med posisjon, sortert som på kartet i Været (rank i
 * map.js), så tynningen der (thinMarks) beholder de viktigste når det er tett. Et sted med flere målere er ett merke
 * med de andre i also, og er favoritt når en av målerne er det. Gir { favs, rest }.
 */
export function orderStations(list, ids, order = rank) {
  const ok = (s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon);
  // Målere på samme sted (place) blir ett merke med de andre i also, som på kartet i Været (mergePlaces)
  const merged = mergePlaces(list.filter(ok));
  const byId = new Map();
  for (const s of merged) for (const o of [s, ...(s.also || [])]) byId.set(o.id, s);
  const favs = [...new Set(ids.map((id) => byId.get(id)).filter(Boolean))];
  const fav = new Set(favs.map((s) => s.id));
  const rest = merged.filter((s) => !fav.has(s.id)).map((s) => [order(s), s]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  return { favs, rest };
}

/** Lager kartet i box. opts.ids: favorittene (id-er fra kortet). Gir en funksjon som stopper oppdateringen. */
export async function mount(box, { ids = [] } = {}) {
  const want = [...new Set(ids.filter((x) => typeof x === 'string' && ID.test(x)))].slice(0, 20);
  box.classList.add('wxmc');
  const wrap = el('div', 'wxmc-wrap');
  const div = el('div', 'wxmc-map');
  div.setAttribute('role', 'region');
  div.setAttribute('aria-label', 'Kart med favorittene, stasjonene rundt og vinden nå');
  const credit = el('p', 'map-credit');
  wrap.append(div, credit);
  box.replaceChildren(wrap);
  await styles();
  const [{ L, map }] = await Promise.all([baseMap(div), loadSources()]);
  const layer = L.layerGroup().addTo(map);
  let fitted = false;
  let timer = 0;
  const viewer = import('./overlay.js').catch(() => null);

  // Et trykk på et merke viser det lille kortet over kartet (mini i overlay.js), med en fane per måler når stedet har
  // flere, som kortet på kartet i Været. «Graf, kamera og mer» åpner det store vinduet for måleren som vises.
  const hrefOf = (id) => `${BASE}#/stasjon/${encodeURIComponent(id)}`;
  let sheet = null;
  const closeSheet = () => { sheet?.remove(); sheet = null; };
  const openBig = async (members, i) => {
    const first = members[i] || members[0];
    const others = members.filter((o) => o !== first).map((o) => ({ id: o.id, href: hrefOf(o.id) }));
    const mod = await viewer;
    if (!(await mod?.open({ kind: 'station', id: first.id, href: hrefOf(first.id), others }))) location.href = hrefOf(first.id);
  };
  const openStation = async (s) => {
    const members = [s, ...(s.also || [])].map(({ also, placeName: _p, ...o }) => o);
    const mod = await viewer;
    if (!mod?.mini) { openBig(members, 0); return; }
    const next = await mod.mini(members, { onMore: (i) => openBig(members, i), onClose: closeSheet });
    closeSheet();
    sheet = next;
    wrap.append(sheet);
  };
  map.on('click', closeSheet);

  // Ett element per stasjon; markøren lages først når stasjonen vises, og beholdes så lenge målingen er den samme
  let items = [];
  const markerFor = (x) => {
    if (x.m) return x.m;
    const { s, fav } = x;
    const mk = markerEl(s);
    if (fav) mk.classList.add('wxmc-fav');
    const m = L.marker(x.ll, { icon: L.divIcon({ html: mk, className: 'mk-wrap', iconSize: [40, 40], iconAnchor: [20, 20] }), keyboard: true, riseOnHover: true });
    m.on('click', () => openStation(s));
    m.on('add', () => { const e = m.getElement(); if (e) { e.setAttribute('aria-label', s.placeName || s.name || 'Stasjon'); e.setAttribute('role', 'button'); } });
    x.m = m;
    return m;
  };
  const render = () => {
    const shown = thinMarks(items, map);
    for (const x of items) {
      if (!shown.has(x)) { if (x.m && layer.hasLayer(x.m)) layer.removeLayer(x.m); continue; }
      const dot = shown.get(x);
      const m = markerFor(x);
      if (!layer.hasLayer(m)) m.addTo(layer);
      m.getElement()?.firstElementChild?.classList.toggle('mk-dot', dot);
      m.setZIndexOffset(x.fav ? 1000 : dot ? -1000 : 0);
    }
    box.dataset.count = String(shown.size);
  };
  map.on('moveend', render);

  const draw = (list) => {
    const { favs, rest } = orderStations(list, want);
    const prev = new Map(items.map((x) => [x.s.id, x]));
    items = [...favs.map((s) => [s, true]), ...rest.map((s) => [s, false])].map(([s, fav]) => {
      const old = prev.get(s.id);
      prev.delete(s.id);
      if (old && old.s === s && old.fav === fav) return old;
      if (old?.m) layer.removeLayer(old.m);
      return { s, fav, ll: L.latLng(s.lat, s.lon), m: null };
    });
    for (const x of prev.values()) if (x.m) layer.removeLayer(x.m);
    if (!fitted && favs.length) {
      fitted = true;
      if (favs.length === 1) map.setView([favs[0].lat, favs[0].lon], 10);
      else map.fitBounds(L.latLngBounds(favs.map((s) => [s.lat, s.lon])), { padding: [40, 40], maxZoom: 11 });
    }
    render();
  };

  // «Min posisjon»: nettleseren spør først ved trykk (app sender Permissions-Policy geolocation=(self)). Posisjonen
  // brukes bare til utsnittet her og sendes eller lagres ikke.
  const zoom = wrap.querySelector('.map-zoom');
  const pos = el('button', 'icon-btn wxmc-pos');
  pos.type = 'button';
  pos.setAttribute('aria-label', 'Vis stasjonene der du er');
  pos.title = 'Min posisjon';
  pos.append(el('span', null, '⌖'));
  const note = el('p', 'wxmc-note');
  note.hidden = true;
  wrap.append(note);
  const locate = (opts) => new Promise((done) => {
    if (!navigator.geolocation) { done(null); return; }
    navigator.geolocation.getCurrentPosition((p) => done({ lat: p.coords.latitude, lon: p.coords.longitude }), () => done(null), { maximumAge: 600e3, timeout: 15e3, ...opts });
  });
  pos.addEventListener('click', async () => {
    pos.classList.add('busy');
    note.hidden = true;
    const here = await locate();
    pos.classList.remove('busy');
    if (here) { fitted = true; map.setView([here.lat, here.lon], 9); }
    else { note.textContent = 'Fikk ikke posisjonen. Sjekk at nettleseren har lov, eller flytt kartet selv.'; note.hidden = false; }
  });
  if (navigator.geolocation) zoom?.append(pos);
  // Har nettleseren alt lov, og er du langt fra favorittene, starter kartet der du er. Ellers spørres det aldri av seg selv.
  const startHere = (async () => {
    try {
      if ((await navigator.permissions?.query({ name: 'geolocation' }))?.state !== 'granted') return null;
      return await locate({ timeout: 5e3 });
    } catch { return null; }
  })();

  const load = async () => {
    if (!box.isConnected) { clearInterval(timer); map.remove(); return; }
    if (document.visibilityState !== 'visible') return;
    try { draw(await get(`${BASE}api/v1/stations`, { revalidate: true })); } catch { /* beholder det som vises */ }
  };
  if (!fitted) map.setView([64, 12], 4);
  // Favorittene først (et lite svar), så alle stasjonene: de rundt deg vises straks, resten fylles på
  if (want.length) { try { draw(await get(`${BASE}api/v1/stations?ids=${want.map(encodeURIComponent).join(',')}`)); } catch { /* hele lista under */ } }
  const full = load();
  startHere.then((here) => {
    if (here && box.isConnected && farFrom(here, items.filter((x) => x.fav).map((x) => x.s))) { fitted = true; map.setView([here.lat, here.lon], 9); }
  });
  await full;
  timer = setInterval(load, EVERY_MS);
  return () => { clearInterval(timer); map.remove(); };
}
