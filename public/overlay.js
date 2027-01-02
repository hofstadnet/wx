// Været oppå en annen side: kamerabildet og stasjonen i et vindu, uten å bytte side. «I dag» på den samlede siden
// (hofstadnet/app, docs/produkt.md, viewer i kortet) laster denne fila fra /vaeret/ og kaller open og peek.
//
// - Alt hentes fra API-et her, med samme synlighet som ellers i Været. Skallet sender bare id-er.
// - Kamerabildet er det samme store bildet som i Været (openBig i camera.js), med tidslinje, bytte av kamera,
//   kreditering og «Del bilde» der kameraet kan deles. Kameraene hentes fra stasjonene de hører til.
// - Stasjonen: retningsringen, vind og kast, alder og varsler (peek i card.js), vinden de siste tre timene og
//   kameraene. På PC vises oversikten ved peking (peek), og et klikk åpner vinduet. Stasjonssiden er én lenke unna.
// - Stilene står i overlay.css, som lastes første gang, så vinduet aldri vises uten stiler.

import { el, num, ageText } from './lib.js';
import { openBig, cameraStrip, camIcon } from './camera.js';
import { dirDial, dirState, peek as peekBox, sparkline, stationMeta, quickFacts } from './card.js';
import { sectorMatch, windLevel, freshness, doubtful, setSources, placeName, sensorName, LEVELS, compass } from './wind.js';

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEEP_MS = 60e3;
// Mappen denne fila ligger i (/vaeret/ på den samlede siden), så API-et nås uansett hvilken side som laster den
// Fra roten relativt (som før), ellers mappen modulen ligger i (som /vaeret/ når skallet laster den)
const HERE = new URL('./', import.meta.url).pathname;
const BASE = HERE === '/' ? '' : HERE;

let css = null;
function styles() {
  css ??= new Promise((done) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./overlay.css', import.meta.url).pathname;
    link.addEventListener('load', () => done(), { once: true });
    link.addEventListener('error', () => done(), { once: true });
    document.head.append(link);
  });
  return css;
}

