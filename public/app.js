// Forsiden: favoritter øverst, så de nærmeste, så resten sortert med startsteder og fjell først. Kart og en side per
// stasjon. Laget for mobil i felt: store tall og trykkflater, og siste kjente målinger med alder også uten dekning.
// Styringen av stasjoner og kilder ligger på /stasjoner.html.

import { $, el, svgEl, num, clock, get, HttpError, LOGIN_TEXT, mergeRows, sinceLast, credit } from './lib.js';
import { COUNTRIES, countryOf, countyOf, shownId, distanceKm, matches, passes, freshness, siteRank, isRoad, sourceOf, SOURCES, SITES, regionOf, REGION_ORDER, distanceBand, BAND_ORDER, mergePlaces, placeName, srcGroups, SRC_GROUPS, compareSensors, sensorName, meanWind, setSources, officialGroup, sourceCredits } from './wind.js';
import { card, row, peek } from './card.js';
import { stationTable } from './table.js';
import { loadMeasurements, loadForecast, loadTakeoffs, setCanThermal, prefetchMeasurements } from './detail.js';
import { setCanLearn } from './learn.js';
import { loadModels as loadModelInfo, modelLabel, modelInfo } from './models.js';
import { startSync, prefChanged } from './sync.js';

const REFRESH_MS = 60e3;
const SPARK_H = 3;
const NEAREST = 3;
const LS = { fav: 'wx.favorites', last: 'wx.stations', sources: 'wx.sources', datasets: 'wx.datasets', near: 'wx.near', filter: 'wx.filter', open: 'wx.open', view: 'wx.listView', sort: 'wx.tableSort', mapMode: 'wx.mapMode', airspace: 'wx.airspace', asLayers: 'wx.airspaceLayers', notamWhen: 'wx.notamWhen' };
// Tabellen viser så mange rader først, og «Vis flere» legger til like mange
const TABLE_STEP = 200;
const SEARCH_MAX = 60;
let tableLimit = TABLE_STEP;
const FOLD_OVER = 25; // flere stasjoner enn dette: gruppene lukkes, så lista er kort å bla i
const DEFAULT_FILTER = { roads: false, country: '', regions: [], counties: [], hideSrc: [], sources: [], sites: [], areas: [], minElev: 0, groupPlaces: true, favs: true };

let stations = [];
// Målere på samme sted (place) vises som én stasjon med de andre i also
let mergedFrom = null, mergedList = [];
const places = () => { if (mergedFrom !== stations) { mergedFrom = stations; mergedList = mergePlaces(stations); } return mergedList; };
// Hver måler er en egen stasjon med egen id (favoritter, lenker, grafer). place brukes bare til å vise dem sammen.
const byId = (id) => stations.find((s) => s.id === id);
/** Stasjonen med de andre målerne på samme sted i also, så kortet kan vise dem side om side. */
function withMates(s) {
  if (!s?.place) return s;
  const raw = stations.filter((o) => o.place === s.place && o.id !== s.id);
  if (!raw.length) return s;
  // Snitt over samme vindu for alle målerne, slutt ved den eldste siste målingen, så de kan sammenlignes rettferdig
  const end = Math.min(...[s, ...raw].map((o) => Date.parse(o.latest?.time || 0)));
  const avg = (o) => ({ ...o, avg_ms: meanWind(spark.get(o.id), end) });
  const mates = raw.map(avg);
  return { ...avg(s), also: mates, placeName: placeName([s, ...raw]) };
}
/** Holder målere på samme sted rett etter hverandre, der den første av dem står. */
function keepPlacesTogether(list) {
  const out = [], seen = new Set();
  for (const s of list) {
    if (seen.has(s.id)) continue;
    const mates = s.place ? list.filter((o) => o.place === s.place) : [s];
    for (const o of mates) { seen.add(o.id); out.push(o); }
  }
  return out;
}
let fetchedAt = 0;
let built = 0; // byggetidspunktet for lista vi har, fra Workeren (since i neste kall)
let fullAt = 0; // siste hele liste
const FULL_MS = 10 * 60e3;
let problem = null; // null, «offline», «login» eller «error»
let problemText = '';
let me = null; // svaret fra /api/me
let triedAt = 0; // siste forsøk, også de som feilet, så tidsuret ikke prøver hvert tiende sekund uten dekning
const spark = new Map(); // stasjon -> målinger siste SPARK_H timer
let detailRange = { hours: 24 };
const RANGE_HOURS = [3, 12, 24, 72, 168];
let here = null; // posisjonen, bare i minnet og bare etter ja fra brukeren
let query = '';

const store = {
  get(k, fallback) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full eller av: gjelder til siden lukkes */ } },
};
let filter = { ...DEFAULT_FILTER, ...store.get(LS.filter, {}) };
// Landene var kildegrupper før (Sverige, Finland); nå velges landet for seg
filter.hideSrc = (filter.hideSrc || []).filter((k) => !['norge', 'sverige', 'finland'].includes(k));
const favorites = () => store.get(LS.fav, []);

const ctx = {
  // Et sammenslått kort er favoritt når en av målerne på stedet er det, og av fjerner alle
  isFav: (id) => favorites().includes(id),
  toggleFav(id) {
    const f = favorites();
    store.set(LS.fav, f.includes(id) ? f.filter((x) => x !== id) : [...f, id]);
    prefChanged('favorites');
    render();
    loadSparks();
  },
  km: (s) => (here ? distanceKm(here.lat, here.lon, s.lat, s.lon) : null),
  spark: (id) => spark.get(id),
};

// --- Henting ---

async function refresh() {
  const btn = $('#refresh');
  btn.disabled = true; btn.classList.add('spin');
  triedAt = Date.now();
  try {
    // Hele lista ved start og hvert FULL_MS, ellers bare stasjonene som er endret siden lista vi har (since)
    const full = !built || !stations.length || Date.now() - fullAt > FULL_MS;
    const got = await get(`api/v1/stations?since=${full ? 0 : built}`, { revalidate: true });
    if (got.full) { stations = got.stations; fullAt = Date.now(); } else if (got.stations.length) {
      const by = new Map(got.stations.map((x) => [x.id, x]));
      const had = new Set(stations.map((x) => x.id));
      stations = stations.map((x) => by.get(x.id) || x).concat(got.stations.filter((x) => !had.has(x.id)));
    }
    built = got.built;
    fetchedAt = Date.now();
    problem = null;
    // Lista som brukes uten dekning, lagres ved hel liste og når siden skjules: å skrive tusenvis av stasjoner hvert
    // minutt er tungt på mobil
    if (got.full) saveLast();
    render({ tick: true });
    loadSparks();
  } catch (e) {
    problem = e instanceof HttpError ? (e.status === 401 ? 'login' : 'error') : 'offline';
    problemText = e instanceof HttpError ? e.message : '';
    // Uten tilgang skal ingen lagrede målinger bli liggende
    if (e instanceof HttpError && (e.status === 401 || e.status === 403)) { showLogin(e.status === 403); return; }
    render();
  } finally {
    btn.disabled = false; btn.classList.remove('spin');
  }
}

async function loadSparks() {
  const to = Math.floor(Date.now() / 1000), from = to - SPARK_H * 3600;
  // Favorittene og de nærmeste trengs bare i lista; på stasjonssiden og kartet bare målerne som deler sted (snittene).
  // Lista henter dem når den vises (hashchange).
  const base = route().view === 'list' ? [...favorites(), ...nearest().map((s) => s.id)] : [];
  // Målerne på samme sted trengs også, for å sammenligne snittene
  // Alle målere som deler sted med en annen, så snittene kan sammenlignes i kort, rader, tabell og kart
  const shared = new Set(stations.filter((s) => s.place && stations.some((o) => o !== s && o.place === s.place)).map((s) => s.id));
  const ids = new Set([...base, ...shared]);
  // Bare stasjoner med en måling nyere enn det vi har, og bare målingene etter den siste vi har
  const newer = (s) => { const r = spark.get(s.id); return !r || (s.latest?.time && (!r.length || Date.parse(s.latest.time) > Date.parse(r[r.length - 1].time))); };
  const want = stations.filter((s) => ids.has(s.id) && freshness(s) !== 'old' && newer(s));
  if (!want.length) return;
  // Ett kall per 20 stasjoner (GET /api/v1/observations?ids=), ikke ett per stasjon: med mange favoritter traff siden
  // ellers fartsgrensen i sonen (20 kall per 10 s per IP) og fikk 429 på stasjonslista
  const chunks = [];
  for (let i = 0; i < want.length; i += 20) chunks.push(want.slice(i, i + 20));
  await Promise.all(chunks.map(async (part) => {
    const since = Math.min(...part.map((s) => sinceLast(spark.get(s.id), from)));
    try {
      const got = await get(`api/v1/observations?ids=${part.map((s) => encodeURIComponent(s.id)).join(',')}&from=${since}&to=${to}`);
      for (const s of part) if (got[s.id]) spark.set(s.id, mergeRows(spark.get(s.id), got[s.id], from));
    } catch { /* kortene klarer seg uten graf */ }
  }));
  if (route().view === 'list') renderOverview({ tick: true });
}

const peeking = new Map();
/** Vindgrafen for målerne som vises ved peking på kartet; samme kall og samme lager som kortene, ett per måler. */
function peekSparks(list) {
  const to = Math.floor(Date.now() / 1000), from = to - SPARK_H * 3600;
  return Promise.all(list.map((s) => {
    if (!peeking.has(s.id)) peeking.set(s.id, get(`api/v1/stations/${encodeURIComponent(s.id)}/observations?from=${from}&to=${to}`)
      .then((got) => { if (!spark.has(s.id)) spark.set(s.id, mergeRows(null, got, from)); })
      .catch(() => { if (!spark.has(s.id)) spark.set(s.id, []); })
      .finally(() => peeking.delete(s.id)));
    return peeking.get(s.id);
  }));
}

// --- Utvalg og rekkefølge ---

const byRank = (a, b) => siteRank(a) - siteRank(b) || a.name.localeCompare(b.name, 'nb');

/** De nærmeste stasjonene med ferske målinger som passer filteret, uten favorittene. */
function nearest() {
  if (!here) return [];
  const fav = favorites();
  // Et sted vises bare én gang: ikke steder som allerede står som favoritt, og bare én måler per sted
  const seen = new Set(fav.map(byId).filter((s) => s?.place).map((s) => s.place));
  return stations
    .filter((s) => !fav.includes(s.id) && passes(s, filter) && freshness(s) === 'fresh')
    .map((s) => ({ s, km: ctx.km(s) }))
    .filter((x) => x.km != null)
    .sort((a, b) => a.km - b.km)
    .filter(({ s }) => !s.place || (!seen.has(s.place) && seen.add(s.place)))
    .slice(0, NEAREST)
    .map((x) => x.s);
}

function filterCount() {
  return (filter.roads ? 1 : 0) + (filter.country ? 1 : 0) + filter.regions.length + filter.counties.length + filter.hideSrc.length + filter.sources.length + filter.sites.length + filter.areas.length + (filter.minElev ? 1 : 0) + (filter.favs === false ? 1 : 0);
}

function setFilter(patch) {
  filter = { ...filter, ...patch };
  store.set(LS.filter, filter);
  render();
  loadSparks();
}

function chip(label, pressed, onClick, { count } = {}) {
  const b = el('button', 'chip-btn', label);
  b.type = 'button';
  b.setAttribute('aria-pressed', String(pressed));
  if (count != null) b.append(el('span', 'count', String(count)));
  b.addEventListener('click', onClick);
  return b;
}
const toggleIn = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const countBy = (list, key) => { const m = new Map(); for (const s of list) { const k = key(s); m.set(k, (m.get(k) || 0) + 1); } return m; };
const COUNTRY_ORDER = Object.keys(COUNTRIES);
/** Steder i rekkefølge: land, så de kjente landsdelene nord til sør, så navn. */
function placeOrder(keys) {
  const rank = (k) => { const i = REGION_ORDER.indexOf(k); return i < 0 ? 50 : i; };
  return keys.sort((x, y) => rank(x) - rank(y) || x.localeCompare(y, 'nb'));
}

/** Landvalget: «Alle land» og hvert land som har stasjoner. Ett land om gangen; region og fylke nullstilles. */
function countryChips() {
  const n = countBy(stations, (s) => countryOf(s) || '');
  const have = COUNTRY_ORDER.filter((c) => n.get(c));
  if (have.length < 2 && !filter.country) return [];
  const pick = (c) => setFilter({ country: c, regions: [], counties: [] });
  return [chip('Alle land', !filter.country, () => pick('')), ...have.map((c) => chip(COUNTRIES[c], filter.country === c, () => pick(c), { count: n.get(c) }))];
}

