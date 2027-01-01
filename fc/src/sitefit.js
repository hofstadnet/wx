// «Kan det passe nå?» for ett startsted (beslutning 0020): timene de neste to døgnene vurdert med den samme regelen som
// Flyværet (hourFit, sektorene til stedet og rettingen for kjent feil i src/outlook.js), så de to aldri sier ulike ting.
// Et grunnlag for egen vurdering, aldri et klarsignal: vind i høyden, byger, turbulens og ising er ikke med.
//
// - Timene er de samme som i Flyværet: dagslys (sola over −6°), mellom DAY_HOURS norsk tid, og ikke timer som har vært.
// - For hver time: snittet av hvor godt timen passer i hver modell (1, 0,5 eller 0). Minst YES av modellene: «kan passe».
//   Minst MAYBE: «kan være vanskelig». Ellers «passer trolig ikke».
// - Hele svaret: «kan passe» når minst MIN_HOURS timer på rad kan passe, «kan være vanskelig» når noen timer kan passe
//   eller kan være vanskelige, ellers «passer trolig ikke». Grunnen er det som oftest stopper i timene som ikke passer.
// - Prøvd mot gamle dager før den ble vist (docs/decisions/0020-kan-det-passe.md).

import { ahead } from './ahead.js';
import { hourFit, strictest, harsher, biasOf, osloOf, sunTimes, daylit, CIVIL_DEG, DAY_HOURS, MIN_HOURS, LIMITS, meanDir, periodsOf, inDayHours } from './outlook.js';
import { modelName as contractName, loadModels } from './models.js';

export const SPAN_H = 48;
export const YES = 0.6;
export const MAYBE = 0.3;
export const VERSION = 1;
const ID = /^[a-z0-9-]{1,64}$/;
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const median = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Tilstanden for en time ut fra andelen (0–1): «yes», «maybe» eller «no». */
export const stateOf = (share) => (share >= YES ? 'yes' : share >= MAYBE ? 'maybe' : 'no');

/**
 * Timene for stedet fra now og SPAN_H timer fram. hours: timene fra ahead (kontraktformat). bias: { modell: { lead:
 * { wind, gust } } }. Gir [{ valid, state, share, models, wind_ms, gust_ms, dir_deg, why }], eldste først. why er det
 * som oftest stopper eller gjør timen halv i modellene, null når timen kan passe.
 */
export function fitHours(p, hours, bias = {}, now = Date.now(), span = SPAN_H) {
  const today = osloOf(now).date, end = now + span * 3600e3, by = new Map(), suns = new Map();
  const dayIndex = (date) => Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5);
  for (const h of hours) {
    const t = Date.parse(h.valid);
    if (!Number.isFinite(t) || t <= now || t > end) continue;
    const o = osloOf(t);
    if (!inDayHours(t)) continue; // samme timer som etterkontrollen (fc/src/fitlog.js, dayObs)
    if (!suns.has(o.date)) suns.set(o.date, sunTimes(p.lat, p.lon, o.date, CIVIL_DEG));
    if (!daylit(t, suns.get(o.date))) continue;
    const b = bias?.[h.model]?.[Math.min(Math.max(0, dayIndex(o.date)), 3)] || {};
    const c = { ...h, wind_ms: harsher(h.wind_ms, b.wind), gust_ms: harsher(h.gust_ms, b.gust) };
    const f = strictest(hourFit(c, { sectors: p.sectors, elevation: p.elevation_m }), hourFit(h, { sectors: p.sectors, elevation: p.elevation_m }));
    const x = by.get(t) || { t, n: 0, ok: 0, why: {}, w: [], g: [], d: [] };
    x.n++; x.ok += f.ok;
    for (const y of f.why.length ? f.why : f.soft) x.why[y] = (x.why[y] || 0) + 1;
    if (c.wind_ms != null) x.w.push(c.wind_ms);
    if (c.gust_ms != null) x.g.push(c.gust_ms);
    if (c.dir_deg != null) x.d.push(c.dir_deg);
    by.set(t, x);
  }
  return [...by.values()].sort((a, b) => a.t - b.t).map((x) => {
    const share = x.ok / x.n, state = stateOf(share);
    return { valid: iso(x.t), state, share: Math.round(share * 100) / 100, models: x.n, wind_ms: r1(median(x.w)),
      gust_ms: x.g.length ? r1(Math.max(...x.g)) : null, dir_deg: meanDir(x.d),
      why: state === 'yes' ? null : Object.entries(x.why).sort((a, b) => b[1] - a[1])[0]?.[0] || null };
  });
}

