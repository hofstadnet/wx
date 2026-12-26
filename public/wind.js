// Tolkningen av vinden for forsiden: nivå, byighet, retning, sektor og trend. Bare regning, ingen DOM, så den kan
// testes med node (tests/unit/wind.test.mjs). Grensene er for paraglider og står samlet her.

// Vindnivå i m/s for snittvind og kast. Hvert nivå har både farge, symbol og ord, så fargen aldri er eneste signal.
export const LEVELS = {
  calm: { label: 'Svak', symbol: '○' },
  ok: { label: 'Passe', symbol: '●' },
  warn: { label: 'Frisk', symbol: '▲' },
  bad: { label: 'Sterk', symbol: '■' },
};
const ORDER = ['calm', 'ok', 'warn', 'bad'];
// Snittvind: under 2 svak, 2–6 passe, 6–9 frisk, fra 9 sterk. Kast: fra 8 frisk, fra 11 sterk.
const WIND_LIMITS = [2, 6, 9];
const GUST_LIMITS = { warn: 8, bad: 11 };

/** Nivået ut fra snittvind og kast: det verste av de to. null uten vind. */
export function windLevel(wind, gust) {
  if (wind == null && gust == null) return null;
  let i = wind == null ? 0 : WIND_LIMITS.filter((l) => wind >= l).length;
  if (gust != null) {
    if (gust >= GUST_LIMITS.bad) i = Math.max(i, 3);
    else if (gust >= GUST_LIMITS.warn) i = Math.max(i, 2);
  }
  return ORDER[i];
}

/** Hvor byig det er, fra forskjellen og forholdet mellom kast og snittvind. */
export function gustiness(wind, gust) {
  if (wind == null || gust == null) return null;
  const diff = gust - wind;
  const ratio = wind >= 3 ? gust / wind : 1;
  if (diff >= 5 || ratio >= 1.8) return { key: 'gusty', label: 'Byig' };
  if (diff >= 2.5 || ratio >= 1.4) return { key: 'some', label: 'Litt byig' };
  return { key: 'steady', label: 'Jevn' };
}

