// Varselet for stasjonene i et kartutsnitt, fra én modell (prognosen på kartet i Været). Hentes bare når noen ser på
// kartet med varselet på, for stedene i utsnittet (høyst MAX_POINTS), med ett kall for alle stedene som mangler.
// Holdes i minnet til Workeren i FRESH_S per sted og modell, og teller i kvoten for varselet framover
// (FC_AHEAD_BUDGET). Ingenting lagres i databasen utenom kvoten.

import { VARS, AHEAD_DAYS } from './modelapi.js';
import { loadModels, modelApi, modelApiId, thermalModels, defaultThermal } from './models.js';
import { cloudbase } from './contract.js';
import { AHEAD_BUDGET } from './ahead.js';

export const FRESH_S = 3 * 3600;
export const MAX_POINTS = 60;
export const MAX_SPAN = { lat: 4, lon: 10 };
const CACHE_MAX = 2000;
const cache = new Map(); // `${api}|${id}` → { at, d }
export const resetAreaCache = () => cache.clear();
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

/** Utsnittet [vest, sør, øst, nord] i grader, eller null når det er ugyldig eller for stort. */
export function parseBbox(s) {
  const b = String(s || '').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x))) return null;
  const [w, so, e, n] = b;
  if (w >= e || so >= n || n - so > MAX_SPAN.lat || e - w > MAX_SPAN.lon || so < -90 || n > 90 || w < -180 || e > 180) return null;
  return [w, so, e, n];
}

/** Ett sted fra svaret: tider og verdiene for timene fra nå. */
function parsePoint(j) {
  const h = j?.hourly;
  if (!h || !Array.isArray(h.time)) return null;
  const d = { time: h.time.map((t) => `${String(t).slice(0, 16)}:00Z`) };
  for (const [v, s] of VARS) d[s] = Array.isArray(h[v]) ? h[v] : d.time.map(() => null);
  return d;
}

/**
 * { model, models, issued, points: [{ station, lat, lon, elevation_m, hours: [{ valid, wind_ms, gust_ms, dir_deg,
 * temp_c, cloudbase_m }] }] } for stedene i utsnittet. Steder uten svar (kvoten brukt, kilden svarer ikke) er ikke med.
 */
export async function areaAhead(env, bbox, { model = null, now = Date.now(), fetcher = fetch } = {}) {
  const db = env.FC_DB;
  if (!Array.isArray(bbox) || parseBbox(bbox.join(',')) == null) throw new RangeError('ugyldig bbox');
  await loadModels(db, now);
  const id = model ?? defaultThermal();
  if (!id || !thermalModels()[id]) throw new RangeError('ukjent modell');
  const api = modelApiId(id);
  const [w, s, e, n] = bbox;
  const pts = (await db.prepare(`SELECT id, lat, lon, elevation_m FROM fc_points WHERE active = 1 AND kind = 'station' AND lat BETWEEN ?1 AND ?2
    AND lon BETWEEN ?3 AND ?4 ORDER BY id LIMIT ?5`).bind(s, n, w, e, MAX_POINTS).all()).results;
  const t = Math.floor(now / 1000);
  const missing = pts.filter((p) => { const c = cache.get(`${api}|${p.id}`); return !c || t - c.at >= FRESH_S; });
  const base = modelApi().forecast_url;
  if (missing.length && base && (await spend(db, missing.length, Number(env.FC_AHEAD_BUDGET) || AHEAD_BUDGET, now))) {
    const q = new URLSearchParams({
      latitude: missing.map((p) => (+p.lat).toFixed(4)).join(','), longitude: missing.map((p) => (+p.lon).toFixed(4)).join(','),
      hourly: VARS.map(([v]) => v).join(','), models: api, forecast_days: String(AHEAD_DAYS), timezone: 'GMT', wind_speed_unit: 'ms',
    });
    if (missing.every((p) => Number.isFinite(p.elevation_m))) q.set('elevation', missing.map((p) => String(Math.round(p.elevation_m))).join(','));
    try {
      const headers = { Accept: 'application/json' };
      if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
      const r = await fetcher(`${base}?${q}`, { headers, signal: AbortSignal.timeout(15e3) });
      if (r.ok) {
        const j = await r.json();
        const list = Array.isArray(j) ? j : [j];
        missing.forEach((p, i) => {
          const d = parsePoint(list[i]);
          if (!d) return;
          const k = `${api}|${p.id}`;
          cache.delete(k);
          cache.set(k, { at: t, d });
        });
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      }
    } catch { /* eldre svar fra minnet brukes */ }
  }
  let issued = null;
  const points = [];
  for (const p of pts) {
    const c = cache.get(`${api}|${p.id}`);
    if (!c) continue;
    if (issued == null || c.at < issued) issued = c.at;
    const hours = [];
    c.d.time.forEach((valid, i) => {
      if (Date.parse(valid) < now - 3600e3) return;
      const temp = c.d.t[i] ?? null, td = c.d.td[i] ?? null;
      hours.push({ valid, wind_ms: c.d.w[i] ?? null, gust_ms: c.d.g[i] ?? null, dir_deg: c.d.d[i] ?? null, temp_c: temp,
        cloudbase_m: cloudbase(temp, td, p.elevation_m) });
    });
    points.push({ station: p.id, lat: p.lat, lon: p.lon, elevation_m: p.elevation_m ?? null, hours });
  }
  return { model: id, models: Object.keys(thermalModels()), issued: issued == null ? null : iso(issued * 1000), points };
}
