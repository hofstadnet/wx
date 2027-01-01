// Flyværet de neste dagene per startsted: hvor mange timer hver modell varsler innenfor grensene, og hvor enige
// modellene er. Et grunnlag for egen vurdering, ikke et klarsignal: vind i høyden, byger, ustabilitet og ising er ikke med.
//
// - Stedene er de åpne stasjonene i wx med beliggenhet «takeoff» og flybare sektorer.
// - Varselet er det samme som på stasjonssiden (src/ahead.js), lagret en time per sted.
// - Bare timer med dagslys ved stedet (hele timen mellom soloppgang og solnedgang), innenfor
//   DAY_HOURS norsk tid, og ikke timer som har vært. score er null når ingen timer er igjen.
// - En time er innenfor grensene når retningen er i en sektor (gul sektor teller halvt), vinden er
//   høyst WIND_MAX m/s, kastene høyst GUST_MAX og høyst GUST_SPREAD over vinden, det ikke regner, og skybasen er minst
//   BASE_MARGIN m over stedet. Kast over GUST_MAX og høyst GUST_HARD teller halvt, som gul sektor. Mangler vind, retning,
//   kast, nedbør eller skybase, er timen ukjent og teller som utenfor.
// - Svak vind (høyst LIGHT_MS m/s) fra utenfor sektorene teller halvt, som gul sektor, og aldri helt: timen kan da
//   bli «kan være vanskelig», aldri «kan passe». Prøvd mot turene sommeren 2024–2026 (beslutning 0024): retningen var
//   grunnen på nesten 9 av 10 fløyne dager regelen sa nei til, de fleste med svak vind, og målt vind i timene som kan
//   passe, ble ikke høyere.
// - GUST_SPREAD er 6, ikke 3 (beslutning 0020): i varslene for dager det ble fløyet, lå kastene i snitt 4–6 m/s over
//   vinden, like mye som andre dager. 6 holder de fleste dagene med målt sterk vind ute uten å stoppe flydagene.
// - Rettingen for kjent feil gjør bare varselet strengere: har modellen varslet for lite vind eller kast ved stedet
//   (snitt over minst MIN_N timer siste år, samme ledetid), legges det til. Varslet den for mye, trekkes ingenting fra.
// - fit og fit_hours per dag er svaret og timene med regelen fra «Kan det passe nå?» (fc/src/sitefit.js addFit), til
//   rutenettet på Fremover.
// - score er snittet av andelen timer innenfor grensene i hver modell (0–100). agree er hvor mange modeller som har minst
//   MIN_HOURS slike timer. Det som oftest stopper, står i reason.

import { ahead } from './ahead.js';
import { sounding, OUTLOOK_S } from './sounding.js';
import { thermalDay } from './thermal.js';
import { modelName as contractName, defaultThermal, loadModels } from './models.js';
// Sirkulær import: sitefit bruker regelen herfra, og bare inne i funksjonene, så rekkefølgen ved lasting spiller ingen rolle
import { addFit } from './sitefit.js';

export const LIMITS = { WIND_MAX: 6, GUST_MAX: 8, GUST_HARD: 10, GUST_SPREAD: 6, RAIN_MM: 0.2, BASE_MARGIN: 200, LIGHT_MS: 3 };
export const DAY_HOURS = [10, 18]; // norsk tid, begge med
/** Om timen som slutter ved t (ms, valid i varselet), er en av timene som vurderes: slutter mellom DAY_HOURS norsk tid. */
export const inDayHours = (t) => { const h = osloOf(t).hour; return h >= DAY_HOURS[0] && h <= DAY_HOURS[1]; };
export const DAYS = 3;
export const MIN_N = 100;
export const MIN_HOURS = 3;
export const REFRESH_S = 6 * 3600;
const TZ = 'Europe/Oslo';
const local = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });

