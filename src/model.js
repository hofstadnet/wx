// Modellvær per rute og dag (flyttet fra Flylogg, beslutning 0004).
//
// Kilden er en reanalyse fra et åpent arkiv (adressen og modellen i app_kv 'reanalysis' = { url, model }): den samme
// modellen for alle år fra 1940, så tall fra ulike år kan sammenlignes. Uten oppsett hopper jobben over. Været lagres per rute i et rutenett på 0,1° («61.2,10.4») og
// dag. Det er ikke data om noen: Flylogg sender bare ruter og datoer, aldri hvem som fløy, og avgjør selv hvem som
// får se tallene.
//
// - Flylogg legger dagene den trenger i køen model_need (RPC queueModelDays), med prio 1 når noen venter på dem.
// - Jobben (hver time, fra innsamleren i src/index.js) henter dagene i køen, flere dager per kall når de ligger nær
//   hverandre. Arkivet er omtrent fem dager etter, så en dag hentes tidligst etter LAG dager.
// - Flylogg leser med RPC modelDay, i formatet fra datakontrakten (toModelDay).

import { tzOffsetMs } from './time.js';
import { kvConf, httpsUrl } from './kvconf.js';

// Navnet på modellen i svaret når den lagrede dagen ikke har det (eldre rader har det alltid)
export const MODEL = 'reanalyse';
export const reanalysisConf = (db) => kvConf(db, 'reanalysis', (c) => (httpsUrl(c?.url) && /^[A-Za-z0-9_.-]{2,40}$/.test(c.model || '') ? { url: c.url, model: c.model } : null));
export const TZ = 'Europe/Oslo';
export const HOURS = [6, 21]; // lokal tid. Timene utenfor lagres ikke.
const H0 = HOURS[0], NH = HOURS[1] - HOURS[0] + 1;
export const LAG = 6; // dager
const SPAN = 14; // dager per kall
const RETRY_S = 7 * 86400; // nytt forsøk på dager som har feilet tre ganger
// Navnet i svaret fra arkivet, kort navn i lagringen, desimaler og navnet i datakontrakten
export const VARS = [
  ['wind_speed_10m', 'w', 1, 'wind_ms'], ['wind_direction_10m', 'd', 0, 'dir_deg'], ['wind_gusts_10m', 'g', 1, 'gust_ms'],
  ['wind_speed_100m', 'w1', 1, 'wind100_ms'], ['wind_direction_100m', 'd1', 0, 'dir100_deg'],
  ['temperature_2m', 't', 1, 'temp_c'], ['dew_point_2m', 'td', 1, 'dewpoint_c'], ['cloud_cover_low', 'c', 0, 'cloud_low_pct'],
  ['shortwave_radiation', 'r', 0, 'radiation_wm2'], ['precipitation', 'p', 1, 'precip_mm'],
];

/** Ruta for et punkt, eller null. 0,1° er det fineste rutenettet i reanalysen. Samme regel som cellOf i Flylogg. */
export function cellOf(lat, lon) {
  lat = +lat; lon = +lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  const r = (x) => (Math.round(x * 10) / 10).toFixed(1);
  return `${r(lat)},${r(lon)}`;
}
const CELL = /^-?\d{1,2}\.\d,-?\d{1,3}\.\d$/;
export const validCell = (c) => typeof c === 'string' && CELL.test(c) && cellOf(...c.split(',')) === c;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** En dato som kan ha vær: hel dato fra 1940 til LAG dager før now. */
export function modelDate(date, now = Date.now()) {
  const m = DAY.exec(String(date || ''));
  if (!m || +m[1] < 1940 || m[2] === '00' || m[3] === '00') return false;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date && t <= now - LAG * 864e5;
}
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/** Dagene i et svar fra arkivet: dato → { m, h0, e, w: [...], d: [...], … } for timene HOURS. Dager uten vind er ikke med. */
export function parseArchive(j, model = MODEL) {
  const out = new Map(), h = j && j.hourly;
  if (!h || !Array.isArray(h.time)) return out;
  h.time.forEach((t, i) => {
    const date = String(t).slice(0, 10), hour = +String(t).slice(11, 13), k = hour - H0;
    if (!DAY.test(date) || k < 0 || k >= NH) return;
    let day = out.get(date);
    if (!day) {
      day = { m: model, h0: H0, e: Number.isFinite(j.elevation) ? Math.round(j.elevation) : null };
      for (const [, s] of VARS) day[s] = new Array(NH).fill(null);
      out.set(date, day);
    }
    for (const [name, s, dec] of VARS) {
      const v = h[name]?.[i];
      day[s][k] = Number.isFinite(v) ? +v.toFixed(dec) : null;
    }
  });
  for (const [date, day] of out) if (!day.w.some((v) => v != null)) out.delete(date);
  return out;
}

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
/** Lokal time på en dato til UTC (ms). Sommertid tas med. */
function localHourMs(date, hour, tz = TZ) {
  const [y, mo, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, mo - 1, d, hour);
  let ms = guess - tzOffsetMs(guess, tz);
  ms = guess - tzOffsetMs(ms, tz);
  return ms;
}