// Kildene (navn og kreditering) fra databasen, én gang, som i Været (GET /api/v1/sources)
let sources = null;
const loadSources = () => (sources ??= fetch(`${BASE}api/v1/sources`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
  .then((r) => (r.ok ? r.json() : null)).then((r) => { if (Array.isArray(r?.sources)) setSources(r.sources); }).catch(() => { sources = null; }));

// Stasjonen og målingene de siste tre timene, i ett minutt, så peking og vindu ikke henter det samme to ganger
const got = new Map();
function stationData(id) {
  const hit = got.get(id);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.p;
  const to = Math.floor(Date.now() / 1000);
  const json = (u) => fetch(`${BASE}${u}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then((r) => (r.ok ? r.json() : null));
  const p = Promise.all([
    loadSources(),
    json(`api/v1/stations?ids=${encodeURIComponent(id)}`).then((l) => (Array.isArray(l) ? l.find((x) => x.id === id) || null : null)),
    json(`api/v1/stations/${encodeURIComponent(id)}/observations?from=${to - 3 * 3600}&to=${to}`).catch(() => null),
  ]).then(([, s, rows]) => (s ? { s, rows: Array.isArray(rows) ? rows : [] } : null));
  p.catch(() => got.delete(id));
  got.set(id, { p, at: Date.now() });
  return p;
}

/** Retningsringen med sektorene, som på stasjonskortet. */
function dialOf(s) {
  const o = s.latest;
  const ok = o && freshness(s) === 'fresh' && !doubtful(s);
  const level = ok ? windLevel(o.wind_ms, o.gust_ms) : null;
  const match = ok ? sectorMatch(o.dir_deg, s.sectors) : null;
  const calm = o && o.wind_ms === 0 && o.gust_ms === 0;
  return dirDial(calm ? null : o?.dir_deg ?? null, s.sectors, dirState(match, level));
}

function stationBody(s, rows) {
  const top = el('div', 'wxo-top', null, el('div', 'wxo-dial', null, dialOf(s)), peekBox(s, null));
  const out = [top];
  if (rows.length > 1) out.push(el('div', 'wxo-spark', null, sparkline(rows), el('p', 'spark-label', 'Vind og kast siste 3 timer')));
  if (s.cameras?.length) out.push(cameraStrip(s));
  return out;
}

/**
 * Fanene for målerne på samme sted og raden man sveiper i, som arket på kartet i Været (fillSheet i app.js). items er
 * [{ s, pane }]. onSelect(i) kalles når en annen måler vises. Gir { tabs (null med én måler), row, select, go }.
 */
function tabbed(items, base, onSelect = () => {}) {
  const row = el('div', 'wxo-cards');
  row.append(...items.map((x) => x.pane));
  const tabs = [];
  let cur = 0;
  const select = (i) => {
    cur = i;
    tabs.forEach((t, j) => { t.setAttribute('aria-selected', String(i === j)); t.tabIndex = i === j ? 0 : -1; });
    items.forEach((x, j) => { x.pane.inert = i !== j; });
    onSelect(i);
  };
  // Rutene står med et mellomrom, så kanten av neste rute ikke skimtes; plassen regnes fra rutene selv
  const at = (i) => items[i].pane.offsetLeft - items[0].pane.offsetLeft;
  const go = (i, behavior = 'instant') => row.scrollTo({ left: at(i), behavior });
  if (items.length < 2) { select(0); return { tabs: null, row, select, go }; }
  const list = el('div', 'wxo-tabs');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Målerne på stedet');
  items.forEach(({ s }, i) => {
    const l = s.latest;
    const b = el('button', 'wxo-tab', null, el('span', 'wxo-tn', sensorName(s, base)), el('span', 'wxo-tv', l?.wind_ms != null ? `${num(l.wind_ms)} m/s` : '–'));
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.addEventListener('click', (e) => { e.stopPropagation(); select(i); go(i, 'smooth'); });
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const j = (i + d + items.length) % items.length;
      select(j); go(j, 'smooth'); tabs[j].focus();
    });
    tabs.push(b);
    list.append(b);
  });
  // Sveip: fanen følger ruta som står i raden når rullingen stopper
  let t = 0;
  row.addEventListener('scroll', () => {
    clearTimeout(t);
    t = setTimeout(() => { let i = 0; items.forEach((_, j) => { if (Math.abs(at(j) - row.scrollLeft) < Math.abs(at(i) - row.scrollLeft)) i = j; }); if (i !== cur) select(i); }, 80);
  }, { passive: true });
  select(0);
  return { tabs: list, row, select, go };
}

/** Innholdet for én måler i det lille kortet: som stasjonskortet i Været, uten grafen og lista over målerne. */
function miniPane(s) {
  const o = s.latest;
  const fr = freshness(s);
  const stale = fr !== 'fresh';
  const doubt = doubtful(s);
  const level = o && !stale && !doubt ? windLevel(o.wind_ms, o.gust_ms) : null;
  const pane = el('div', `wxo-mpane${stale || doubt ? ' stale' : ''}`);
  const a = o ? ageText(o.time) : null;
  pane.append(el('p', `wxo-age${stale ? ' old' : ''}`, !o ? 'Ingen målinger ennå' : stale ? `⚠ Gammel måling, ${a}` : a === 'nå' ? 'Målt nå nettopp' : `Målt for ${a} siden`));
  for (const t of [s.status, s.alert !== s.status ? s.alert : null]) if (t) pane.append(el('p', 'wxo-warn', `⚠ ${t}`));
  if (!o) return pane;
  const calm = o.wind_ms === 0 && o.gust_ms === 0;
  const wind = el('div', 'wxo-wind', null,
    el('p', 'wxo-now', null, el('span', 'v', num(o.wind_ms)), el('span', 'u', 'm/s')),
    el('p', 'wxo-gust', null, 'Kast ', el('strong', null, o.gust_ms == null ? '–' : num(o.gust_ms)), ' m/s'),
    level ? el('p', `lvl lvl-${level}`, `${LEVELS[level].symbol} ${LEVELS[level].label}`) : null);
  const dir = el('div', 'wxo-dir', null, dialOf(s),
    el('p', 'wxo-dirt', o.dir_deg == null || calm ? (o.wind_ms === 0 ? 'Stille' : 'Retning –') : `Fra ${compass(o.dir_deg)} ${Math.round(o.dir_deg)}°`));
  pane.append(el('div', 'wxo-mbody', null, wind, dir));
  const facts = quickFacts(s);
  if (facts.length) pane.append(el('div', 'wxo-facts', null, ...facts));
  return pane;
}

/**
 * Det lille kortet over kartet på «I dag» (mapcard.js), i samme uttrykk som stasjonskortet i Været: stedet med merket og
 * høyden, kameraknappen, og for hver måler vinden stort med kast, nivået, retningsringen og merkene for temperatur og
 * varsel. Faner og sveip når stedet har flere målere, og kartet synlig rundt. «Graf, kamera og mer» åpner det store
 * vinduet (onMore(i) med måleren som vises), krysset lukker (onClose). members er stasjonene fra lista kartet alt har.
 */
export async function mini(members, { onMore, onClose } = {}) {
  await styles();
  const many = members.length > 1;
  const base = many ? placeName(members) : members[0]?.name;
  const box = el('div', 'wxo-mini hn-glow');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', `Stasjonen ${base}`);
  let cur = 0;
  const items = members.map((s) => ({ s, pane: miniPane(s) }));
  const { tabs, row, go } = tabbed(items, base, (i) => { cur = i; });
  // Kameraene på stedet (alle målerne), som kameraknappen på kortet i Været; trykk viser bildene stort
  const cams = [];
  for (const s of members) for (const c of s.cameras || []) if (c?.id && !cams.some((x) => x.id === c.id)) cams.push({ id: c.id, station: s.id, name: c.name, label: c.name, timeline: !!c.shots });
  let cam = null;
  if (cams.length) {
    cam = el('button', 'cam-btn wxo-cam', null, camIcon(), cams.length > 1 ? el('span', 'cam-n', String(cams.length)) : null);
    cam.type = 'button';
    cam.setAttribute('aria-label', cams.length > 1 ? `Webkameraer ved ${base} (${cams.length})` : `Webkamera ved ${base}`);
    cam.addEventListener('click', (e) => { e.stopPropagation(); openCameras({ title: base, items: cams, index: 0 }); });
  }
  const close = el('button', 'wxo-x', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Lukk kortet');
  close.addEventListener('click', (e) => { e.stopPropagation(); onClose?.(); });
  const head = el('div', 'wxo-mhead', null, el('div', 'wxo-mtitle', null, el('p', 'wxo-mname', base), stationMeta(members[0], { area: true })), cam, close);
  const more = el('button', 'wxo-more', 'Graf, kamera og mer ›');
  more.type = 'button';
  more.addEventListener('click', (e) => { e.stopPropagation(); onMore?.(cur); });
  box.append(...[head, tabs, row, more].filter(Boolean));
  for (const ev of ['click', 'dblclick', 'mousedown', 'touchstart', 'wheel', 'pointerdown']) box.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  requestAnimationFrame(() => go(0));
  return box;
}

/**
 * Stasjonen i et vindu oppå siden. href er stasjonssiden, som skallet har løst ut fra delens prefiks. others er de andre
 * målerne på samme sted ({ id, href }, fra kartkortet): da står målerne som faner øverst, og innholdet ligger side om
 * side i en rad man sveiper i. Én måler om gangen.
 */
async function openStation(id, href, others = []) {
  const want = [{ id, href }, ...others.filter((o) => ID.test(String(o?.id)) && o.id !== id)].slice(0, 6);
  const [, ...got] = await Promise.all([styles(), ...want.map((o) => stationData(o.id).catch(() => null))]);
  if (!got[0]) return false;
  const members = want.map((o, i) => (got[i] ? { ...got[i], href: o.href } : null)).filter(Boolean);
  const base = members.length > 1 ? placeName(members.map((m) => m.s)) : members[0].s.name;
  const dlg = el('dialog', 'cam-dialog wxo-dialog');
  dlg.setAttribute('aria-label', `Stasjonen ${base}`);
  const close = el('button', 'cam-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', 'Lukk');
  close.addEventListener('click', () => dlg.close());
  const link = el('a', 'wxo-open', 'Åpne stasjonen');
  const foot = el('div', 'wxo-foot');
  const items = members.map((m) => ({ s: m.s, pane: el('div', 'wxo-body', null, ...stationBody(m.s, m.rows)) }));
  const { tabs, row, go } = tabbed(items, base, (i) => {
    const h = members[i].href;
    if (typeof h === 'string' && h) { link.href = h; foot.replaceChildren(link); } else foot.replaceChildren();
  });
  dlg.append(...[el('div', 'cam-head', null, el('h2', null, null, el('span', null, base)), close), tabs, row, foot].filter(Boolean));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  requestAnimationFrame(() => go(0));
  // Fokus på selve vinduet, ikke krysset: på iPhone fikk krysset en fokusring når vinduet ble åpnet med et trykk.
  // Tab går videre til krysset og fanene.
  dlg.tabIndex = -1;
  dlg.focus();
  return true;
}

/**
 * Kameraene slik Været har dem (kreditering, kilde, deling og tidslinje), hentet fra stasjonene de hører til
 * (station i kortet). Samme synlighet som i Været: et kamera brukeren ikke ser, er ikke med. Svarer ikke API-et,
 * gir den null, og vinduet bruker det kortet sa.
 */
async function camerasOf(items) {
  const ids = [...new Set(items.map((c) => c.station).filter((x) => ID.test(String(x))))].slice(0, 6);
  if (!ids.length) return null;
  const r = await fetch(`${BASE}api/v1/stations?ids=${encodeURIComponent(ids.join(','))}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).catch(() => null);
  const list = r?.ok ? await r.json().catch(() => null) : null;
  if (!Array.isArray(list)) return null;
  const byId = new Map();
  for (const st of list) for (const c of st.cameras || []) if (c?.mode === 'image' && c.image && !byId.has(c.id)) byId.set(c.id, { st, c });
  return byId;
}

/**
 * Kamerabildene stort, med tidslinje når kameraet har lagring, knapper for å bytte kamera og «Del bilde» som i Været.
 * Svarer ikke Været med opplysningene om kameraene, vises bildene uten deling og kreditering, med «Prøv igjen». Er det
 * valgte kameraet ikke synlig lenger, står det over bildet, og det første av de andre vises.
 */
async function openCameras({ title, items, index = 0 }) {
  const want = (Array.isArray(items) ? items : []).filter((c) => ID.test(String(c?.id))).slice(0, 6);
  if (!want.length) return false;
  const [, full] = await Promise.all([styles(), camerasOf(want).catch(() => null)]);
  const cams = want.map((c) => {
    const hit = full?.get(c.id);
    // Kameraet fra Været, med stasjonen i navnet når bildene kommer fra flere stasjoner
    if (hit) return { ...hit.c, placeName: hit.st.placeName || hit.st.name };
    if (full) return null; // ikke synlig (lenger) for brukeren
    // Uten svar fra Været: bare bildet, og samme kamera-id, til «Prøv igjen» henter resten
    return {
      id: c.id, name: String(c.label || c.name || 'Webkamera').slice(0, 80), mode: 'image', image: `${BASE}api/v1/cameras/${c.id}/image`,
      partial: true, ...(c.timeline ? { shots: `${BASE}api/v1/cameras/${c.id}/shots` } : {}),
    };
  });
  const at = Math.max(0, Math.min(cams.length - 1, Number(index) || 0));
  const pick = cams[at];
  const shown = cams.filter(Boolean);
  if (!shown.length) return false;
  const places = new Set(shown.map((c) => c.placeName).filter(Boolean));
  const name = places.size === 1 ? [...places][0] : String(title || 'Webkamera').slice(0, 80);
  const notice = pick ? null : 'Kameraet du valgte, er ikke tilgjengelig lenger. Viser ' + shown[0].name + '.';
  // Prøv igjen med samme kamera valgt: plassen i lista som ble vist, tilbake til plassen i items
  const retry = (i) => openCameras({ title, items, index: want.findIndex((c) => c.id === shown[i]?.id) });
  openBig({ id: 'i-dag', name, placeName: name, cameras: shown, notice, retry }, pick || shown[0]);
  return true;
}

/**
 * Åpner et vindu oppå siden: { kind: 'images', items, index, title } eller { kind: 'station', id, href, others }. Gir false
 * når det ikke gikk (ukjent, skjult eller ingen svar), så skallet kan følge lenken i stedet.
 */
export async function open(what) {
  try {
    if (what?.kind === 'images') return await openCameras(what);
    if (what?.kind === 'station' && ID.test(String(what.id))) return await openStation(what.id, what.href, Array.isArray(what.others) ? what.others : []);
  } catch { /* skallet følger lenken */ }
  return false;
}

let pop = null;
/**
 * Oversikten over en stasjon ved peking med mus, ved siden av anchor. Gir en funksjon som skjuler den. Bare én om
 * gangen; den følger ikke musa og tar ingen klikk.
 */
export function peek(what, anchor) {
  let gone = false;
  const hide = () => { gone = true; if (pop?.anchor === anchor) { pop.box.remove(); pop = null; } };
  if (what?.kind !== 'station' || !ID.test(String(what.id)) || !(anchor instanceof Element)) return hide;
  Promise.all([styles(), stationData(what.id)]).then(([, data]) => {
    if (gone || !data || !anchor.isConnected) return;
    pop?.box.remove();
    const box = el('div', 'wxo-pop', null, ...stationBody(data.s, data.rows).slice(0, 2));
    box.setAttribute('role', 'tooltip');
    document.body.append(box);
    const r = anchor.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    const right = r.right + 12 + w <= innerWidth;
    const x = right ? r.right + 12 : Math.max(8, r.left - 12 - w);
    const y = Math.max(8, Math.min(innerHeight - h - 8, r.top + r.height / 2 - h / 2));
    box.style.setProperty('--wxo-x', `${Math.round(x)}px`);
    box.style.setProperty('--wxo-y', `${Math.round(y)}px`);
    pop = { box, anchor };
  }).catch(() => {});
  return hide;
}
