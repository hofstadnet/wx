// Tabellvisningen av stasjonslista: én rad per måler, alle kolonner kan sorteres. Samme utvalg som kortene (filter og
// søk), og sorteringen huskes. Bygges med textContent (Trusted Types).
import { el, num, ageText, batteryInfo } from './lib.js';
import { windLevel, compass, freshness, doubtful, sourceKind, SOURCE_TAG, SITES, sensorText } from './wind.js';
import { kmText } from './card.js';

/** Kolonnene: overskrift, verdi til sortering, og tekst. Batteri og avstand vises bare når noen har verdien. */
export const COLUMNS = [
  { key: 'name', label: 'Stasjon', sort: (s) => s.name.toLocaleLowerCase('nb'), text: (s) => s.name },
  // Usikre målinger (fastlåst, iset) sorteres som tomme, så de ikke står blant de sterkeste
  { key: 'wind', label: 'Vind', unit: 'm/s', num: true, sort: (s) => sure(s)?.wind_ms, text: (s) => numOr(fresh(s)?.wind_ms) },
  { key: 'gust', label: 'Kast', unit: 'm/s', num: true, sort: (s) => sure(s)?.gust_ms, text: (s) => numOr(fresh(s)?.gust_ms) },
  { key: 'dir', label: 'Retning', sort: (s) => fresh(s)?.dir_deg, text: (s) => (fresh(s)?.dir_deg != null ? `${compass(fresh(s).dir_deg)} ${Math.round(fresh(s).dir_deg)}°` : '–') },
  { key: 'temp', label: 'Temp', unit: '°C', num: true, sort: (s) => s.latest?.temp_c, text: (s) => numOr(s.latest?.temp_c) },
  { key: 'age', label: 'Alder', sort: (s) => (s.latest?.time ? -Date.parse(s.latest.time) : null), text: (s) => (s.latest?.time ? ageText(s.latest.time) : '–') },
  { key: 'km', label: 'Avstand', num: true, optional: (list, ctx) => list.some((s) => ctx.km(s) != null), sort: (s, ctx) => ctx.km(s), text: (s, ctx) => kmText(ctx.km(s)) || '–' },
  { key: 'elev', label: 'Høyde', unit: 'moh', num: true, sort: (s) => s.elevation_m, text: (s) => (s.elevation_m != null ? String(Math.round(s.elevation_m)) : '–') },
  { key: 'site', label: 'Type', sort: (s) => SITES[s.site]?.rank ?? 9, text: (s) => SITES[s.site]?.label || '–' },
  { key: 'src', label: 'Kilde', sort: (s) => SOURCE_TAG[sourceKind(s)] || '', text: (s) => SOURCE_TAG[sourceKind(s)] || 'Annen' },
  { key: 'battery', label: 'Batteri', unit: 'V', num: true, optional: (list) => list.some((s) => batteryInfo(s)), sort: (s) => batteryInfo(s)?.v, text: (s) => { const b = batteryInfo(s); return b ? `${b.low ? '⚠ ' : ''}${b.short}` : '–'; } },
];

// Vind og retning bare fra ferske målinger, så en gammel verdi ikke leses som nå
const fresh = (s) => (s.latest && freshness(s) !== 'old' ? s.latest : null);
const numOr = (v) => (v == null ? '–' : num(v));
const sure = (s) => (doubtful(s) ? null : fresh(s));

// Like verdier: målere på samme sted etter hverandre
const samePlace = (a, b) => (a.place || '').localeCompare(b.place || '') || a.name.localeCompare(b.name, 'nb');

/**
 * Sorterer: favorittene alltid øverst (i rekkefølgen de ble valgt), tomme verdier alltid sist. «std» er samme
 * rekkefølge som kortene: favoritter, så etter avstand med posisjon, ellers startsteder og fjell først.
 */
export function sortRows(list, col, dir, ctx) {
  const favs = ctx.favorites ? ctx.favorites() : [];
  const favIx = (s) => { const i = favs.indexOf(s.id); return i < 0 ? Infinity : i; };
  const pinned = list.filter((s) => favIx(s) < Infinity).sort((a, b) => favIx(a) - favIx(b));
  const rest = list.filter((s) => favIx(s) === Infinity);
  if (col === 'std' || !COLUMNS.some((x) => x.key === col)) return [...pinned, ...rest.sort(ctx.standard || ((a, b) => a.name.localeCompare(b.name, 'nb')))];
  return [...pinned, ...sortBy(rest, col, dir, ctx)];
}