/** En lagret dag i formatet fra datakontrakten (schema/v1/model-day.json). */
export function toModelDay(cell, date, day) {
  const h0 = day.h0 ?? H0, n = Math.max(0, ...VARS.map(([, s]) => (Array.isArray(day[s]) ? day[s].length : 0)));
  const hours = [];
  for (let k = 0; k < n; k++) {
    const o = { time: iso(localHourMs(date, h0 + k)), local_hour: h0 + k };
    for (const [, s, , name] of VARS) { const v = day[s]?.[k]; o[name] = Number.isFinite(v) ? v : null; }
    hours.push(o);
  }
  const [lat, lon] = cell.split(',').map(Number);
  return { cell, lat, lon, date, model: day.m || MODEL, tz: TZ, elevation_m: Number.isFinite(day.e) ? day.e : null, hours };
}

export async function fetchDays(env, cell, from, to, fetcher = fetch, conf = null) {
  conf ||= await reanalysisConf(env.WX_DB);
  if (!conf) throw Object.assign(new Error('mangler oppsett'), { stop: true });
  const [lat, lon] = cell.split(',');
  const q = new URLSearchParams({ latitude: lat, longitude: lon, start_date: from, end_date: to, hourly: VARS.map((v) => v[0]).join(','),
    models: conf.model, wind_speed_unit: 'ms', timezone: TZ });
  const headers = { Accept: 'application/json' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const res = await fetcher(`${conf.url}?${q}`, { signal: AbortSignal.timeout(20000), headers });
  if (res.status === 429) throw Object.assign(new Error('for mange kall'), { stop: true });
  if (!res.ok) throw new Error('svar ' + res.status);
  return parseArchive(await res.json(), conf.model);
}

// ---------- Køen ----------
/**
 * Legger [rute, dato]-par i køen, med prio 1 når noen venter. Dager som finnes, ugyldige ruter og datoer som er for
 * nye eller gamle, hoppes over. Gir antallet som er lagt til eller fått høyere prio.
 */
export async function queueModelDays(db, pairs, prio = 0, now = Date.now()) {
  prio = prio ? 1 : 0;
  const ok = (Array.isArray(pairs) ? pairs : []).filter((p) => Array.isArray(p) && validCell(p[0]) && modelDate(p[1], Infinity));
  const list = [...new Map(ok.map((p) => [p[0] + '|' + p[1], [p[0], p[1]]])).values()];
  let n = 0;
  for (let i = 0; i < list.length; i += 500) {
    const r = await db.prepare(`INSERT INTO model_need (cell, date, prio, at) SELECT j.value ->> 0, j.value ->> 1, ?2, ?3 FROM json_each(?1) j
      WHERE NOT EXISTS (SELECT 1 FROM model_days w WHERE w.cell = j.value ->> 0 AND w.date = j.value ->> 1)
      ON CONFLICT(cell, date) DO UPDATE SET prio = excluded.prio WHERE excluded.prio > model_need.prio`)
      .bind(JSON.stringify(list.slice(i, i + 500)), prio, Math.floor(now / 1000)).run();
    n += r?.meta?.changes || 0;
  }
  return n;
}

/** Én dag: { day } i kontraktformatet, eller day null og queued (prio i køen, eller null når dagen ikke er der). */
export async function modelDay(db, cell, date) {
  if (!validCell(cell) || !DAY.test(String(date))) throw new RangeError('ugyldig rute eller dato');
  const row = await db.prepare('SELECT data FROM model_days WHERE cell = ? AND date = ?').bind(cell, date).first();
  if (row) return { day: toModelDay(cell, date, JSON.parse(row.data)), queued: null };
  const q = await db.prepare('SELECT prio FROM model_need WHERE cell = ? AND date = ? AND tries < 3').bind(cell, date).first();
  return { day: null, queued: q ? q.prio : null };
}

/**
 * Rutene med flest dager med modellvær fra og med from (YYYY-MM-DD): [{ cell, n }], flest først, høyst 100. Flylogg
 * lagrer varselet for i morgen for disse hver kveld (src/forecast.js i flights).
 */
export async function busyCells(db, from, limit = 25) {
  if (!DAY.test(String(from))) throw new RangeError('ugyldig dato');
  const n = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 25));
  const { results } = await db.prepare('SELECT cell, COUNT(*) AS n FROM model_days WHERE date >= ?1 GROUP BY cell ORDER BY n DESC, cell LIMIT ?2')
    .bind(from, n).all();
  return results.map((r) => ({ cell: r.cell, n: r.n }));
}

