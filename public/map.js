// Kartet: ett merke per stasjon, vinden i fargen og tallet ved siden av. Trykk gir kortet i et ark nederst.
// Leaflet lastes først når kartet åpnes. Siden har Trusted Types på, så alt bygges som elementer: egne knapper for
// zoom, egen kreditering under kartet og markører som elementer (scripts/vendor.mjs).

import { el, svgEl, num, get, credit } from './lib.js';
import { windLevel, freshness, siteRank, doubtful, compareSensors, isLocal, mapTag } from './wind.js';
import { notamState, notamInWindow, nextStart } from './notamtime.js';

let L = null;
// Mappen modulen ligger i: '' på egen adresse (som før), /vaeret/ når kartet vises på den samlede siden (mapcard.js).
// Bare bakgrunnskartet bruker den, fordi bare det lastes av kortet på «I dag».
const HERE = new URL('./', import.meta.url).pathname;
const BASE = HERE === '/' ? '' : HERE;
let map = null;
let layer = null;
let fitted = false;
let markers = []; // [{ s, rank, ll, m }]: m lages først når stasjonen skal tegnes
let latest = null;
let mode = 'wind'; // «wind» eller «temp»
let ready = null; // kartet lages bare én gang, selv om showMap kalles igjen før Leaflet er lastet

/** Temperaturen i bånd med egen fargeskala (blå til rød), så den ikke forveksles med vindfargene. */
export function tempBand(t) {
  if (t == null || !Number.isFinite(t)) return null;
  return t <= -10 ? 't1' : t <= -3 ? 't2' : t <= 1 ? 't3' : t <= 6 ? 't4' : t <= 12 ? 't5' : t <= 20 ? 't6' : 't7';
}

/**
 * Lokale stasjoner (kilden er merket local i API-et: måler ofte, står der flygerne er) er en mørk sirkel, offisielle
 * stasjoner og vei en mindre grå firkant med kildens korte merke (tag) i etiketten. Fargen på kanten og hakket er
 * vinden, hakket peker dit vinden blåser, og tallet inni er snittvinden avrundet. En sen måling blir hul og stiplet
 * uten farge, så grått betyr alltid offisiell og aldri gammel.
 */
const isClub = isLocal;

function dialEl(s, cls, inner) {
  const club = isClub(s);
  const wrap = el('div', `mk ${club ? 'mk-club' : 'mk-off'}${cls ? ' ' + cls : ''}`);
  const svg = svgEl('svg', { viewBox: '0 0 40 40', 'aria-hidden': 'true' });
  if (inner.dir != null) {
    // Hakket ligger under skiva og peker ut fra den, dit vinden blåser (som pila før: fra vest peker mot øst)
    const g = svgEl('g', { transform: `rotate(${Math.round(inner.dir)} 20 20)` });
    g.append(svgEl('path', { d: club ? 'M20 42.5 L12.5 30 H27.5 Z' : 'M20 40.5 L13.5 28.5 H26.5 Z', class: 'mk-notch' }));
    svg.append(g);
  }
  svg.append(club ? svgEl('circle', { cx: 20, cy: 20, r: 13.5, class: 'mk-bg' }) : svgEl('rect', { x: 9, y: 9, width: 22, height: 22, rx: 6, class: 'mk-bg' }));
  const t = svgEl('text', { x: 20, y: 20.5, class: 'mk-n' });
  t.textContent = inner.text;
  svg.append(t);
  wrap.append(svg);
  const label = el('span', 'mk-v');
  if (!club && mapTag(s)) label.append(el('small', 'mk-tag', mapTag(s)));
  label.append(inner.label);
  wrap.append(label);
  return wrap;
}

const hasWind = (x) => x.latest && freshness(x) !== 'old' && Number.isFinite(x.latest.wind_ms);

/**
 * Teksten ved siden av merket. Vind: snitt (kast), eller alle verdiene når flere målere står på samme sted,
 * «13,3 / 14,8». Temperatur: «3,4°». Brukes også til å anslå bredden når kartet tynnes (render).
 */
function labelText(s) {
  const all = [s, ...(s.also || [])];
  if (mode === 'temp') {
    return all.map((x) => { const v = x.latest && freshness(x) !== 'old' ? x.latest.temp_c : null; return v == null ? '–' : `${num(v)}°`; }).join(' / ');
  }
  const o = s.latest;
  const warn = s.also?.some((x) => compareSensors(s, x)) || all.some((x) => x.alert);
  const text = all.length > 1 ? all.map((x) => (hasWind(x) ? num(x.latest.wind_ms) : '–')).join(' / ')
    : hasWind(s) ? `${num(o.wind_ms)}${Number.isFinite(o.gust_ms) ? ` (${num(o.gust_ms)})` : ''}` : '–';
  return `${text}${warn ? ' ⚠' : ''}`;
}

/** Omtrent hvor bred markøren med etiketten er, i piksler til høyre for punktet (tall ~7,5 px, kilden ~30 px). */
const labelWidth = (s) => 22 + 7.5 * labelText(s).length + (!isClub(s) && mapTag(s) ? 32 : 0);

/** Vindmerket for en stasjon, som på kartet (også kartkortet på «I dag», mapcard.js). */
export function markerEl(s) {
  if (mode === 'temp') return tempMarker(s);
  const o = s.latest;
  const fr = freshness(s);
  const level = o && fr === 'fresh' && !doubtful(s) ? windLevel(o.wind_ms, o.gust_ms) : null;
  const calm = !o || o.dir_deg == null || (o.wind_ms === 0 && o.gust_ms === 0);
  const cls = `${level ? 'lvl-' + level : ''}${fr !== 'fresh' ? ' stale' : ''}`;
  return dialEl(s, cls.trim(), {
    dir: fr === 'fresh' && !calm ? o.dir_deg : null,
    text: hasWind(s) ? String(Math.round(o.wind_ms)) : '–',
    label: labelText(s),
  });
}

/** Temperaturmerket: samme merke (hvem som måler), skiva i temperaturfargen, uten hakk. Uten temperatur: hul og stiplet. */
function tempMarker(s) {
  const fr = freshness(s);
  const t = s.latest && fr !== 'old' ? s.latest.temp_c : null;
  const band = tempBand(t);
  return dialEl(s, `mk-temp${band ? ' ' + band : ' mk-none'}${fr !== 'fresh' ? ' stale' : ''}`, {
    dir: null,
    text: band ? String(Math.round(t)) : '–',
    label: labelText(s),
  });
}

// Bakgrunnskartet kommer gjennom Workeren (GET /api/v1/basemap og /api/v1/basemap/<lag>/<z>/<x>/<y>.png), så siden
// bare laster fra egen opprinnelse. Hvilke kart det er, og krediteringen, står i databasen, ikke her.
let basemap = null;
// Flyfotoet (valgfritt, fra API-et): et valg under Bakgrunn i «Lag og filtre», også gjennom Workeren
// (api/v1/basemap/photo/…), så «Del bilde» kan lese flisene. Valget huskes i nettleseren. Kartet er standard.
let photo = null;
const BG_KEY = 'wx.bakgrunn';
let bgKind = (() => { try { return localStorage.getItem(BG_KEY) === 'photo' ? 'photo' : 'map'; } catch { return 'map'; } })();
let topoL = null, photoL = null;
/** Bakgrunnen som vises: 'photo' når flyfoto er valgt og finnes, ellers 'map'. */
export const background = () => (bgKind === 'photo' && photo ? 'photo' : 'map');
/** Krediteringen for bakgrunnen som vises. */
const shownLayers = () => (background() === 'photo' ? [{ credit: photo.credit, credit_url: photo.credit_url }] : (basemap || []));
async function loadBasemap() {
  try {
    const b = await get(`${BASE}api/v1/basemap`);
    const p = b?.photo;
    photo = p && typeof p === 'object' ? { credit: typeof p.credit === 'string' ? p.credit : '',
      credit_url: typeof p.credit_url === 'string' ? p.credit_url : null, max: Number.isFinite(p.max_zoom) ? p.max_zoom : 18 } : null;
    basemap = Array.isArray(b?.layers) ? b.layers.map((x, i) => ({
      i, credit: typeof x.credit === 'string' ? x.credit : '', credit_url: typeof x.credit_url === 'string' ? x.credit_url : null,
      min: Number.isFinite(x.min_zoom) ? x.min_zoom : 0, max: Number.isFinite(x.max_zoom) ? x.max_zoom : 17,
    })) : [];
  } catch { basemap = []; photo = null; }
  return basemap;
}

/** Bytter bakgrunn på kartet: kartet (topo, gjennom Workeren) eller flyfoto. Knappene og krediteringen følger med. */
function setBackground(kind, m = map) {
  bgKind = kind === 'photo' ? 'photo' : 'map';
  try { localStorage.setItem(BG_KEY, bgKind); } catch { /* lagring av */ }
  if (m && topoL) {
    if (background() === 'photo') {
      photoL ??= L.tileLayer(`${BASE}api/v1/basemap/photo/{z}/{x}/{y}.png`, { maxZoom: Math.max(17, photo.max), maxNativeZoom: photo.max, className: 'photo-tiles' });
      if (!m.hasLayer(photoL)) photoL.addTo(m).bringToBack();
      if (m.hasLayer(topoL)) m.removeLayer(topoL);
    } else {
      if (!m.hasLayer(topoL)) topoL.addTo(m).bringToBack();
      if (photoL && m.hasLayer(photoL)) m.removeLayer(photoL);
    }
    m.getContainer().classList.toggle('bg-photo', background() === 'photo');
  }
  for (const b of document.querySelectorAll('#lp-bg [data-bg]')) b.setAttribute('aria-pressed', String(b.dataset.bg === background()));
  for (const c of document.querySelectorAll('.map-credit')) c.replaceChildren(...basemapCredit());
}

// Kildene for det kartet viser akkurat nå. Lagene melder seg her (termikk, luftrom, NOTAM), og panelet «Kilder» nede til
// høyre leser herfra når det åpnes. Navn, lenker og lisenser kommer fra API-et, aldri fra koden.
export const mapSrc = { overlay: null, fields: null, airspace: null, notam: null };

