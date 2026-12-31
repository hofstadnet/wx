// «Hvor godt modellene har truffet her»: tabellen fra GET …/verify-site og …/takeoffs/{id}/verify
// (schema/v1/siteverify.json, fc/src/siteverify.js), med valg av sesong og hvor lenge før. Brukes på stasjonssiden og
// i Flyværet. Viser bare det API-et gir: hvilken modell som er best, avgjøres i varselmodulen.

import { el, get, num } from './lib.js';
import { modelLabel, loadModels } from './models.js';

export const SEASONS = [['summer', 'Flysesongen (apr–sep)'], ['all', 'Hele året']];
export const LEADS = [[1, 'Dagen før'], [0, 'Samme dag'], [2, 'To døgn før']];
const TTL = 10 * 60e3;
const cache = new Map();
const signed = (v) => (v == null ? '–' : `${v > 0 ? '+' : ''}${num(v)}`);
const monthText = (m) => (m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('nb-NO', { month: 'short', year: 'numeric' }) : '');

/** Linja over tabellen: hvilken modell som har truffet best, eller at de er omtrent like, eller at det er for lite. */
export function verdictText(d) {
  if (d.best) return `Best her: ${modelLabel(d.best)}.`;
  if (d.close.length > 1) return `Omtrent like gode her: ${d.close.map((m) => modelLabel(m)).join(', ')}. Forskjellen er for liten til å si hvem som er best.`;
  if (d.models.length) return `For lite å sammenligne ennå: ingen modell har ${d.min_hours} timer med målinger.`;
  return null;
}

/** Hvor tallene kommer fra: stasjonen på starten, eller stasjonene i nærheten med avstand. */
export function basisText(d) {
  if (d.basis === 'near') {
    if (!d.stations.length) return 'Ingen stasjon står på startstedet, og ingen i nærheten har målinger å sammenligne med.';
    const list = d.stations.map((s) => `${s.name || s.id} (${num(s.distance_km)} km${s.elevation_m != null ? `, ${s.elevation_m} moh` : ''})`).join(', ');
    return `Ingen stasjon står på startstedet. Tallene er fra ${d.stations.length > 1 ? 'stasjonene' : 'stasjonen'} i nærheten: ${list}. Vinden på starten kan være en annen.`;
  }
  if (d.basis === 'on') return `Fra stasjonen på startstedet${d.stations[0]?.name ? ` (${d.stations[0].name})` : ''}.`;
  return null;
}

/** Radene i tabellen: [modell, vind ±, vind +/−, kast +/−, retning, timer, lite]. */
export function accuracyRows(d) {
  return d.models.map((m) => ({
    model: m.model, best: m.model === d.best, few: !m.enough,
    cells: [modelLabel(m.model), `${num(m.wind.mae)} m/s`, signed(m.wind.bias), signed(m.gust?.bias),
      m.dir ? `${m.dir.mae}°` : '–', String(m.hours)],
  }));
}

function seg(list, value, pick) {
  const box = el('div', 'seg acc-seg');
  for (const [v, label] of list) {
    const b = el('button', null, label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(v === value));
    b.addEventListener('click', () => pick(v));
    box.append(b);
  }
  return box;
}

/** Tabellen og forklaringen for svaret. */
export function accuracyTable(d) {
  const parts = [];
  const verdict = verdictText(d), basis = basisText(d);
  if (verdict) parts.push(el('p', 'acc-verdict', verdict));
  if (!d.models.length) {
    parts.push(el('p', 'quiet', 'Kommer når varslene er sammenlignet med målingene her. Det tar noen dager etter hver dag.'));
    if (basis) parts.push(el('p', 'quiet acc-basis', basis));
    return parts;
  }
  const rows = accuracyRows(d);
  parts.push(el('div', 'table-wrap', null, el('table', 'fc-verify acc-table', null,
    el('thead', null, null, el('tr', null, null, el('th', null, 'Modell'), el('th', 'num', 'Avvik vind'), el('th', 'num', 'Vind +/−'),
      el('th', 'num', 'Kast +/−'), el('th', 'num', 'Avvik retning'), el('th', 'num', 'Timer'))),
    el('tbody', null, null, ...rows.map((r) => {
      const tr = el('tr', [r.best ? 'acc-best' : '', r.few ? 'acc-few' : ''].filter(Boolean).join(' ') || null);
      r.cells.forEach((c, i) => tr.append(el('td', i ? 'num' : null, c)));
      return tr;
    })))));
  const span = d.from_month ? ` Målt ${monthText(d.from_month)}${d.to_month !== d.from_month ? `–${monthText(d.to_month)}` : ''}.` : '';
  parts.push(el('p', 'quiet acc-note', `«Avvik vind» er snittavviket mellom varslet og målt vind. «+/−» over null betyr at modellen varsler for mye. «Avvik retning» er snittet i grader når det blåste minst 2 m/s. «Timer» er hvor mange timer med målinger tallet bygger på; under ${d.min_hours} er det for lite til å stole på, og raden er grå.${span} Bare timene på dagen (kl. 04–20 UTC). Hvordan modellen har truffet før, er ingen garanti for i dag.`));
  if (basis) parts.push(el('p', 'quiet acc-basis', basis));
  return parts;
}

/**
 * Et avsnitt som henter og viser treffsikkerheten fra url (uten spørrestreng), med egne valg for sesong og hvor lenge
 * før. heading: overskriften (h3), eller null uten.
 */
export function accuracySection(url, { heading = 'Hvor godt modellene har truffet her' } = {}) {
  const box = el('section', 'acc');
  let season = 'summer', lead = 1, ask = 0;
  const body = el('div', 'acc-body');
  const controls = el('div', 'acc-controls');
  const draw = () => controls.replaceChildren(
    seg(SEASONS, season, (v) => { season = v; draw(); load(); }),
    seg(LEADS, lead, (v) => { lead = v; draw(); load(); }));
  async function load() {
    const n = ++ask, key = `${url}?lead=${lead}&season=${season}`, hit = cache.get(key);
    let d = hit && Date.now() - hit.at < TTL ? hit.d : null;
    if (!d) {
      body.replaceChildren(el('p', 'quiet', 'Henter …'));
      try {
        [d] = await Promise.all([get(key), loadModels()]);
        cache.set(key, { at: Date.now(), d });
      } catch {
        if (n === ask) body.replaceChildren(el('p', 'quiet', 'Treffsikkerheten svarer ikke nå.'));
        return;
      }
    }
    if (n === ask) body.replaceChildren(...accuracyTable(d));
  }
  if (heading) box.append(el('h3', null, heading));
  box.append(controls, body);
  draw();
  load();
  return box;
}