/** Norsk dato og time for en UTC-tid. */
export function osloOf(ms) {
  const p = Object.fromEntries(local.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}

/** Hvor godt retningen passer: 1 i grønn sektor, 0,5 i gul, ellers 0. */
export function sectorFit(dir, sectors) {
  if (dir == null || !Array.isArray(sectors)) return 0;
  let best = 0;
  for (const s of sectors) {
    const inside = s.from <= s.to ? dir >= s.from && dir <= s.to : dir >= s.from || dir <= s.to;
    if (inside) best = Math.max(best, s.quality === 'marginal' ? 0.5 : 1);
  }
  return best;
}

/** Sola over −6° (borgerlig tussmørke): lyst nok til å fly midt på dagen også i mørketida. */
export const CIVIL_DEG = -6;

/**
 * Når sola passerer høyden alt (grader, standard: soloppgang og solnedgang med refraksjon) for stedet og datoen
 * (YYYY-MM-DD), i ms UTC. Gir { rise, set }, { night: true } når sola er under hele døgnet eller { day: true } når den
 * er over. Nøyaktig til et par minutter.
 */
export function sunTimes(lat, lon, date, alt = -0.833) {
  const r = Math.PI / 180, jd = Date.parse(date + 'T12:00:00Z') / 864e5 + 2440587.5;
  const n = Math.round(jd - 2451545 + 0.0008), js = n - lon / 360;
  const m = (357.5291 + 0.98560028 * js) % 360;
  const c = 1.9148 * Math.sin(m * r) + 0.02 * Math.sin(2 * m * r) + 0.0003 * Math.sin(3 * m * r);
  const l = (m + c + 180 + 102.9372) % 360;
  const transit = 2451545 + js + 0.0053 * Math.sin(m * r) - 0.0069 * Math.sin(2 * l * r);
  const sd = Math.sin(l * r) * Math.sin(23.4397 * r), cd = Math.cos(Math.asin(sd));
  const cw = (Math.sin(alt * r) - Math.sin(lat * r) * sd) / (Math.cos(lat * r) * cd);
  if (cw > 1) return { night: true };
  if (cw < -1) return { day: true };
  const w = Math.acos(cw) / r / 360, ms = (j) => Math.round((j - 2440587.5) * 864e5);
  return { rise: ms(transit - w), set: ms(transit + w) };
}

/** Om timen som slutter ved t (ms), ligger hele mellom rise og set fra sunTimes. */
export function daylit(t, sun) {
  if (sun.day) return true;
  if (sun.night) return false;
  return t - 3600e3 >= sun.rise && t <= sun.set;
}

/**
 * Én time: { ok (0–1), why, soft } der why er det som stopper og soft det som gjør timen halv (kast mellom GUST_MAX og
 * GUST_HARD, eller svak vind fra utenfor sektorene). Manglende felt gir «unknown» og ok 0.
 */
export function hourFit(h, { sectors, elevation }) {
  const why = [], soft = [];
  const miss = [h.wind_ms, h.dir_deg, h.gust_ms, h.precip_mm, h.cloudbase_m].some((v) => v == null || !Number.isFinite(v));
  if (h.wind_ms != null && h.wind_ms > LIMITS.WIND_MAX) why.push('wind');
  if (h.gust_ms != null && (h.gust_ms > LIMITS.GUST_HARD || (h.wind_ms != null && h.gust_ms - h.wind_ms > LIMITS.GUST_SPREAD))) why.push('gust');
  else if (h.gust_ms != null && h.gust_ms > LIMITS.GUST_MAX) soft.push('gust');
  if (h.precip_mm != null && h.precip_mm >= LIMITS.RAIN_MM) why.push('rain');
  if (h.cloudbase_m != null && Number.isFinite(elevation) && h.cloudbase_m < elevation + LIMITS.BASE_MARGIN) why.push('base');
  if (!Number.isFinite(elevation) && !why.includes('base')) why.push('unknown');
  let fit = h.dir_deg == null ? 0 : sectorFit(h.dir_deg, sectors);
  // Svak vind fra feil kant: halvt, med retningen som grunn (beslutning 0024)
  if (h.dir_deg != null && !fit && Number.isFinite(h.wind_ms) && h.wind_ms <= LIMITS.LIGHT_MS) { fit = 0.5; soft.push('dir'); }
  if (h.dir_deg != null && !fit) why.push('dir');
  if (miss && !why.includes('unknown')) why.push('unknown');
  return { ok: why.length ? 0 : soft.length ? Math.min(fit, 0.5) : fit, why, soft };
}

/** Skjevheten per modell og ledetid fra treffsikkerheten: { modell: { lead: { wind, gust } } }. */
export function biasOf(rows) {
  const out = {};
  for (const r of rows) {
    if (r.n < MIN_N || (r.var !== 'wind' && r.var !== 'gust')) continue;
    ((out[r.model] ||= {})[r.lead_d] ||= {})[r.var] = r.se / r.n;
  }
  return out;
}

/** Den strengeste av to vurderinger av samme time: laveste ok, og alle grunnene. */
export function strictest(a, b) {
  return { ok: Math.min(a.ok, b.ok), why: [...new Set([...a.why, ...b.why])], soft: [...new Set([...(a.soft || []), ...(b.soft || [])])] };
}

/** Rettingen gjør bare varselet strengere: bare når modellen har varslet for lite (negativ skjevhet). */
export const harsher = (v, bias) => (v == null ? null : v + Math.max(0, -(bias || 0)));

/** Retningen som vektorsnitt (350° og 10° gir 0°), eller null når retningene spriker helt. */
export function meanDir(list) {
  let x = 0, y = 0;
  for (const d of list) { x += Math.cos((d * Math.PI) / 180); y += Math.sin((d * Math.PI) / 180); }
  if (!list.length || Math.hypot(x, y) / list.length < 0.2) return null;
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
}

/**
 * Sammenhengende tidsrom av timene (gyldighetstid, ms, sortert). Hver time slutter ved gyldighetstiden. Gir
 * [{ from, to }] i UTC (ISO), så to atskilte tidsrom aldri blir til ett, og klokkeomstillingen ikke flytter dem.
 */
export function periodsOf(times) {
  const out = [];
  for (const t of times) {
    const last = out.at(-1);
    if (last && t - last.end === 3600e3) last.end = t;
    else out.push({ start: t - 3600e3, end: t });
  }
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return out.map((p) => ({ from: iso(p.start), to: iso(p.end) }));
}

const median = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/**
 * Dagene for ett sted. hours: timene fra ahead (kontraktformat, modellnavn som i kontrakten). bias: { kontraktnavn:
 * { lead: { wind, gust } } }. Gir [{ date, score, agree, models, hours_n, best, periods, wind, gust, dir, reason, corrected }].
 */
export function rateSite(p, hours, bias, now = Date.now()) {
  const today = osloOf(now).date, dates = [];
  // Kalenderdager i norsk tid, ikke + 24 timer: døgnene ved sommertid er 23 og 25 timer, og da ble en dag hoppet over
  // eller kom to ganger
  const [y, m, d] = today.split('-').map(Number);
  for (let i = 0; i < DAYS; i++) dates.push(new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10));
  const uniq = [...new Set(dates)];
  const out = [];
  uniq.forEach((date, lead) => {
    // Timene med lys nok til å fly: sola over −6°. twilight = minst én av timene er uten sol over horisonten
    const sun = sunTimes(p.lat, p.lon, date), light = sunTimes(p.lat, p.lon, date, CIVIL_DEG);
    const byModel = new Map(), seen = new Set();
    let anyLight = false, twilight = false;
    for (const h of hours) {
      const t = Date.parse(h.valid), o = osloOf(t);
      if (o.date !== date) continue;
      seen.add(h.model);
      if (o.hour < DAY_HOURS[0] || o.hour > DAY_HOURS[1] || !daylit(t, light)) continue;
      anyLight = true;
      if (t < now) continue; // timer som har vært, er ute
      if (!daylit(t, sun)) twilight = true;
      const b = bias?.[h.model]?.[Math.min(lead, 3)] || {};
      const c = { ...h, wind_ms: harsher(h.wind_ms, b.wind), gust_ms: harsher(h.gust_ms, b.gust) };
      // Rettingen skal bare gjøre vurderingen strengere. Mer snittvind alene kan gi mindre forskjell mot kastene, så
      // timen vurderes både med og uten rettingen, og den strengeste gjelder
      const f = strictest(hourFit(c, { sectors: p.sectors, elevation: p.elevation_m }), hourFit(h, { sectors: p.sectors, elevation: p.elevation_m }));
      const m = byModel.get(h.model) || { model: h.model, n: 0, ok: 0, hours: [], why: {}, w: [], g: [], d: [], corrected: false };
      m.n++; m.ok += f.ok;
      if (c.wind_ms !== h.wind_ms || c.gust_ms !== h.gust_ms) m.corrected = true;
      if (f.ok >= 0.5) m.hours.push(t);
      for (const y of f.why.length ? f.why : f.soft) m.why[y] = (m.why[y] || 0) + 1;
      if (c.wind_ms != null) m.w.push(c.wind_ms);
      if (c.gust_ms != null) m.g.push(c.gust_ms);
      if (c.dir_deg != null) m.d.push(c.dir_deg);
      byModel.set(h.model, m);
    }
    if (!seen.size) return;
    const ms = [...byModel.values()].filter((m) => m.n);
    if (!ms.length) {
      out.push({ date, lead_d: lead, today: date === today, score: null, agree: 0, yes: [], models: seen.size, hours_n: 0, best: null, periods: [],
        wind_ms: null, gust_max_ms: null, dir_deg: null, reason: anyLight ? 'past' : 'dark', corrected: false });
      return;
    }
    const score = Math.round((100 * ms.reduce((a, m) => a + m.ok / m.n, 0)) / ms.length);
    const yes = ms.filter((m) => m.hours.length >= MIN_HOURS).map((m) => m.model).sort(), agree = yes.length;
    // Timene flest modeller er enige om
    const count = new Map();
    for (const m of ms) for (const t of m.hours) count.set(t, (count.get(t) || 0) + 1);
    const good = [...count.entries()].filter(([, n]) => n >= Math.max(1, Math.ceil(ms.length / 2))).map(([t]) => t).sort((a, b) => a - b);
    const periods = periodsOf(good);
    const why = {};
    for (const m of ms) for (const [k, n] of Object.entries(m.why)) why[k] = (why[k] || 0) + n;
    const reason = Object.entries(why).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const all = (k) => ms.flatMap((m) => m[k]);
    const w = all('w'), g = all('g');
    out.push({
      date, lead_d: lead, today: date === today, score, agree, yes, models: ms.length, hours_n: Math.max(...ms.map((m) => m.n)),
      best: good.length ? [osloOf(good[0]).hour, osloOf(good[good.length - 1]).hour] : null, periods,
      wind_ms: w.length ? [r1(Math.min(...w)), r1(median(w)), r1(Math.max(...w))] : null,
      gust_max_ms: g.length ? r1(Math.max(...g)) : null,
      dir_deg: meanDir(all('d')), reason: score >= 50 ? null : reason, corrected: ms.some((m) => m.corrected),
      ...(twilight ? { twilight: true } : {}),
    });
  });
  return out;
}