const extLink = (text, href) => {
  if (!href || !/^https?:\/\//.test(href)) return el('span', null, text);
  const a = el('a', null, text); a.href = href; a.rel = 'noopener noreferrer'; a.target = '_blank'; return a;
};

/** Innholdet i «Kilder»: én rad per lag som vises, og lenke til siden med alle kildene for målingene. */
export function sourcesPanel(layers = shownLayers(), src = mapSrc) {
  const ul = el('ul', 'mc-src');
  const row = (what, ...parts) => { const li = el('li'); li.append(el('span', 'mc-what', what), ' ', ...parts.filter(Boolean)); ul.append(li); };
  const maps = layers.filter((x) => x.credit);
  if (maps.length) {
    const parts = [];
    maps.forEach((x, k) => { if (k) parts.push(' · '); parts.push(credit({ credit: x.credit, credit_url: x.credit_url })); });
    // Lisensen krever at endringer nevnes: i mørk visning snus fargene på kartet (style.css, .topo-tiles)
    row(background() === 'photo' ? 'Flyfoto' : 'Kart', ...parts, background() === 'photo' ? null : el('span', 'mc-dark', ' (farger snudd i mørk visning)'), el('span', 'mc-fc', ' (gråtonet mens prognosen vises)'));
  }
  if (src.overlay?.label) row('Termikk', extLink(src.overlay.label, src.overlay.href));
  if (src.fields?.label) row('Varselkart', extLink(src.fields.label, src.fields.href));
  const a = src.airspace;
  if (a?.credit?.label) {
    row('Luftrom', extLink(a.credit.label, a.credit.href), a.credit.license ? ', ' : null,
      a.credit.license ? extLink(a.credit.license, a.credit.license_url) : null);
    if (a.control_credit?.label) row('Ubekreftede soner', extLink(a.control_credit.label, a.control_credit.href));
  }
  if (src.notam?.label) row('NOTAM', extLink(src.notam.label, src.notam.href));
  const all = el('a', 'mc-all', 'Alle kilder og lisenser');
  all.href = '#/kilder';
  // Bunnteksten er skjult på kartet på mobil (siden skal ikke rulle), så hjelpen nås herfra
  const help = el('a', 'mc-help', 'Slik leser du siden');
  help.href = '#/om';
  return [el('p', 'mc-head', 'Kilder'), ul, all, help];
}

/**
 * Nede til høyre: navnene på bakgrunnskartet på én kort linje (lisensen krever at de synes) og lenken «Kilder», som
 * åpner resten. På smal skjerm vises bare «Kilder», og kartnavnene står øverst i panelet.
 */
export function basemapCredit(layers = shownLayers()) {
  const parts = layers.filter((x) => x.credit).map((x) => {
    const c = credit({ credit: x.credit, credit_url: x.credit_url });
    if (!x.credit.includes('©')) c.prepend('© ');
    return c;
  });
  const list = el('span', 'mc-list');
  parts.forEach((p, k) => { if (k) list.append(' · '); list.append(p); });
  const panel = el('div', 'mc-panel');
  panel.id = 'mc-panel';
  panel.hidden = true;
  const btn = el('button', 'mc-btn', 'Kilder');
  btn.type = 'button';
  btn.setAttribute('aria-controls', 'mc-panel');
  btn.setAttribute('aria-expanded', 'false');
  const show = (open) => {
    if (open) panel.replaceChildren(...sourcesPanel(layers));
    panel.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); show(panel.hidden); });
  document.addEventListener('click', (e) => { if (!panel.hidden && !panel.contains(e.target)) show(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden) { show(false); btn.focus(); } });
  return parts.length ? [list, el('span', 'mc-sep', ' · '), btn, panel] : [btn, panel];
}

/** Kartet fyller høyden under toppfeltet, også når feilstripen (#offline) vises over det. */
function fitBelowBanner() {
  const banner = document.getElementById('offline');
  if (!banner || typeof ResizeObserver !== 'function') return;
  const fit = () => {
    document.documentElement.style.setProperty('--banner-h', `${banner.hidden ? 0 : Math.ceil(banner.offsetHeight)}px`);
    map?.invalidateSize();
  };
  new ResizeObserver(fit).observe(banner);
  new MutationObserver(fit).observe(banner, { attributes: true, attributeFilter: ['hidden'] });
  fit();
}

function loadImg(url) {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = fail;
    img.src = url;
  });
}

/** Har flisen hull (gjennomsiktige punkter)? Da tegnes neste lag under. */
function hasHoles(img) {
  const probe = document.createElement('canvas');
  probe.width = 64; probe.height = 64;
  const pg = probe.getContext('2d', { willReadFrequently: true });
  pg.drawImage(img, 0, 0, 64, 64);
  const a = pg.getImageData(0, 0, 64, 64).data;
  for (let k = 3; k < a.length; k += 4) if (a[k] < 250) return true;
  return false;
}

/**
 * Topokartet: første lag er hovedlaget. Der flisen har hull (utenfor dekningen, havet), hentes neste lag og tegnes
 * under. Neste lag hentes bare da.
 */
function topoLayer(layers) {
  const Topo = L.GridLayer.extend({
    createTile(c, done) {
      const size = this.getTileSize();
      const canvas = document.createElement('canvas');
      canvas.width = size.x; canvas.height = size.y;
      const g = canvas.getContext('2d');
      const usable = layers.filter((x) => c.z >= x.min && c.z <= x.max);
      (async () => {
        const got = [];
        for (const x of usable) {
          let img = null;
          try { img = await loadImg(`${BASE}api/v1/basemap/${x.i}/${c.z}/${c.x}/${c.y}.png`); } catch { /* prøv neste lag */ }
          if (img) got.push(img);
          if (img && !hasHoles(img)) break;
        }
        for (const img of got.reverse()) g.drawImage(img, 0, 0, size.x, size.y);
        done(null, canvas);
      })();
      return canvas;
    },
  });
  // Klassen topo-tiles gjør kartet mørkt i mørk visning (style.css). Termikklaget over har sin egen klasse og beholder fargene.
  return new Topo({ maxZoom: Math.max(17, ...layers.map((x) => x.max)), className: 'topo-tiles' });
}

// --- Oversikten ved peking ---

let peekBox = null, peekFn = null, peekTimer = 0, peekAt = null;
const canHover = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

/**
 * Venter litt før oversikten vises, så en peker som streifer over mange markører ikke gir et kall for hver.
 * onPeek(s, update) gir innholdet, og kan kalle update() når vindgrafen er hentet.
 */
function schedulePeek(x, wait = 250) {
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => showPeek(x), wait);
}

function showPeek(x) {
  if (!peekFn || !peekBox || !map) return;
  peekAt = x;
  // Bare én boks om gangen: oversikten lukker luftromslista og andre bobler på kartet
  map.closePopup();
  const fill = () => {
    if (peekAt !== x) return;
    peekBox.replaceChildren(...peekFn(x.s, fill));
    placePeek(x);
  };
  peekBox.hidden = false;
  fill();
}

/** Ved siden av markøren og tallet, aldri over dem, og innenfor kartet: til høyre, ellers til venstre, ellers over eller under. */
function placePeek(x) {
  const size = map.getSize();
  const box = map.getContainer().getBoundingClientRect();
  // Hele markøren med tallet ved siden av, i kartets koordinater
  const p = map.latLngToContainerPoint(x.ll);
  let mk = { l: p.x - 20, r: p.x + 20, t: p.y - 20, b: p.y + 20 };
  const node = x.m?.getElement();
  if (node) for (const n of [node, ...node.querySelectorAll('*')]) {
    const r = n.getBoundingClientRect();
    if (!r.width) continue;
    mk = { l: Math.min(mk.l, r.left - box.left), r: Math.max(mk.r, r.right - box.left), t: Math.min(mk.t, r.top - box.top), b: Math.max(mk.b, r.bottom - box.top) };
  }
  const w = peekBox.offsetWidth, h = peekBox.offsetHeight, gap = 10, pad = 8;
  const fitY = (y) => Math.max(pad, Math.min(y, size.y - h - pad));
  const fitX = (v) => Math.max(pad, Math.min(v, size.x - w - pad));
  let left, top = fitY((mk.t + mk.b) / 2 - h / 2);
  if (mk.r + gap + w <= size.x - pad) left = mk.r + gap;
  else if (mk.l - gap - w >= pad) left = mk.l - gap - w;
  else {
    left = fitX((mk.l + mk.r) / 2 - w / 2);
    top = mk.t - gap - h >= pad ? mk.t - gap - h : fitY(mk.b + gap);
  }
  // Plassen settes som CSS-variabler gjennom CSSOM (ikke style-attributt i HTML), som Leaflet selv gjør
  const r = (n) => `${Math.round(n)}px`;
  peekBox.style.setProperty('--peek-x', r(left));
  peekBox.style.setProperty('--peek-y', r(top));
}

function hidePeek(x) {
  if (x && peekAt && x !== peekAt) return;
  clearTimeout(peekTimer);
  peekAt = null;
  if (peekBox) peekBox.hidden = true;
}

// Utsnittet [vest, sør, øst, nord] med to desimaler, eller null før kartet finnes. onMove(f) kalles når kartet er flyttet.
const moveFns = new Set();
export const onMove = (f) => moveFns.add(f);
export function mapBbox() {
  if (!map) return null;
  const b = map.getBounds(), r = (x) => Math.round(x * 100) / 100;
  return [r(b.getWest()), r(b.getSouth()), r(b.getEast()), r(b.getNorth())];
}

// --- Bytte av prognoselag uten at flisene kommer én og én ---
// Et nytt lag (ny time, dag eller kart) ligger usynlig (klassen ov-wait) til alle flisene i utsnittet er lastet, og
// byttes da inn i ett, mens det gamle står til da. Klikkes det videre før laget er ferdig, tas det halvferdige bort,
// og det som vises, står. Etter 8 s vises laget uansett, så en treg flis ikke holder igjen resten.
// Etterpå hentes flisene for neste time (next) i utsnittet på forhånd, så bla og avspilling går rett fra hurtiglageret.
const SWAP_MS = 8000, PREFETCH_MAX = 48;
function tileSwap() {
  let shown = null, pending = null, timer = 0;
  const reveal = (l, next) => {
    if (pending !== l) return;
    clearTimeout(timer);
    pending = null;
    const c = l.getContainer();
    if (c) c.classList.remove('ov-wait');
    if (shown && map.hasLayer(shown)) map.removeLayer(shown);
    shown = l;
    if (next) prefetch(l, next);
  };
  return {
    /** Legger på laget (eller tar alt bort med null). next(coords) gir adressen til samme flis for neste time. */
    set(l, next = null) {
      clearTimeout(timer);
      if (pending && map.hasLayer(pending)) map.removeLayer(pending);
      pending = null;
      if (!l) { if (shown && map.hasLayer(shown)) map.removeLayer(shown); shown = null; return; }
      pending = l;
      l.once('load', () => reveal(l, next));
      timer = setTimeout(() => reveal(l, next), SWAP_MS);
      l.addTo(map);
    },
    get busy() { return !!pending; },
  };
}
// Flisene laget har i utsnittet nå (Leaflet holder dem i _tiles), hentet for neste time inn i nettleserens hurtiglager
function prefetch(l, next) {
  const want = Object.values(l._tiles || {}).filter((t) => t.current).map((t) => next(t.coords)).filter(Boolean).slice(0, PREFETCH_MAX);
  for (const u of want) { const i = new Image(); i.decoding = 'async'; i.src = u; }
}
// Leaflet sender flisenes egen zoom til getTileUrl; med zoomOffset er zoomen i adressen én lavere
const urlZoom = (l, c) => c.z + (l.options.zoomOffset || 0);
/** Laster et prognoselag noen ganger flisene ennå? Avspillingen venter på det i stedet for å hoppe videre. */
export const layersBusy = () => !!(ovSwap?.busy || fdSwap?.busy || arSwap?.busy || gridBusy);

// --- Kartlaget med termikk fra en ekstern kilde (GET /api/v1/overlay, flisene gjennom Workeren) ---
let overlayKey = '', ovSwap = null;
const ovUrl = (o, hour, c) => `api/v1/overlay/${o.day}/${c.z}/${c.x}/${c.y}/${String(hour).padStart(2, '0')}.png?g=${encodeURIComponent(o.g)}`;

/**
 * Legger på laget for dag, time og kjøring, eller tar det bort (null). Mens laget er på:
 * - er bakgrunnskartet grått og dempet (klassen fc-on), så bare prognosen har farge, i lys og mørk visning;
 * - kan kartet ikke zoomes lenger inn enn kildens fliser (maxZoom), fordi pilene og tallene i flisene ellers
 *   bare blir forstørret;
 * - byttes time og dag i ett (tileSwap), og neste time (o.next) hentes på forhånd.
 */
