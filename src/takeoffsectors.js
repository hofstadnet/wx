// Retningene per startsted fra Flylogg (FLIGHTS.launchSectors) til varselmodulen, med fylke, kommune osv. for hvert
// sted (src/geo.js), så flyværet for startsteder uten stasjon kan velges per område. Stedet slås opp én gang per
// posisjon og huskes i app_kv «takeoff-places». Ingenting om hvem som spør.

import { geoOf } from './geo.js';

const TIMEOUT_MS = 10e3, MAX = 500, LOOKUPS = 40;
const KEY = 'takeoff-places';

async function launchSectors(env) {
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