/**
 * Det samlede svaret for timene fra fitHours: { state, from, to, reason, windows }. from–to er det første tidsrommet
 * med minst MIN_HOURS timer på rad som kan passe («yes»), og bare de timene, ellers det første med timer som kan passe
 * eller kan være vanskelige. windows er alle tidsrommene med timer som ikke er «no», delt opp: hvert tidsrom med minst
 * MIN_HOURS timer på rad som kan passe er «yes», og timene rundt står for seg som «maybe» (Codex F03: 09–14 ble meldt som
 * passende når bare 10–13 var det). reason er det som oftest stopper i timene rundt det beste tidsrommet, eller i timene
 * som ikke kan passe, eller «dark» når ingen timer har dagslys.
 */
export function verdictOf(list) {
  if (!list.length) return { state: 'no', from: null, to: null, reason: 'dark', windows: [] };
  const runs = (pred) => periodsOf(list.filter((h) => pred(h.state)).map((h) => Date.parse(h.valid)));
  const hoursIn = (w) => list.filter((h) => h.valid > w.from && h.valid <= w.to);
  const long = runs((s) => s === 'yes').filter((y) => (Date.parse(y.to) - Date.parse(y.from)) / 3600e3 >= MIN_HOURS);
  const windows = [], around = [];
  for (const w of runs((s) => s !== 'no')) {
    let at = w.from;
    for (const y of long.filter((x) => x.from >= w.from && x.to <= w.to)) {
      if (y.from > at) windows.push({ from: at, to: y.from, state: 'maybe' });
      windows.push({ from: y.from, to: y.to, state: 'yes' });
      around.push({ yes: y, run: w });
      at = y.to;
    }
    if (at < w.to) windows.push({ from: at, to: w.to, state: 'maybe' });
  }
  const why = {};
  for (const h of list) if (h.state !== 'yes' && h.why) why[h.why] = (why[h.why] || 0) + 1;
  const reason = Object.entries(why).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const best = windows.find((w) => w.state === 'yes') || windows[0] || null;
  const state = best ? best.state : 'no';
  // I et tidsrom som kan passe, er grunnen det som stopper i timene rundt; ellers det som stopper mest
  const run = state === 'yes' ? around[0].run : null;
  const inBest = run ? hoursIn(run).filter((h) => h.state !== 'yes' && h.why).map((h) => h.why) : [];
  return { state, from: best?.from ?? null, to: best?.to ?? null, reason: state === 'yes' ? (inBest[0] || null) : reason, windows };
}

/**
 * Timene og svaret per dag til Flyværet (fc/src/outlook.js), med samme regel som «Kan det passe nå?», så rutenettet i
 * Flyvær og kortet på stedssiden aldri sier ulike ting. days: dagene fra rateSite (endres: fit og fit_hours legges til).
 * fit: { state, from, to, reason } fra verdictOf. fit_hours: [{ hour, state, wind_ms, gust_ms, dir_deg, why }], hour er
 * norsk time (timen slutter da). Dager uten timer igjen får ingen av dem.
 */
export function addFit(p, hours, bias, days, now = Date.now()) {
  const list = fitHours(p, hours, bias, now, (days.length + 1) * 24);
  for (const d of days) {
    const hs = list.filter((h) => osloOf(Date.parse(h.valid)).date === d.date);
    if (!hs.length) continue;
    const v = verdictOf(hs);
    d.fit = { state: v.state, from: v.from, to: v.to, reason: v.reason };
    d.fit_hours = hs.map((h) => ({ hour: osloOf(Date.parse(h.valid)).hour, state: h.state, wind_ms: h.wind_ms, gust_ms: h.gust_ms, dir_deg: h.dir_deg, why: h.why }));
  }
  return days;
}

/** Punktet i varselmodulen for et startsted i Flylogg: stasjonen på starten først, ellers punktet for selve stedet. */
export async function pointOf(db, takeoff) {
  return db.prepare(`SELECT id, name, lat, lon, elevation_m, sectors, takeoff, takeoff_name FROM fc_points
    WHERE active = 1 AND sectors IS NOT NULL AND (takeoff = ?1 OR id = 'to-' || ?1)
    ORDER BY kind = 'takeoff', id LIMIT 1`).bind(takeoff).first();
}

/**
 * Svaret for startstedet (schema/v1/sitefit.json), eller null når stedet ikke har retninger i Flyværet. Bruker samme
 * varsel som stasjonssiden (lagret en time) og rettingen for kjent feil siste år.
 */
export async function siteFit(env, takeoff, { now = Date.now(), fetcher, offline = false } = {}) {
  if (!ID.test(String(takeoff))) throw new RangeError('ugyldig');
  const db = env.FC_DB;
  const p = await pointOf(db, takeoff);
  if (!p) return null;
  let sectors = null;
  try { sectors = JSON.parse(p.sectors); } catch { /* ugyldig */ }
  if (!Array.isArray(sectors) || !sectors.length) return null;
  return fitFor(env, p, { sectors, elevation_m: p.elevation_m, takeoff: String(takeoff), now, fetcher, offline });
}

