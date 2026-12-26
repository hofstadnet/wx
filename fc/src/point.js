// Sounding for et fritt punkt på kartet (beslutning 0013): samme utregning som for stasjonene (src/thermal.js), men
// ingenting lagres i databasen utenom kvoten.
//
// - Punktet rundes til et rutenett (GRID_LAT × GRID_LON grader, ca. 5 km), så naboer deler ett kall.
// - Svaret holdes i minnet til Workeren (høyst CACHE_MAX ruter, FRESH_S) og i Cloudflare-hurtiglageret foran
//   leverandøren (cacheTtl), og teller i den samme kvoten som termikken ved stasjonene (FC_THERMAL_BUDGET).
// - Høyden er terrenget i ruta slik leverandøren har det, siden et fritt punkt ikke har en kjent høyde.
// - Bare innenfor BOUNDS (Norden), så ruta ikke kan brukes til å hente vær for hele verden.

import { soundingUrl, soundingWeight, parseSounding, thermalHours } from './thermal.js';
import { thermalModels, defaultThermal } from './models.js';

export const GRID_LAT = 0.05, GRID_LON = 0.1;
export const BOUNDS = { lat: [54, 72], lon: [-2, 35] };
export const FRESH_S = 3 * 3600;
export const CACHE_MAX = 300;
const cache = new Map(); // nøkkel → { at, data }

export const resetPointCache = () => cache.clear();

/** Punktet rundet til rutenettet, eller null utenfor området. */
export function cellOf(lat, lon) {
  const a = Number(lat), o = Number(lon);
  if (!Number.isFinite(a) || !Number.isFinite(o) || a < BOUNDS.lat[0] || a > BOUNDS.lat[1] || o < BOUNDS.lon[0] || o > BOUNDS.lon[1]) return null;
  const r = (x, g) => Math.round(Math.round(x / g) * g * 1000) / 1000;
  return { lat: r(a, GRID_LAT), lon: r(o, GRID_LON) };
}

async function spend(db, cost, budget, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-thermal'").first();
  const q = r ? JSON.parse(r.v) : null, used = q && q.day === day ? q.used : 0;
  if (used + cost > budget) return false;
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('quota-thermal', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1")
    .bind(JSON.stringify({ day, used: used + cost })).run();
  return true;
}

/**
 * Soundingen for punktet: samme form som for en stasjon (schema/v1/sounding.json), med station null og høyden fra
 * terrenget i ruta. null utenfor området. Gir et eldre svar (fresh false) eller ingen timer når kvoten er brukt.
 */
export async function soundingAt(env, lat, lon, { model = defaultThermal(), now = Date.now(), fetcher = fetch } = {}) {
  if (!model || !thermalModels()[model]) throw new RangeError('ukjent modell');
  const c = cellOf(lat, lon);
  if (!c) return null;
  const key = `${model}|${c.lat}|${c.lon}`, t = Math.floor(now / 1000);
  const hit = cache.get(key);
  const out = (e, fresh) => {
    const p = { id: null, lat: c.lat, lon: c.lon, elevation_m: e.data.elev ?? null };
    const hours = thermalHours(p, model, e.data, e.at, { levels: true });
    return { station: null, name: null, lat: c.lat, lon: c.lon, elevation_m: p.elevation_m, model, models: Object.keys(thermalModels()),
      issued: new Date(e.at * 1000).toISOString().replace('.000Z', 'Z'), past: false, fresh, hours };
  };
  if (hit && t - hit.at < FRESH_S) return out(hit, true);
  const stale = () => (hit ? out(hit, false) : { station: null, name: null, lat: c.lat, lon: c.lon, elevation_m: null, model,
    models: Object.keys(thermalModels()), issued: null, past: false, fresh: false, hours: [] });
  if (!(await spend(env.FC_DB, soundingWeight(), Number(env.FC_THERMAL_BUDGET) || 1500, now))) return stale();
  try {
    const url = soundingUrl({ lat: c.lat, lon: c.lon }, model);
    if (!url) return stale();
    const headers = { Accept: 'application/json' };
    if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
    const r = await fetcher(url, { headers, cf: { cacheTtl: 3600, cacheEverything: true }, signal: AbortSignal.timeout(15e3) });
    if (!r.ok) return stale();
    const data = parseSounding(await r.json());
    if (!data) return stale();
    const e = { at: t, data };
    cache.delete(key);
    cache.set(key, e);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return out(e, true);
  } catch {
    return stale();
  }
}