function renderFilters() {
  // Fokus på en knapp i hurtigvalg eller filter beholdes når de tegnes på nytt (samme tekst i samme område)
  const act = document.activeElement;
  const area = act?.closest?.('#quick, #filters');
  const key = area && act.matches('button') ? { area: area.id, text: act.textContent } : null;
  try { renderFiltersInner(); } finally {
    if (key) [...document.querySelectorAll(`#${key.area} button`)].find((b) => b.textContent === key.text)?.focus({ preventScroll: true });
  }
}

function renderFiltersInner() {
  const n = filterCount();
  const fb = $('#filter-btn');
  fb.setAttribute('aria-label', n ? `Filter, ${n} valgt` : 'Filter');
  $('#filter-count').hidden = !n;
  $('#filter-count').textContent = String(n);
  fb.setAttribute('aria-pressed', String(n > 0));

  // Hurtigvalg: hva stasjonen er og hvor den står (ikke leverandøren), og veistasjoner. Kilden står i filteret.
  const roads = stations.filter(isRoad).length;
  const quick = [];
  const siteKeys = Object.keys(SITES).filter((k) => k !== 'road' && stations.some((s) => s.site === k && !isRoad(s)));
  for (const k of siteKeys) {
    quick.push(chip(SITES[k].label, filter.sites.includes(k), () => setFilter({ sites: toggleIn(filter.sites, k) }), { count: stations.filter((s) => s.site === k && !isRoad(s)).length }));
  }
  if (roads) quick.push(chip('Veistasjoner', filter.roads, () => setFilter({ roads: !filter.roads }), { count: roads }));
  $('#quick').replaceChildren(...quick);
  $('#quick').hidden = !quick.length;
  quickEnd();
  const cs = countryChips();
  $('#country').replaceChildren(...cs);
  $('#country').hidden = !cs.length;

  const panel = $('#filters');
  if (panel.hidden) return;
  const group = (title, ...kids) => el('div', 'f-group', null, el('p', 'f-label', title), el('div', 'f-chips', null, ...kids));
  const parts = [];
  // Samme valg som på kartet: trykk for å skjule eller vise en gruppe
  parts.push(group('Vis kilder', ...srcChips()));
  // Region og fylke i landet som er valgt; fylkene følger regionene som er valgt
  const inCountry = stations.filter((s) => !filter.country || countryOf(s) === filter.country);
  const regions = countBy(inCountry, regionOf);
  if (regions.size > 1 || filter.regions.length) parts.push(group('Region', ...placeOrder([...regions.keys()]).map((k) => chip(k, filter.regions.includes(k), () => setFilter({ regions: toggleIn(filter.regions, k), counties: [] }), { count: regions.get(k) }))));
  const counties = countBy(inCountry.filter((s) => !filter.regions.length || filter.regions.includes(regionOf(s))), (s) => countyOf(s) || '');
  if ([...counties.keys()].some(Boolean) && (counties.size > 1 || filter.counties.length)) parts.push(group('Fylke', ...[...counties.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b, 'nb')).map((k) => chip(k || 'Uten fylke', filter.counties.includes(k), () => setFilter({ counties: toggleIn(filter.counties, k) }), { count: counties.get(k) }))));
  const sites = [...new Set(stations.map((s) => s.site || (isRoad(s) ? 'road' : 'none')))].sort((a, b) => (SITES[a]?.rank ?? 5) - (SITES[b]?.rank ?? 5));
  if (sites.length > 1) parts.push(group('Beliggenhet', ...sites.map((k) => chip(SITES[k]?.label || 'Ikke satt', filter.sites.includes(k), () => setFilter({ sites: toggleIn(filter.sites, k) })))));
  const areas = [...new Set(stations.map((s) => s.area || ''))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b, 'nb'));
  if (areas.length > 1) parts.push(group('Område', ...areas.map((k) => chip(k || 'Uten område', filter.areas.includes(k), () => setFilter({ areas: toggleIn(filter.areas, k) })))));
  parts.push(group('Høyde', ...[0, 200, 500, 800].map((m) => chip(m ? `Over ${m} moh` : 'Alle', filter.minElev === m, () => setFilter({ minElev: m })))));
  if (stations.some((s) => s.place)) parts.push(group('Visning', chip('Samle målere på samme sted', filter.groupPlaces, () => setFilter({ groupPlaces: !filter.groupPlaces }))));
  const reset = el('button', 'link-btn', 'Nullstill filteret');
  reset.type = 'button';
  reset.disabled = !n;
  reset.addEventListener('click', () => setFilter({ ...DEFAULT_FILTER }));
  parts.push(el('div', 'f-foot', null, reset));
  panel.replaceChildren(...parts);
}

/**
 * Kildene som kan slås av og på, med antall: gruppene fra API-et, vei, landene, egne og andre. Inne betyr at gruppen vises.
 * Brukes både i filteret i lista og øverst på kartet, så valgene alltid er de samme.
 */
/** Favorittene vises alltid, også når kilden deres er skjult, til valget «Favoritter» slås av. */
const favShown = (s) => filter.favs !== false && ctx.isFav(s.id);

function srcChips() {
  const out = [];
  const roads = stations.filter(isRoad).length;
  const roadChip = () => chip('Vei', filter.roads, () => setFilter({ roads: !filter.roads }), { count: roads });
  let road = !roads;
  for (const [k, label] of Object.entries(SRC_GROUPS)) {
    const n = stations.filter((s) => srcGroups(s).includes(k)).length;
    if (!n) continue;
    out.push(chip(label, !filter.hideSrc.includes(k), () => setFilter({ hideSrc: toggleIn(filter.hideSrc, k) }), { count: n }));
    // Vei rett etter den første gruppen med offisielle stasjoner, ellers sist
    if (!road && k === officialGroup()) { out.push(roadChip()); road = true; }
  }
  if (!road) out.push(roadChip());
  return out;
}