export async function setOverlay(o) {
  await ready;
  const key = o ? `${o.day}/${o.hour}/${o.g}` : '';
  if (key === overlayKey) return;
  overlayKey = key;
  ovSwap = ovSwap || tileSwap();
  if (!o) { ovSwap.set(null); fcState('overlay', null); return; }
  fcState('overlay', o.maxZoom);
  const layer = L.tileLayer(`api/v1/overlay/${o.day}/{z}/{x}/{y}/${String(o.hour).padStart(2, '0')}.png?g=${encodeURIComponent(o.g)}`, {
    minZoom: 0, maxZoom: o.maxZoom, minNativeZoom: o.minZoom, maxNativeZoom: o.maxZoom, className: 'ov-layer ov-wait', zIndex: 5, keepBuffer: 4,
  });
  ovSwap.set(layer, o.next != null ? (c) => ovUrl(o, o.next, c) : null);
}
const FREE_ZOOM = 17;
// Gråtonet bakgrunn og zoomgrense mens et prognoselag (termikklaget eller varselkartet) er på
const fcOn = { overlay: null, field: null, grid: null };
function fcState(k, maxZoom) {
  fcOn[k] = maxZoom;
  const zs = Object.values(fcOn).filter((v) => v != null);
  map.getContainer().classList.toggle('fc-on', zs.length > 0);
  const max = zs.length ? Math.min(...zs) : FREE_ZOOM;
  map.setMaxZoom(max);
  if (map.getZoom() > max) map.setZoom(max);
}

// --- Varselkart fra modellfilene (GET /api/v1/overlay/grid/<modell>/<time>.bin): et rutenett over Norden som farges
// her, med samme fargeskala som varselkartet fra karttjenesten. Ett bilde i Mercator, så Leaflet kan strekke det rett.
let gridLayer = null, gridKey = '', gridUrl = null;
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
/** Tegner rutenettet til et bilde (Blob-adresse) med fargene i skalaen. Eksportert for testene. */
export function gridImage(o) {
  const { grid: g, data, index, offset, scale, colors, min, max, clearBelow } = o;
  const n = g.n + g.d / 2, s = g.n - (g.nj - 1) * g.d - g.d / 2, w = g.w - g.d / 2, e = g.w + (g.ni - 1) * g.d + g.d / 2;
  const W = g.ni * 4, yN = mercY(n), yS = mercY(s), H = Math.round((W * (yN - yS)) / (((e - w) * Math.PI) / 180));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H), px = img.data, base = index * g.ni * g.nj;
  const rgb = colors.map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)));
  const val = (j, i) => { const q = data[base + j * g.ni + i]; return q === 255 ? NaN : offset + q * scale; };
  for (let py = 0; py < H; py++) {
    const lat = (Math.atan(Math.sinh(yN - ((py + 0.5) / H) * (yN - yS))) * 180) / Math.PI;
    const gj = Math.min(g.nj - 1, Math.max(0, (g.n - lat) / g.d)), j0 = Math.floor(gj), j1 = Math.min(g.nj - 1, j0 + 1), fy = gj - j0;
    for (let x = 0; x < W; x++) {
      const gi = Math.min(g.ni - 1, Math.max(0, ((w + ((x + 0.5) / W) * (e - w)) - g.w) / g.d)), i0 = Math.floor(gi), i1 = Math.min(g.ni - 1, i0 + 1), fx = gi - i0;
      const a = val(j0, i0), b = val(j0, i1), c = val(j1, i0), d = val(j1, i1);
      let v = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
      if (!Number.isFinite(v)) v = [a, b, c, d].find(Number.isFinite);
      if (!Number.isFinite(v) || (clearBelow && v < min)) continue;
      const k = Math.max(0, Math.min(rgb.length - 1, Math.floor(((v - min) / (max - min)) * rgb.length)));
      const p = (py * W + x) * 4;
      px[p] = rgb[k][0]; px[p + 1] = rgb[k][1]; px[p + 2] = rgb[k][2]; px[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: cv, bounds: [[s, w], [n, e]] };
}
// Ferdige bilder per kart (modell, kjøring, time og lag), så avspilling og bla tilbake ikke tegner det samme på nytt
const gridImgs = new Map(), GRID_IMGS = 12;
let gridBusy = false;
async function gridBlobUrl(o) {
  if (gridImgs.has(o.key)) return gridImgs.get(o.key);
  const { canvas, bounds } = gridImage(o);
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  if (!blob) return null;
  const v = { url: URL.createObjectURL(blob), bounds };
  gridImgs.set(o.key, v);
  // Det eldste ut, men aldri det som vises nå
  for (const [k, x] of gridImgs) {
    if (gridImgs.size <= GRID_IMGS) break;
    if (x.url === gridUrl) continue;
    URL.revokeObjectURL(x.url);
    gridImgs.delete(k);
  }
  return v;
}
/** Legger på kartet fra modellfilene ({ key, …gridImage-valgene }), eller tar det bort (null). */
export async function setGrid(o) {
  await ready;
  const key = o ? o.key : '';
  if (key === gridKey) return;
  gridKey = key;
  // Alle bildene på kartet unntatt keep tas bort. Et kall som blir forbigått før bildet er klart, legger ikke på noe,
  // og det gamle bildet tas bort av det kallet som til slutt legger på sitt (eller av null)
  const drop = (keep = null) => { for (const l of gridOn) if (l !== keep) { if (map.hasLayer(l)) map.removeLayer(l); gridOn.delete(l); } };
  if (!o) { drop(); gridLayer = null; gridUrl = null; gridBusy = false; fcState('grid', null); return; }
  fcState('grid', 12);
  gridBusy = true;
  let img = null;
  try { img = await gridBlobUrl(o); } finally { gridBusy = gridKey !== key ? gridBusy : false; }
  if (gridKey !== key || !img) return;
  gridUrl = img.url;
  const dark = document.documentElement.dataset.theme === 'dark';
  const layer = L.imageOverlay(img.url, img.bounds, { className: 'ov-layer grid-layer', opacity: dark ? 0.5 : 0.6, interactive: false }).addTo(map);
  gridLayer = layer;
  gridOn.add(layer);
  // Hvilket kart bildet er (modell|kjøring|time|lag), så testene ser at kartet følger timen i panelet
  layer.getElement()?.setAttribute('data-key', key);
  const done = () => { if (gridLayer === layer) drop(layer); };
  layer.once('load', done);
  setTimeout(done, 4000);
}
const gridOn = new Set();

// --- Vindretningen som piler over varselkartet (Codex F08) ---
// Pilene tegnes her på lerret, flis for flis, med fast avstand på skjermen uansett zoom (ARROW_GAP), og peker dit vinden
// blåser. Retningen kommer fra samme kart, kjøring og time som fargene: rutenettet fra modellfilene (feltet «retning»),
// eller små fliser fra karttjenesten med retningen som gråtone (src/fields.js). Der retningen mangler, tegnes ingen pil,
// så manglende data aldri ser ut som stille.
const ARROW_GAP = 56;
let arrowKey = '', arSwap = null;
/** Retningen vinden kommer fra (0–360) i én gråtone fra karttjenesten (250 trinn over 0–360), eller NaN når punktet mangler. */
export const greyDir = (g, a) => (a < 128 ? NaN : ((Math.round((g / 255) * 249) + 0.5) * 360) / 250);
/** Retningen vinden kommer fra i et punkt i rutenettet (nærmeste rute), eller NaN. */
export function gridDir(o, lat, lon) {
  const g = o.grid, j = Math.round((g.n - lat) / g.d), i = Math.round((lon - g.w) / g.d);
  if (j < 0 || j >= g.nj || i < 0 || i >= g.ni) return NaN;
  const q = o.data[o.index * g.ni * g.nj + j * g.ni + i];
  return q === 255 || q == null ? NaN : o.offset + q * o.scale;
}
/** Én pil midt i (x, y) som peker dit vinden blåser (fra + 180°), hvit med mørk kant så den synes på alle fargene. */
export function drawArrow(ctx, x, y, from, len = 16) {
  const a = ((from + 180) * Math.PI) / 180, dx = Math.sin(a), dy = -Math.cos(a);
  const hx = x + (dx * len) / 2, hy = y + (dy * len) / 2, tx = x - (dx * len) / 2, ty = y - (dy * len) / 2, w = len * 0.32;
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(tx, ty); ctx.lineTo(hx - dx * w * 0.6, hy - dy * w * 0.6);
    ctx.moveTo(hx, hy); ctx.lineTo(hx - dx * w - dy * w * 0.7, hy - dy * w + dx * w * 0.7);
    ctx.lineTo(hx - dx * w + dy * w * 0.7, hy - dy * w - dx * w * 0.7); ctx.closePath();
  };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  path(); ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 4; ctx.stroke();
  path(); ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.8; ctx.stroke(); ctx.fill();
}
// Retningen for en flis: en funksjon (px, py) → grader, med punktene i flisen (0–size)
function tileDirs(o, c, size) {
  if (o.kind === 'grid') {
    return Promise.resolve((px, py) => {
      const ll = map.unproject(L.point(c.x * size + px, c.y * size + py), c.z);
      return gridDir(o, ll.lat, ll.lng);
    });
  }
  // Karttjenesten: en liten flis (64 punkter) for samme flis, lest som gråtone
  const n = 64, z = Math.min(Math.max(c.z, o.minZoom), o.maxZoom);
  if (z !== c.z) return Promise.resolve(null);
  return new Promise((ok) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = n; cv.height = n;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, n, n);
        const d = cx.getImageData(0, 0, n, n).data;
        ok((px, py) => {
          const k = (Math.min(n - 1, Math.floor((py / size) * n)) * n + Math.min(n - 1, Math.floor((px / size) * n))) * 4;
          return greyDir(d[k], d[k + 3]);
        });
      } catch { ok(null); }
    };
    img.onerror = () => ok(null);
    img.src = `api/v1/overlay/fields/retning/${c.z}/${c.x}/${c.y}.png?t=${encodeURIComponent(o.t)}&s=${n}`;
  });
}
function arrowLayer(o) {
  const Layer = L.GridLayer.extend({
    createTile(c, done) {
      const size = this.getTileSize().x, r = Math.min(2, window.devicePixelRatio || 1);
      const cv = document.createElement('canvas');
      cv.width = size * r; cv.height = size * r;
      tileDirs(o, c, size).then((dirAt) => {
        if (dirAt) {
          const ctx = cv.getContext('2d');
          ctx.scale(r, r);
          const n = Math.max(1, Math.round(size / ARROW_GAP)), step = size / n;
          for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
              const x = (i + 0.5) * step, y = (j + 0.5) * step, d = dirAt(x, y);
              if (Number.isFinite(d)) drawArrow(ctx, x, y, d);
            }
          }
        }
        done(null, cv);
      }, () => done(null, cv));
      return cv;
    },
  });
  // Egen rute over fargekartene (bildet fra modellfilene ligger i overlayPane), under markørene
  if (!map.getPane('arrows')) map.createPane('arrows').classList.add('ar-pane');
  return new Layer({ pane: 'arrows', className: 'ov-layer ar-layer ov-wait', zIndex: 6, keepBuffer: 2, maxZoom: FREE_ZOOM, updateWhenZooming: false });
}
/** Legger pilene på kartet ({ kind: 'grid' | 'tiles', key, … }), eller tar dem bort (null). Byttes i ett som lagene. */
export async function setArrows(o) {
  await ready;
  const key = o ? o.key : '';
  if (key === arrowKey) return;
  arrowKey = key;
  arSwap = arSwap || tileSwap();
  const l = o ? arrowLayer(o) : null;
  arSwap.set(l);
  l?.getContainer()?.setAttribute('data-key', key);
}

