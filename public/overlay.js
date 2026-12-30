// Været oppå en annen side: kamerabildet og stasjonen i et vindu, uten å bytte side. «I dag» på den samlede siden
// (hofstadnet/app, docs/produkt.md, viewer i kortet) laster denne fila fra /vaeret/ og kaller open og peek.
//
// - Alt hentes fra API-et her, med samme synlighet som ellers i Været. Skallet sender bare id-er.
// - Kamerabildet er det samme store bildet som i Været (openBig i camera.js), med tidslinje og bytte av kamera.
// - Stasjonen: retningsringen, vind og kast, alder og varsler (peek i card.js), vinden de siste tre timene og
//   kameraene. På PC vises oversikten ved peking (peek), og et klikk åpner vinduet. Stasjonssiden er én lenke unna.
// - Stilene står i overlay.css, som lastes første gang, så vinduet aldri vises uten stiler.

import { el } from './lib.js';
import { openBig, cameraStrip } from './camera.js';
import { dirDial, dirState, peek as peekBox, sparkline } from './card.js';
import { sectorMatch, windLevel, freshness, doubtful, setSources } from './wind.js';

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

/** Stasjonen i et vindu oppå siden. href er stasjonssiden, som skallet har løst ut fra delens prefiks. */
async function openStation(id, href) {
  const [, data] = await Promise.all([styles(), stationData(id)]);
  if (!data) return false;
  const { s, rows } = data;
  const dlg = el('dialog', 'cam-dialog wxo-dialog');
  dlg.setAttribute('aria-label', `Stasjonen ${s.name}`);
  const close = el('button', 'cam-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', 'Lukk');
  close.addEventListener('click', () => dlg.close());
  const foot = el('div', 'wxo-foot');
  if (typeof href === 'string' && href) {
    const a = el('a', 'wxo-open', 'Åpne stasjonen');
    a.href = href;
    foot.append(a);
  }
  dlg.append(el('div', 'cam-head', null, el('h2', null, null, el('span', null, s.name)), close),
    el('div', 'wxo-body', null, ...stationBody(s, rows)), foot);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  close.focus();
  return true;
}

/** Kamerabildene stort, med tidslinje når kameraet har lagring, og knapper for å bytte kamera. */
async function openCameras({ title, items, index = 0 }) {
  const cams = (Array.isArray(items) ? items : []).filter((c) => ID.test(String(c?.id))).slice(0, 6).map((c) => ({
    id: c.id, name: String(c.label || c.name || 'Webkamera').slice(0, 80), mode: 'image', image: `${BASE}api/v1/cameras/${c.id}/image`,
    ...(c.timeline ? { shots: `${BASE}api/v1/cameras/${c.id}/shots` } : {}),
  }));
  if (!cams.length) return false;
  await styles();
  openBig({ id: 'i-dag', name: String(title || 'Webkamera').slice(0, 80), cameras: cams }, cams[Math.max(0, Math.min(cams.length - 1, Number(index) || 0))]);
  return true;
}

/**
 * Åpner et vindu oppå siden: { kind: 'images', items, index, title } eller { kind: 'station', id, href }. Gir false
 * når det ikke gikk (ukjent, skjult eller ingen svar), så skallet kan følge lenken i stedet.
 */
export async function open(what) {
  try {
    if (what?.kind === 'images') return await openCameras(what);
    if (what?.kind === 'station' && ID.test(String(what.id))) return await openStation(what.id, what.href);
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