/**
 * Termikken samlet per dag (src/thermal.js) fra standardmodellen, for timene i DAY_HOURS med dagslys. Er termikken
 * ikke å få (kvoten, feil), blir thermal null, og resten av flyværet er som før.
 */
export async function addThermal(env, p, days, { now = Date.now(), fetcher } = {}) {
  let s = null;
  try { s = await sounding(env, p.id, { model: defaultThermal(), maxAge: OUTLOOK_S, now, ...(fetcher ? { fetcher } : {}) }); } catch { s = null; }
  for (const d of days) {
    const light = sunTimes(p.lat, p.lon, d.date, CIVIL_DEG);
    const hs = (s?.hours || []).filter((h) => {
      const t = Date.parse(h.valid), o = osloOf(t);
      return o.date === d.date && o.hour >= DAY_HOURS[0] && o.hour <= DAY_HOURS[1] && daylit(t, light);
    });
    d.thermal = thermalDay(hs, p.elevation_m, (v) => osloOf(Date.parse(v)).hour);
  }
}

/**
 * Navnet på et sted i flyværet uten koden til eieren eller klubben: et ord med bare store bokstaver først eller sist
 * fjernes («KLUBB Toppen» og «Toppen DROP» blir «Toppen»), samme regel som Flylogg bruker for startene. Står
 * stasjonen på et startsted i Flylogg, brukes navnet derfra i stedet.
 */