// --- Heldekkende varselkart (GET /api/v1/fields, flisene gjennom Workeren under /api/v1/overlay/fields/) ---
// Flisene er 512 punkter (s=512, zoomOffset -1): karttjenesten bruker like lang tid på en stor som på en liten, så
// kartet trenger en firedel så mange kall. Zoomgrensene er for kartets zoom, så adressen har zoom minZoom–maxZoom − 1.
let fieldKey = '', fdSwap = null;
const fdUrl = (o, t, z, c) => `api/v1/overlay/fields/${encodeURIComponent(o.id)}/${z}/${c.x}/${c.y}.png?t=${encodeURIComponent(t)}&s=512`;
/** Legger på varselkartet for lag og time ({ id, t: 'YYYY-MM-DDTHH', next, minZoom, maxZoom }), eller tar det bort (null). */
export async function setField(o) {
  await ready;
  const key = o ? `${o.id}/${o.t}` : '';
  if (key === fieldKey) return;
  fieldKey = key;
  fdSwap = fdSwap || tileSwap();
  if (!o) { fdSwap.set(null); fcState('field', null); return; }
  fcState('field', o.maxZoom);
  const layer = L.tileLayer(`api/v1/overlay/fields/${encodeURIComponent(o.id)}/{z}/{x}/{y}.png?t=${encodeURIComponent(o.t)}&s=512`, {
    minZoom: 0, maxZoom: o.maxZoom, minNativeZoom: o.minZoom + 1, maxNativeZoom: o.maxZoom, tileSize: 512, zoomOffset: -1,
    className: 'ov-layer fd-layer ov-wait', zIndex: 4, keepBuffer: 4,
  });
  fdSwap.set(layer, o.next ? (c) => fdUrl(o, o.next, urlZoom(layer, c), c) : null);
}

// --- Luftrommet fra den felles luftromstjenesten (GET /api/v1/airspace, schema/v1/airspace.json) ---
// Sonene hentes for utsnittet når kartet flyttes, fra zoom 7. Fargen følger hva slags sone det er, og navnet,
// klassen og høydene for alle sonene i punktet står i en liste ved klikk og trykk, lavest gulv øverst. Krediteringen og merknaden står i et felt under kartet.
let asLayer = null, asOn = false, asKey = '', asNoteFn = null, asTimer = null, asZones = [], asHl = null, asNotams = [], asLast = null, asHlId = null;
let asSrc = { zones: null, ctl: null, notam: null };
// Hva som vises: faste soner, militære treningsområder og NOTAM hver for seg (valget huskes i app.js)
let asShow = { zones: true, mil: true, notam: true };
const AS_MIN_ZOOM = 7;
// Militære treningsområder (AIP ENR 5.2): store, ofte fra bakken til FL660, og planlagt daglig i AUP/UUP
const AS_MIL = ['MTA', 'TSA', 'TRA'];
export const asIsMil = (z) => AS_MIL.includes(z.type);
const asGroup = (z) => (asIsMil(z) ? 'as-m' : ['R', 'P'].includes(z.type) ? 'as-r'
  : ['D', 'MTA', 'TSA', 'TRA', 'ALERT', 'WARNING'].includes(z.type) ? 'as-d'
    : ['CTR', 'TMA', 'CTA', 'MCTR', 'ATZ', 'MATZ'].includes(z.type) ? 'as-c'
      : ['TIZ', 'TIA', 'RMZ', 'TMZ'].includes(z.type) ? 'as-i' : 'as-o');
// Høyden som tekst, med meter i tillegg: «4500 ft (1370 m)», «FL105 (ca. 3200 m)» (FL regnes fra standardtrykk, så
// meteren er omtrentlig), og «over bakken» når grensen er over bakken.
const m10 = (v) => Math.round(v / 10) * 10;
export function asLimit(l, gnd) {
  if (!l) return '?';
  if (l.unit === 'FL') return `FL${l.value} (ca. ${m10(l.value * 30.48)} m)`;
  if (l.value === 0 && l.ref === 'GND') return 'bakken';
  if (l.value === 0 && l.ref === 'MSL') return 'havet';
  const over = gnd || l.ref === 'GND' ? ' over bakken' : '';
  if (l.unit === 'FT') return `${Math.round(l.value)} ft (${m10(l.value * 0.3048)} m)${over}`;
  return `${Math.round(l.value)} m (${m10(l.value / 0.3048)} ft)${over}`;
}
/** Én sone: navn, type og klasse, høydene og det som gjør den spesiell (bygd som elementer). */
// Kort lenke med bare vertsnavnet («openaip.net»), eller ingenting
function srcLink(c) {
  let host = null;
  try { host = c?.href ? new URL(c.href).hostname.replace(/^www\./, '') : null; } catch { host = null; }
  if (!host) return null;
  const a = el('a', 'as-src', host); a.href = c.href; a.rel = 'noopener noreferrer'; a.target = '_blank'; if (c.label) a.title = c.label;
  return a;
}
// Betegnelsen i navnet på en sone eller i en NOTAM-tekst («EN-D104 …», «ENR120 …», «EFR93A»), uten bindestrek og mellomrom
const desig = (t) => { const m = /^([A-Z]{2})[- ]?([DRP])[- ]?(\d{2,4}[A-Z]?)\b/.exec(String(t || '').trim()); return m ? m[1] + m[2] + m[3] : null; };
const DESIG_RE = /\b([A-Z]{2})[- ]?([DRP])[- ]?(\d{2,4}[A-Z]?)\b/g;
// NOTAM-er om luftrom (Q-kode QR…) som nevner sonen ved betegnelsen. Bare sikre treff: samme betegnelse, med bokstaven.
export function asNotamsFor(z, notams) {
  const d = desig(z.name);
  if (!d) return [];
  return notams.filter((n) => /^QR/.test(n.qcode || '') && [...String(n.text || '').matchAll(DESIG_RE)].some((m) => m[1] + m[2] + m[3] === d));
}
// Hva NOTAM-en gjør med sonen, fra de to siste bokstavene i Q-koden: CA aktivert, CH endret (for eksempel nye grenser).
// Det andre (deaktivert, i bruk, …) sies bare som «nevnt».
/** En sone med nye sidegrenser fra en NOTAM som har trådt i kraft (CH med hjørner i teksten), får omrisset fra NOTAM-en. */
export function withNotamLimits(z, notams, now = Date.now()) {
  const n = asNotamsFor(z, notams).find((x) => notamKind(x) === 'chg' && x.area && notamState(x, now) === 'active');
  return n ? { ...z, poly: n.area, polyFrom: n.number || n.id } : z;
}
export const notamKind = (n) => { const k = String(n.qcode || '').slice(3); return k === 'CA' ? 'act' : k === 'CH' ? 'chg' : 'other'; };
const nums = (list) => list.map((n) => n.number || n.id).join(', ');
/** Én sone: typen som merkelapp, navnet, gulv og tak tydelig, og det andre dempet (bygd som elementer). */
export function asTip(z, tag = 'div', { notams = [], src = asSrc, now = Date.now() } = {}) {
  const box = el(tag, `as-tip ${asGroup(z)}`);
  const head = el('div', 'as-head');
  head.append(el('span', 'as-tag', z.type || '?'), el('strong', 'as-name', z.name));
  if (notams.length) head.append(el('span', 'as-tag as-tag-notam', 'NOTAM'));
  const act = notams.filter((n) => notamKind(n) === 'act'), chg = notams.filter((n) => notamKind(n) === 'chg'), oth = notams.filter((n) => notamKind(n) === 'other');
  box.append(head);
  box.append(el('div', 'as-limits', `${asLimit(z.lower, z.loGnd)} – ${asLimit(z.upper, z.hiGnd)}`));
  box.append(el('div', 'quiet', [z.typeLabel || null, z.cls ? `klasse ${z.cls}` : null].filter(Boolean).join(', ')));
  // Samme tidsvurdering som lista og kartet (public/notamtime.js): aktivert nå, senere, eller tidsplan som må sjekkes
  const st = (n) => notamState(n, now);
  const actNow = act.filter((n) => st(n) === 'active'), actUnknown = act.filter((n) => st(n) === 'unknown'), actLater = act.filter((n) => st(n) === 'upcoming');
  if (actNow.length) box.append(el('div', 'as-active', `Aktivert ved NOTAM ${nums(actNow)}`));
  if (actUnknown.length) box.append(el('div', 'as-active', `Aktiveres ved NOTAM ${nums(actUnknown)} i perioder. Sjekk tidsplanen i NOTAM-en.`));
  for (const n of actLater) { const t = nextStart(n, now); box.append(el('div', 'quiet', `Aktiveres ved NOTAM ${nums([n])}${t ? ` fra ${when(new Date(t).toISOString())}` : ' senere'}`)); }
  if (z.polyFrom) box.append(el('div', 'as-active', `Nye grenser ved NOTAM ${z.polyFrom}: omrisset på kartet er fra NOTAM-en. Høydene står i NOTAM-teksten.`));
  else if (chg.length) box.append(el('div', 'as-active', `Endret ved NOTAM ${nums(chg)}. Det som står i NOTAM-en, gjelder. Omrisset her kan være det gamle.`));
  if (oth.length) box.append(el('div', 'quiet', `Nevnt i NOTAM ${nums(oth)}`));
  if (asIsMil(z)) box.append(el('div', 'quiet', 'Militært treningsområde. Bruken planlegges daglig (AUP/UUP), ikke med NOTAM, så vi vet ikke om det er aktivt nå. Lufttrafikktjenesten vet. Det kan også være aktivitet under området.'));
  const extra = [z.byNotam && !actNow.length && !actUnknown.length && !actLater.length ? 'Aktiveres ved NOTAM' : null, z.onRequest ? 'Etter avtale' : null, z.activity || null].filter(Boolean);
  if (extra.length) box.append(el('div', 'quiet', extra.join(' · ')));
  if (z.unconfirmed) box.append(el('div', 'as-check', 'Ubekreftet: finnes bare i den andre kilden. Sjekk AIP.'));
  else if (z.check?.about === 'cls') box.append(el('div', 'as-check', `Den andre kilden sier klasse ${z.check.other}. Sjekk AIP.`));
  else if (z.check?.about === 'lo') box.append(el('div', 'as-check', 'Kildene er uenige om nedre grense. Den laveste vises. Sjekk AIP.'));
  else if (z.check?.about === 'aip') box.append(el('div', 'as-check', z.check.other === 'mangler' ? 'Står ikke i AIP. Kan være et tillegg (AIP SUP). Sjekk AIP.' : `Avviker fra AIP${Number.isFinite(z.check.was) ? ` (opptil ${z.check.was} km)` : ''}. Sjekk AIP.`));
  else if (z.aip?.changed?.length) box.append(el('div', 'as-aip', z.aip.changed.includes('lagt til') ? 'Fra AIP: mangler hos kilden.' : `Rettet etter AIP: ${z.aip.changed.join(', ')}.`));
  const a = srcLink(z.unconfirmed ? src.ctl : src.zones);
  if (a) box.append(a);
  return box;
}
// Om punktet [lon, lat] er inne i polygonet
function asInside(poly, lon, lat) {
  let inn = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inn = !inn;
  }
  return inn;
}
/** Sonene i et punkt, lavest gulv først (det som betyr mest for den som flyr lavt). */
export function asZonesAt(zones, lon, lat) {
  return zones.filter((z) => asInside(z.poly, lon, lat))
    .sort((a, b) => (a.lo ?? 0) - (b.lo ?? 0) || (a.hi ?? 0) - (b.hi ?? 0) || String(a.name).localeCompare(String(b.name)));
}
/** Lista over sonene i et punkt. onHover(z) markerer omrisset av sonen ved peking, fokus og trykk. */
export function asList(zones, onHover = () => {}, { notams = [], all = [] } = {}) {
  const box = el('div', 'as-list');
  const parts = [zones.length === 1 ? 'Én sone' : zones.length ? `${zones.length} soner` : null, notams.length ? `${notams.length} NOTAM` : null].filter(Boolean);
  box.append(el('div', 'quiet', `${parts.join(' og ')} her${zones.length > 1 ? ', lavest gulv øverst' : ''}`));
  const ol = el('ol');
  for (const z of zones) {
    const li = asTip(z, 'li', { notams: asNotamsFor(z, all) });
    li.tabIndex = 0;
    for (const ev of ['mouseenter', 'focus', 'click']) li.addEventListener(ev, () => onHover(z));
    ol.append(li);
  }
  for (const n of notams) ol.append(notamItem(n, true));
  box.append(ol, el('div', 'quiet', 'AIP og NOTAM gjelder alltid.'));
  return box;
}
// NOTAM som betyr noe for den som flyr (Q-kode: R luftrom, W aktivitet, O hinder, A luftromsorganisering). Resten
// (flyplass, lys, navigasjon o.l.) står under «Vis alle» i lista, aldri skjult uten at det står.
export const notamRelevant = (n) => !n.qcode || /^Q[RWOA]/.test(n.qcode);
// Om punktet er inne i sirkelen til NOTAM-en (minst 1 NM, så punkter kan trykkes på)
const nmBetween = (lat1, lon1, lat2, lon2) => {
  const r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.sqrt(h));
};
export const notamsAt = (notams, lon, lat) => notams.filter((n) => (n.area ? asInside(n.area, lon, lat) : n.circle && nmBetween(lat, lon, n.circle.lat, n.circle.lon) <= Math.max(n.circle.nm, 1)));
// Farge etter hva NOTAM-en gjelder, fra Q-koden: varsel om aktivitet (QW), luftrom (QR), hinder (QO), luftrommets
// organisering og ruter (QA). Tegnforklaringen står i lista.
export const notamCat = (n) => ({ W: 'w', R: 'r', O: 'o', A: 'a' })[String(n.qcode || '')[1]] || 'x';
export const NOTAM_CATS = { w: 'Aktivitet', r: 'Luftrom', o: 'Hinder', a: 'Ruter og organisering' };
// NOTAM i utsnittet (GET /api/v1/notams, schema/v1/notams.json). Mangler de eller er de gamle, står det, aldri at det
// ikke finnes noen. Teksten settes som tekst (textContent), aldri som HTML.
const hhmm = (iso) => new Date(iso).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' });
const when = (iso) => new Date(iso).toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
// Tidsrommet NOTAM vises for: neste 48 timer som standard, eller i dag, i morgen, 7 dager, alle, eller en valgt dato.
// Det som ikke gjelder i tidsrommet, står i lista under «Utenfor tidsrommet», aldri skjult uten at det står.
const H = 3600e3;
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const NOTAM_WHEN = { now: 'nå', '48h': 'neste 48 timer', today: 'i dag', tomorrow: 'i morgen', '7d': 'neste 7 dager', all: 'alle tider', date: 'valgt dato' };
/** [fra, til] i ms for valget, eller null for alle tider. date er «ÅÅÅÅ-MM-DD» (lokal dag). */
export function notamWindow(w = {}, now = Date.now()) {
  const kind = NOTAM_WHEN[w.kind] ? w.kind : '48h';
  if (kind === 'all') return null;
  if (kind === 'now') return [now, now];
  if (kind === '48h') return [now, now + 48 * H];
  if (kind === '7d') return [now, now + 7 * 24 * H];
  // Slutten av dagen er neste midnatt i lokal tid, ikke + 24 timer (dagene ved sommertid er 23 og 25 timer)
  if (kind === 'today') return [now, dayStart(dayStart(now) + 36 * H)];
  if (kind === 'tomorrow') { const s0 = dayStart(dayStart(now) + 36 * H); return [s0, dayStart(s0 + 36 * H)]; }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.date || '');
  if (!m) return [now, now + 48 * H];
  const s0 = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  return [Math.max(s0, now), dayStart(s0 + 36 * H)];
}
const ms = (iso) => (iso ? Date.parse(iso) : NaN);
/** Om NOTAM-en gjelder noe av tidsrommet, med tidsplanen (uten start regnes den som gjeldende). */
export const notamIn = (n, win) => notamInWindow(n, win);
/** Gjelder nå, etter gyldigheten og tidsplanen. Ukjent tidsplan er ikke «aktiv nå», men «sjekk tidsplanen». */
export const notamActive = (n, now = Date.now()) => notamState(n, now) === 'active';
let ntWhen = { kind: '48h', date: null };
export function whenLabel(w = ntWhen) {
  if (w.kind !== 'date') return NOTAM_WHEN[w.kind] || NOTAM_WHEN['48h'];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w.date || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('nb-NO', { weekday: 'short', day: 'numeric', month: 'short' }) : NOTAM_WHEN['48h'];
}
function notamItem(x, tip = false) {
  const li = el('li', tip ? 'notam as-tip as-n' : 'notam');
  const head = el('div', 'as-head');
  head.append(el('span', 'as-tag as-tag-notam', 'NOTAM'), el('strong', 'as-name', [x.number, x.loc].filter(Boolean).join(' ')));
  const state = notamState(x);
  if (state === 'active') head.append(el('span', 'as-tag as-tag-now', 'Aktiv nå'));
  else if (state === 'unknown') head.append(el('span', 'as-tag as-tag-check', 'Sjekk tidsplanen'));
  li.append(head);
  const period = `${x.starts ? when(x.starts) : '?'} til ${x.ends ? when(x.ends) + (x.estimated ? ' (anslått)' : '') : 'permanent'}`;
  li.append(el('div', 'quiet', period + (x.schedule ? ` · ${x.schedule}` : '') + (x.lower || x.upper ? ` · ${x.lower ?? '?'}–${x.upper ?? '?'}` : '')));
  li.append(el('div', 'notam-text', x.text));
  if (tip) { const a = srcLink(asSrc.notam); if (a) li.append(a); }
  return li;
}
export function notamPart(n) {
  const box = el('div', 'notam-part');
  // Kilden står under «Kilder» nede til høyre. Her står bare det som gjelder sikkerheten.
  const tail = () => { box.append(' ', n?.notice || 'Sjekk alltid offisielle NOTAM før flyging.'); };
  if (!n || n.missing) { box.append(el('strong', null, 'NOTAM mangler nå: tjenesten svarer ikke.')); tail(); return box; }
  if (!n.available) { box.append(el('strong', null, 'NOTAM vises ikke her ennå.')); tail(); return box; }
  const age = n.updated_at ? `oppdatert kl. ${hhmm(n.updated_at)}` : 'aldri oppdatert';
  if (n.stale) box.append(el('strong', null, `NOTAM kan være utdatert (${age}).`), ' ');
  const count = n.notams.length;
  if (!count) box.append(`Fant ingen NOTAM i utsnittet i våre data${n.stale ? '' : ` (${age})`}, men de kan mangle.`);
  else {
    // Gjeldende først, så etter start. Utenfor tidsrommet og NOTAM om flyplass, lys o.l. står hver for seg under.
    const win = notamWindow(ntWhen), now = Date.now();
    const order = (a, b) => (notamActive(b, now) - notamActive(a, now)) || ((ms(a.starts) || 0) - (ms(b.starts) || 0));
    const rel = n.notams.filter(notamRelevant).sort(order);
    const main = rel.filter((x) => notamIn(x, win)), later = rel.filter((x) => !notamIn(x, win)), rest = n.notams.filter((x) => !notamRelevant(x)).sort(order);
    const d = el('details', 'notam-list');
    d.append(el('summary', null, `${main.length}${n.truncated ? '+' : ''} NOTAM om luftrom, aktivitet og hindre ${whenLabel()}${n.stale ? '' : ` (${age})`}`));
    const ol = el('ol');
    for (const x of main) ol.append(notamItem(x));
    d.append(ol);
    const sub = (label, list) => {
      if (!list.length) return;
      const all = el('details', 'notam-rest');
      all.append(el('summary', null, label));
      const ol2 = el('ol');
      for (const x of list) ol2.append(notamItem(x));
      all.append(ol2);
      d.append(all);
    };
    sub(`Utenfor tidsrommet: ${later.length} til`, later);
    sub(`Vis alle: ${rest.length} til om flyplass, lys, navigasjon o.l.`, rest);
    box.append(d);
  }
  tail();
  return box;
}
/**
 * Merknaden for luftrommet: når det er hentet, hva som kan mangle, og at AIP og NOTAM gjelder. Hvor det kommer fra,
 * står under «Kilder» nede til høyre (mapSrc.airspace).
 */
