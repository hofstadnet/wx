// Nærmeste by eller sted ved stasjonene (stations.locality), fra tabellen places i databasen. Stedene lastes inn
// utenfra én gang og står aldri i repoet; jobben gjør ingen kall ut. Største avstand står i app_kv 'places'
// ({ "max_km": 15 }). Er tabellen tom, gjør jobben ingenting, så stasjonene slås opp når stedene finnes.
// Flyttes en stasjon, slås den opp på nytt (locality_at nullstilles i registerStations og putStation).
import { kvConf } from './kvconf.js';

export const PLACES_BATCH = 400;
const DEFAULT_KM = 15;
const R = 6371;

const rad = (d) => (d * Math.PI) / 180;
export function distKm(a, b) {
  const dl = rad(b.lat - a.lat), dn = rad(b.lon - a.lon);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dn / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Nærmeste sted innen maxKm, eller null. */
export async function nearestPlace(db, lat, lon, maxKm = DEFAULT_KM) {
  const dLat = maxKm / 111.2;
  const dLon = maxKm / (111.2 * Math.max(0.05, Math.cos(rad(lat))));
  const { results } = await db.prepare(
    'SELECT name, lat, lon FROM places WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?')
    .bind(lat - dLat, lat + dLat, lon - dLon, lon + dLon).all();
  let best = null, bestKm = Infinity;
  for (const p of results) {
    const km = distKm({ lat, lon }, p);
    if (km <= maxKm && km < bestKm) { best = p; bestKm = km; }
  }
  return best ? { name: String(best.name).slice(0, 80), km: Math.round(bestKm * 10) / 10 } : null;
}

export async function localityJob(env, limit = PLACES_BATCH) {
  const db = env.WX_DB;
  if (!(await db.prepare('SELECT 1 AS x FROM places LIMIT 1').first())) return { skipped: 'ingen steder' };
  const conf = await kvConf(db, 'places', (c) => (c && typeof c === 'object' ? c : null));
  const maxKm = Number(conf?.max_km) > 0 && Number(conf.max_km) <= 100 ? Number(conf.max_km) : DEFAULT_KM;
  const { results } = await db.prepare(
    'SELECT id, lat, lon FROM stations WHERE locality_at IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY id LIMIT ?')
    .bind(limit).all();
  const at = Math.floor(Date.now() / 1000);
  let found = 0;
  for (const s of results) {
    const p = await nearestPlace(db, s.lat, s.lon, maxKm);
    await db.prepare('UPDATE stations SET locality = ?, locality_at = ? WHERE id = ? AND locality_at IS NULL')
      .bind(p?.name ?? null, at, s.id).run();
    if (p) found++;
  }
  return { done: results.length, found };
}