const COMPASS = ['N', 'NNØ', 'NØ', 'ØNØ', 'Ø', 'ØSØ', 'SØ', 'SSØ', 'S', 'SSV', 'SV', 'VSV', 'V', 'VNV', 'NV', 'NNV'];
/** Himmelretningen vinden kommer fra, med 16 streker. */
export function compass(deg) {
  if (deg == null) return null;
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

const norm = (d) => ((d % 360) + 360) % 360;
/** Om d ligger i sektoren [fra, til], med klokka. Sektorer kan gå over nord (330–20). */
function within(d, [from, to]) {
  const a = norm(from), b = norm(to), x = norm(d);
  return a <= b ? x >= a && x <= b : x >= a || x <= b;
}
/** Minste vinkel fra d til sektoren, 0 når d ligger i den. */
function distance(d, sector) {
  if (within(d, sector)) return 0;
  const gap = (a, b) => { const g = Math.abs(norm(a) - norm(b)); return Math.min(g, 360 - g); };
  return Math.min(gap(d, sector[0]), gap(d, sector[1]));
}

/**
 * Vinden mot de flybare sektorene på stasjonen: «in» (i en grønn sektor), «marginal» (i en gul), «near» (innen 20°
 * av en sektor) eller «out». null når
 * sektorene ikke er satt, eller retningen mangler.
 */
export function sectorMatch(deg, sectors, near = 20) {
  const all = parseSectors(sectors);
  if (deg == null || !all.length) return null;
  const good = all.filter((s) => s.quality === 'good');
  const dist = (list) => (list.length ? Math.min(...list.map((s) => distance(deg, [s.from, s.to]))) : Infinity);
  if (dist(good) === 0) return 'in';
  if (dist(all) === 0) return 'marginal';
  return dist(all) <= near ? 'near' : 'out';
}

/**
 * Sektorene som en liste med { from, to, quality }. Tåler [fra, til] (grønn), [fra, til, «marginal»] (gul) og
 * objekter med from, to og quality. Alt annet hoppes over.
 */
export function parseSectors(sectors) {
  if (!Array.isArray(sectors)) return [];
  const out = [];
  for (const s of sectors) {
    let from, to, q;
    if (Array.isArray(s)) [from, to, q] = s;
    else if (s && typeof s === 'object') ({ from, to, quality: q } = s);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    out.push({ from, to, quality: q === 'marginal' || q === 'yellow' ? 'marginal' : 'good' });
  }
  return out;
}
export const SECTOR_TEXT = { in: 'Rett inn', marginal: 'Grenseretning', near: 'Nesten inn', out: 'Utenfor' };
export const SECTOR_SYMBOL = { in: '✓', marginal: '≈', near: '≈', out: '✗' };

/**
 * Endringen i snittvind over et tidsrom: snittet de siste ti minuttene mot snittet ti minutter rundt starten.
 * rows er målinger eldste først. null når det er for få målinger.
 */
export function windTrend(rows, minutes = 60, now = Date.now()) {
  const pts = rows.filter((r) => r.wind_ms != null).map((r) => [Date.parse(r.time), r.wind_ms]);
  if (pts.length < 2) return null;
  const end = Math.min(now, pts[pts.length - 1][0]);
  const avg = (from, to) => {
    const v = pts.filter(([t]) => t >= from && t <= to).map(([, w]) => w);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const late = avg(end - 10 * 60e3, end);
  const start = end - minutes * 60e3;
  const early = avg(start - 5 * 60e3, start + 5 * 60e3);
  if (late == null || early == null) return null;
  return Math.round((late - early) * 10) / 10;
}

/** Avstand i km mellom to punkter (haversine). */
export function distanceKm(lat1, lon1, lat2, lon2) {
  if (![lat1, lon1, lat2, lon2].every(Number.isFinite)) return null;
  const r = (d) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

/** Søk som tåler store og små bokstaver, og æøå skrevet som ae, o og a. */
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/**
 * Stasjonsnummeret hos oss (number fra API-et: fast, fra 10001, gjenbrukes aldri), eller null. Det vises på
 * stasjonen, står i adressen og kan søkes på. Favoritter, målinger og varsler bruker alltid id, og gamle lenker med id
 * virker fortsatt. Den interne id-en vises aldri.
 */
export const stationNo = (s) => (Number.isInteger(s?.number) && s.number > 0 ? String(s.number) : null);
/** Det som står i adressen: nummeret, ellers id. */
export const shownId = (s) => stationNo(s) || s?.id;
/** Kildens egen id, bare for åpne kilder (API-et gir null for private). */
export const sourceStationId = (s) => (s?.kind === 'private' ? null : text(s?.source_station_id != null ? String(s.source_station_id) : null));
/** Lenken til stasjonssiden. */
export const stationHref = (s) => `#/stasjon/${encodeURIComponent(shownId(s))}`;

export function matches(station, q) {
  const fold = (t) => String(t || '').toLocaleLowerCase('nb').replace(/ø/g, 'o').replace(/æ/g, 'ae').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const words = fold(q).split(/\s+/).filter(Boolean);
  // Navn, område og alle stedsnivåene (land, region, fylke, kommune, by/sted), så «Harstad» finner stasjonene der
  const c = COUNTRIES[countryOf(station)] || '';
  const hay = fold(`${station.name} ${stationNo(station) || ''} ${sourceStationId(station) || ''} ${station.area || ''} ${station.locality || ''} ${station.municipality || ''} ${station.county || ''} ${regionOf(station)} ${c} ${station.credit || ''}`);
  return words.every((w) => hay.includes(w));
}

// Beliggenhet og kilde (feltene site og source på stasjonen). Startsteder og fjell først, veistasjoner sist.
export const SITES = {
  takeoff: { label: 'Startsted', rank: 0 },
  mountain: { label: 'Fjell', rank: 1 },
  landing: { label: 'Landing', rank: 2 },
  coast: { label: 'Kyst', rank: 3 },
  valley: { label: 'Dal', rank: 4 },
  road: { label: 'Vei', rank: 6 },
};
export const siteRank = (s) => SITES[s?.site]?.rank ?? (s?.kind === 'road' ? 6 : 5);
export const isRoad = (s) => s?.site === 'road' || (!s?.site && s?.kind === 'road');
// Kildene kommer fra API-et (GET /api/v1/sources, lagt inn med setSources), aldri fra koden. To er alltid med: egne
// stasjoner og «annen». Hver kilde har navn (label), kort merke på kartet (tag), gruppe for filteret (group,
// group_label) og om stasjonene er lokale (local: rundt merke, måler ofte og står der det flys).
const BUILTIN = [
  { id: 'private', label: 'Egen stasjon', tag: '', group: 'own', group_label: 'Egne', local: true },
  { id: 'other', label: 'Annen', tag: '', group: 'other', group_label: 'Andre', local: false },
];
// Landene: fra feltet country på stasjonen (ISO-kode), ellers fra tidssonen
export const COUNTRIES = { NO: 'Norge', SE: 'Sverige', FI: 'Finland' };
const TZ_COUNTRY = { 'Europe/Oslo': 'NO', 'Europe/Stockholm': 'SE', 'Europe/Helsinki': 'FI' };
/** Landet til en stasjon som ISO-kode, eller null når det ikke er kjent. */
export function countryOf(s) {
  const c = typeof s?.country === 'string' ? s.country.toUpperCase() : null;
  // Uten land og tidssone: Norge når posisjonen er kjent (de fleste stasjonene, og egne stasjoner)
  return (c && COUNTRIES[c] ? c : null) || TZ_COUNTRY[s?.tz] || (Number.isFinite(s?.lat) ? 'NO' : null);
}
const INFO = new Map();
/** Navnet på hver kilde: { <id>: label }. Fylles av setSources. */
export const SOURCES = {};
/** Navnet på det som vises som kilde i lista og tabellen (sourceKind): kildene og «Vei». */
export const SOURCE_TAG = {};
/** Gruppene som kan skjules i lista og på kartet, i rekkefølge. Veistasjoner har sin egen bryter (roads). */
export const SRC_GROUPS = {};
const clear = (o) => { for (const k of Object.keys(o)) delete o[k]; };

/** Legger inn kildene fra API-et. Ukjente felt overses, og tekstene vises alltid som tekst. */
export function setSources(list) {
  const own = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.id === 'string' && x.id && !BUILTIN.some((b) => b.id === x.id));
  INFO.clear(); clear(SOURCES); clear(SOURCE_TAG); clear(SRC_GROUPS);
  const groups = [];
  for (const x of [...own, ...BUILTIN]) {
    const info = {
      id: x.id, label: String(x.label || x.id), tag: x.tag ? String(x.tag) : '', local: !!x.local,
      group: x.group ? String(x.group) : null, group_label: x.group_label ? String(x.group_label) : null,
      credit: x.credit ? String(x.credit) : null, credit_url: typeof x.credit_url === 'string' && /^https:\/\//.test(x.credit_url) ? x.credit_url : null,
      description: x.description ? String(x.description) : null, license: x.license ? String(x.license) : null,
      license_url: typeof x.license_url === 'string' && /^https:\/\//.test(x.license_url) ? x.license_url : null,
    };
    INFO.set(info.id, info);
    SOURCES[info.id] = info.label;
    SOURCE_TAG[info.id] = info.label;
    if (info.group && !groups.some((g) => g[0] === info.group)) groups.push([info.group, info.group_label || info.label]);
  }
  SOURCE_TAG.road = 'Vei';
  // Kildegruppene først, så egne og andre. Landet velges for seg (filter.country).
  const tail = groups.filter(([k]) => k === 'own' || k === 'other');
  for (const [k, label] of groups.filter(([g]) => g !== 'own' && g !== 'other')) SRC_GROUPS[k] = label;
  for (const [k, label] of tail) SRC_GROUPS[k] = label;
}
setSources([]);

/** Kildene med kreditering (credit, credit_url), i rekkefølgen fra API-et, for merknaden under lista. */
export const sourceCredits = () => [...INFO.values()].filter((i) => i.credit);

/** Kilden til en stasjon: source fra API-et når kilden er kjent, ellers egen stasjon eller «annen». */
export function sourceOf(s) {
  if (s?.source && INFO.has(s.source)) return s.source;
  return s?.kind === 'private' ? 'private' : 'other';
}
/** Oppsettet for kilden til en stasjon. */
export const sourceInfo = (s) => INFO.get(sourceOf(s));
/** Lokal stasjon (rundt merke): kilden er merket lokal, og stasjonen står ikke ved veien. */
export const isLocal = (s) => !isRoad(s) && !!sourceInfo(s)?.local;
/** Det korte merket for kilden på kartet, eller tom tekst. Veistasjoner er «VEI». */
export const mapTag = (s) => (isRoad(s) ? 'VEI' : sourceInfo(s)?.tag || '');

/** Den første gruppen med offisielle (ikke lokale) kilder, så veibryteren kan stå rett etter den. */
export function officialGroup() {
  for (const i of INFO.values()) if (i.group && !i.local && i.group !== 'other' && i.group !== 'own') return i.group;
  return null;
}

/** Kildegruppen en stasjon hører til (filteret og kartet). Veistasjoner har egen bryter; uten gruppe er den «andre». */
export function srcGroups(s) {
  if (isRoad(s)) return [];
  const grp = sourceInfo(s)?.group;
  return [grp || 'other'];
}

/**
 * Om en stasjon passer filteret. f: { roads, country, regions: [], counties: [], hideSrc: [], sources: [], sites: [],
 * areas: [], minElev }. Tomme lister og tomt land betyr alle; hideSrc er gruppene som er skjult (SRC_GROUPS).
 * Veistasjoner vises bare når roads er på, eller når filteret ber om beliggenheten «road».
 */
export function passes(s, f) {
  if (isRoad(s) && !f.roads && !(f.sites || []).includes('road')) return false;
  if (f.country && countryOf(s) !== f.country) return false;
  if (f.regions?.length && !f.regions.includes(regionOf(s))) return false;
  if (f.counties?.length && !f.counties.includes(countyOf(s) || '')) return false;
  if (f.hideSrc?.length && srcGroups(s).some((g) => f.hideSrc.includes(g))) return false;
  if (f.sources?.length && !f.sources.includes(sourceOf(s))) return false;
  if (f.sites?.length && !f.sites.includes(s.site || (isRoad(s) ? 'road' : 'none'))) return false;
  if (f.areas?.length && !f.areas.includes(s.area || '')) return false;
  if (f.minElev && !(s.elevation_m >= f.minElev)) return false;
  return true;
}

/** «fresh» (under 30 min), «stale» (30 min til 3 t) eller «old» (eldre, mangler eller stasjonen melder feil). */
export function freshness(s, now = Date.now()) {
  if (s?.status || !s?.latest) return 'old';
  const age = now - Date.parse(s.latest.time);
  // Stasjoner som måler sjelden (timeverdier), er ferske lenger: 1,5 ganger oppløsningen, minst 30 min
  const res = Number.isFinite(s.resolution_s) ? s.resolution_s * 1000 : 0;
  const fresh = Math.max(30 * 60e3, 1.5 * res);
  return age <= fresh ? 'fresh' : age <= Math.max(3 * 3600e3, 3 * res) ? 'stale' : 'old';
}

/** Varsel fra kontrollen som gjør at tallene kan se riktige ut uten å være det (fastlåst måler, ising). */
/** Tvilsom måling: fastlåst eller iset ifølge kontrollen, eller mye lavere enn en annen måler på samme sted i kulde. */
export const doubtful = (s) => /fast|ising/i.test(s?.alert || '') || (s?.also || []).some((o) => icedLow(s, o) === s);

/** Fylket (län, landskap) fra API-et, eller null. */
export const countyOf = (s) => text(s?.county);
/** Kommune og by/sted fra API-et, for raden: «Harstad» eller «Kilbotn, Harstad». */
export function placeText(s) {
  const m = text(s?.municipality), l = text(s?.locality);
  return [l && l !== m ? l : null, m].filter(Boolean).join(', ') || null;
}

/**
 * Regionen (landsdelen) fra API-et, ellers grovt etter posisjon, for å dele en lang liste i biter og velge i
 * filteret. Under regionen kommer fylket (countyOf), kommunen og by/sted.
 */
export function regionOf(s) {
  if (text(s?.region)) return text(s.region);
  const { lat, lon } = s || {};
  const c = countryOf(s);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 'Uten posisjon';
  // Samme navn som API-et gir (region), så lista ikke får to navn på samme del mens feltet fylles ut
  if (c === 'SE') return lat >= 60.7 ? 'Norrland' : lat >= 58.6 ? 'Svealand' : 'Götaland';
  if (c === 'FI') return lat >= 64 ? 'Nord-Finland' : lon < 21.5 ? 'Åland' : lon >= 27 ? 'Øst-Finland' : lat >= 61.5 ? 'Vest-Finland' : 'Sør-Finland';
  if (lat >= 65) return 'Nord-Norge';
  if (lat >= 62.3) return lon < 8.5 ? 'Vestlandet' : 'Trøndelag';
  if (lon < (lat >= 60.5 ? 8.0 : 7.3)) return 'Vestlandet'; // indre Sogn hører til Vestlandet
  if (lat < 59.4 && lon < 9.6) return 'Sørlandet';
  return 'Østlandet';
}

/** Rekkefølgen på de grove landsdelene: nord til sør i hvert land. Andre navn fra API-et sorteres etter navn. */
export const REGION_ORDER = ['Nord-Norge', 'Trøndelag', 'Vestlandet', 'Østlandet', 'Sørlandet',
  'Norrland', 'Svealand', 'Götaland', 'Nord-Finland', 'Øst-Finland', 'Vest-Finland', 'Sør-Finland', 'Åland', 'Uten posisjon'];

/** Avstandsbånd for lista når posisjonen er kjent. */
export function distanceBand(km) {
  if (km == null) return 'Uten posisjon';
  if (km <= 25) return 'Innen 25 km';
  if (km <= 75) return '25–75 km';
  if (km <= 200) return '75–200 km';
  return 'Lenger unna';
}
export const BAND_ORDER = ['Innen 25 km', '25–75 km', '75–200 km', 'Lenger unna', 'Uten posisjon'];

/**
 * Hva stasjonen er og hvor den står, for form og hurtigvalg: fjell og startsted (trekant), landing (sirkel), dal og
 * kyst (firkant), vei (rute), ellers «Annet» (liten sirkel). Kilden står som tekst, ikke form: den som lager
 * stasjonene, er ofte ikke den som eier dem.
 */
export function siteKind(s) {
  if (isRoad(s)) return 'road';
  if (s?.site === 'takeoff' || s?.site === 'mountain') return 'peak';
  if (s?.site === 'landing') return 'landing';
  if (s?.site === 'valley' || s?.site === 'coast') return 'low';
  return 'other';
}
export const siteLabel = (s) => (isRoad(s) ? 'Vei' : SITES[s?.site]?.label || 'Annet');
/** Hvem som leverer målingene, som nøkkel i SOURCE_TAG: kilden, eller «road» for veistasjoner. */
export function sourceKind(s) {
  return isRoad(s) ? 'road' : sourceOf(s);
}

/** Hvor ofte stasjonen måler, i ord: «løpende», «hvert 10. min» eller «timeverdier». */
export function cadenceText(s) {
  const r = s?.resolution_s;
  if (!Number.isFinite(r) || r <= 0) return null;
  if (r <= 300) return 'løpende';
  if (r < 3000) return `hvert ${Math.round(r / 60)}. min`;
  return 'timeverdier';
}

const SENSOR_TEXT = { ultrasonic: 'Ultralyd', sonic: 'Ultralyd', cup: 'Kopp', mechanical: 'Mekanisk', propeller: 'Propell' };
export const sensorText = (s) => SENSOR_TEXT[s?.sensor] || (s?.sensor ? s.sensor : 'Måler');

/** Ultralyd (ofte med varme) går foran mekanisk; ellers den ferskeste. */
function sensorRank(s) {
  // En gammel eller tvilsom måler skal ikke stå som hovedtall over en fersk: først fersk og uten varsel, så ultralyd
  const f = freshness(s) === 'fresh' && !doubtful(s) ? 0 : 1;
  return f * 2 + (/sonic/.test(s?.sensor || '') ? 0 : 1);
}

/**
 * Slår sammen stasjoner på samme sted (place) til én: den første er hovedtallet, de andre ligger i also.
 * Stasjoner uten place blir som de er.
 */
export function mergePlaces(list) {
  const by = new Map();
  const out = [];
  for (const s of list) {
    if (!s.place) { out.push(s); continue; }
    if (!by.has(s.place)) { by.set(s.place, []); out.push({ place: s.place, _group: true }); }
    by.get(s.place).push(s);
  }
  return out.map((x) => {
    if (!x._group) return x;
    const g = by.get(x.place).sort((a, b) => (freshness(a) !== 'fresh') - (freshness(b) !== 'fresh') || sensorRank(a) - sensorRank(b) || Date.parse(b.latest?.time || 0) - Date.parse(a.latest?.time || 0));
    return g.length === 1 ? g[0] : { ...g[0], also: g.slice(1), placeName: placeName(g) };
  });
}

/**
 * Sammenligner to målere på samme sted. Gir null når de stemmer, ellers en tekst. En mekanisk måler som viser mye
 * mindre vind enn ultralyd, kan være iset.
 */
/**
 * Snittvind over vinduet som slutter ved end (ms). Målerne midler ulikt (hvert minutt mot hvert 10. min), så de
 * sammenlignes bare på snitt over samme vindu, ikke på siste enkeltmåling.
 */
export const COMPARE_WINDOW_MS = 30 * 60e3;
export function meanWind(rows, end, win = COMPARE_WINDOW_MS) {
  const v = (rows || []).filter((r) => r.wind_ms != null && Date.parse(r.time) <= end && Date.parse(r.time) > end - win).map((r) => r.wind_ms);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
/** Snittet over samme vindu, satt av siden (avg_ms) fra målingene den har. Uten snitt sammenlignes de ikke. */
const avgOf = (s) => (Number.isFinite(s?.avg_ms) ? { ...s.latest, wind_ms: s.avg_ms } : null);
const comparable = (x, y) => x && y && x.wind_ms != null && y.wind_ms != null && Math.abs(Date.parse(x.time) - Date.parse(y.time)) <= 30 * 60e3;
/** Måleren som trolig er iset: mye lavere enn den andre, i kulde (samme grense som kontrollen på serveren). */
export function icedLow(a, b) {
  const x = avgOf(a), y = avgOf(b);
  if (!comparable(x, y)) return null;
  const hi = Math.max(x.wind_ms, y.wind_ms);
  const cold = [x.temp_c, y.temp_c].some((t) => t != null && t <= 1);
  return cold && hi >= 3 && Math.min(x.wind_ms, y.wind_ms) < hi * 0.5 ? (x.wind_ms < y.wind_ms ? a : b) : null;
}

export function compareSensors(a, b) {
  const x = avgOf(a), y = avgOf(b);
  if (!comparable(x, y)) return null;
  const hi = Math.max(x.wind_ms, y.wind_ms);
  const low = icedLow(a, b);
  if (low) return `${sensorText(low)} viser mye mindre vind: kan være iset`;
  if (Math.abs(x.wind_ms - y.wind_ms) > Math.max(2, hi * 0.3)) return 'Målerne spriker';
  if (x.dir_deg != null && y.dir_deg != null && hi >= 2) {
    const d = Math.abs(((x.dir_deg - y.dir_deg + 540) % 360) - 180);
    if (d > 45) return 'Målerne spriker i retning';
  }
  return null;
}

/** Felles navn for målere på samme sted: det navnene har felles foran («Toppen (A)» og «Toppen (B)» gir «Toppen»). */
export function placeName(list) {
  const names = list.map((s) => s.name || '');
  let p = names[0] || '';
  for (const n of names.slice(1)) { let i = 0; while (i < p.length && i < n.length && p[i] === n[i]) i++; p = p.slice(0, i); }
  p = p.replace(/[\s(\-–·,:]+$/, '').trim();
  return p.length >= 3 ? p : names[0];
}

/** Det som skiller en måler fra stedsnavnet («Toppen (Alfa)» gir «Alfa»), ellers typen måler. */
export function sensorName(s, base) {
  const rest = (s.name || '').slice(base && s.name?.startsWith(base) ? base.length : 0).replace(/^[\s(\-–·,:]+|[\s)]+$/g, '').trim();
  return rest || sensorText(s);
}
