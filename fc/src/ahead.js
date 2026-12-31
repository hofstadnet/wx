// Varselet framover for en stasjon: alle modellene, i går til to døgn fram. Hentes når noen åpner stasjonen, og
// lagres i en time per sted. Har en egen kvote (FC_AHEAD_BUDGET, standard AHEAD_BUDGET = 3000 i døgnet), så sidevisninger aldri spiser
// av innsamlingen bakover, og innsamlingen aldri stopper varselet på siden. Er kvoten brukt, gis siste lagrede varsel.

import { aheadUrl, aheadWeight, parseAhead, VARS } from './modelapi.js';
import { loadModels, modelName } from './models.js';
import { allModels, markBad } from './collect.js';
import { cloudbase } from './contract.js';

// Flyværet regnes fire ganger i døgnet for alle startstedene, også dem uten stasjon (beslutning 0011)
export const AHEAD_BUDGET = 3000;
export const FRESH_S = 3600;
const STALE_S = 6 * 3600; // eldre enn dette vises ikke

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

async function spend(db, cost, budget, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-ahead'").first();
  const q = r ? JSON.parse(r.v) : null, used = q && q.day === day ? q.used : 0;
  if (used + cost > budget) return false;
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('quota-ahead', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1")
    .bind(JSON.stringify({ day, used: used + cost })).run();
  return true;
}

/** Timene framover i kontrakten (schema/v1/forecast.json), eldste først. issued er når varselet ble hentet. */
export function toAheadHours(p, data, at) {
  const out = [];
  for (const [m, d] of Object.entries(data.models || {})) {
    data.time.forEach((t, i) => {
      const h = { station: p.id, lat: p.lat, lon: p.lon, model: modelName(m), issued: iso(at * 1000), valid: t };
      for (const [, s, , c] of VARS) h[c] = d[s]?.[i] ?? null;
      h.cloudbase_m = cloudbase(h.temp_c, h.dewpoint_c, p.elevation_m);
      h.thermal_top_m = null;
      out.push(h);
    });
  }
  return out.sort((a, b) => a.valid.localeCompare(b.valid) || a.model.localeCompare(b.model));
}

/** Varselet for stasjonen, fra lageret eller hentet på nytt. [] når stasjonen ikke er et sted her (privat eller ukjent). */
export async function ahead(env, station, { now = Date.now(), fetcher = fetch, offline = false } = {}) {
  const db = env.FC_DB;
  const p = await db.prepare('SELECT id, lat, lon, elevation_m FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
  if (!p) return [];
  const t = Math.floor(now / 1000);
  const row = await db.prepare('SELECT at, data FROM fc_ahead WHERE point = ?').bind(station).first();
  if (row && t - row.at < FRESH_S) return toAheadHours(p, JSON.parse(row.data), row.at);
  await loadModels(db, now);
  const models = await allModels(env);
  const url = aheadUrl(p, models);
  const stale = () => (row && t - row.at < STALE_S ? toAheadHours(p, JSON.parse(row.data), row.at) : []);
  // offline: bare det som er lagret (høyst STALE_S gammelt), uten henting og uten å bruke av budsjettet (sitesNow)
  if (offline) return stale();
  if (!url || !models.length) return stale();
  if (!(await spend(db, aheadWeight(models), Number(env.FC_AHEAD_BUDGET) || AHEAD_BUDGET, now))) return stale();
  try {
    const headers = { Accept: 'application/json' };
    if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
    const r = await fetcher(url, { headers, signal: AbortSignal.timeout(15e3) });
    if (r.status === 400) { await markBad(db, await r.text()); return stale(); }
    if (!r.ok) return stale();
    const data = parseAhead(await r.json(), models);
    if (!data || !Object.keys(data.models).length) return stale();
    await db.prepare('INSERT INTO fc_ahead (point, at, data) VALUES (?1, ?2, ?3) ON CONFLICT(point) DO UPDATE SET at = ?2, data = ?3')
      .bind(station, t, JSON.stringify(data)).run();
    return toAheadHours(p, data, t);
  } catch {
    return stale();
  }
}