/** Kildene som har stasjoner nå, med antall, flest først. En ny kilde kommer med av seg selv når den første stasjonen finnes. */
function activeSources() {
  const count = new Map();
  for (const s of stations) for (const o of [s, ...(s.also || [])]) { const k = sourceOf(o); count.set(k, (count.get(k) || 0) + 1); }
  return sourceCredits().filter((x) => count.get(x.id)).sort((a, b) => count.get(b.id) - count.get(a.id))
    // Kort navn: det som står foran første parentes eller komma i krediteringen, som i radene
    .map((x) => ({ ...x, n: count.get(x.id), name: x.credit.split(/\s*[(,]/)[0].trim() || x.credit }));
}

function licenseEl(x) {
  if (!x.license_url) return el('span', 'src-lic', x.license);
  const a = el('a', 'src-lic', x.license);
  a.href = x.license_url; a.rel = 'noopener noreferrer'; a.target = '_blank';
  return a;
}

/** Én kort linje under lista: navnene på kildene, og lenke til siden med lisenser og lenker. */
let sourceNoteKey = '';
function renderSourceNote() {
  const box = $('#source-note');
  if (!box) return;
  const list = activeSources();
  const key = list.map((x) => `${x.id}:${x.name}`).join(',');
  if (key === sourceNoteKey && box.childNodes.length) return;
  sourceNoteKey = key;
  const more = el('a', null, 'Kilder og lisenser');
  more.href = '#/kilder';
  // Navnene lenker til kilden, så krediteringen med lenke står på hver side der målingene vises
  const parts = list.length ? ['Målinger fra '] : ['Krediteringen står ved tallene. '];
  list.forEach((x, k) => { if (k) parts.push(k === list.length - 1 ? ' og ' : ', '); parts.push(credit({ credit: x.name, credit_url: x.credit_url })); });
  if (list.length) parts.push('. ');
  box.replaceChildren(...parts, more);
}

/**
 * Siden «Kilder»: krediteringen slik kilden vil ha den, med lenke, antall stasjoner, og beskrivelse og lisens når
 * API-et har dem. Alt kommer fra databasen (GET /api/v1/sources); ingenting om kildene står i koden.
 */
function renderSources() {
  const list = activeSources();
  const ul = el('ul', 'src-list');
  for (const x of list) {
    ul.append(el('li', null, null,
      el('p', 'src-name', null, credit({ credit: x.credit, credit_url: x.credit_url })),
      x.description ? el('p', 'src-desc', x.description) : null,
      el('p', 'src-meta', null, x.license ? licenseEl(x) : null,
        el('span', null, `${x.n} ${x.n === 1 ? 'stasjon' : 'stasjoner'}${x.group_label && x.group_label !== x.label ? ` · ${x.group_label}` : ''}`))));
  }
  const parts = [list.length ? ul : el('p', 'quiet', 'Ingen stasjoner er hentet ennå.')];
  // Andre data siden bruker (stedsnavn, grenser), med kreditering fra databasen. Vises selv uten stasjoner.
  if (datasets.length) {
    const dl = el('ul', 'src-list');
    for (const d of datasets) dl.append(el('li', null, null, el('p', 'src-name', null, credit(d)), d.description ? el('p', 'src-desc', d.description) : null));
    parts.push(el('h2', 'src-h2', 'Andre data'), dl);
  }
  $('#src-body').replaceChildren(...parts);
}

/** Datasettene fra GET /api/v1/sources (datasets): bare tekst og https-lenker. */
let datasets = [];
function setDatasets(list) {
  datasets = (Array.isArray(list) ? list : []).filter((d) => d && typeof d.credit === 'string' && d.credit.trim()).map((d) => ({
    credit: d.credit.trim(), credit_url: typeof d.credit_url === 'string' && /^https:\/\//.test(d.credit_url) ? d.credit_url : null,
    description: typeof d.description === 'string' && d.description.trim() ? d.description.trim() : null,
  }));
}


/** Toner ut hurtigvalgene mot høyre bare når det er flere å rulle til. */
function quickEnd() {
  const q = $('#quick');
  q.classList.toggle('at-end', q.scrollLeft + q.clientWidth >= q.scrollWidth - 4);
}

// --- Visning ---

function renderStatus() {
  const up = $('#updated');
  const shown = stations.filter((s) => passes(s, filter)).length;
  up.textContent = fetchedAt ? `Oppdatert ${clock(fetchedAt)} · ${shown} av ${stations.length} stasjoner vises` : '';
  const b = $('#offline');
  b.hidden = !problem;
  b.replaceChildren();
  if (problem === 'login') {
    const a = el('a', null, 'Last siden på nytt');
    a.href = location.pathname;
    b.append(el('span', null, `${LOGIN_TEXT} `), a);
  } else if (problem === 'offline') {
    b.textContent = fetchedAt ? `Ingen forbindelse. Viser målingene hentet kl. ${clock(fetchedAt)}.` : 'Ingen forbindelse, og ingen lagrede målinger ennå.';
  } else if (problem === 'error') {
    // Samme som på I dag og i Konto: hva som skjedde, og «Prøv igjen» (siden prøver også selv hvert minutt)
    const retry = el('button', 'link-btn', 'Prøv igjen');
    retry.type = 'button';
    retry.addEventListener('click', () => refresh());
    b.append(el('span', null, `${problemText.replace(/\.$/, '')}.${fetchedAt ? ` Viser målingene hentet kl. ${clock(fetchedAt)}.` : ''} `), retry);
  }
}

// Store grupper tegnes ROW_STEP rader om gangen, med «Vis flere» (W-07: 2 500 rader i én gruppe tok 2,4 s på PC).
// Hvor mange som er vist per gruppe, huskes til siden lastes på nytt, så oppdateringen hvert minutt ikke lukker dem.
const ROW_STEP = 200;
const rowLimit = new Map();
function rowsStep(key, list, opts) {
  const limit = rowLimit.get(key) || ROW_STEP;
  if (list.length <= limit) return rows(list, opts);
  const items = filter.groupPlaces ? keepPlacesTogether(list) : list;
  // Ikke del et sted med flere målere mellom to bolker
  let end = limit;
  while (filter.groupPlaces && end < items.length && items[end].place && items[end].place === items[end - 1].place) end++;
  const more = el('button', 'pill more-btn', `Vis flere (${items.length - end} til)`);
  more.type = 'button';
  const box = el('div', null, null, rows(items.slice(0, end), opts), el('p', 'more-row', null, more));
  more.addEventListener('click', () => {
    rowLimit.set(key, end + ROW_STEP);
    const next = rowsStep(key, list, opts);
    box.replaceWith(next);
    next.querySelector?.('.more-btn')?.focus();
  });
  return box;
}
const section = (title, ...children) => el('section', 'group', null, el('h2', null, title), ...children);
const cards = (list) => el('div', 'cards', null, ...list.map((s) => card(withMates(s), ctx)));
/**
 * Rader, én per måler. Gruppert (standard): målere på samme sted står etter hverandre under stedsnavnet.
 */
function rows(list, opts) {
  const ul = el('ul', 'rows hn-card hn-glow');
  const items = filter.groupPlaces ? keepPlacesTogether(list) : list;
  for (let i = 0; i < items.length; i++) {
    const s = items[i];
    const mates = filter.groupPlaces && s.place ? items.slice(i).filter((o) => o.place === s.place) : [];
    if (mates.length > 1) {
      const name = placeName(mates);
      const li = el('li', 'place-group');
      // Varselet om sprik står én gang, under stedsnavnet
      const warns = [...new Set(mates.flatMap((a, j) => mates.slice(j + 1).map((b) => compareSensors(a, b))).filter(Boolean))];
      li.append(el('p', 'place-head', null, el('span', null, name), el('span', 'place-note', `${mates.length} målere på samme sted`)),
        ...warns.map((w) => el('p', 'also-warn place-warn', `⚠ ${w}`)),
        el('ul', 'rows inner', null, ...mates.map((o) => row(withMates(o), ctx, { ...opts, placeName: name }))));
      ul.append(li);
      i += mates.length - 1;
    } else ul.append(row(withMates(s), ctx, opts));
  }
  return ul;
}

/** Husker hvilket element i lista som har fokus, så det får fokus igjen etter at lista er bygget på nytt. */
function focusKey() {
  const a = document.activeElement;
  // Sorteringsknappen i tabellen
  const col = a?.closest?.('#groups th[data-col]');
  if (col) return { col: col.dataset.col };
  const host = a?.closest?.('#groups [data-id]');
  if (!host) return null;
  const cls = a.classList.contains('star') ? '.star' : a.matches('summary') ? 'summary' : 'a';
  return { id: host.dataset.id, cls, section: host.closest('section, details')?.firstElementChild?.textContent };
}

function restoreFocus(k) {
  if (!k) return;
  if (k.col) { $('#groups').querySelector(`th[data-col="${CSS.escape(k.col)}"] button`)?.focus({ preventScroll: true }); return; }
  const hosts = [...$('#groups').querySelectorAll(`[data-id="${CSS.escape(k.id)}"]`)];
  const host = hosts.find((h) => h.closest('section, details')?.firstElementChild?.textContent === k.section) || hosts[0];
  host?.querySelector(k.cls)?.focus({ preventScroll: true });
}

/** En gruppe som kan lukkes. Siden husker hvilke som er åpne. */
function foldGroup(title, n, make, isOpen) {
  const d = el('details', 'group fold-group');
  d.open = isOpen;
  d.append(el('summary', null, null, el('span', null, title), el('span', 'count', String(n))));
  // Radene lages først når gruppen åpnes: med over tusen stasjoner er det mange tusen elementer i lukkede grupper
  let built = false;
  const build = () => { if (!built && d.open) { built = true; d.append(make()); } };
  build();
  d.addEventListener('toggle', () => {
    build();
    const open = new Set(store.get(LS.open, []));
    if (d.open) open.add(title); else open.delete(title);
    store.set(LS.open, [...open]);
  });
  return d;
}

/** Når det er mange stasjoner og ingen favoritter: det raskeste for en pilot er stasjonene nær startstedet. */
function nearPrompt() {
  const b = el('button', 'near-cta', 'Vis stasjonene nær meg');
  b.type = 'button';
  b.addEventListener('click', () => askPosition());
  return el('div', 'near-prompt hn-card', null, b, el('p', 'quiet', 'Eller søk på navnet, og trykk på stjerna for å få stasjonen øverst. Posisjonen blir i nettleseren.'));
}

/** Kort (standard) eller tabell. Valget huskes. */
const listView = () => (store.get(LS.view, 'cards') === 'table' ? 'table' : 'cards');
for (const b of document.querySelectorAll('#list-view button')) {
  b.addEventListener('click', () => { store.set(LS.view, b.dataset.list); renderOverview(); });
}

function renderOverview({ tick = false } = {}) {
  renderSourceNote();
  for (const b of document.querySelectorAll('#list-view button')) b.setAttribute('aria-pressed', String(b.dataset.list === listView()));
  if (!tick || !$('#filters').contains(document.activeElement)) renderFilters();
  const fk = focusKey();
  const favIds = favorites();
  const favs = favIds.map(byId).filter(Boolean);
  const out = [];
  if (listView() === 'table') {
    // Tabell: samme utvalg som kortene (søk, ellers filteret og favorittene), sortert på kolonnen som er valgt
    const list = query ? stations.filter((s) => matches(s, query)) : stations.filter((s) => passes(s, filter) || favShown(s));
    const sort = store.get(LS.sort, { col: 'std', dir: 'asc' });
    const onSort = (col) => {
      if (col === 'std') { store.set(LS.sort, { col: 'std', dir: 'asc' }); renderOverview(); return; }
      // Tall starter med høyeste (sterkest vind, nyest), tekst med A
      const first = ['wind', 'gust', 'temp', 'elev', 'battery'].includes(col) ? 'desc' : 'asc';
      store.set(LS.sort, { col, dir: sort.col === col ? (sort.dir === 'asc' ? 'desc' : 'asc') : first });
      renderOverview();
      document.querySelector(`.st-table th[data-col="${CSS.escape(col)}"] button`)?.focus();
    };
    // Vanlig rekkefølge: som kortene, etter avstand med posisjon, ellers startsteder og fjell først
    const stale = (s) => (freshness(s) === 'fresh' ? 0 : freshness(s) === 'stale' ? 1 : 2);
    const standard = (a, b) => stale(a) - stale(b) || (here ? ctx.km(a) - ctx.km(b) : byRank(a, b));
    out.push(list.length ? stationTable(list.map(withMates), { ...ctx, favorites, standard, stdText: here ? 'nærmest først' : 'startsteder og fjell først, så etter navn' }, { sort, onSort, limit: tableLimit, onMore: () => { tableLimit += TABLE_STEP; renderOverview(); } }) : el('p', 'quiet', query ? 'Ingen stasjoner passer søket.' : 'Ingen stasjoner passer filteret.'));
  } else if (query) {
    const hits = stations.filter((s) => matches(s, query)).sort(byRank);
    // Et kort søk kan treffe hundrevis: de beste først, og beskjed om å skrive mer
    const shown = hits.slice(0, SEARCH_MAX);
    const box = hits.length ? rows(shown, { area: true }) : el('p', 'quiet', 'Ingen stasjoner passer søket.');
    out.push(section(`Treff på «${query}»`, box));
    if (hits.length > SEARCH_MAX) out.push(el('p', 'quiet more-row', `Viser ${SEARCH_MAX} av ${hits.length} treff. Skriv mer for å finne resten.`));
  } else {
    const near = nearest();
    if (favs.length) out.push(section('Favoritter', cards(favs)));
    if (near.length) out.push(section('Nærmest deg', cards(near)));
    const shown = new Set([...favs, ...near].map((s) => s.id));
    // Steder som står i et kort lenger opp (kortet lister alle målerne der), vises ikke igjen i båndene
    const shownPlaces = new Set([...favs, ...near].filter((s) => s.place).map((s) => s.place));
    const rest = stations.filter((s) => !shown.has(s.id) && !shownPlaces.has(s.place) && passes(s, filter));
    const live = rest.filter((s) => freshness(s) !== 'old');
    const old = rest.filter((s) => freshness(s) === 'old').sort(byRank);
    // Med få stasjoner og ingen favoritter blir alle kort; ellers kompakte rader
    const asCards = !favs.length && !near.length && live.length <= 4;
    if (!favs.length && !here && live.length > FOLD_OVER) out.push(nearPrompt());
    if (asCards && live.length) out.push(section(favs.length || near.length ? 'Andre stasjoner' : 'Stasjonene', cards(live.sort(byRank))));
    else if (live.length) {
      // Med posisjon: etter avstand. Uten: etter område eller landsdel, startsteder og fjell først i hver
      // Uten posisjon: etter region, eller etter fylke når én region er valgt og fylkene er kjent
      const byCounty = filter.regions.length === 1 && live.some(countyOf);
      const key = here ? (s) => distanceBand(ctx.km(s)) : byCounty ? (s) => countyOf(s) || 'Uten fylke' : regionOf;
      const order = here ? BAND_ORDER : byCounty ? [] : REGION_ORDER;
      const stale = (s) => (freshness(s) === 'fresh' ? 0 : 1);
      const sort = here ? (x, y) => stale(x) - stale(y) || ctx.km(x) - ctx.km(y) : (x, y) => stale(x) - stale(y) || byRank(x, y);
      const groups = new Map();
      for (const s of live) { const k = key(s); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(s); }
      const keys = [...groups.keys()].sort((x, y) => ((order.indexOf(x) + 1) || 99) - ((order.indexOf(y) + 1) || 99) || x.localeCompare(y, 'nb'));
      const fold = live.length > FOLD_OVER && keys.length > 1;
      // Med posisjon: åpne bånd til minst fem stasjoner vises (de nærmeste piloten bryr seg om)
      let nearOpen = 0;
      const open = new Set(store.get(LS.open, []));
      keys.forEach((k, i) => {
        const make = () => rowsStep(`g:${k}`, groups.get(k).sort(sort), { area: true });
        if (keys.length === 1) { out.push(section(favs.length || near.length ? 'Andre stasjoner' : 'Stasjonene', make())); return; }
        if (!fold) { out.push(section(k, make())); return; }
        // Første gruppe er åpen med posisjon (de nærmeste); ellers husker siden hvilke som er åpne
        const autoOpen = here && !open.size && nearOpen < 5;
        if (autoOpen) nearOpen += groups.get(k).length;
        out.push(foldGroup(k, groups.get(k).length, make, open.has(k) || autoOpen));
      });
    }
    if (old.length) {
      const d = el('details', 'group old-group');
      d.append(el('summary', null, `Uten ferske målinger (${old.length})`));
      // Radene lages først når gruppen åpnes (den gjenåpnes under hvis den var åpen)
      d.addEventListener('toggle', () => { if (d.open && d.children.length < 2) d.append(rowsStep('old', old, { area: true })); });
      out.push(d);
    }
  }
  // Behold om gruppen med gamle målinger er åpen
  const wasOpen = $('#groups .old-group')?.open;
  const y = window.scrollY;
  // Tabellen rulles i egen ramme: behold posisjonen når den tegnes på nytt
  const wrap = $('#groups .st-table-wrap');
  const tScroll = wrap ? [wrap.scrollLeft, wrap.scrollTop] : null;
  $('#groups').replaceChildren(...out);
  const wrap2 = $('#groups .st-table-wrap');
  if (tScroll && wrap2) [wrap2.scrollLeft, wrap2.scrollTop] = tScroll;
  if (wasOpen && $('#groups .old-group')) $('#groups .old-group').open = true;
  restoreFocus(fk);
  if (tick) window.scrollTo(0, y);
  const status = $('#status');
  // Ingen stasjoner og ingen lagret liste fordi tjenesten feilet eller nettet mangler: si det der lista skulle stått,
  // med «Prøv igjen», ikke bare i stripen øverst over en tom side
  if (!stations.length && !fetchedAt && (problem === 'error' || problem === 'offline')) {
    const retry = el('button', 'pill', 'Prøv igjen');
    retry.type = 'button';
    retry.addEventListener('click', () => refresh());
    status.replaceChildren(el('span', null, problem === 'offline' ? 'Stasjonene kunne ikke hentes uten forbindelse. ' : 'Stasjonene kunne ikke hentes nå. '), retry);
  } else if (!stations.length) status.textContent = fetchedAt ? 'Ingen stasjoner er lagt inn ennå.' : problem ? '' : 'Henter …';
  else if (!favs.length && !query && (here || stations.length <= FOLD_OVER)) status.textContent = 'Trykk på stjerna ved en stasjon for å få den øverst.';
  else status.textContent = '';
  $('#near').setAttribute('aria-pressed', String(!!here));
}

/** Spør om posisjonen bare når brukeren trykker. Posisjonen sendes aldri til serveren. */
function askPosition(auto = false) {
  if (here && !auto) {
    here = null;
    store.set(LS.near, false);
    render();
    return;
  }
  if (!navigator.geolocation) { $('#status').textContent = 'Nettleseren kan ikke gi posisjon.'; return; }
  $('#near').classList.add('busy');
  navigator.geolocation.getCurrentPosition(
    (p) => {
      here = { lat: p.coords.latitude, lon: p.coords.longitude };
      store.set(LS.near, true);
      $('#near').classList.remove('busy');
      render();
      loadSparks();
    },
    () => { $('#near').classList.remove('busy'); if (!auto) $('#status').textContent = 'Fikk ikke posisjonen. Sjekk at nettleseren har lov.'; },
    { maximumAge: 5 * 60e3, timeout: 15e3 },
  );
}

// --- Stasjonssiden ---

function renderDetail(id, { load = true } = {}) {
  { const h = route().hours ?? 24; if (detailRange.from == null && detailRange.hours !== h) detailRange = { hours: h }; }
  // Adressen kan ha id eller ID-en som vises (display_id)
  const s = stations.find((x) => x.id === id) || stations.find((x) => shownId(x) === id);
  // På stasjonssiden står de andre målerne på samme sted under tallene, med lenke til sine egne grafer
  const view = withMates(s);
  const sec = $('#detail');
  // Brødsmulene: Stasjoner › land › fylke › kommune, det som er kjent
  const crumbs = $('#detail-crumbs');
  if (crumbs) {
    const home = el('a', null, 'Stasjoner'); home.href = '#/';
    const c = s ? countryOf(s) : null;
    crumbs.replaceChildren(home, ...[c && COUNTRIES[c], s && countyOf(s), typeof s?.municipality === 'string' ? s.municipality.trim() : null].filter(Boolean).map((t) => el('span', null, t)));
  }
  // Uten lista fordi tjenesten feilet eller nettet mangler: si det, med «Prøv igjen», ikke «Henter …» for alltid
  const failed = !stations.length && !fetchedAt && (problem === 'error' || problem === 'offline');
  let empty = el('p', null, stations.length ? 'Fant ikke stasjonen.' : 'Henter …');
  if (failed) {
    const retry = el('button', 'pill', 'Prøv igjen');
    retry.type = 'button';
    retry.addEventListener('click', () => refresh());
    empty = el('p', null, problem === 'offline' ? 'Stasjonen kunne ikke hentes uten forbindelse. ' : 'Stasjonen kunne ikke hentes nå. ', retry);
  }
  $('.detail-card', sec).replaceChildren(s ? card(view, ctx, { big: true, link: false }) : empty);
  for (const b of sec.querySelectorAll('.ranges button')) b.setAttribute('aria-pressed', String(Number(b.dataset.h) === detailRange.hours));
  // Ukjent stasjon: grafer, tabell, varsel og startsteder fra forrige stasjon skjules (style.css #detail.missing)
  sec.classList.toggle('missing', !s);
  if (!s) document.title = 'Vær';
  if (!s || !load) return;
  document.title = `${s.name} · Vær`;
  const now = Math.floor(Date.now() / 1000);
  const from = detailRange.from ?? now - detailRange.hours * 3600;
  const to = detailRange.to ?? now;
  // Svaret brukes bare hvis samme stasjon og tidsrom fortsatt vises (ikke byttet mens det ble hentet)
  const range = detailRange;
  loadMeasurements(sec, s, from, to, () => range === detailRange && route().id === id, { live: range.to == null, hours: range.hours });
  loadForecast(sec, s, () => route().id === id);
  loadTakeoffs(sec, s, () => route().id === id);
}

// --- Kartet ---

let pickedPlace = null;
// Måleren som vises i arket når stedet har flere (valgt med fanene øverst i arket)
let pickedMember = null;
/** Kortene for et sted på kartet: ett per måler, hvert med de andre målerne. */
const membersOf = (s) => (s ? [s, ...(s.also || [])].map(({ also, placeName: _p, ...o }) => withMates(o)) : []);
/**
 * Arket på kartet: ett kort om gangen, også når stedet har flere målere. Da ligger kortene side om side i en rad man
 * sveiper i (scroll-snap), og målerne står som faner øverst med vinden nå; et trykk på en fane blar dit. Hver måler
 * har fortsatt eget kort med egen stjerne og egne grafer. To kort under hverandre fylte hele kartet på mobil
 * (Kristoffer 2.1.2027).
 */
function fillSheet(sheet, members) {
  if (!members.length) return;
  const cur = members.find((o) => o.id === pickedMember) || members[0];
  pickedMember = cur.id;
  const many = members.length > 1;
  const bar = el('div', 'sheet-bar');
  const row = el('div', 'sheet-cards');
  const cards = members.map((o) => card(o, ctx, { compact: true, mates: !many }));
  row.append(...cards);
  const tabs = [];
  const select = (i) => {
    pickedMember = members[i].id;
    tabs.forEach((t, j) => { t.setAttribute('aria-selected', String(i === j)); t.tabIndex = i === j ? 0 : -1; });
    cards.forEach((c, j) => { c.inert = i !== j; });
  };
  if (many) {
    const list = el('div', 'sheet-tabs');
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', 'Målerne på stedet');
    const base = placeName(members);
    members.forEach((o, i) => {
      const l = o.latest;
      const b = el('button', 'sheet-tab', null, el('span', 'st-name', sensorName(o, base)), el('span', 'st-v', l ? `${num(l.wind_ms)} m/s` : '–'));
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', (e) => { e.stopPropagation(); select(i); go(i, 'smooth'); });
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const j = (i + d + members.length) % members.length;
        select(j); go(j, 'smooth'); tabs[j].focus();
      });
      tabs.push(b);
      list.append(b);
    });
    bar.append(list);
    // Sveip: fanen følger kortet som står midt i raden når rullingen stopper
    let t = 0;
    row.addEventListener('scroll', () => {
      clearTimeout(t);
      t = setTimeout(() => { const i = Math.round(row.scrollLeft / Math.max(1, row.clientWidth)); if (members[i] && members[i].id !== pickedMember) select(i); }, 80);
    }, { passive: true });
  }
  const go = (i, behavior = 'instant') => row.scrollTo({ left: i * row.clientWidth, behavior });
  const close = el('button', 'icon-btn sheet-close', null);
  close.type = 'button';
  close.setAttribute('aria-label', 'Lukk kortet');
  close.append(svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }));
  close.firstChild.append(svgEl('path', { d: 'M6 6l12 12M18 6 6 18' }));
  close.addEventListener('click', (e) => { e.stopPropagation(); pickedPlace = null; pickedMember = null; sheet.hidden = true; sheet.replaceChildren(); });
  bar.append(close);
  sheet.replaceChildren(bar, row);
  const i = members.indexOf(cur);
  if (many) { select(i); requestAnimationFrame(() => go(i)); }
}
/** Filteret i ord, for kartet: «uten Andre, over 500 moh». */
function filterText({ hidden = true, country = true, roads = true } = {}) {
  const parts = [country && filter.country ? COUNTRIES[filter.country] : null, ...filter.regions, ...filter.counties.map((k) => k || 'Uten fylke'), ...(hidden ? filter.hideSrc.map((k) => `uten ${SRC_GROUPS[k] || k}`) : []),...filter.sites.map((k) => SITES[k]?.label || 'Ikke satt'), ...filter.sources.map((k) => SOURCES[k] || k),
    ...filter.areas.map((a) => a || 'Uten område'), filter.minElev ? `over ${filter.minElev} moh` : null, roads && filter.roads ? 'med veistasjoner' : null].filter(Boolean);
  return parts.join(', ');
}