export function asNote(r) {
  const p = el('span', 'as-note-text');
  if (!r || r.missing) { p.textContent = 'Luftrommet mangler nå: tjenesten svarer ikke. AIP og NOTAM gjelder.'; return p; }
  const when = r.at ? new Date(r.at).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short' }) : null;
  p.append(when ? `Luftrom hentet ${when}${r.stale ? ', tjenesten svarer ikke nå' : ''}` : 'Luftrom');
  const gap = r.coverage === 'none' ? 'Luftrommet er ikke hentet ennå, så soner mangler.'
    : r.truncated ? 'Det er for mange soner her: bare de laveste vises. Zoom inn.'
      : r.old ? 'Luftrommet her er gammelt.'
        : r.coverage === 'unknown' ? 'Dekningen er ukjent her, så soner kan mangle.'
          : r.coverage === 'partial' ? 'Dekningen er ufullstendig her, så soner kan mangle.' : null;
  if (gap) p.append('. ', el('strong', null, gap));
  if (r.clipped) p.append(' Utsnittet er svært stort: viser luftrommet nærmest midten. Zoom inn for resten.');
  // Siste vellykkede oppdatering på kartet. Feilet en ny henting, vises det forrige med tidspunktet, aldri som nytt.
  const hm = (t) => new Date(t).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' });
  if (r.refreshFailed && r.fetched) p.append(' ', el('strong', 'as-old', `Kunne ikke oppdatere nå: viser luftrom og NOTAM hentet kl. ${hm(r.fetched)}. Prøver igjen.`));
  else if (r.fetched) p.append(` Oppdatert kl. ${hm(r.fetched)}.`);
  p.append(gap ? ' ' : '. ', r.notice || 'Kan være ufullstendig. AIP og NOTAM gjelder alltid.');
  return p;
}
// Luftrom og NOTAM for hele utsnittet, også på stor skjerm. Først hentes det som synes, så et større område rundt i
// bakgrunnen (halvparten så mye til hver side på PC, en firedel på mobil). Flyttes kartet innenfor det, hentes ingenting
// før det er 10 minutter gammelt.
// Står kartet i ro, hentes det på nytt etter 10 minutter, og ett minutt etter en feil (asRefresh), også når det større
// området feilet. Ett kall for luftrom og ett for NOTAM per område, så fartsgrensen i sonen holder.
// Workeren deler området i biter mot tjenesten (src/airspace.js), høyst AS_SPAN grader.
const AS_SPAN = [48, 24], AS_TTL = 10 * 60e3, AS_RETRY = 60e3, AS_KEEP = 2 * 3600e3;
let asFailed = '', asFailedAt = 0, asAt = 0; // asAt: når det som er tegnet (asKey), ble hentet
let asWide = null, asGen = 0; // { box, t, r, notam }: det store området som er hentet
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
function capBox(b, c) {
  const out = b.slice();
  let clipped = false;
  for (const [i, j, k] of [[0, 2, 0], [1, 3, 1]]) {
    if (out[j] - out[i] > AS_SPAN[k]) { const m = k ? c.lat : c.lng; out[i] = Math.floor(m - AS_SPAN[k] / 2); out[j] = out[i] + AS_SPAN[k]; clipped = true; }
  }
  out[1] = Math.max(-90, out[1]); out[3] = Math.min(90, out[3]);
  return { box: out, clipped };
}
async function asFetch(box) {
  const key = box.join(',');
  const nq = get(`api/v1/notams?bbox=${key}`).catch(() => ({ missing: true, available: false, notams: [] }));
  let r;
  try { r = await get(`api/v1/airspace?bbox=${key}`); } catch { r = { missing: true, zones: [] }; }
  let notam;
  try { notam = await nq; } catch { notam = { missing: true, available: false, notams: [] }; }
  return { box, t: Date.now(), r, notam };
}
function asPut(d, clipped) {
  asLast = { ...d.r, clipped, notam: d.notam, box: d.box, fetched: d.t };
  mapSrc.airspace = d.r.missing ? null : { credit: d.r.credit, control_credit: d.r.control_credit };
  mapSrc.notam = d.notam?.credit || null;
  asPaint();
}
async function asDraw() {
  if (!asOn || !map) return;
  if (map.getZoom() < AS_MIN_ZOOM) { asLayer?.clearLayers(); asKey = ''; asLast = null; asZones = []; asNotams = []; asNoteFn?.(null, 'zoom'); return; }
  const b = map.getBounds(), c = b.getCenter();
  const { box, clipped } = capBox([Math.floor(b.getWest() - 0.25), Math.floor(b.getSouth() - 0.25), Math.ceil(b.getEast() + 0.25), Math.ceil(b.getNorth() + 0.25)], c);
  const fresh = asWide && Date.now() - asWide.t < AS_TTL && !asWide.r.missing && !asWide.notam.missing;
  if (fresh && inside(box, asWide.box)) {
    const key = `w:${asWide.box.join(',')}:${clipped}`;
    if (key === asKey) return;
    asKey = key; asAt = asWide.t;
    asPut(asWide, clipped);
    return;
  }
  const key = box.join(',');
  // Samme utsnitt hentes ikke på nytt før det er AS_TTL gammelt, uansett om det større området i bakgrunnen feilet
  if (key === asKey && Date.now() - asAt < AS_TTL) return;
  // Et utsnitt som nettopp feilet, spørres ikke om igjen før kartet er flyttet (eller etter AS_RETRY), så en ny tegning
  // av siden (nye målinger) ikke erstatter feilmeldingen med en gang
  if (key === asFailed && Date.now() - asFailedAt < AS_RETRY) return;
  const prev = asLast;
  asKey = key;
  const gen = ++asGen;
  const d = await asFetch(box);
  if (!asOn || gen !== asGen) return;
  // Det som feilet, spørres om igjen etter AS_RETRY (asRefresh) eller neste gang kartet flyttes. Dekker det som alt er
  // tegnet, utsnittet, beholdes det, merket med tidspunktet det ble hentet, i stedet for å tømme kartet.
  if (d.r.missing || d.notam.missing) {
    asKey = ''; asFailed = key; asFailedAt = Date.now();
    // Høyst AS_KEEP gammelt: etter det står det at luftrommet mangler, ikke soner og NOTAM fra lenge siden
    const keep = prev && !prev.missing && !prev.notam?.missing && prev.box && inside(box, prev.box) && Date.now() - prev.fetched < AS_KEEP;
    if (keep) { asLast = { ...prev, refreshFailed: true }; asPaint(); } else asPut(d, clipped);
    return;
  }
  asFailed = ''; asAt = d.t;
  asPut(d, clipped);
  // Så et større område i bakgrunnen
  const w = box[2] - box[0], h = box[3] - box[1], f = matchMedia('(pointer: fine)').matches ? 0.5 : 0.25;
  const wide = capBox([Math.floor(box[0] - w * f), Math.floor(box[1] - h * f), Math.ceil(box[2] + w * f), Math.ceil(box[3] + h * f)], c).box;
  setTimeout(async () => {
    if (!asOn || gen !== asGen) return;
    const big = await asFetch(wide);
    if (!asOn || gen !== asGen || big.r.missing || big.notam.missing) return;
    asWide = big;
    asKey = `w:${wide.join(',')}:${clipped}`; asAt = big.t;
    asPut(big, clipped);
  }, 400);
}
// Hva tiden gjør med det som er tegnet: tilstanden og tidsrommet for hver NOTAM. Endrer det seg (en aktivering
// begynner eller slutter, tidsrommet flyttes), tegnes kartet og lista på nytt uten å hente, også når utsnittet og
// valgene er de samme og det som er hentet, fortsatt brukes (AS_TTL).
let asTimeKey = '';
function timeKey(now = Date.now()) {
  const all = asLast?.notam?.available ? asLast.notam.notams || [] : [];
  const win = notamWindow(ntWhen, now);
  return all.map((n) => `${n.id}:${notamState(n, now)[0]}${notamIn(n, win) ? 1 : 0}`).join(',');
}
/** Tegner på nytt når tiden har endret hva som gjelder. Kalles hvert 30. sekund mens luftrommet er på. */
export function asTick(now = Date.now()) {
  if (!asOn || !asLast || !asLayer) return false;
  if (timeKey(now) === asTimeKey) return false;
  asPaint();
  return true;
}
/** Henter på nytt når det som er tegnet, er AS_TTL gammelt, eller AS_RETRY etter en feil, også når kartet står i ro. */
export function asRefresh(now = Date.now()) {
  if (!asOn || !map || !asLayer || (!asLast && !asFailed)) return false;
  const due = asFailed ? now - asFailedAt >= AS_RETRY : now - asAt >= AS_TTL;
  if (!due) return false;
  asDraw();
  return true;
}
// unref: i Node (enhetstestene) holder ikke tidtakeren prosessen i live
setInterval(() => { asTick(); asRefresh(); }, 30e3)?.unref?.();
// Tegner det som er hentet, etter valgene (soner, øvingsområder, NOTAM), uten å hente på nytt
function asPaint() {
  if (!asLast || !asLayer) return;
  asTimeKey = timeKey();
  const r = asLast, notam = r.notam;
  asLayer.clearLayers(); asHl = null;
  asSrc = { zones: r.credit || null, ctl: r.control_credit || null, notam: notam?.credit || null };
  const all = notam?.available ? notam.notams || [] : [];
  const win = notamWindow(ntWhen);
  // Sonene følger samme tidsrom som lista: en aktivering utenfor tidsrommet markerer ikke sonen
  const inWin = all.filter((x) => notamIn(x, win)), now = Date.now();
  asNotams = asShow.notam ? inWin.filter(notamRelevant) : [];
  asZones = (r.zones || []).filter((z) => (asIsMil(z) ? asShow.mil : asShow.zones)).map((z) => withNotamLimits(z, inWin, now));
  // Sonene tar ikke imot klikk selv: kartet finner alle sonene i punktet (asPick), så de store ikke skjuler de små
  for (const z of asZones) {
    // Markert som aktiv bare når aktiveringen eller endringen gjelder nå, eller tidsplanen ikke kan leses sikkert
    const active = asNotamsFor(z, inWin).some((n) => notamKind(n) !== 'other' && ['active', 'unknown'].includes(notamState(n, now)));
    L.polygon(z.poly.map(([lon, lat]) => [lat, lon]), { className: `as-zone ${asGroup(z)}${z.byNotam ? ' as-notam' : ''}${active ? ' as-active' : ''}${z.unconfirmed ? ' as-unconfirmed' : ''}`, weight: 1.5, fillOpacity: asIsMil(z) ? 0.04 : 0.12, interactive: false }).addTo(asLayer);
  }
  // NOTAM med sted eller område (sirkelen fra Q-linjen) tegnes med merkelappen «NOTAM». De som gjelder hele regionen,
  // står bare i lista.
  // Har NOTAM-en hjørner i teksten, tegnes området i stedet for sirkelen. Flere på samme sted får ett merke med antallet.
  const tags = new Map();
  for (const n of asNotams) {
    if (!n.circle && !n.area) continue;
    const cls = `as-ntm as-ntm-${notamCat(n)}`;
    let c;
    if (n.area) {
      L.polygon(n.area.map(([lon, lat]) => [lat, lon]), { className: cls, weight: 2, fillOpacity: 0.12, interactive: false }).addTo(asLayer);
      c = [n.area.reduce((a, p) => a + p[1], 0) / n.area.length, n.area.reduce((a, p) => a + p[0], 0) / n.area.length];
    } else {
      c = [n.circle.lat, n.circle.lon];
      if (n.circle.nm > 0) L.circle(c, { radius: n.circle.nm * 1852, className: cls, weight: 1.5, fillOpacity: 0.08, interactive: false }).addTo(asLayer);
      else L.circleMarker(c, { radius: 6, className: cls, weight: 2, fillOpacity: 0.4, interactive: false }).addTo(asLayer);
    }
    const k = `${c[0].toFixed(2)},${c[1].toFixed(2)}`, t = tags.get(k);
    if (t) { t.n += 1; t.cats.add(notamCat(n)); } else tags.set(k, { c, n: 1, cats: new Set([notamCat(n)]) });
  }
  for (const { c, n, cats } of tags.values()) {
    const cat = cats.size === 1 ? [...cats][0] : 'm';
    L.marker(c, { icon: L.divIcon({ className: `as-ntm-tag as-ntm-${cat}`, html: el('span', null, n > 1 ? `NOTAM ${n}` : 'NOTAM'), iconSize: null }), interactive: false, keyboard: false }).addTo(asLayer);
  }
  // Kartet kan flytte seg når boksen åpnes (og hentes på nytt): den markerte sonen beholdes
  if (asHlId != null) asMark(asZones.find((z) => z.id === asHlId) || null);
  asNoteFn?.({ ...r, show: { ...asShow } });
}
function asMark(z) {
  if (asHl) asLayer.removeLayer(asHl);
  asHlId = z?.id ?? null;
  asHl = z ? L.polygon(z.poly.map(([lon, lat]) => [lat, lon]), { className: 'as-hl', weight: 3, fill: false, interactive: false }).addTo(asLayer) : null;
}
// Klikk eller trykk på kartet: lista over sonene i punktet, med omrisset av den øverste markert
function asPick(e) {
  if (!asOn || (!asZones.length && !asNotams.length)) return;
  const { lat, lng } = e.latlng.wrap();
  const here = asZonesAt(asZones, lng, lat), nHere = notamsAt(asNotams, lng, lat);
  if (!here.length && !nHere.length) { asMark(null); return; }
  asMark(here[0] || null);
  const win = notamWindow(ntWhen);
  const all = (asLast?.notam?.available ? asLast.notam.notams || [] : []).filter((x) => notamIn(x, win));
  hidePeek();
  const box = asList(here, asMark, { notams: nHere, all });
  const pop = L.popup({ closeButton: false, autoPan: true, maxWidth: 320, className: 'as-pop' }).setLatLng(e.latlng).setContent(box).openOn(map);
  // Kontrollsone eller TIZ i punktet: hvem man ringer, fra telefonlista i luftromstjenesten, hentet først nå
  const call = here.filter((z) => AS_CALL.has(z.type));
  if (call.length) asCall(box, call, lat, lng).then(() => pop.isOpen() && pop.update());
}
// Sonene der man ringer tårnet eller AFIS før man flyr inn (GET /api/v1/contacts, schema/v1/contacts.json)
export const AS_CALL = new Set(['CTR', 'TIZ', 'TIA', 'ATZ', 'MCTR', 'MATZ']);
const callWords = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9æøå]+/g, ' ').trim();
async function asCall(box, zones, lat, lon) {
  const sec = el('div', 'as-call', null, el('div', 'quiet', 'Henter tårnet …'));
  box.insertBefore(sec, box.lastChild);
  let r;
  try { r = await get(`api/v1/contacts?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&km=0`); } catch { r = { missing: true, contacts: [] }; }
  sec.replaceChildren(callList(zones, r));
}
/** Hvem man ringer for sonene i punktet. Mangler nummeret, står det. Tekst settes som tekst, numrene som tel:-lenker. */
export function callList(zones, r) {
  const out = el('div', null, null, el('b', null, 'Ring før du flyr inn'));
  if (!r || r.missing) { out.append(el('div', 'quiet', 'Telefonlista svarer ikke nå. Sjekk AIP.')); return out; }
  const seen = new Set();
  for (const z of zones) {
    const c = (r.contacts || []).find((x) => callWords(x.zone.name) === callWords(z.name)) || (r.contacts || []).find((x) => x.zone.type === z.type);
    const key = c?.unit ? c.unit.name + c.unit.type : z.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = el('div', 'as-call-row', null, el('div', 'quiet', z.name));
    if (c?.unit) {
      row.append(el('div', null, `${c.unit.name} ${({ TWR: 'tårn', AFIS: 'AFIS', APP: 'innflyging' })[c.unit.type] || c.unit.type || ''}`.trim()));
      const tels = el('div', 'as-tels');
      for (const p of c.unit.phones) { const a = el('a', 'as-tel', p.text); a.href = 'tel:' + p.tel; a.title = 'Fra AIP'; tels.append(a); }
      for (const p of c.unit.extra || []) { const a = el('a', 'as-tel as-tel-x', p.text, el('small', null, p.label)); a.href = 'tel:' + p.tel; a.title = `${p.label}, står ikke i AIP`; tels.append(a); }
      if (!c.unit.phones.length && !(c.unit.extra || []).length) tels.append(el('span', 'as-nonum', 'Nummer mangler i AIP'));
      row.append(tels);
    } else row.append(el('span', 'as-nonum', 'Nummer mangler i AIP'));
    out.append(row);
  }
  out.append(el('div', 'quiet', `Fra AIP${r.edition ? `, utgaven fra ${r.edition}` : ''}.`));
  return out;
}
/** Velger tidsrommet for NOTAM: { kind, date }. Tegner på nytt uten å hente. */
export function setNotamWhen(w) {
  const next = { kind: NOTAM_WHEN[w?.kind] ? w.kind : '48h', date: w?.date || null };
  if (next.kind === ntWhen.kind && next.date === ntWhen.date) return;
  ntWhen = next;
  if (asOn) { map?.closePopup(); asPaint(); }
}
/** Velger hva som vises: { zones, mil, notam }. Tegner på nytt uten å hente. */
export function setAirspaceLayers(show) {
  const next = { zones: show?.zones !== false, mil: show?.mil !== false, notam: show?.notam !== false };
  if (next.zones === asShow.zones && next.mil === asShow.mil && next.notam === asShow.notam) return;
  asShow = next;
  if (asOn) { map?.closePopup(); asPaint(); }
}
/** Slår luftrommet på eller av. onNote(r, why) får svaret, eller null med why «zoom» når kartet er for langt ute. */
export async function setAirspace(on, onNote) {
  await ready;
  asOn = !!on; asNoteFn = onNote || null;
  if (!asOn) { mapSrc.airspace = null; mapSrc.notam = null; }
  if (!asLayer) {
    asLayer = L.layerGroup();
    map.on('moveend', () => { asFailed = ''; clearTimeout(asTimer); asTimer = setTimeout(asDraw, 250); });
    map.on('click', asPick);
    map.on('popupclose', () => asMark(null));
  }
  if (!asOn) { map.removeLayer(asLayer); asLayer.clearLayers(); asKey = ''; asZones = []; asNotams = []; asLast = null; asHl = null; return; }
  asLayer.addTo(map);
  await asDraw();
}

