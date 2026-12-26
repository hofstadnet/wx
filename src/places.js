// Nærmeste by eller sted ved stasjonene (stations.locality), fra tabellen places i databasen. Stedene lastes inn
// utenfra én gang og står aldri i repoet; jobben gjør ingen kall ut. Er tabellen tom, gjør jobben ingenting, så
// stasjonene slås opp når stedene finnes.
//
// Et kjent sted er bedre enn den nærmeste gården, så valget går i tre trinn (avstandene i app_kv 'places'):
// 1. et sted innen at_km (stasjonen står i stedet), 2. nærmeste tettsted med minst min_pop innbyggere innen max_km,
// 3. nærmeste sted innen near_km (fjellet, der det ikke finnes tettsteder i nærheten). Ellers null.
// Flyttes en stasjon, slås den opp på nytt (locality_at nullstilles i registerStations og putStation).
import { kvConf } from './kvconf.js';

export const PLACES_BATCH = 400;
export const PLACE_DEFAULTS = { at_km: 1.5, max_km: 15, min_pop: 200, near_km: 8 };
const R = 6371;

const rad = (d) => (d * Math.PI) / 180;
export function distKm(a, b) {
  const dl = rad(b.lat - a.lat), dn = rad(b.lon - a.lon);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Stedet for posisjonen etter de tre trinnene over, eller null. */
export async function nearestPlace(db, lat, lon, c = PLACE_DEFAULTS) {
  const reach = Math.max(c.max_km, c.near_km, c.at_km);
  const dLat = reach / 111.2;
  const dLon = reach / (111.2 * Math.max(0.05, Math.cos(rad(lat))));
  const { results } = await db.prepare(
    'SELECT name, lat, lon, pop FROM places WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?')
    .bind(lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  const near = (ok, km) => {
    let best = null;
    for (const p of results) {
      const d = distKm({ lat, lon }, p);
      if (d <= km && ok(p) && (!best || d < best.km)) best = { name: String(p.name).slice(0, 80), km: Math.round(d * 10) / 10 };
    }
    return best;
  };
  return near(() => true, c.at_km) || near((p) => (p.pop || 0) >= c.min_pop, c.max_km) || near(() => true, c.near_km);
}

const num = (v, def, max) => (Number(v) > 0 && Number(v) <= max ? Number(v) : def);

export async function localityJob(env, limit = PLACES_BATCH) {
  const db = env.WX_DB;
  if (!(await db.prepare('SELECT 1 AS x FROM places LIMIT 1').first())) return { skipped: 'ingen steder' };
  const conf = await kvConf(db, 'places', (c) => (c && typeof c === 'object' ? c : null));
  const c = { at_km: num(conf?.at_km, PLACE_DEFAULTS.at_km, 10), max_km: num(conf?.max_km, PLACE_DEFAULTS.max_km, 100),
    min_pop: num(conf?.min_pop, PLACE_DEFAULTS.min_pop, 1e7), near_km: num(conf?.near_km, PLACE_DEFAULTS.near_km, 100) };
  const { results } = await db.prepare(
    'SELECT id, lat, lon FROM stations WHERE locality_at IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY id LIMIT ?')
    .bind(limit).all();
  const at = Math.floor(Date.now() / 1000);
  let found = 0;
  for (const s of results) {
    const p = await nearestPlace(db, s.lat, s.lon, c);
    await db.prepare('UPDATE stations SET locality = ?, locality_at = ? WHERE id = ? AND locality_at IS NULL')
      .bind(p?.name ?? null, at, s.id).run();
    if (p) found++;
  }
  return { done: results.length, found };
}