/**
 * Kartet har én knapp, «Lag og filtre», som åpner valgene gruppert (land, stasjoner, luftrom). På kartet står bare
 * det som er slått på, som små merker som skrus av med ett trykk. Linja med hvor mange som vises, kommer kort når
 * filteret endres, og blir stående bare når filteret skjuler alle stasjonene, så kartet ikke ser tomt ut ved en feil.
 */
const mapNote = { sig: null, until: 0, t: 0, closed: null };
const allStations = () => ({ ...DEFAULT_FILTER, roads: filter.roads, groupPlaces: filter.groupPlaces });

function onPill(label, title, off) {
  const b = el('button', 'chip-btn lp-pill');
  b.type = 'button';
  b.setAttribute('aria-label', `${title}: slå av`);
  b.append(el('span', null, label), el('span', 'lp-x', '×'));
  b.addEventListener('click', off);
  return b;
}

function renderMapFilter() {
  const box = $('#map-filter');
  // Rullingen beholdes når valgene tegnes på nytt
  const row = $('#map-src'), left = row.scrollLeft;
  const cs = countryChips();
  $('#map-country').replaceChildren(...cs);
  $('#lp-country').hidden = !cs.length;
  // På kartet kan favorittene også skjules: ellers vises de alltid, selv når kilden deres er skjult
  const nf = favorites().length;
  row.replaceChildren(...(nf ? [chip('Favoritter', filter.favs !== false, () => setFilter({ favs: filter.favs === false }), { count: nf })] : []), ...srcChips());
  row.scrollLeft = left;

  const n = filterCount() - (filter.roads ? 1 : 0);
  const air = !!store.get(LS.airspace, false);
  const hidden = filter.hideSrc.map((k) => SRC_GROUPS[k] || k);
  const rest = filterText({ hidden: false, country: false, roads: false });
  $('#lp-on').replaceChildren(...[
    filter.country ? onPill(COUNTRIES[filter.country], 'Land', () => setFilter({ country: '', regions: [], counties: [] })) : null,
    hidden.length ? onPill(`Skjult: ${hidden.length === 1 ? hidden[0] : `${hidden.length} kilder`}`, `Skjult ${hidden.join(', ')}`, () => setFilter({ hideSrc: [] })) : null,
    rest ? onPill(`Bare: ${rest}`, `Bare ${rest}`, () => setFilter({ ...allStations(), country: filter.country, hideSrc: filter.hideSrc })) : null,
    filter.favs === false ? onPill('Uten favoritter', 'Uten favoritter', () => setFilter({ favs: true })) : null,
    air ? onPill('Luftrom', 'Luftrom', () => { store.set(LS.airspace, false); renderMap().catch(() => {}); }) : null,
  ].filter(Boolean));
  const on = n + (air ? 1 : 0);
  $('#lp-count').hidden = !on;
  $('#lp-count').textContent = String(on);
  $('#lp-btn').setAttribute('aria-label', on ? `Lag og filtre, ${on} slått på` : 'Lag og filtre');
  $('#lp-reset').hidden = !n;

  // Linja kommer i fem sekunder når filteret endres, og blir stående når ingen stasjoner vises
  const sig = JSON.stringify(filter);
  if (mapNote.sig !== null && sig !== mapNote.sig) {
    mapNote.until = Date.now() + 5000;
    clearTimeout(mapNote.t);
    mapNote.t = setTimeout(renderMapFilter, 5100);
  }
  mapNote.sig = sig;
  const shown = passesCount();
  // Favorittene vises alltid, også når kilden deres er skjult: det står, så det ikke ser ut som filteret ikke virker.
  // Står bare favorittene igjen, blir linja stående (til den lukkes), som når ingen vises.
  const favs = stations.filter((s) => !passes(s, filter) && favShown(s)).length;
  const show = n && (!shown || (favs === shown && mapNote.closed !== sig) || Date.now() < mapNote.until);
  box.hidden = !show;
  if (!show) return;
  const b = el('button', 'link-btn', 'Vis alle');
  b.type = 'button';
  b.addEventListener('click', () => setFilter(allStations()));
  const only = filterText({ hidden: false });
  const text = [hidden.length ? `Skjult: ${hidden.join(', ')}` : null, only ? `Bare: ${only}` : null, filter.favs === false ? 'Uten favoritter' : null].filter(Boolean).join(' · ');
  const head = !shown ? 'Ingen stasjoner vises' : favs === shown ? `Bare favorittene vises (${shown})` : favs ? `${shown} vises, ${favs} av dem favoritter` : `${shown} vises`;
  const parts = [el('span', null, `${head}. ${text}`), ' · ', b];
  if (shown) {
    const x = el('button', 'icon-btn mf-close', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Lukk');
    x.addEventListener('click', () => { mapNote.until = 0; mapNote.closed = sig; box.hidden = true; });
    parts.push(x);
  }
  box.replaceChildren(...parts);
}

/** Panelet «Lag og filtre»: åpnes og lukkes med knappen, Esc eller krysset. Tegnforklaringen lukkes når det åpnes. */
function toggleLayers(open = $('#lp-box').hidden) {
  $('#lp-box').hidden = !open;
  $('#lp-btn').setAttribute('aria-expanded', String(open));
  if (open) { if (!$('#lg-box').hidden) toggleLegend(false); $('#lp-close').focus(); } else $('#lp-btn').focus();
}
$('#lp-btn').addEventListener('click', () => toggleLayers());
$('#lp-close').addEventListener('click', () => toggleLayers(false));
$('#lp-reset').addEventListener('click', () => setFilter(allStations()));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#lp-box').hidden) toggleLayers(false); });

const passesCount = () => stations.filter((s) => passes(s, filter) || favShown(s)).length;

/** Vind (standard), temperatur eller termikk (når kartlaget finnes) på kartet. Valget huskes. */
const mapMode = () => { const m = store.get(LS.mapMode, 'wind'); return m === 'temp' || m === 'fc' ? m : m === 'thermal' && overlay.info?.days?.length ? 'thermal' : 'wind'; };

// Kartlaget med termikk fra en ekstern kilde: dagene og timene hentes høyst hvert 10. minutt
// Et kall som er i gang, deles (overlay.p): en ny tegning mens det første venter, får samme svar, ikke null.
// overlay.down: laget finnes, men kilden svarer ikke nå (ingen dager, eller feil som ikke er tilgang). Knappen står da,
// med «ikke tilgjengelig nå», så laget ikke bare forsvinner. Uten laget i oppsettet, eller uten tilgang, er den borte.
// Mens kilden er nede, spørres det igjen etter ett minutt i stedet for ti.
const overlay = { info: null, at: 0, p: null, day: 0, hour: 14, down: false };
function loadOverlay() {
  if (Date.now() - overlay.at < (overlay.down ? 60e3 : 10 * 60e3) && overlay.p) return overlay.p;
  overlay.at = Date.now();
  overlay.p = get('api/v1/overlay').then((i) => {
    overlay.info = i && i.enabled ? i : null;
    overlay.down = !!(i?.enabled && !i.days?.length);
  }, (e) => {
    overlay.info = null;
    overlay.down = !(e instanceof HttpError && [401, 403, 404].includes(e.status));
  });
  return overlay.p;
}
// Kildene for lagene på kartet, til panelet «Kilder» (mapSrc i map.js)
const mapSrcSet = (k, v) => { import('./map.js').then((m) => { m.mapSrc[k] = v; }).catch(() => {}); };
function renderOverlayBar() {
  const i = overlay.info, on = mapMode() === 'thermal', has = !!i?.days?.length;
  // Navnet på knappen kommer fra oppsettet (laget heter etter kilden). Hjelpeteksten sier alltid at det er termikk.
  const tb = $('#map-mode button[data-mode="thermal"]');
  tb.hidden = !has && !overlay.down;
  tb.textContent = i?.label || 'Termikk';
  tb.title = has ? (i?.label ? `Termikkvarsel fra ${i.label}` : 'Termikkvarsel') : 'Termikkvarselet er ikke tilgjengelig nå';
  // Ikke aria-disabled: et trykk viser beskjeden og spør kilden på nytt
  tb.classList.toggle('na', !has);
  // Valgt, men kilden er nede: panelet sier det, i stedet for at kartet stille viser vind
  const downNote = !has && overlay.down && store.get(LS.mapMode, 'wind') === 'thermal';
  $('#map-ov').hidden = !on && !downNote;
  $('#map-ov').classList.toggle('ov-down', downNote);
  if (downNote) {
    $('#ov-title').textContent = 'Termikk';
    $('#ov-days').replaceChildren();
    $('#ov-legend').hidden = true;
    $('#ov-time').textContent = 'Termikkvarselet er ikke tilgjengelig nå. Vinden vises i stedet. Prøv igjen om litt.';
  }
  if (!on) { mapSrcSet('overlay', null); return null; }
  if (!i.days.some((d) => d.day === overlay.day)) overlay.day = i.days[0].day;
  const day = i.days.find((d) => d.day === overlay.day);
  if (!day.hours.includes(overlay.hour)) overlay.hour = day.hours.reduce((a, b) => (Math.abs(b - 14) < Math.abs(a - 14) ? b : a));
  $('#ov-title').textContent = i.title || 'Termikk';
  $('#ov-days').replaceChildren(...i.days.map((d) => {
    const b = el('button', null, d.day === 0 ? 'I dag' : d.day === 1 ? 'I morgen' : new Date(`${d.date}T12:00:00Z`).toLocaleDateString('nb-NO', { weekday: 'short' }).replace('.', ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(d.day === overlay.day));
    b.addEventListener('click', () => { overlay.day = d.day; renderMap().catch(() => {}); });
    return b;
  }));
  const r = $('#ov-hour');
  r.min = String(Math.min(...day.hours)); r.max = String(Math.max(...day.hours)); r.value = String(overlay.hour);
  $('#ov-hour-out').textContent = String(overlay.hour).padStart(2, '0');
  // Timene som merker under glidebryteren, og fargeskalaen fra oppsettet (fargen settes gjennom CSSOM, ikke style-attributt)
  $('#ov-ticks').replaceChildren(...day.hours.map((h) => el('span', h === overlay.hour ? 'on' : null, String(h).padStart(2, '0'))));
  const lg = $('#ov-legend');
  lg.hidden = !i.legend?.length;
  lg.replaceChildren(...(i.legend || []).map((x) => {
    const c = el('span', 'ov-lg', null, el('i'), el('span', null, x.label));
    c.firstChild.style.setProperty('--c', x.color);
    return c;
  }));
  // Kilden står under «Kilder» nede til høyre, ikke ved valgene
  mapSrcSet('overlay', { label: i.name, href: i.url });
  $('#ov-time').textContent = day.calculated ? `· utregnet ${day.calculated.slice(5).replace('-', '.')} · sommertid` : '· sommertid';
  // Neste time hentes på forhånd (setOverlay i map.js), så bla og avspilling går fra hurtiglageret
  const next = day.hours.filter((h) => h > overlay.hour).sort((x, y) => x - y)[0];
  return { day: day.day, hour: overlay.hour, next: next ?? null, g: day.generated, minZoom: i.minZoom, maxZoom: i.maxZoom };
}
$('#ov-hour').addEventListener('input', (e) => {
  overlay.hour = Number(e.target.value);
  $('#ov-hour-out').textContent = String(overlay.hour).padStart(2, '0');
  for (const t of document.querySelectorAll('#ov-ticks span')) t.classList.toggle('on', Number(t.textContent) === overlay.hour);
  clearTimeout(overlay.t);
  overlay.t = setTimeout(() => renderMap().catch(() => {}), 150);
});
// Varselet på kartet (GET /api/v1/forecast-area): én modell, for stasjonene i utsnittet, dag og time valgt i panelet.
// Hentes når kartet flyttes (høyst ett kall per utsnitt og modell hvert 10. minutt), og merkene viser varslet vind.
const fcView = { model: null, day: null, hour: 14, data: null, key: '', at: 0, busy: null, play: null, fields: null, fieldsAt: 0, field: store.get('wx.fcField', 'vind'), arrows: store.get('wx.fcArrows', true) !== false };
// Som varselet: et kall som er i gang, deles (fieldsP), så en ny tegning ikke viser panelet uten kartene fra modellene
function loadFields() {
  if (Date.now() - fcView.fieldsAt < 10 * 60e3 && fcView.fieldsP) return fcView.fieldsP;
  fcView.fieldsAt = Date.now();
  fcView.fieldsP = get('api/v1/fields').then((f) => (fcView.fields = f && f.enabled ? f : null), () => (fcView.fields = null));
  return fcView.fieldsP;
}
// Kartene fra modellfilene (src/gridmaps.js): rutenettet for én modell, kjøring og time, holdt i minnet. Kjøringen er
// med i nøkkelen og adressen (?r=), så en ny kjøring aldri vises med et gammelt rutenett, heller ikke fra nettleserens
// hurtiglager. Et mislykket kall huskes ikke, og lista hentes på nytt (kjøringen kan være byttet) (Codex F10).
const gridCache = new Map();
function loadGrid(id, run, valid) {
  const k = `${id}|${run}|${valid}`;
  if (!gridCache.has(k)) {
    const p = fetch(`api/v1/overlay/grid/${encodeURIComponent(id)}/${valid}.bin?r=${encodeURIComponent(run)}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)).catch(() => null)
      .then((d) => { if (!d) { gridCache.delete(k); fcView.fieldsAt = 0; } return d; });
    gridCache.set(k, p);
    if (gridCache.size > 40) gridCache.delete(gridCache.keys().next().value);
  }
  return gridCache.get(k);
}
// «Kjøring kl. 06 · 5 t gammel»: når modellen ble regnet, i norsk tid
function runAge(run, now = Date.now()) {
  const ms = Date.parse(run);
  if (!Number.isFinite(ms)) return '';
  const h = Math.max(0, Math.round((now - ms) / 3600e3)), x = fcLocal(new Date(ms).toISOString());
  return `Kjøring kl. ${String(x.hour).padStart(2, '0')}${x.date === fcLocal(new Date(now).toISOString()).date ? '' : ` ${x.date.slice(8)}.${x.date.slice(5, 7)}.`} · ${h} t gammel`;
}
/** Modellen som kartet skal vise: den valgte, ellers den første med stasjonsvarsel, ellers kartets egen. */
const fcModel = () => fcView.model || fcView.data?.model || fcView.fields?.model_id || null;
/**
 * Valgene for varselkartet (lag og fargeskala), og kartet for timen: { field } for karttjenesten, { grid } for
 * modellfilene, eller {} når det er av. Modellen som er valgt i panelet, bestemmer hvilket kart som vises.
 * arrows: vindretningen som piler på vind- og kastkartet, fra samme modell, kjøring og time som fargene (Codex F08).
 */
const ARROW_LAYERS = ['vind', 'kast'];
async function renderFields() {
  const f = fcView.fields, on = mapMode() === 'fc' && f?.layers?.length;
  $('#fc-fields').hidden = !on;
  $('#fc-legend').hidden = true;
  if (!on) { mapSrcSet('fields', null); return {}; }
  const ids = ['', ...f.layers.map((l) => l.id)];
  if (!ids.includes(fcView.field)) fcView.field = f.layers[0].id;
  const l = f.layers.find((x) => x.id === fcView.field);
  const model = fcModel(), g = (f.models || []).find((m) => m.id === model), useGrid = !!(g && model !== f.model_id);
  // Pilene finnes når kartet har retningen: rutenettet med feltet «retning», eller karttjenesten med arrows
  const canArrows = !!l && ARROW_LAYERS.includes(l.id) && (useGrid ? g.fields.some((x) => x.id === 'retning') : !!f.arrows);
  const arrowsOn = canArrows && fcView.arrows;
  const btns = ids.map((id) => {
    const b = el('button', null, id ? f.layers.find((x) => x.id === id).label : 'Uten kart');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(id === fcView.field));
    b.addEventListener('click', () => { fcView.field = id; store.set('wx.fcField', id); renderMap().catch(() => {}); });
    return b;
  });
  if (canArrows) {
    const b = el('button', 'fc-arrows', 'Piler');
    b.type = 'button';
    b.title = 'Vindretningen som piler: pilen peker dit vinden blåser';
    b.setAttribute('aria-pressed', String(arrowsOn));
    b.addEventListener('click', () => { fcView.arrows = !fcView.arrows; store.set('wx.fcArrows', fcView.arrows); renderMap().catch(() => {}); });
    btns.push(b);
  }
  $('#fc-fields').replaceChildren(...btns);
  if (!l || !fcView.day) { mapSrcSet('fields', null); return {}; }
  const lg = $('#fc-legend');
  lg.hidden = !l.legend.length;
  lg.replaceChildren(...l.legend.map((x) => { const c = el('span', 'ov-lg', null, el('i'), el('span', null, x.label)); c.firstChild.style.setProperty('--c', x.color); return c; }),
    ...(arrowsOn ? [el('span', 'ov-lg ov-lg-arrow', '➜ dit vinden blåser')] : []));
  const want = `${fcView.day}|${fcView.hour}`, note = $('#fc-map-note');
  note.textContent = '';
  // Kart fra modellfilene for den valgte modellen, med nærmeste time (noen modeller har kart hver 3. time)
  if (useGrid) {
    mapSrcSet('fields', { label: g.credit, href: g.credit_url });
    if (!g.have.includes(l.id) || !l.scale) { note.textContent = `${modelLabel(model)} har ikke dette kartet.`; return {}; }
    const steps = g.steps.map((v) => ({ v, x: fcLocal(v) }));
    const target = steps.filter((st) => st.x.date === fcView.day)
      .sort((a, b) => Math.abs(a.x.hour - fcView.hour) - Math.abs(b.x.hour - fcView.hour))[0];
    if (!target || Math.abs(target.x.hour - fcView.hour) > 1) { note.textContent = `Ingen kart fra ${modelLabel(model)} for denne timen.`; return {}; }
    const parts = [];
    if (target.x.hour !== fcView.hour) parts.push(`Kartet er for kl. ${String(target.x.hour).padStart(2, '0')} (${modelLabel(model)} har kart hver 3. time).`);
    parts.push(runAge(g.run));
    note.textContent = parts.filter(Boolean).join(' ');
    // Neste kartbilde hentes mens dette vises, så bla og avspilling slipper å vente på nettet
    const after = steps.find((st) => Date.parse(st.v) > Date.parse(target.v));
    if (after) loadGrid(g.id, g.run, after.v);
    const data = await loadGrid(g.id, g.run, target.v);
    if (!data) { note.textContent = 'Kartet kunne ikke hentes nå.'; return {}; }
    const k = g.fields.findIndex((x) => x.id === l.id), kd = g.fields.findIndex((x) => x.id === 'retning');
    const key = `${g.id}|${g.run}|${target.v}`;
    return {
      grid: { key: `${key}|${l.id}`, data, grid: g.grid, index: k, offset: g.fields[k].offset, scale: g.fields[k].scale,
        colors: l.legend.map((x) => x.color), min: l.scale.min, max: l.scale.max, clearBelow: l.scale.clear_below },
      arrows: arrowsOn && kd >= 0 ? { kind: 'grid', key, data, grid: g.grid, index: kd, offset: g.fields[kd].offset, scale: g.fields[kd].scale } : null,
    };
  }
  mapSrcSet('fields', { label: f.name, href: f.url });
  if (model && f.model_id && model !== f.model_id) note.textContent = `Kartet er fra ${f.model || modelLabel(f.model_id)}.`;
  // Timen i panelet er norsk tid: finn UTC-timen med samme lokale dato og time
  let t = null;
  for (let ms = Date.parse(f.from); ms <= Date.parse(f.to); ms += 3600e3) {
    const x = fcLocal(new Date(ms).toISOString());
    if (`${x.date}|${x.hour}` === want) { t = new Date(ms).toISOString().slice(0, 13); break; }
  }
  // Neste time hentes på forhånd (setField i map.js), så bla og avspilling går fra hurtiglageret
  const nx = t ? Date.parse(`${t}:00:00Z`) + 3600e3 : NaN, next = nx <= Date.parse(f.to) ? new Date(nx).toISOString().slice(0, 13) : null;
  return t ? { field: { id: l.id, t, next, minZoom: f.minZoom, maxZoom: f.maxZoom },
    arrows: arrowsOn ? { kind: 'tiles', key: `fields|${t}`, t, minZoom: f.minZoom, maxZoom: f.maxZoom } : null } : {};
}
const FC_TZ = 'Europe/Oslo';
// Norsk dato og time for en UTC-tid. Formatereren lages én gang, og svaret huskes per tid: varselet har de samme
// timene for alle stasjonene, så avspillingen slår opp i stedet for å regne (Codex F09).
const fcFmt = new Intl.DateTimeFormat('en-CA', { timeZone: FC_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
const fcLocalMemo = new Map();
const fcLocal = (iso) => {
  let v = fcLocalMemo.get(iso);
  if (v) return v;
  const p = Object.fromEntries(fcFmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  v = { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
  if (fcLocalMemo.size > 2000) fcLocalMemo.clear();
  fcLocalMemo.set(iso, v);
  return v;
};
async function loadFc() {
  const { mapBbox } = await import('./map.js');
  const b = mapBbox();
  if (!b) return null;
  const key = `${b.join(',')}|${fcView.model || ''}`;
  // Samme utsnitt og modell: svaret som finnes, eller kallet som allerede går (aldri forrige modells svar)
  if (key === fcView.key && Date.now() - fcView.at < 10 * 60e3) return fcView.busy || fcView.data;
  fcView.key = key; fcView.at = Date.now();
  const q = new URLSearchParams({ bbox: b.join(',') });
  if (fcView.model) q.set('model', fcView.model);
  const p = (async () => {
    let d = null, err = null;
    try { d = await get(`api/v1/forecast-area?${q}`); } catch (e) { err = e; }
    // Et svar for et utsnitt eller en modell som er byttet mens kallet gikk, brukes ikke
    if (fcView.key !== key) return fcView.data;
    fcView.data = d;
    fcView.busy = null;
    $('#fc-note').textContent = !err ? '' : err instanceof HttpError && err.status === 400 ? 'Zoom inn for å se varselet.' : 'Varselet kunne ikke hentes nå.';
    return d;
  })();
  fcView.busy = p;
  return p;
}
/** Panelet for varselet, og stasjonene med varslet vind for timen som «siste måling» (for merkene). */
function renderFcBar(list) {
  const on = mapMode() === 'fc';
  $('#map-fc').hidden = !on;
  if (!on) { stopFcPlay(); return list; }
  const d = fcView.data, f0 = fcView.fields;
  // Modellene: de med stasjonsvarsel, og de som har heldekkende kart (også når utsnittet er for stort for stasjonene)
  const ms = [...new Set([...(d?.models || []), ...(f0?.model_id ? [f0.model_id] : []), ...(f0?.models || []).map((m) => m.id)])];
  const cur = fcModel();
  $('#fc-models').replaceChildren(...ms.map((m) => {
    const b = el('button', null, modelLabel(m));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(m === cur));
    b.addEventListener('click', () => { fcView.model = m; renderMap().catch(() => {}); });
    return b;
  }));
  const hours = (d?.points || []).flatMap((p) => p.hours.map((h) => h.valid));
  // Uten stasjoner i utsnittet følger dagene og timene varselkartet
  const f = fcView.fields;
  if (!hours.length && f?.from) for (let ms = Date.parse(f.from); ms <= Date.parse(f.to); ms += 3600e3) hours.push(new Date(ms).toISOString());
  const uniq = [...new Set(hours)].sort().filter((v) => { const h = fcLocal(v).hour; return h >= 6 && h <= 21; });
  const days = [...new Set(uniq.map((v) => fcLocal(v).date))];
  if (!days.includes(fcView.day)) fcView.day = days[0] || null;
  const today = fcLocal(new Date().toISOString()).date;
  $('#fc-days').replaceChildren(...days.map((x) => {
    // «I dag» og «I morgen» etter datoen, ikke plassen i lista: sent på kvelden er første dag i morgen
    const ahead = Math.round((new Date(`${x}T12:00:00Z`) - new Date(`${today}T12:00:00Z`)) / 864e5);
    const b = el('button', null, ahead === 0 ? 'I dag' : ahead === 1 ? 'I morgen' : new Date(`${x}T12:00:00Z`).toLocaleDateString('nb-NO', { weekday: 'short', timeZone: 'UTC' }).replace('.', ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(x === fcView.day));
    b.addEventListener('click', () => { fcView.day = x; renderMap().catch(() => {}); });
    return b;
  }));
  const dayHours = uniq.filter((v) => fcLocal(v).date === fcView.day).map((v) => fcLocal(v).hour);
  if (dayHours.length && !dayHours.includes(fcView.hour)) fcView.hour = dayHours.reduce((a, b) => (Math.abs(b - 14) < Math.abs(a - 14) ? b : a));
  const r = $('#fc-hour');
  if (dayHours.length) { r.min = String(Math.min(...dayHours)); r.max = String(Math.max(...dayHours)); }
  r.value = String(fcView.hour);
  $('#fc-hour-out').textContent = String(fcView.hour).padStart(2, '0');
  $('#fc-ticks').replaceChildren(...dayHours.filter((h, i) => dayHours.length <= 10 || i % 2 === 0).map((h) => el('span', h === fcView.hour ? 'on' : null, String(h).padStart(2, '0'))));
  if (!d) return [];
  if (!d.points.length) { $('#fc-note').textContent = 'Ingen stasjoner med varsel i utsnittet.'; return []; }
  const credit = modelInfo().credit;
  $('#fc-note').textContent = `${modelLabel(d.model)}${credit ? ` via ${credit}` : ''} · modell, ikke måling`;
  const at = new Map(d.points.map((p) => [p.station, p.hours.find((h) => { const x = fcLocal(h.valid); return x.hour === fcView.hour && x.date === fcView.day; })]));
  const out = [];
  for (const s of list) {
    const h = at.get(s.id) || s.also?.map((o) => at.get(o.id)).find(Boolean);
    if (!h) continue;
    out.push({ ...s, status: null, alert: null, also: [], latest: { time: h.valid, wind_ms: h.wind_ms, gust_ms: h.gust_ms, dir_deg: h.dir_deg, temp_c: h.temp_c } });
  }
  return out;
}
$('#fc-hour').addEventListener('input', (e) => {
  fcView.hour = Number(e.target.value);
  $('#fc-hour-out').textContent = String(fcView.hour).padStart(2, '0');
  clearTimeout(fcView.t);
  fcView.t = setTimeout(() => { fcView.t = 0; renderMap().catch(() => {}); }, 120);
});
const FC_STEP_MS = 900;
function stopFcPlay() { clearInterval(fcView.play); fcView.play = null; $('#fc-play').setAttribute('aria-pressed', 'false'); $('#fc-play').setAttribute('aria-label', 'Spill av timene'); }
$('#fc-play').addEventListener('click', () => {
  if (fcView.play) { stopFcPlay(); return; }
  const r = $('#fc-hour');
  if (Number(r.value) >= Number(r.max)) { r.value = r.min; r.dispatchEvent(new Event('input')); }
  $('#fc-play').setAttribute('aria-pressed', 'true');
  $('#fc-play').setAttribute('aria-label', 'Stopp avspillingen');
  // Neste time først når kartet for denne er tegnet og har stått en stund (FC_STEP_MS), så avspillingen ikke hopper
  // over timer som aldri ble vist. Stopper når fanen ikke vises.
  let shownAt = 0;
  fcView.play = setInterval(() => {
    if ($('#map-fc').hidden || document.hidden || Number(r.value) >= Number(r.max)) { stopFcPlay(); return; }
    if (mapBusy || fcView.t || mapMod?.layersBusy()) { shownAt = 0; return; }
    if (!shownAt) { shownAt = Date.now(); return; }
    if (Date.now() - shownAt < FC_STEP_MS) return;
    shownAt = 0;
    r.value = String(Number(r.value) + 1);
    r.dispatchEvent(new Event('input'));
  }, 100);
});
// Kartmodulen når den er lastet (avspillingen spør om lagene er ferdige)
let mapMod = null;
import('./map.js').then((m) => { mapMod = m; }).catch(() => {});
import('./map.js').then((m) => m.onMove(() => { if (mapMode() === 'fc') renderMap().catch(() => {}); })).catch(() => {});

// Avspilling: én time om gangen, og stopp ved siste time eller når laget slås av
function stopPlay() { clearInterval(overlay.play); overlay.play = null; $('#ov-play').setAttribute('aria-pressed', 'false'); $('#ov-play').setAttribute('aria-label', 'Spill av timene'); }
$('#ov-play').addEventListener('click', () => {
  if (overlay.play) { stopPlay(); return; }
  const r = $('#ov-hour');
  if (Number(r.value) >= Number(r.max)) { r.value = r.min; r.dispatchEvent(new Event('input')); }
  $('#ov-play').setAttribute('aria-pressed', 'true');
  $('#ov-play').setAttribute('aria-label', 'Stopp avspillingen');
  overlay.play = setInterval(() => {
    if ($('#map-ov').hidden || Number(r.value) >= Number(r.max)) { stopPlay(); return; }
    // Venter til kartet for timen er lastet, så avspillingen ikke hopper over timer som aldri ble vist
    if (mapMod?.layersBusy()) return;
    r.value = String(Number(r.value) + 1);
    r.dispatchEvent(new Event('input'));
  }, 1500);
});
for (const b of document.querySelectorAll('#map-mode button')) {
  b.addEventListener('click', () => {
    // Termikk mens kilden er nede: spør på nytt med en gang (et nytt trykk er «Prøv igjen»)
    if (b.dataset.mode === 'thermal' && overlay.down) overlay.at = 0;
    store.set(LS.mapMode, b.dataset.mode); renderMap().catch(() => {});
  });
}

// Luftrommet på kartet (av som standard, valget huskes). Merknaden under kartet sier hvor det kommer fra, når det er
// hentet og at AIP og NOTAM gjelder, eller at det mangler.
// Soner, militære treningsområder og NOTAM kan slås av og på hver for seg (#as-layers). Er noe av luftrommet av,
// står det tydelig under kartet, så ingen tror at det ikke er luftrom der.
const asLayers = () => ({ zones: true, mil: true, notam: true, ...(store.get(LS.asLayers, null) || {}) });
$('#as-btn').addEventListener('click', () => { store.set(LS.airspace, !store.get(LS.airspace, false)); renderMap().catch(() => {}); });
for (const b of document.querySelectorAll('#as-layers button')) {
  b.addEventListener('click', async () => {
    const v = asLayers(); v[b.dataset.layer] = !v[b.dataset.layer];
    store.set(LS.asLayers, v);
    renderAirspaceLayers();
    const { setAirspaceLayers } = await import('./map.js');
    setAirspaceLayers(v);
  });
}
// Tidsrommet for NOTAM (neste 48 timer som standard). En valgt dato som er passert, gir standarden igjen.
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const notamWhen = () => {
  const w = { kind: '48h', date: null, ...(store.get(LS.notamWhen, null) || {}) };
  return w.kind === 'date' && !(w.date >= today()) ? { kind: '48h', date: null } : w;
};
async function setWhen(w) {
  store.set(LS.notamWhen, w);
  renderAirspaceLayers();
  const { setNotamWhen } = await import('./map.js');
  setNotamWhen(w);
}
$('#notam-when').addEventListener('change', (e) => {
  const kind = e.target.value;
  if (kind === 'date') { const d = $('#notam-date'); d.hidden = false; d.min = today(); if (!d.value) d.value = today(); d.focus(); setWhen({ kind, date: d.value }); return; }
  setWhen({ kind, date: null });
});
$('#notam-date').addEventListener('change', (e) => { if (e.target.value) setWhen({ kind: 'date', date: e.target.value }); });
function renderAirspaceLayers() {
  const w = notamWhen();
  $('#notam-when').value = w.kind;
  $('#notam-date').hidden = w.kind !== 'date';
  if (w.kind === 'date') { $('#notam-date').value = w.date; $('#notam-date').min = today(); }
  const v = asLayers();
  for (const b of document.querySelectorAll('#as-layers button')) b.setAttribute('aria-pressed', String(!!v[b.dataset.layer]));
}
function asOffNote(show) {
  const off = [show.zones ? null : 'sonene', show.mil ? null : 'øvingsområdene', show.notam ? null : 'NOTAM'].filter(Boolean);
  if (!off.length) return null;
  const last = off.length > 1 ? `${off.slice(0, -1).join(', ')} og ${off.at(-1)}` : off[0];
  return el('strong', 'as-off', `Du har skjult ${last}. Det kan være luftrom her som ikke vises.`);
}
async function renderAirspace() {
  const on = !!store.get(LS.airspace, false), note = $('#as-note');
  $('#as-btn').setAttribute('aria-pressed', String(on));
  $('#as-layers').hidden = !on;
  renderAirspaceLayers();
  note.hidden = !on;
  const { setAirspace, setAirspaceLayers, setNotamWhen, asNote, notamPart } = await import('./map.js');
  setAirspaceLayers(asLayers());
  setNotamWhen(notamWhen());
  await setAirspace(on, (r, why) => {
    if (why === 'zoom') { note.replaceChildren('Zoom inn for å se luftrommet og NOTAM.'); return; }
    const show = r?.show || asLayers();
    note.replaceChildren(...[asOffNote(show), asNote(r), show.notam ? notamPart(r?.notam) : null].filter(Boolean));
  });
}

/** Tegnforklaringen på kartet: åpnes og lukkes med knappen, følger valget vind eller temperatur. */
async function renderLegend() {
  const box = $('#lg-box');
  if (box.hidden) return;
  const { legend } = await import('./map.js');
  $('#lg-body').replaceChildren(...legend(mapMode() === 'temp' ? 'temp' : 'wind'));
}
function toggleLegend(open = $('#lg-box').hidden) {
  if (open && !$('#lp-box').hidden) toggleLayers(false);
  $('#lg-box').hidden = !open;
  $('#lg-btn').setAttribute('aria-expanded', String(open));
  if (open) renderLegend().then(() => $('#lg-close').focus()); else $('#lg-btn').focus();
}
// --- Del kartet som bilde eller GIF (public/snap.js) ---
// Bildet er det kartet viser nå, med tittel, tid, tegnforklaring og kreditering lite oppå, så det kan sendes til folk uten
// innlogging. Stasjoner som ikke alle med tilgang ser, er ikke med (map.js merker dem). GIF-en går gjennom timene i
// termikk- eller varselpanelet.
const hh = (h) => String(h).padStart(2, '0');
const pressedText = (sel) => $(`${sel} button[aria-pressed="true"]`)?.textContent || '';
/** Navnet på den nærmeste stasjonen alle ser, midt i utsnittet, til undertittelen («rundt …»). */
async function snapPlace() {
  const { mapBbox } = await import('./map.js');
  const b = mapBbox();
  if (!b) return '';
  const lat = (b[1] + b[3]) / 2, lon = (b[0] + b[2]) / 2;
  let best = null, bd = Infinity;
  for (const x of stations) {
    if (x.visibility !== 'all' || !Number.isFinite(x.lat) || x.lat < b[1] || x.lat > b[3] || x.lon < b[0] || x.lon > b[2]) continue;
    const d = (x.lat - lat) ** 2 + ((x.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bd) { bd = d; best = x; }
  }
  return best ? `rundt ${best.name}` : `rundt ${lat.toFixed(2).replace('.', ',')}° N ${lon.toFixed(2).replace('.', ',')}° Ø`;
}
// Fargene i tegnforklaringen leses fra stilarket, så bildet har de samme fargene som kartet
function cssColor(cls, prop) {
  const x = el('span', cls);
  x.hidden = true;
  document.body.append(x);
  const v = getComputedStyle(x).getPropertyValue(prop).trim();
  x.remove();
  return v;
}
function snapLegend(mode) {
  if (mode === 'thermal') return overlay.info?.legend || [];
  if (mode === 'fc') return fcView.fields?.layers?.find((l) => l.id === fcView.field)?.legend || [];
  if (mode === 'temp') {
    const t = ['≤ −10', '−10 til −3', '−3 til 1', '1 til 6', '6 til 12', '12 til 20', 'over 20 °C'];
    return t.map((label, i) => ({ label, color: getComputedStyle(document.documentElement).getPropertyValue(`--t${i + 1}`).trim() || '#888' }));
  }
  return [['calm', 'Under 2 m/s'], ['ok', '2–6'], ['warn', '6–9'], ['bad', 'Fra 9 m/s']].map(([k, label]) => ({ label, color: cssColor(`mk lvl-${k}`, '--mk-c') || '#888' }));
}
async function snapFrame(scale) {
  const m = await import('./map.js');
  await m.settled();
  const mode = mapMode();
  const cv = await m.snapshot({ scale });
  const now = new Date().toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const title = mode === 'thermal' ? `${overlay.info?.title || 'Termikk'} · ${pressedText('#ov-days')} kl. ${hh(overlay.hour)}`
    : mode === 'fc' ? `Varsel ${modelLabel(fcModel())}${fcView.field ? ` · ${pressedText('#fc-fields')}` : ''} · ${pressedText('#fc-days')} kl. ${hh(fcView.hour)}`
      : `${mode === 'temp' ? 'Temperatur' : 'Vind'} målt ${now}`;
  const { framed } = await import('./snap.js');
  return framed(cv, { title, sub: `${await snapPlace()}${mode === 'thermal' || mode === 'fc' ? ` · laget ${now}` : ''}`, legend: snapLegend(mode), credit: m.snapCredit(), scale });
}
/** Timene i panelet for termikk eller varsel, eller null når kartet ikke har noe tidsforløp. */
function snapHours() {
  const mode = mapMode();
  if (mode === 'thermal') return overlay.info?.days?.find((d) => d.day === overlay.day)?.hours || null;
  if (mode !== 'fc') return null;
  const r = $('#fc-hour'), out = [];
  for (let h = Number(r.min); h <= Number(r.max); h++) out.push(h);
  return out.length > 1 ? out : null;
}
async function snapGif(progress) {
  const mode = mapMode(), st = mode === 'thermal' ? overlay : fcView, hours = snapHours();
  if (!hours) throw new Error('kartet har ingen timer å gå gjennom');
  if (mode === 'thermal') stopPlay(); else stopFcPlay();
  const { fit, gifBlob } = await import('./snap.js');
  const was = st.hour, frames = [];
  document.body.classList.add('snap-busy');
  try {
    for (const [i, h] of hours.entries()) {
      progress(i + 1, hours.length);
      st.hour = h;
      await renderMap();
      frames.push(fit(await snapFrame(1), 640));
    }
  } finally {
    st.hour = was;
    document.body.classList.remove('snap-busy');
    await renderMap().catch(() => {});
  }
  return gifBlob(frames);
}
let snapUi = null;
async function openSnap(open = $('#snap-box').hidden) {
  $('#snap-box').hidden = !open;
  $('#snap-btn').setAttribute('aria-expanded', String(open));
  if (!open) { $('#snap-btn').focus(); return; }
  if (!$('#lp-box').hidden) toggleLayers(false);
  if (!$('#lg-box').hidden) toggleLegend(false);
  const { sharePanel, pngBlob } = await import('./snap.js');
  snapUi = sharePanel($('#snap-box'), {
    what: 'kart', title: 'Været',
    make: async () => pngBlob(await snapFrame(Math.min(2, devicePixelRatio || 1))),
    makeGif: snapHours() ? snapGif : null,
  });
  $('#snap-close').focus();
  snapUi.run('png');
}
$('#snap-btn').addEventListener('click', () => openSnap().catch(() => {}));
$('#snap-close').addEventListener('click', () => openSnap(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#snap-box').hidden) openSnap(false); });
$('#lg-btn').addEventListener('click', () => toggleLegend());
$('#lg-close').addEventListener('click', () => toggleLegend(false));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#lg-box').hidden) toggleLegend(false); });

// Hvert kall til renderMap får et løpenummer. Et kall som er forbigått av et nyere (ny time, modell, lag eller utsnitt)
// mens det ventet på nettet, tegner ingenting, så et forsinket svar aldri setter kartet tilbake til en annen time enn
// den som står i panelet (Codex F02). mapBusy: et kall er i gang (avspillingen venter på det).
let mapSeq = 0, mapBusy = 0;
async function renderMap() {
  const seq = ++mapSeq;
  mapBusy++;
  try { await renderMapNow(() => seq !== mapSeq); } finally { mapBusy--; }
}
async function renderMapNow(stale) {
  await loadOverlay();
  if (stale()) return;
  renderMapFilter();
  renderLegend();
  const ov = renderOverlayBar();
  for (const b of document.querySelectorAll('#map-mode button')) b.setAttribute('aria-pressed', String(b.dataset.mode === mapMode()));
  $('#map-legend').hidden = mapMode() !== 'temp';
  const { showMap, setOverlay, setField, setGrid, setArrows } = await import('./map.js');
  if (mapMode() === 'fc') await Promise.all([loadModelInfo(), loadFc(), loadFields()]);
  if (stale()) return;
  // Lista tas etter at modulen er lastet, så et kall som startet før stasjonene kom, ikke tegner en gammel liste
  // Steder med flere målere får snittene med, så kartet varsler når de spriker
  const list = renderFcBar(places().filter((s) => passes(s, filter) || favShown(s))
    .map((s) => (s.also?.length ? withMates(byId(s.id)) : s)));
  const sheet = $('#map-sheet');
  await showMap($('#map'), list, {
    here,
    view: mapMode() === 'temp' ? 'temp' : 'wind',
    focus: favorites(),
    // Pekeren eller fokus på en markør: alle målerne på stedet, med vindgraf når den er hentet (én gang per måler)
    onPeek(s, update) {
      const members = membersOf(s);
      const missing = members.filter((o) => !spark.has(o.id) && freshness(o) !== 'old');
      if (missing.length) peekSparks(missing).then(update);
      return members.map((o) => peek(o, spark.get(o.id)));
    },
    onPick(s) {
      pickedPlace = s ? s.id : null;
      pickedMember = s ? s.id : null;
      sheet.hidden = !s;
      if (!s) { sheet.replaceChildren(); return; }
      // Et sted med flere målere: ett kort om gangen, med faner for målerne
      fillSheet(sheet, membersOf(s));
    },
  });
  if (stale()) return;
  await setOverlay(ov);
  const fd = await renderFields();
  // Kartlagene for timen settes samlet, og bare når dette fortsatt er det siste kallet
  if (stale()) return;
  await Promise.all([setField(fd.field || null), setGrid(fd.grid || null), setArrows(fd.arrows || null)]);
  if (stale()) return;
  await renderAirspace();
  // Et åpent ark følger med når nye målinger kommer
  if (pickedPlace && !sheet.hidden) {
    const s = list.find((x) => x.id === pickedPlace || x.also?.some((o) => o.id === pickedPlace));
    fillSheet(sheet, membersOf(s));
  }
}

// --- Ruter ---

// Tre visninger: Liste (alltid uten kart), Kart, og Begge (liste og kart side om side, bare på bred skjerm).
// #/ følger valget som er husket på enheten (Liste som standard); #/liste og #/begge er valgene i toppfeltet.
const split = matchMedia('(min-width: 1100px)');
const LAYOUT = 'wx.layout';
const mapShown = (r) => r.view === 'map' || !!r.both;
split.addEventListener('change', () => { if (!loggedOut) render(); });
for (const a of document.querySelectorAll('.nav a[data-view="list"], .nav a[data-view="both"]')) {
  a.addEventListener('click', () => store.set(LAYOUT, a.dataset.view));
}

function route() {
  const h = location.hash;
  let m;
  // Tidsrommet står i adressen (#/stasjon/<id>?t=72), som periodene i Flylogg og Status, så det er det samme etter ny
  // lasting og i en lenke. 24 t er standard og står ikke i adressen.
  if ((m = h.match(/^#\/stasjon\/([^/?]+)(?:\?(.*))?$/))) {
    const t = Number(new URLSearchParams(m[2] || '').get('t'));
    return { view: 'detail', id: decodeURIComponent(m[1]), hours: RANGE_HOURS.includes(t) ? t : 24 };
  }
  if (h === '#/kart') return { view: 'map' };
  if (h === '#/om') return { view: 'about' };
  if (h === '#/kilder') return { view: 'sources' };
  const both = h === '#/begge' || (h !== '#/liste' && store.get(LAYOUT, 'list') === 'both');
  return { view: 'list', both: both && split.matches };
}

function render({ tick = false } = {}) {
  renderStatus();
  const r = route();
  $('#overview').hidden = r.view !== 'list';
  $('#detail').hidden = r.view !== 'detail';
  $('#map-view').hidden = !mapShown(r);
  document.body.classList.toggle('split', !!r.both);
  $('#about').hidden = r.view !== 'about';
  $('#sources').hidden = r.view !== 'sources';
  document.body.dataset.view = r.view;
  const current = r.both ? 'both' : r.view;
  for (const a of document.querySelectorAll('.nav a[data-view]')) {
    if (a.dataset.view === current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (r.view === 'list') { document.title = 'Vær'; renderOverview({ tick }); }
  else if (r.view === 'detail') renderDetail(r.id, { load: tick });
  if (r.view === 'map') document.title = 'Kart · Vær';
  if (mapShown(r)) { renderMap().catch((e) => { console.error('kart', e?.message); $('#map-sheet').hidden = false; $('#map-sheet').textContent = 'Kartet kunne ikke lastes.'; }); }
  if (r.view === 'sources') { document.title = 'Kilder · Vær'; renderSources(); }
  if (r.view === 'about') {
    document.title = 'Slik leser du siden · Vær';
    // De samme symbolene som på kartet, for vind og for temperatur
    import('./map.js').then(({ legend }) => { $('#lg-about-wind').replaceChildren(...legend('wind')); $('#lg-about-temp').replaceChildren(...legend('temp').slice(1, 2)); }).catch(() => {});
  }
}

window.addEventListener('hashchange', () => {
  const r = route();
  render();
  window.scrollTo(0, 0);
  if (r.view === 'detail') renderDetail(r.id);
  if (r.view === 'list') loadSparks();
  const menu = $('.menu'); if (menu) menu.open = false;
});
for (const b of document.querySelectorAll('#detail .ranges button')) {
  b.addEventListener('click', () => {
    const hours = Number(b.dataset.h), r = route();
    detailRange = { hours };
    if (!r.id) return;
    history.replaceState(history.state, '', `#/stasjon/${encodeURIComponent(r.id)}${hours === 24 ? '' : '?t=' + hours}`);
    renderDetail(r.id);
  });
}
$('#custom-range').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const from = Math.floor(new Date(`${f.from.value}T00:00`).getTime() / 1000);
  const to = Math.min(Math.floor(new Date(`${f.to.value}T23:59:59`).getTime() / 1000), Math.floor(Date.now() / 1000));
  if (!(to > from)) { $('#detail-status').textContent = 'Til må være etter fra.'; return; }
  if (to - from > 31 * 86400) { $('#detail-status').textContent = 'Høyst 31 dager om gangen.'; return; }
  detailRange = { hours: 0, from, to };
  const r = route(); if (r.id) renderDetail(r.id);
});
$('#refresh').addEventListener('click', refresh);
$('#near').addEventListener('click', () => askPosition());
$('#filter-btn').addEventListener('click', () => {
  const p = $('#filters');
  p.hidden = !p.hidden;
  $('#filter-btn').setAttribute('aria-expanded', String(!p.hidden));
  renderFilters();
});
// Venter litt mens man skriver, så lista ikke tegnes for hver bokstav
let searchTimer = 0;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { query = e.target.value.trim(); renderOverview(); }, 150);
});
document.addEventListener('click', (e) => { const m = $('.menu'); if (m?.open && !m.contains(e.target)) m.open = false; });
document.addEventListener('keydown', (e) => {
  const m = $('.menu');
  if (e.key === 'Escape' && m?.open) { m.open = false; m.querySelector('summary').focus(); }
});
window.addEventListener('online', () => { if (!loggedOut) refresh(); });
$('#quick').addEventListener('scroll', quickEnd, { passive: true });
window.addEventListener('resize', quickEnd);
window.addEventListener('offline', () => { problem = 'offline'; renderStatus(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && me && fetchedAt && !loggedOut) saveLast();
  // Skjult fane henter ikke. Når den vises igjen, hentes det straks hvis det er mer enn 15 sekunder siden sist.
  if (!loggedOut && document.visibilityState === 'visible' && Date.now() - fetchedAt > 15e3) refresh();
});
window.addEventListener('themechange', () => { if (route().view === 'detail' && stations.length) renderDetail(route().id); });
// Alderen på målingene teller mens siden står åpen
// Alder, farger og pil regnes ut på nytt hvert 30. sekund i alle visninger, også uten dekning, så en gammel måling
// aldri ser fersk ut. Henter ingenting.
setInterval(() => {
  if (loggedOut || !stations.length) return;
  const r = route();
  if (r.view === 'list') renderOverview({ tick: true });
  else if (r.view === 'detail') renderDetail(r.id, { load: false });
  if (mapShown(r)) renderMap().catch(() => {});
  renderStatus();
}, 30e3);
// Nye målinger hvert minutt mens siden er synlig. Grafene henter bare det som er nytt siden sist.
setInterval(() => { if (document.visibilityState === 'visible' && !loggedOut && navigator.onLine !== false && Date.now() - Math.max(fetchedAt, triedAt) > REFRESH_MS - 5e3) refresh(); }, 10e3);