/** Viser stasjonene på kartet. onPick(s) kalles når en markør trykkes. */
export async function showMap(container, stations, { onPick, onPeek, here, focus = [], view = 'wind' }) {
  peekFn = onPeek || null;
  mode = view === 'temp' ? 'temp' : 'wind';
  // Bare det siste kallet tegnes: kalles showMap flere ganger mens Leaflet lastes, vinner den nyeste lista
  const mine = (latest = Symbol('kall'));
  ready ??= setup(container, onPick);
  await ready;
  if (mine === latest) draw(stations, { onPick, here, focus });
}

// Fullskjerm for kartet, likt kartene i Flylogg (fire hjørner ut for å åpne, inn for å lukke, Esc lukker): nettleserens fullskjerm der den finnes,
// ellers fyller kartet hele vinduet med klassen map-full. iPhone og iPad (også iPad som melder seg som Mac med berøring)
// får alltid det siste, fordi fullskjerm der bare er laget for video.
const FS_OPEN = 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5';
const FS_CLOSE = 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5';
const ios = (nav = navigator) => /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
export function fullscreenButton(box, doc = document, resize = () => map?.invalidateSize()) {
  const b = el('button', 'icon-btn map-fs');
  b.type = 'button';
  const path = svgEl('path', { d: FS_OPEN });
  const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(path);
  b.append(svg);
  const native = () => doc.fullscreenElement === box;
  const isOn = () => native() || box.classList.contains('map-full');
  const sync = () => {
    const on = isOn();
    box.classList.toggle('map-full', on);
    doc.body.classList.toggle('map-full-on', on);
    path.setAttribute('d', on ? FS_CLOSE : FS_OPEN);
    b.setAttribute('aria-label', on ? 'Avslutt fullskjerm' : 'Fullskjerm');
    b.title = on ? 'Avslutt fullskjerm (Esc)' : 'Fullskjerm';
    b.setAttribute('aria-pressed', String(on));
    // Leaflet må måle kartet på nytt når størrelsen endres
    requestAnimationFrame(() => resize());
  };
  b.addEventListener('click', async () => {
    if (isOn()) {
      if (native()) await doc.exitFullscreen().catch(() => {});
      box.classList.remove('map-full');
    } else if (!ios() && box.requestFullscreen && doc.fullscreenEnabled) {
      box.classList.add('map-full');
      await box.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    } else box.classList.add('map-full');
    sync();
  });
  doc.addEventListener('fullscreenchange', () => { if (!native() && doc.fullscreenElement == null && box.dataset.wasNative) box.classList.remove('map-full'); box.dataset.wasNative = native() ? '1' : ''; sync(); });
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && box.classList.contains('map-full') && !native()) { box.classList.remove('map-full'); sync(); } });
  sync();
  return b;
}