export const NOW_MAX = 100;
/**
 * «Kan det passe nå?» for mange startsteder på en gang, til filteret i lista over flysteder i Flylogg
 * (schema/v1/sitesnow.json): bare varselet som er lagret (ahead offline, høyst seks timer gammelt), så lista aldri henter
 * varsler eller bruker av budsjettet. now: timen som kommer (yes, maybe, no), eller dark når den ikke er en flytime
 * (mørkt eller utenfor DAY_HOURS). state, from og to: det samme svaret som siteFit. Steder uten retninger eller uten lagret
 * varsel er ikke med. Høyst NOW_MAX steder.
 */
export async function sitesNow(env, takeoffs, { now = Date.now() } = {}) {
  const ids = [...new Set((Array.isArray(takeoffs) ? takeoffs : []).map(String))].filter((x) => ID.test(x)).slice(0, NOW_MAX);
  const out = [];
  for (const id of ids) {
    let fit = null;
    try { fit = await siteFit(env, id, { now, offline: true }); } catch { fit = null; }
    if (!fit || !fit.issued) continue;
    const first = fit.hours[0], soon = first && Date.parse(first.valid) - now <= 3600e3;
    out.push({ takeoff: id, now: soon ? first.state : 'dark', state: fit.verdict.state, from: fit.verdict.from, to: fit.verdict.to, issued: fit.issued });
  }
  return { v: VERSION, generated: iso(now), sites: out };
}

/** Svaret med varselet og rettingen for punktet p, og retningene og høyden for stedet. */
async function fitFor(env, p, { sectors, elevation_m, takeoff, now, fetcher, offline = false, extra = {} }) {
  const db = env.FC_DB;
  await loadModels(db, now);
  const hours = await ahead(env, p.id, { now, offline, ...(fetcher ? { fetcher } : {}) });
  const since = new Date(now - 365 * 864e5).toISOString().slice(0, 7);
  const { results: v } = await db.prepare(`SELECT model, lead_d, var, SUM(n) AS n, SUM(se) AS se FROM fc_verify
    WHERE point = ?1 AND month >= ?2 GROUP BY model, lead_d, var`).bind(p.id, since).all();
  const bias = {};
  for (const [m, x] of Object.entries(biasOf(v))) bias[contractName(m)] = x;
  const list = fitHours({ lat: p.lat, lon: p.lon, sectors, elevation_m }, hours, bias, now);
  const issued = hours.reduce((a, h) => (h.issued > a ? h.issued : a), '');
  return { v: VERSION, takeoff, generated: iso(now), issued: issued || null, elevation_m: elevation_m ?? null,
    sectors, limits: LIMITS, day_hours: DAY_HOURS, span_h: SPAN_H, hours: list, verdict: verdictOf(list), ...extra };
}

// Et eget startsted: varselet fra nærmeste punkt innen NEAR_KM, med retningene og høyden fra stedet
export const NEAR_KM = 10;
const km = (a, b) => {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};

/** Retningene fra Flylogg: [{ from, to, quality }] i hele grader, høyst 16, ellers null. */
export function cleanSectors(list) {
  if (!Array.isArray(list) || !list.length || list.length > 16) return null;
  const out = [];
  for (const x of list) {
    const from = Number(x?.from), to = Number(x?.to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from > 360 || to < 0 || to > 360) return null;
    out.push({ from: Math.round(from), to: Math.round(to), quality: x.quality === 'marginal' ? 'marginal' : 'good' });
  }
  return out;
}

/**
 * Svaret for en posisjon som ikke er et startsted i Flyværet (egne startsteder i Flylogg): samme regel og varsel som
 * siteFit, fra nærmeste punkt innen NEAR_KM. null når ingen punkter er nær nok. Posisjonen lagres ikke.
 */
export async function fitAt(env, { lat, lon, elevation_m = null, sectors } = {}, { now = Date.now(), fetcher } = {}) {
  lat = Number(lat); lon = Number(lon);
  const sec = cleanSectors(sectors), ele = elevation_m == null ? null : Number(elevation_m);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || !sec || (ele != null && !(ele > -100 && ele < 9000))) throw new RangeError('ugyldig');
  const db = env.FC_DB, d = NEAR_KM / 111, dl = d / Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const { results } = await db.prepare(`SELECT id, lat, lon, elevation_m FROM fc_points WHERE active = 1
    AND lat BETWEEN ?1 AND ?2 AND lon BETWEEN ?3 AND ?4`).bind(lat - d, lat + d, lon - dl, lon + dl).all();
  const p = results.map((x) => ({ ...x, km: km({ lat, lon }, x) })).filter((x) => x.km <= NEAR_KM).sort((a, b) => a.km - b.km)[0];
  if (!p) return null;
  // Uten høyde for stedet brukes høyden på punktet, så skybasen kan sjekkes
  return fitFor(env, p, { sectors: sec, elevation_m: ele ?? p.elevation_m, takeoff: null, now, fetcher, extra: { near_km: Math.round(p.km * 10) / 10 } });
}