/** Trusted Types krever en policy for adressen. Den eneste policyen på siden, og den slipper bare gjennom sw.js.
 * Relativ, så omfanget blir mappen siden står i (hele siden på egen adresse, bare stien på en samlet side). */
function registerWorker() {
  if (!navigator.serviceWorker) return;
  try {
    const tt = window.trustedTypes?.createPolicy('sw', { createScriptURL: (u) => { if (u !== 'sw.js') throw new TypeError('ukjent'); return u; } });
    navigator.serviceWorker.register(tt ? tt.createScriptURL('sw.js') : 'sw.js').catch(() => { /* siden virker uten */ });
  } catch { /* siden virker uten */ }
}

/** Forsiden for den som ikke er logget inn. Siden man var på, huskes til etter innloggingen. */
function showLogin(denied) {
  loggedOut = true;
  stations = []; fetchedAt = 0; built = 0; fullAt = 0; store.set(LS.last, null);
  document.body.classList.add('logged-out');
  document.title = 'Vær';
  $('#login').hidden = false;
  $('#login-denied').hidden = !denied;
  $('#login-google').addEventListener('click', saveNext);
}
// Hash-adressen man kom til, huskes gjennom innloggingen
function saveNext() { if (location.hash.startsWith('#/')) sessionStorage.setItem(NEXT, location.hash); }
const NEXT = 'wx.next';
let loggedOut = false;