/**
 * Et enkelt kart med samme bakgrunnskart, zoom og fullskjerm som kartet på forsiden, til andre sider (Flyvær).
 * container ligger i en boks med .map-credit. Gir { L, map }.
 */
export async function baseMap(container) {
  const [lf, layers] = await Promise.all([import('./vendor/leaflet/leaflet.js'), basemap || loadBasemap()]);
  L = L || lf;
  const m = lf.map(container, { zoomControl: false, attributionControl: false, worldCopyJump: true });
  topoLayer(layers).addTo(m);
  for (const c of container.parentElement.querySelectorAll('.map-credit')) c.replaceChildren(...basemapCredit(layers));
  const zoom = el('div', 'map-zoom');
  const btn = (t, label, f) => { const b = el('button', 'icon-btn', t); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', f); return b; };
  zoom.append(btn('+', 'Zoom inn', () => m.zoomIn()), btn('−', 'Zoom ut', () => m.zoomOut()), fullscreenButton(container.parentElement, document, () => m.invalidateSize()));
  container.parentElement.append(zoom);
  return { L: lf, map: m };
}

async function setup(container, onPick) {
  const [lf, layers] = await Promise.all([import('./vendor/leaflet/leaflet.js'), loadBasemap()]);
  L = lf;
  {
    map = L.map(container, { zoomControl: false, attributionControl: false, worldCopyJump: true });
    topoL = topoLayer(layers).addTo(map);
    // Bakgrunn i «Lag og filtre»: bare når flyfoto er satt opp
    const bg = document.getElementById('lp-bg');
    if (bg && photo) {
      bg.hidden = false;
      for (const b of bg.querySelectorAll('[data-bg]')) b.addEventListener('click', () => setBackground(b.dataset.bg));
    }
    setBackground(bgKind);
    fitBelowBanner();
    // Zoomnivået står på kartet (data-zoom) når zoomen er ferdig, så nettlesertestene kan vente på det i stedet for tid
    map.on('zoomend', () => { container.dataset.zoom = String(map.getZoom()); });
    // Et utsnitt fra start, så markører kan legges til før stasjonene er hentet (kartet åpnet direkte)
    map.setView([64, 12], 4);
    container.dataset.zoom = String(map.getZoom());
    layer = L.layerGroup().addTo(map);
    const zoom = el('div', 'map-zoom');
    const btn = (t, label, f) => { const b = el('button', 'icon-btn', t); b.type = 'button'; b.setAttribute('aria-label', label); b.addEventListener('click', f); return b; };
    zoom.append(btn('+', 'Zoom inn', () => map.zoomIn()), btn('−', 'Zoom ut', () => map.zoomOut()));
    container.parentElement.append(zoom);
    zoom.append(fullscreenButton(container.parentElement));
    map.on('click', () => onPick(null));
    // Langt trykk eller høyreklikk: sounding for akkurat det punktet (termikk.html?lat=&lon=). Uten lukkeknapp, fordi
    // Leaflet lager den med innerHTML (stoppes av Trusted Types); trykk på kartet lukker.
    map.on('contextmenu', (e) => {
      const { lat, lng } = e.latlng.wrap();
      const box = el('div', 'map-point');
      const a = el('a', null, 'Termikk og sounding her ›');
      a.href = `termikk.html?lat=${lat.toFixed(3)}&lon=${lng.toFixed(3)}`;
      box.append(el('div', 'quiet', `${num(lat, 2)}° N ${num(lng, 2)}° Ø`), a);
      L.popup({ closeButton: false, autoPan: true, className: 'map-point-pop' }).setLatLng(e.latlng).setContent(box).openOn(map);
    });
    map.on('moveend', render);
    map.on('moveend', () => { for (const f of moveFns) f(); });
    // Oversikten ved peking eller fokus: én boks som flyttes, skjules når kartet flyttes eller zoomes
    peekBox = el('div', 'map-peek');
    peekBox.hidden = true;
    peekBox.setAttribute('role', 'tooltip');
    peekBox.id = 'map-peek';
    container.parentElement.append(peekBox);
    map.on('movestart zoomstart', hidePeek);
  }
}

// Ett element per stasjon, men markøren lages og legges på kartet først når den er i utsnittet og ikke skjules
// av tynningen (render). Med over tusen stasjoner er det mye raskere enn å tegne alle.
// Kartet tegnes hvert 30. sekund og ved hver oppdatering. Markøren for en stasjon som ikke er endret (samme objekt,
// samme visning og like fersk), beholdes, så bare de endrede lages på nytt.
function draw(stations, { onPick, here, focus }) {
  hidePeek();
  const prev = new Map(markers.map((x) => [x.s.id, x]));
  markers = [];
  const pts = [];
  for (const s of stations) {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const fr = freshness(s);
    const old = prev.get(s.id);
    prev.delete(s.id);
    if (old && old.s === s && old.mode === mode && old.fr === fr) { old.rank = rank(s); old.onPick = onPick; markers.push(old); }
    else {
      if (old?.m) layer.removeLayer(old.m);
      markers.push({ s, rank: rank(s), ll: L.latLng(s.lat, s.lon), m: null, onPick, mode, fr });
    }
    pts.push([s.lat, s.lon]);
  }
  for (const x of prev.values()) if (x.m) layer.removeLayer(x.m);
  markers.sort((a, b) => a.rank - b.rank);
  // Størrelsen er først kjent når kartet vises, så utsnittet settes etter invalidateSize
  const fit = !fitted && pts.length;
  fitted ||= fit;
  setTimeout(() => {
    map.invalidateSize();
    if (fit) {
      // Først der piloten er: posisjonen, så favorittene, ellers alle stasjonene
      const fav = stations.filter((s) => focus.includes(s.id) && Number.isFinite(s.lat)).map((s) => [s.lat, s.lon]);
      if (here) map.setView([here.lat, here.lon], 9);
      else if (fav.length) map.fitBounds(fav, { padding: [60, 60], maxZoom: 10 });
      else map.fitBounds(pts, { padding: [30, 30], maxZoom: 11 });
    }
    render();
  }, 0);
}

function markerFor(x) {
  if (x.m) return x.m;
  const s = x.s;
  const icon = L.divIcon({ html: markerEl(s), className: 'mk-wrap', iconSize: [40, 40], iconAnchor: [20, 20] });
  // Varselet («står fast», ising) står i navnet, så det også leses opp og vises ved peking
  const alerts = [s, ...(s.also || [])].map((a) => a.alert).filter(Boolean);
  // Navnet står som aria-label, ikke title: nettleserens egen hjelpetekst la seg oppå oversikten ved peking
  const label = [s.name, ...alerts.map((a) => `⚠ ${a}`)].join(' · ');
  const m = L.marker(x.ll, { icon, keyboard: true, riseOnHover: true });
  m.on('click', (e) => { L.DomEvent.stopPropagation(e); hidePeek(); map.closePopup(); x.onPick(s); });
  m.on('keypress', (e) => { if (e.originalEvent.key === 'Enter') { hidePeek(); x.onPick(s); } });
  // Bare med mus eller penn som kan peke (ikke trykk på mobil, der trykket åpner arket), og ved tastaturfokus
  m.on('mouseover', () => { if (canHover()) schedulePeek(x); });
  m.on('mouseout', () => hidePeek(x));
  m.on('add', () => {
    const node = m.getElement();
    if (!node) return;
    node.setAttribute('aria-label', label);
    node.setAttribute('aria-describedby', 'map-peek');
    // Stasjoner som ikke alle med tilgang ser (eierens og VIP), er ikke med i bildet som deles (public/snap.js)
    if ([s, ...(s.also || [])].some((a) => a.share === false || a.visibility === 'owner')) node.dataset.snapSkip = '1';
    node.addEventListener('focus', () => schedulePeek(x, 0));
    node.addEventListener('blur', () => hidePeek(x));
  });
  x.m = m;
  return m;
}

/**
 * Tynningen på kartet: hvilke av items (sortert med de viktigste først, hver med ll og s) som vises i utsnittet til m,
 * og hvilke av dem som bare blir en prikk. Markører som ligger oppå hverandre, blir små prikker uten tall; den
 * viktigste i hver klynge beholder pil og tall. Prikker som ville ligget nesten oppå en annen prikk, tegnes ikke, så et
 * tett kart zoomet ut ikke blir tusen elementer. Brukes også av kartkortet på «I dag» (mapcard.js). Gir Map(item → dot).
 */
export function thinMarks(items, m = map) {
  const view = m.getBounds().pad(0.25);
  const kept = []; // { l, r, y }: plassen merket og etiketten tar
  const dots = new Set();
  const out = new Map();
  for (const x of items) {
    if (!view.contains(x.ll)) continue;
    const p = m.latLngToLayerPoint(x.ll);
    // Etiketten står til høyre, så et merke tar plass fra 20 px til venstre til enden av tallet
    const box = { l: p.x - 22, r: p.x + labelWidth(x.s), y: p.y };
    const crowded = kept.some((q) => box.l < q.r && q.l < box.r && Math.abs(q.y - box.y) < 30);
    if (!crowded) { kept.push(box); out.set(x, false); } else {
      const cell = `${Math.round(p.x / 14)},${Math.round(p.y / 14)}`;
      if (!dots.has(cell)) { dots.add(cell); out.set(x, true); }
    }
  }
  return out;
}

/** Tegner det som er i utsnittet, tynnet ut (thinMarks). */
function render() {
  if (!map || !markers) return;
  const shown = thinMarks(markers);
  for (const x of markers) {
    if (!shown.has(x)) { if (x.m && layer.hasLayer(x.m)) layer.removeLayer(x.m); continue; }
    const dot = shown.get(x);
    const m = markerFor(x);
    if (!layer.hasLayer(m)) m.addTo(layer);
    m.getElement()?.firstElementChild?.classList.toggle('mk-dot', dot);
    m.setZIndexOffset(dot ? -1000 : 0);
  }
}

// Lavere tall vises først: ferske målinger, så lokale stasjoner (offisielle tynnes ut der det er tett), så startsteder og fjell, så sterkest vind.
// Også kartkortet på «I dag» (mapcard.js) sorterer med den.
export function rank(s) {
  const fr = freshness(s);
  const f = fr === 'fresh' ? 0 : fr === 'stale' ? 1 : 2;
  const v = mode === 'temp' ? (s.latest?.temp_c == null ? 5 : 0) : 0;
  const c = isClub(s) ? 0 : 1;
  return f * 10000 + v * 5000 + c * 1000 + siteRank(s) * 100 - Math.min(99, mode === 'temp' ? 0 : (s.latest?.wind_ms ?? 0));
}


/**
 * Tegnforklaringen: de samme merkene som på kartet (markerEl), laget av oppdiktede eksempler, med tekst. view er
 * «wind» eller «temp», som valget på kartet. Brukes i boksen på kartet og på «Slik leser du siden».
 */
export function legend(view = 'wind') {
  const now = Date.now();
  const ex = (o = {}, latest = {}) => ({
    id: 'eksempel', name: 'Eksempel', site: 'takeoff', source: 'private', kind: 'private', resolution_s: 600, alert: null, status: null,
    ...o, latest: { time: new Date(now - 5 * 60e3).toISOString(), wind_ms: 4, gust_ms: 5, dir_deg: 270, temp_c: 3, quality: [], ...latest },
  });
  const was = mode;
  mode = view === 'temp' ? 'temp' : 'wind';
  const item = (s, text, { dot = false } = {}) => {
    const mk = markerEl(s);
    if (dot) mk.classList.add('mk-dot');
    // Bare symbolet: tallet ved siden av forklares for seg
    mk.querySelector('.mk-v')?.remove();
    mk.setAttribute('aria-hidden', 'true');
    mk.removeAttribute('title');
    return el('li', 'lg-item', null, el('span', 'lg-sym', null, mk), el('span', 'lg-text', text));
  };
  const group = (title, ...items) => el('div', 'lg-group', null, el('p', 'lg-title', title), el('ul', 'lg-list', null, ...items));
  const out = [];
  out.push(group('Merket: hvem som måler',
    item(ex(), 'Rund og mørk: lokale og egne stasjoner, som måler ofte og står der det flys'),
    item(ex({ source: 'other', kind: 'official', site: null }), 'Liten grå firkant: offisielle stasjoner og veistasjoner. Kilden står ved tallet')));
  if (mode === 'wind') {
    out.push(group('Fargen: vinden nå',
      item(ex({}, { wind_ms: 1, gust_ms: 1.5 }), 'Svak: under 2 m/s'),
      item(ex({}, { wind_ms: 4, gust_ms: 5 }), 'Passe: 2–6 m/s'),
      item(ex({}, { wind_ms: 7, gust_ms: 9 }), 'Frisk: 6–9 m/s, eller kast fra 8'),
      item(ex({}, { wind_ms: 10, gust_ms: 13 }), 'Sterk: fra 9 m/s, eller kast fra 11')));
    out.push(group('Hakket og tallene',
      item(ex({}, { dir_deg: 270 }), 'Hakket peker dit vinden blåser (her fra vest)'),
      item(ex({}, { wind_ms: 0, gust_ms: 0, dir_deg: null }), 'Uten hakk: stille eller ukjent retning'),
      el('li', 'lg-item', null, el('span', 'lg-sym lg-num', '4'), el('span', 'lg-text', 'Inni merket: snittvinden i m/s, avrundet')),
      el('li', 'lg-item', null, el('span', 'lg-sym lg-num', '4,2 (6)'), el('span', 'lg-text', 'Ved siden av: snitt og kast i m/s. Flere målere på samme sted: «4,2 / 3,9»'))));
  } else {
    const t = (c, text) => item(ex({}, { temp_c: c }), text);
    out.push(group('Fargen: temperaturen nå',
      t(-12, 'Under −10 °C'), t(-5, '−10 til −3 °C'), t(0, '−3 til 1 °C'), t(4, '1 til 6 °C'),
      t(9, '6 til 12 °C'), t(16, '12 til 20 °C'), t(24, 'Over 20 °C'),
      item(ex({}, { temp_c: null }), 'Hul og stiplet: måler ikke temperatur'),
      el('li', 'lg-item', null, el('span', 'lg-sym lg-num', '3'), el('span', 'lg-text', 'Temperaturen i °C står ved siden av'))));
  }
  out.push(group('Ellers',
    item(ex({}, { time: new Date(now - 2 * 3600e3).toISOString() }), 'Hul og stiplet, uten farge: gammel måling (over 30 min, eller halvannen måleperiode)'),
    item(ex(), 'Liten: stasjoner tett i tett. Zoom inn for hakk og tall', { dot: true }),
    el('li', 'lg-item', null, el('span', 'lg-sym lg-num', '⚠'), el('span', 'lg-text', 'Usikker måling: fastlåst, mulig ising, eller målerne på samme sted spriker'))));
  mode = was;
  return out;
}

// --- Bilde av kartet til deling (public/snap.js) ---

/** Venter til flisene i alle lagene er lastet og gamle prognoselag er tatt bort (høyst wait ms). */
export async function settled(wait = 10e3) {
  await ready;
  const t0 = Date.now();
  const busy = () => {
    let loading = false;
    map.eachLayer((l) => { if (l instanceof L.GridLayer && l.isLoading?.()) loading = true; });
    // Et nytt prognoselag ligger skjult (ov-wait) til flisene er lastet og det er byttet inn (tileSwap), og et nytt
    // kart fra modellfilene står over det gamle til bildet er lastet
    const c = map.getContainer();
    return loading || layersBusy() || !!c.querySelector('.ov-wait') || c.querySelectorAll('.grid-layer').length > 1;
  };
  await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  while (busy() && Date.now() - t0 < wait) await new Promise((ok) => setTimeout(ok, 100));
  // Markørene tegnes etter at kartet har flyttet seg (render i setTimeout), og bildelaget dekodes
  await new Promise((ok) => setTimeout(ok, 120));
}

/** Kartet slik det vises nå, som lerret (uten knapper og paneler, og uten stasjoner som ikke alle ser). */
export async function snapshot({ scale = 1 } = {}) {
  await ready;
  hidePeek();
  const { paintMap } = await import('./snap.js');
  return paintMap(map.getContainer(), { scale });
}

/** Krediteringen for det kartet viser, som tekst i bildet. Navnene kommer fra API-et (D1), aldri fra koden. */
export function snapCredit(layers = shownLayers(), src = mapSrc) {
  const parts = [];
  const dark = document.documentElement.dataset.theme === 'dark', fc = map?.getContainer().classList.contains('fc-on');
  const maps = layers.filter((x) => x.credit).map((x) => (x.credit.includes('©') ? x.credit : `© ${x.credit}`));
  const ph = background() === 'photo';
  if (maps.length) parts.push(`${ph ? 'Flyfoto' : 'Kart'}: ${maps.join(', ')}${dark && !ph ? ' (farger snudd)' : ''}${fc ? ' (gråtonet)' : ''}`);
  if (src.overlay?.label) parts.push(`Termikk: ${src.overlay.label}`);
  if (src.fields?.label) parts.push(`Varselkart: ${src.fields.label}`);
  if (src.airspace?.credit?.label) parts.push(`Luftrom: ${src.airspace.credit.label}${src.airspace.credit.license ? `, ${src.airspace.credit.license}` : ''}`);
  if (src.notam?.label) parts.push(`NOTAM: ${src.notam.label}`);
  return parts.join(' · ');
}