function sortBy(list, col, dir, ctx) {
  const c = COLUMNS.find((x) => x.key === col);
  const v = (s) => c.sort(s, ctx);
  return [...list].sort((a, b) => {
    const x = v(a), y = v(b);
    const ex = x == null || Number.isNaN(x), ey = y == null || Number.isNaN(y);
    if (ex || ey) return ex - ey || samePlace(a, b);
    return (typeof x === 'string' ? x.localeCompare(y, 'nb') : x - y) * (dir === 'desc' ? -1 : 1) || samePlace(a, b);
  });
}

/**
 * Tabellen. sort = { col, dir }; onSort(col) bytter sortering. Første kolonne står fast når tabellen rulles sideveis.
 */
export function stationTable(list, ctx, { sort, onSort, limit = Infinity, onMore = null }) {
  const cols = COLUMNS.filter((c) => !c.optional || c.optional(list, ctx));
  const table = el('table', 'st-table');
  const caption = el('caption', 'st-caption', null, el('span', null, sort.col === 'std' ? `Favoritter først, så ${ctx.stdText || 'som i kortene'}` : 'Favoritter først'));
  if (sort.col !== 'std') { const b = el('button', 'link-btn', 'Vanlig rekkefølge'); b.type = 'button'; b.addEventListener('click', () => onSort('std')); caption.append(' · ', b); }
  table.append(caption);
  const head = el('tr');
  for (const c of cols) {
    const th = el('th', c.num ? 'num' : null);
    th.scope = 'col';
    th.dataset.col = c.key;
    const active = sort.col === c.key;
    th.setAttribute('aria-sort', active ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none');
    const b = el('button', 'th-btn', null, el('span', null, c.label), c.unit ? el('span', 'th-unit', c.unit) : '', el('span', 'th-arrow', active ? (sort.dir === 'desc' ? '▼' : '▲') : ''));
    b.type = 'button';
    b.addEventListener('click', () => onSort(c.key));
    th.append(b);
    head.append(th);
  }
  const body = el('tbody');
  // Mange stasjoner: de første radene, og «Vis flere» under tabellen (tusen rader er tungt å tegne på mobil)
  const sorted = sortRows(list, sort.col, sort.dir, ctx);
  for (const s of sorted.slice(0, limit)) {
    const fr = freshness(s);
    const o = fresh(s);
    const level = o && fr === 'fresh' && !doubtful(s) ? windLevel(o.wind_ms, o.gust_ms) : null;
    const tr = el('tr', `${level ? 'lvl-' + level : ''}${fr !== 'fresh' || doubtful(s) ? ' stale' : ''}`.trim() || null);
    tr.dataset.id = s.id;
    for (const c of cols) {
      if (c.key === 'name') {
        const th = el('th', 'st-name');
        th.scope = 'row';
        const a = el('a', null, s.name);
        a.href = `#/stasjon/${encodeURIComponent(s.id)}`;
        th.append(ctx.isFav(s.id) ? el('span', 'st-fav', '★ ') : '', a);
        // Måleren når flere står på samme sted, og ⚠ med varselet når målingen er usikker
        if (s.place) th.append(el('span', 'st-sensor', ` ${sensorText(s)}`));
        if (s.visibility === 'owner') { const o = el('span', 'st-sensor', ' · bare deg'); o.title = 'Privat stasjon: bare du ser målingene'; th.append(o); }
        if (doubtful(s)) {
          const w = el('span', 'st-warn', ' ⚠'); w.title = s.alert || 'Usikker måling'; w.setAttribute('aria-hidden', 'true');
          th.append(w, el('span', 'visually-hidden', `, ${s.alert || 'usikker måling'}`));
        }
        tr.append(th);
      } else tr.append(el('td', `${c.num ? 'num' : ''}${c.key === 'wind' ? ' st-wind' : ''}`.trim() || null, c.text(s, ctx)));
    }
    body.append(tr);
  }
  table.append(el('thead', null, null, head), body);
  const wrap = el('div', 'st-table-wrap', null, table);
  const rest = sorted.length - Math.min(limit, sorted.length);
  if (!rest || !onMore) return wrap;
  const more = el('button', 'pill more-btn', `Vis flere (${rest} til)`);
  more.type = 'button';
  more.addEventListener('click', onMore);
  return el('div', null, null, wrap, el('p', 'more-row', null, more));
}