/**
 * Siste liste til bruk uten dekning. Private stasjoner lagres aldri i nettleseren: det er ikke sikkert at den som
 * åpner siden uten dekning, er den samme som var logget inn.
 */
const LAST_MAX_MS = 7 * 86400e3;
function saveLast() {
  store.set(LS.last, { at: fetchedAt, stations: stations.filter((x) => x.visibility === 'all') });
}

async function main() {
  // Tilbake fra innloggingen: til siden man var på
  const next = sessionStorage.getItem(NEXT);
  if (next) { sessionStorage.removeItem(NEXT); if (/^#\/[\w/%-]*$/.test(next) && !location.hash.startsWith('#/')) history.replaceState(null, '', next); }
  if (new URLSearchParams(location.search).has('ingen-tilgang')) { history.replaceState(null, '', location.pathname + location.hash); window.HnSso?.denied(); showLogin(true); return; }
  const last = store.get(LS.last, null);
  if (last && Array.isArray(last.stations) && Date.now() - (last.at || 0) < LAST_MAX_MS) {
    // Den lagrede lista har aldri private stasjoner (saveLast), og er høyst en uke gammel
    stations = last.stations.filter((x) => x.visibility === 'all');
    fetchedAt = last.at || 0;
    // En eldre lagret liste kan ha private stasjoner: skriv den rensede tilbake straks, også uten dekning
    if (stations.length !== last.stations.length) store.set(LS.last, { at: fetchedAt, stations });
  } else if (last) store.set(LS.last, null);
  const fl = $('#flights-link');
  if (/^wx\./.test(location.hostname)) {
    fl.href = `https://${location.hostname.replace(/^wx\./, 'flights.')}/`; fl.hidden = false;
    // Hovedsiden (domenet uten wx.) i menyen og på forsiden uten innlogging, som lenkene på hofstad.net
    for (const a of [$('#home-link'), $('#login-home'), $('#foot-home')]) { a.href = `https://${location.hostname.replace(/^wx\./, '')}/`; a.hidden = false; }
    // Den felles statussiden for alle sidene
    const sl = $('#hub-status-link'); sl.href = `https://${location.hostname.replace(/^wx\./, 'status.')}/`; sl.hidden = false;
    // Personvernsiden til appen (app.hofstad.net/personvern/), avsnittet om Været. Den gjelder også wx.hofstad.net.
    for (const a of [$('#privacy-link'), $('#foot-privacy'), $('#app-privacy')]) { a.href = `https://${location.hostname.replace(/^(wx|app)\./, 'app.')}/personvern/#vaeret`; a.hidden = false; }
  }
  let out = false;
  // Kildene (navn, merker og grupper) fra API-et. Uten dekning brukes de som sist ble hentet.
  const useSources = (list, sets) => { setSources(list); setDatasets(sets); renderSourceNote(); if (route().view === 'sources') renderSources(); };
  useSources(store.get(LS.sources, []), store.get(LS.datasets, []));
  // listed: stasjonslista er tegnet. Kommer kildene etter den, tegnes siden på nytt med navnene.
  let listed = false;
  const srcP = get('api/v1/sources').then((r) => {
    if (Array.isArray(r?.sources)) {
      useSources(r.sources, r.datasets); store.set(LS.sources, r.sources); store.set(LS.datasets, Array.isArray(r.datasets) ? r.datasets : []);
      if (listed) render();
    }
  }).catch(() => {});
  const meP = get('api/me').then((m) => {
    me = m; $('#manage').hidden = !m.owner; $('#status-link').hidden = !m.owner; setCanThermal(m.thermal); setCanLearn(m);
    // Nivået fra Konto: uten all historikk kan egne datoer bare velges for de siste dagene (serveren håndhever det også)
    const days = m?.limits?.history_days;
    if (days) for (const i of document.querySelectorAll('#custom-range input[type=date]')) i.min = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    // Felles innlogging (sso.js): de andre sidene på domenet kan nå logge inn uten et trykk
    window.HnSso?.signedIn();
    // Registreres først etter innlogging, så service workeren aldri lagrer innloggingssiden
    registerWorker();
  }).catch((e) => {
    // Ikke logget inn (401) eller uten tilgang (403): forsiden med innlogging, og ingen lagrede målinger blir liggende
    // Innlogget på en annen side på domenet (sso.js): én tur innom /api/login i stedet for forsiden. Uten hint, uten
    // nett eller etter ett forsøk vises forsiden som vanlig.
    if (e instanceof HttpError && e.status === 401 && window.HnSso?.tryAuto(saveNext)) { out = true; return; }
    if (e instanceof HttpError && e.status === 403) window.HnSso?.denied();
    if (e instanceof HttpError && (e.status === 401 || e.status === 403)) { out = true; showLogin(e.status === 403); }
  });
  // Lagrede målinger vises først når innloggingen er bekreftet, eller straks uten dekning. Svarer ikke nettet (12 s),
  // vises de også, siden siden da regnes som uten dekning.
  if (navigator.onLine) await meP;
  if (out) return;
  render();
  if (store.get(LS.near, false)) askPosition(true);
  await meP;
  if (out) return;
  // Favorittene følger personen mellom enheter (sync.js). Kopien her gjelder til Konto har svart, og uten Konto.
  startSync((keys) => { if (keys.includes('favorites')) { render(); loadSparks(); } });
  // Kildene, lista og (på stasjonssiden uten lagret liste) målingene hentes samtidig, ikke etter hverandre (W-04)
  { const r0 = route(); if (r0.view === 'detail' && !stations.length && detailRange.from == null) prefetchMeasurements(r0.id, r0.hours); }
  await Promise.all([srcP, refresh().then(() => { listed = true; })]);
  if (me && fetchedAt) saveLast();
  const r = route();
  if (r.view === 'detail') renderDetail(r.id);
}

main();
