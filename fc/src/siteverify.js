// Hvor godt hver modell har truffet på et flysted (schema/v1/siteverify.json): summene i fc_verify (src/verify.js) lagt
// sammen for stedet, med hvor mange timer tallet bygger på og om forskjellen mellom modellene er større enn tilfeldig.
//
// - Står en stasjon på startstedet (eller spør vi etter en stasjon), brukes den alene (basis «on» eller «station»).
// - Et startsted uten stasjon (punkt «to-…») har ingen målinger: da brukes høyst MAX_NEAR stasjoner innen NEAR_KM og
//   høyst DZ_MAX m høyere eller lavere, ikke veistasjoner (basis «near»). Tallet gjelder da stasjonene, ikke starten.
// - season «summer» tar bare april–september (flysesongen, og månedene arkivet har mest av). «all» tar hele året.
// - «Best» er modellen med minst snittavvik i vind, og bare når den har minst MIN_HOURS timer og forskjellen til nestemann
//   er større enn støyen. Timene i et døgn henger sammen, så støyen regnes med n / HOURS_PER_SAMPLE uavhengige målinger.
//   Ellers er modellene «omtrent like» (close).
// - skip: stasjoner som ikke skal være med (de wx ikke viser til den som spør).

import { modelName } from './models.js';

export const VERSION = 1;
export const NEAR_KM = 15, MAX_NEAR = 3, DZ_MAX = 400, MIN_HOURS = 100, HOURS_PER_SAMPLE = 8, MIN_GAP = 0.1;
export const SEASONS = { all: null, summer: ['04', '09'] };
const VARS = ['wind', 'gust', 'dir', 'temp'];
const ID = /^[A-Za-z0-9_:.*-]{1,80}$/;
const r1 = (x) => Math.round(x * 10) / 10;
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const km = (a, b) => {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return 6371 * Math.hypot(x, y);
};

/** Punktet for id: en stasjon i fc_points, eller startstedet i Flylogg (stasjonen på starten, ellers punktet «to-…»). */
async function placeOf(db, id) {
  const st = await db.prepare(`SELECT id, name, lat, lon, elevation_m, kind, takeoff, takeoff_name FROM fc_points
    WHERE active = 1 AND kind = 'station' AND id = ?1`).bind(id).first();
  if (st) return { p: st, basis: 'station' };
  const p = await db.prepare(`SELECT id, name, lat, lon, elevation_m, kind, takeoff, takeoff_name FROM fc_points
    WHERE active = 1 AND (takeoff = ?1 OR id = 'to-' || ?1) ORDER BY kind = 'takeoff', id LIMIT 1`).bind(id).first();
  return p ? { p, basis: p.kind === 'takeoff' ? 'near' : 'on' } : null;
}

/** Stasjonene med treffsikkerhet nær et startsted uten stasjon, nærmest først. */
async function nearOf(db, p, skip) {
  const dLat = NEAR_KM / 111, dLon = NEAR_KM / (111 * Math.max(0.1, Math.cos((p.lat * Math.PI) / 180)));
  const { results } = await db.prepare(`SELECT id, name, lat, lon, elevation_m FROM fc_points
    WHERE active = 1 AND kind = 'station' AND (site IS NULL OR site <> 'road') AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4
      AND EXISTS (SELECT 1 FROM fc_verify v WHERE v.point = fc_points.id AND v.var = 'wind')`)
    .bind(p.lat - dLat, p.lat + dLat, p.lon - dLon, p.lon + dLon).all();
  return results
    .filter((s) => !skip.has(s.id))
    .map((s) => ({ ...s, distance_km: km(p, s) }))
    .filter((s) => s.distance_km <= NEAR_KM
      && !(Number.isFinite(s.elevation_m) && Number.isFinite(p.elevation_m) && Math.abs(s.elevation_m - p.elevation_m) > DZ_MAX))
    .sort((a, b) => a.distance_km - b.distance_km || (a.id < b.id ? -1 : 1))
    .slice(0, MAX_NEAR);
}

/**
 * Summene (rader fra fc_verify) til én rad per modell: { model, hours, wind, gust, dir, temp, enough }. wind, gust og
 * temp: { mae, bias, rmse, hours }, dir: { mae, hit_pct, hours } (grader, bare timer med minst 2 m/s målt).
 */