export function placeName(name) {
  const t = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  const code = (w) => /^[A-ZÆØÅÄÖ0-9]{2,8}$/u.test(w) && /[A-ZÆØÅÄÖ]/u.test(w);
  while (t.length > 1 && code(t[0])) t.shift();
  while (t.length > 1 && code(t.at(-1))) t.pop();
  return t.join(' ') || null;
}

/** Regner ut flyværet for alle startstedene og lagrer det (fc_kv «outlook»). Gir { sites }. */
export async function buildOutlook(env, { now = Date.now(), fetcher } = {}) {
  const db = env.FC_DB;
  await loadModels(db, now);
  // Stasjoner med flybare sektorer: startsteder, og fjell- og kyststasjoner som står på et startsted (de har sektorer
  // bare når de er satt for flyging). Uten fjellstasjonene manglet hele områder, f.eks. der klubben flyr fra en fjelltopp.
  // Stasjoner som står på et startsted i Flylogg, er med uansett, med sektorene til stedet når de mangler egne.
  // Startsteder uten stasjon er egne punkter (kind «takeoff», id «to-<startsted>») med stedet fra wx.
  const { results: pts } = await db.prepare(`SELECT id, kind, name, lat, lon, elevation_m, sectors, takeoff, takeoff_name, place FROM fc_points
    WHERE active = 1 AND (site IN ('takeoff', 'mountain', 'coast') OR takeoff IS NOT NULL) AND sectors IS NOT NULL ORDER BY id`).all();
  const since = new Date(now - 365 * 864e5).toISOString().slice(0, 7);
  const sites = [];
  for (const p of pts) {
    let sectors = null;
    try { sectors = JSON.parse(p.sectors); } catch { /* ugyldig: hoppes over */ }
    if (!Array.isArray(sectors) || !sectors.length) continue;
    const hours = await ahead(env, p.id, { now, ...(fetcher ? { fetcher } : {}) });
    if (!hours.length) continue;
    const { results: v } = await db.prepare(`SELECT model, lead_d, var, SUM(n) AS n, SUM(se) AS se FROM fc_verify
      WHERE point = ?1 AND month >= ?2 GROUP BY model, lead_d, var`).bind(p.id, since).all();
    const raw = biasOf(v), bias = {};
    for (const [m, x] of Object.entries(raw)) bias[contractName(m)] = x;
    const days = rateSite({ ...p, sectors }, hours, bias, now);
    addFit({ ...p, sectors }, hours, bias, days, now);
    await addThermal(env, p, days, { now, fetcher });
    if (!days.length) continue;
    const site = { station: p.id, name: p.takeoff_name || placeName(p.name) || p.name, lat: p.lat, lon: p.lon, elevation_m: p.elevation_m, sectors, days };
    if (p.takeoff) site.takeoff = { id: p.takeoff, name: p.takeoff_name || p.name };
    if (p.kind === 'takeoff') {
      site.kind = 'takeoff';
      try { const pl = p.place ? JSON.parse(p.place) : null; if (pl && typeof pl === 'object') site.place = pl; } catch { /* uten sted */ }
    }
    sites.push(site);
  }
  const data = { generated: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), limits: LIMITS, hours: DAY_HOURS, sites };
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('outlook', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(JSON.stringify(data)).run();
  return { sites: sites.length };
}

/** Det lagrede flyværet, eller null. */
export async function readOutlook(db) {
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'outlook'").first();
  return r ? JSON.parse(r.v) : null;
}