/** Flyttingen fra Flylogg: lagrede dager i det korte formatet ({ cell, date, data }). Gir antallet lagret. */
export async function importModelDays(db, rows, now = Date.now()) {
  const ok = (Array.isArray(rows) ? rows : []).filter((r) => r && validCell(r.cell) && DAY.test(String(r.date)) && r.data && typeof r.data === 'object' && Array.isArray(r.data.w));
  const at = Math.floor(now / 1000);
  const st = [];
  for (const r of ok.slice(0, 1000)) {
    st.push(db.prepare('INSERT INTO model_days (cell, date, data, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(cell, date) DO NOTHING')
      .bind(r.cell, r.date, JSON.stringify(r.data), at));
    st.push(db.prepare('DELETE FROM model_need WHERE cell = ? AND date = ?').bind(r.cell, r.date));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return Math.min(ok.length, 1000);
}

// ---------- Jobben ----------
/**
 * Dagene i køen gruppert i kall: samme rute og prioritet, stigende datoer, høyst SPAN dager fra den første. Radene
 * kommer sortert på prioritet, så samme rute kan komme igjen med tidligere datoer i en ny gruppe.
 */
export function groupNeed(rows, max) {
  const out = [];
  for (const r of rows) {
    const g = out[out.length - 1];
    if (g && g.cell === r.cell && (g.prio ?? 0) === (r.prio ?? 0) && r.date >= g.to && r.date <= addDays(g.from, SPAN - 1)) { g.dates.push(r.date); g.to = r.date; continue; }
    if (out.length >= max) break;
    out.push({ cell: r.cell, prio: r.prio ?? 0, from: r.date, to: r.date, dates: [r.date] });
  }
  return out;
}

/**
 * Henter dagene i køen. calls: høyst så mange kall per kjøring (150 i timen er 3600 i døgnet, godt under den gratis
 * kvoten). Stopper etter budget ms når arkivet svarer tregt, og når kvoten er brukt.
 */
export async function modelJob(env, { calls = 150, now = Date.now(), fetcher = fetch, budget = 150e3, clock = Date.now } = {}) {
  const db = env.WX_DB;
  const conf = await reanalysisConf(db);
  if (!conf) return { skipped: 'mangler oppsett' };
  const stop = clock() + budget;
  const last = new Date(now - LAG * 864e5).toISOString().slice(0, 10);
  // Dager som har feilet tre ganger, prøves igjen etter RETRY_S (at er tiden for siste feil)
  const { results } = await db.prepare(`SELECT cell, date, prio FROM model_need WHERE date <= ?1 AND (tries < 3 OR at < ?3)
    ORDER BY prio DESC, cell, date LIMIT ?2`).bind(last, calls * 20, Math.floor(now / 1000) - RETRY_S).all();
  const groups = groupNeed(results, calls);
  let days = 0, failed = 0, sent = 0;
  for (let i = 0; i < groups.length && clock() < stop; i += 4) {
    const part = groups.slice(i, i + 4);
    sent += part.length;
    const got = await Promise.allSettled(part.map((g) => fetchDays(env, g.cell, g.from, g.to, fetcher, conf)));
    if (got.some((x) => x.status === 'rejected' && x.reason?.stop)) break; // kvoten er brukt: resten venter
    const st = [];
    part.forEach((g, k) => {
      const map = got[k].status === 'fulfilled' ? got[k].value : null;
      for (const d of g.dates) {
        const day = map?.get(d);
        if (day) {
          days++;
          st.push(db.prepare('INSERT INTO model_days (cell, date, data, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(cell, date) DO UPDATE SET data = ?3, at = ?4')
            .bind(g.cell, d, JSON.stringify(day), Math.floor(now / 1000)), db.prepare('DELETE FROM model_need WHERE cell = ? AND date = ?').bind(g.cell, d));
        } else { failed++; st.push(db.prepare('UPDATE model_need SET tries = tries + 1, at = ?3 WHERE cell = ?1 AND date = ?2').bind(g.cell, d, Math.floor(now / 1000))); }
      }
    });
    if (st.length) await db.batch(st);
  }
  const left = (await db.prepare('SELECT COUNT(*) AS n FROM model_need WHERE tries < 3').first()).n;
  return { calls: sent, days, failed, left };
}