export function summarize(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!VARS.includes(r.var)) continue;
    const k = `${r.model}|${r.var}`, t = by.get(k) || { model: r.model, var: r.var, n: 0, se: 0, sae: 0, sse: 0, hit: 0 };
    for (const f of ['n', 'se', 'sae', 'sse', 'hit']) t[f] += Number(r[f]) || 0;
    by.set(k, t);
  }
  const models = new Map();
  for (const t of by.values()) {
    if (!t.n) continue;
    const m = models.get(t.model) || { model: modelName(t.model), wind: null, gust: null, dir: null, temp: null, _noise: 0, _mae: 0 };
    const mae = t.sae / t.n;
    // Spredningen i avviket uten fortegn: sse/n er snittet av kvadratet, så variansen er sse/n − mae²
    const sd = Math.sqrt(Math.max(0, t.sse / t.n - mae * mae));
    m[t.var] = t.var === 'dir'
      ? { mae: Math.round(mae), hit_pct: Math.round((100 * t.hit) / t.n), hours: t.n }
      : { mae: r1(mae), bias: r1(t.se / t.n), rmse: r1(Math.sqrt(t.sse / t.n)), hours: t.n };
    if (t.var === 'wind') { m._noise = sd / Math.sqrt(Math.max(1, t.n / HOURS_PER_SAMPLE)); m._mae = mae; }
    models.set(t.model, m);
  }
  const list = [...models.values()].filter((m) => m.wind).map((m) => {
    const out = { model: m.model, hours: m.wind.hours, enough: m.wind.hours >= MIN_HOURS, wind: m.wind, gust: m.gust, dir: m.dir, temp: m.temp };
    // Støyen og det urundede avviket trengs til bestOf, men skal ikke ut i svaret
    Object.defineProperties(out, { _noise: { value: m._noise }, _mae: { value: m._mae } });
    return out;
  });
  // Nok timer først, så minst snittavvik i vind
  return list.sort((a, b) => Number(b.enough) - Number(a.enough) || a._mae - b._mae || (a.model < b.model ? -1 : 1));
}

/** Den beste modellen og dem som er omtrent like god: { best, close }. best er null når ingen skiller seg ut. */
export function bestOf(list) {
  const ok = list.filter((m) => m.enough);
  if (!ok.length) return { best: null, close: [] };
  const [a] = ok, close = [];
  for (const b of ok.slice(1)) {
    const gap = b._mae - a._mae, noise = 2 * Math.hypot(a._noise, b._noise);
    if (gap < Math.max(MIN_GAP, noise)) close.push(b.model);
  }
  return close.length ? { best: null, close: [a.model, ...close] } : { best: a.model, close: [] };
}

/**
 * Treffsikkerheten for et flysted (startsted i Flylogg) eller en stasjon. lead: døgn før (0–3, standard 1), season:
 * «summer» (standard) eller «all». null når stedet ikke er med i varslene.
 */
export async function siteVerify(env, id, { lead = 1, season = 'summer', skip = [], now = Date.now() } = {}) {
  if (!ID.test(String(id)) || !Number.isInteger(lead) || lead < 0 || lead > 3 || !(season in SEASONS)) throw new RangeError('ugyldig');
  const db = env.FC_DB;
  const found = await placeOf(db, String(id));
  if (!found) return null;
  const { p, basis } = found;
  const skipSet = new Set((Array.isArray(skip) ? skip : []).map(String));
  let stations;
  if (basis === 'near') stations = await nearOf(db, p, skipSet);
  else stations = skipSet.has(p.id) ? [] : [{ ...p, distance_km: 0 }];
  const months = SEASONS[season];
  let rows = [];
  if (stations.length) {
    const ids = JSON.stringify(stations.map((s) => s.id));
    rows = (await db.prepare(`SELECT model, var, month, n, se, sae, sse, hit FROM fc_verify
      WHERE point IN (SELECT value FROM json_each(?1)) AND lead_d = ?2 AND (?3 IS NULL OR substr(month, 6, 2) BETWEEN ?3 AND ?4)`)
      .bind(ids, lead, months ? months[0] : null, months ? months[1] : null).all()).results;
  }
  const models = summarize(rows), { best, close } = bestOf(models);
  const monthsSeen = rows.filter((r) => r.n > 0).map((r) => r.month).sort();
  return {
    v: VERSION, generated: iso(now), id: String(id), name: p.takeoff_name || (skipSet.has(p.id) ? null : p.name) || null, basis, lead_d: lead, season,
    from_month: monthsSeen[0] || null, to_month: monthsSeen.at(-1) || null, min_hours: MIN_HOURS,
    stations: stations.map((s) => ({ id: s.id, name: s.name || null, distance_km: r1(s.distance_km),
      elevation_m: Number.isFinite(s.elevation_m) ? Math.round(s.elevation_m) : null })),
    best, close, models,
  };
}
