// Retningene per startsted fra Flylogg (FLIGHTS.launchSectors) til varselmodulen, med fylke, kommune osv. for hvert
// sted (src/geo.js), så flyværet for startsteder uten stasjon kan velges per område. Stedet slås opp én gang per
// posisjon og huskes i app_kv «takeoff-places». Ingenting om hvem som spør.

import { geoOf } from './geo.js';
import { ensureSchema } from './schema.js';

const TIMEOUT_MS = 10e3, MAX = 500, LOOKUPS = 40;
const KEY = 'takeoff-places';

export async function launchSectors(env) {
  if (!env.FLIGHTS?.launchSectors) return [];
  let t;
  try {
    const r = await Promise.race([env.FLIGHTS.launchSectors(), new Promise((res) => { t = setTimeout(() => res([]), TIMEOUT_MS); })]);
    return Array.isArray(r) ? r.slice(0, MAX) : [];
  } catch { return []; } finally { clearTimeout(t); }
}

/** [{ id, name, lat, lon, elevation_m, sectors, place }], eller [] når Flylogg ikke svarer. place er null til den er slått opp. */
export async function takeoffSectors(env, geo = geoOf) {
  const list = (await launchSectors(env)).filter((x) => x && typeof x.id === 'string' && Number.isFinite(x.lat) && Number.isFinite(x.lon));
  if (!list.length) return [];
  const db = env.WX_DB;
  let known = {};
  try { known = JSON.parse((await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(KEY).first())?.v || '{}') || {}; } catch { known = {}; }
  const at = (x) => `${x.lat.toFixed(4)},${x.lon.toFixed(4)}`;
  let looked = 0, changed = false;
  const next = {};
  for (const x of list) {
    const k = at(x);
    if (known[x.id]?.at === k) { next[x.id] = known[x.id]; continue; }
    if (looked >= LOOKUPS) continue;
    looked++;
    let place = null;
    try { place = await geo(env, x.lat, x.lon); } catch { place = null; }
    if (place) { next[x.id] = { at: k, place }; changed = true; }
  }
  if (changed || Object.keys(next).length !== Object.keys(known).length) {
    await db.prepare('INSERT INTO app_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(KEY, JSON.stringify(next)).run();
  }
  return list.map((x) => ({ ...x, place: next[x.id]?.place || null }));
}

// En stasjon står på starten når den er innen 500 m fra hovedstarten og høyst 150 m høyere eller lavere (samme regel som
// lenkene mellom stasjon og startsted, src/takeoffs.js, og varselmodulen, fc/src/collect.js onTakeoff)
const ON_KM = 0.5, ON_DZ = 150;
const SECTOR_OK = (x) => x && Number.isFinite(x.from) && Number.isFinite(x.to) && x.from >= 0 && x.from < 360 && x.to >= 0 && x.to < 360
  && (x.quality === 'good' || x.quality === 'marginal');
const km = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  return Math.hypot(x, (b.lat - a.lat) * r) * 6371;
};

/**
 * Startretningene for stasjonene som står på et startsted i Flylogg, så retningsringen viser dem også der ingen har lagt
 * inn egne sektorer. For hvert startsted den nærmeste stasjonen på starten (ikke vei), og de andre målerne på samme sted
 * (place). stations: [{ id, lat, lon, masl, kind, site, place }]. Gir Map stasjons-id → JSON med sektorene.
 */
export function stationSectors(stations, launches) {
  const out = new Map();
  for (const t of Array.isArray(launches) ? launches : []) {
    if (!t || !Number.isFinite(t.lat) || !Number.isFinite(t.lon)) continue;
    const sectors = Array.isArray(t.sectors) ? t.sectors.filter(SECTOR_OK).slice(0, 8).map(({ from, to, quality }) => ({ from, to, quality })) : [];
    if (!sectors.length) continue;
    const near = stations.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon) && s.kind !== 'road' && s.site !== 'road'
      && km(s, t) <= ON_KM && !(Number.isFinite(s.masl) && Number.isFinite(t.elevation_m) && Math.abs(s.masl - t.elevation_m) > ON_DZ))
      .sort((a, b) => km(a, t) - km(b, t) || (a.id < b.id ? -1 : 1));
    if (!near.length) continue;
    const first = near[0];
    const json = JSON.stringify(sectors);
    for (const s of first.place ? stations.filter((x) => x.place === first.place) : [first]) if (!out.has(s.id)) out.set(s.id, json);
  }
  return out;
}

/**
 * Jobben (en gang i timen): skriver startretningene i stations.sectors_auto, og fjerner dem der stasjonen ikke lenger
 * står på en start. Egne sektorer (stations.sectors) går alltid foran (COALESCE i src/api.js). Svarer ikke Flylogg,
 * endres ingenting. Skriver bare rader som endres.
 */
export async function stationSectorsJob(env) {
  const launches = await launchSectors(env);
  if (!launches.length) return { skipped: 'flylogg' };
  const db = env.WX_DB;
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT id, lat, lon, masl, kind, site, place, sectors_auto FROM stations WHERE duplicate_of IS NULL').all();
  const want = stationSectors(results || [], launches);
  const changes = [];
  for (const s of results || []) {
    const v = want.get(s.id) ?? null;
    if ((s.sectors_auto ?? null) !== v) changes.push(db.prepare('UPDATE stations SET sectors_auto = ?1 WHERE id = ?2').bind(v, s.id));
  }
  for (let i = 0; i < changes.length; i += 50) await db.batch(changes.slice(i, i + 50));
  return { on: want.size, changed: changes.length };
}
