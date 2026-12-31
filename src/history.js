// Timeverdier og historikk.
//
// - obs_hour har én rad per stasjon og time (hour = UTC-sekunder ved timens start). Den bygges av målingene i obs hver
//   time (rollupHours), og fylles direkte for historikk hentet bakover (backfillJob). Det er den som brukes til
//   sammenligning med turene, og den beholdes for alltid.
// - Målingene i obs tynnes etter KEEP_RAW_DAYS: timer som finnes i obs_hour, slettes fra obs (thinObs).
// - Vind og kast: middel og høyeste. Retning: vektormiddel, så 350° og 10° gir 0°, ikke 180°. Nedbør: sum.
//   Snødybde: siste. Resten: middel. n er antall målinger i timen.
//
// Fremgangsmåten følger det som er vanlig hos værtjenester (og WMO): rådata kortere tid, timeverdier
// for alltid, aggregert med de samme reglene som kildene selv bruker for timeverdier.

import { ensureSchema } from './schema.js';
import { STATION_ON } from './schedule.js';
import { authHeader, authUrl, authSpecs } from './auth.js';
import { parseMeasurements } from './formats/measurements.js';
import { parseElements } from './formats/elements.js';
import { kvConf, httpsUrl } from './kvconf.js';
import { withinLimits } from './limits.js';
import { distanceKm } from './api.js';

export const KEEP_RAW_DAYS = 30;
export const HOUR_FIELDS = ['wind_ms', 'gust_ms', 'wind_min_ms', 'dir_deg', 'temp_c', 'dewpoint_c', 'rh_pct', 'pressure_hpa',
  'precip_mm', 'snow_cm', 'radiation_wm2', 'battery_v'];
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const now = () => Math.floor(Date.now() / 1000);

// Målingene i et tidsrom, stasjon for stasjon: stations først (CROSS JOIN låser rekkefølgen), så et oppslag i
// primærnøkkelen (station, time) per stasjon. Da leses bare radene i tidsrommet, uten en egen indeks på tid, som ville
// kostet én ekstra skrevet rad per måling. Bruk: `SELECT … ${OBS_SINCE} AND o.time >= ? …`.
export const OBS_SINCE = 'FROM stations s CROSS JOIN obs o ON o.station = s.id';

/**
 * Nedbøren i timen som starter i hs (UTC-sekunder) fra målinger av nedbøren den siste timen (precip_1h_mm): den siste
 * målingen fra de ti siste minuttene av timen til og med timeskiftet (en måling kl. HH:00 er summen for timen før).
 * null når det ikke finnes noen.
 */
export function hourFrom1h(rows, hs) {
  let last = null;
  for (const r of rows) {
    if (r.precip_1h_mm == null || !Number.isFinite(r.precip_1h_mm) || !(r.time >= hs + 3000 && r.time <= hs + 3600)) continue;
    if (!last || r.time > last.time) last = r;
  }
  return last ? r1(last.precip_1h_mm) : null;
}

/** Timeverdien for en liste målinger i samme time. */
export function aggregate(rows) {
  const out = { n: rows.length, flags: 0 };
  const vals = (k) => rows.map((r) => r[k]).filter((v) => v != null && Number.isFinite(v));
  const mean = (k) => { const v = vals(k); return v.length ? r1(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  out.wind_ms = mean('wind_ms');
  out.gust_ms = (() => { const v = vals('gust_ms'); return v.length ? Math.max(...v) : null; })();
  out.wind_min_ms = (() => { const v = vals('wind_min_ms'); return v.length ? Math.min(...v) : null; })();
  // Vektormiddel av retningen, vektet med vinden (uten vindmåling: likt). Stille vær (0 m/s) har ingen retning og
  // telles ikke. Spriker retningene så mye at middelet er nesten null, er det heller ingen retning.
  let x = 0, y = 0, sum = 0;
  for (const r of rows) {
    if (r.dir_deg == null || r.wind_ms === 0) continue;
    const w = r.wind_ms > 0 ? r.wind_ms : 1;
    x += w * Math.sin((r.dir_deg * Math.PI) / 180); y += w * Math.cos((r.dir_deg * Math.PI) / 180); sum += w;
  }
  out.dir_deg = sum && Math.hypot(x, y) / sum > 0.1 ? Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360) : null;
  for (const f of ['temp_c', 'dewpoint_c', 'rh_pct', 'pressure_hpa', 'radiation_wm2']) out[f] = mean(f);
  // Batteriet: laveste i timen, det er den som sier om det holder
  out.battery_v = (() => { const v = vals('battery_v'); return v.length ? Math.min(...v) : null; })();
  // Nedbør siden forrige måling summeres. Kilder som bare gir nedbøren den siste timen (precip_1h_mm), får verdien fra
  // den siste målingen i timen, og bare når den er fra de siste ti minuttene av timen. Ellers er timen ukjent (null),
  // fordi en sum av slike verdier ville telle samme nedbør flere ganger.
  const p = vals('precip_mm');
  if (p.length) out.precip_mm = r1(p.reduce((a, b) => a + b, 0));
  else {
    const t = rows.map((r) => r.time).filter(Number.isFinite);
    out.precip_mm = t.length ? hourFrom1h(rows, Math.floor(Math.min(...t) / 3600) * 3600) : null;
  }
  const s = rows.filter((r) => r.snow_cm != null);
  out.snow_cm = s.length ? s[s.length - 1].snow_cm : null;
  for (const r of rows) out.flags |= r.flags || 0;
  return out;
}

const UPSERT = `INSERT INTO obs_hour (station, hour, ${HOUR_FIELDS.join(', ')}, n, flags, src)
  VALUES (?, ?, ${HOUR_FIELDS.map(() => '?').join(', ')}, ?, ?, ?)
  ON CONFLICT (station, hour) DO UPDATE SET ${HOUR_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')},
    n = excluded.n, flags = excluded.flags, src = excluded.src
  WHERE (obs_hour.src IS NOT 'obs' OR excluded.src = 'obs')
    AND NOT (obs_hour.src = 'obs' AND excluded.src = 'obs' AND excluded.n < obs_hour.n)
    AND (${[...HOUR_FIELDS, 'n', 'flags', 'src'].map((f) => `obs_hour.${f} IS NOT excluded.${f}`).join(' OR ')})`;
// En time som er lik den som er lagret, skrives ikke på nytt (utregningen av de siste 26 timene hver time ville ellers
// skrive alle timene for alle stasjonene, og skrevne rader koster).
// Timeverdier regnet ut fra egne målinger (src «obs») skrives aldri over av historikk hentet bakover, og aldri av en
// utregning fra færre målinger (der noen av målingene alt er slettet), så en hel time aldri erstattes av en del.

async function writeHours(db, list) {
  const st = list.map((h) => db.prepare(UPSERT).bind(h.station, h.hour, ...HOUR_FIELDS.map((f) => h[f] ?? null), h.n, h.flags, h.src));
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
}

/** Bygger timene fra og med from til to (UTC-sekunder) fra obs. Gir antall timer. */
export async function rollupHours(db, from, to, { only = null } = {}) {
  await ensureSchema(db);
  const h0 = Math.floor(from / 3600) * 3600;
  // only: en fast SQL-betingelse på stasjonen (s.id), for å regne ut timene for noen stasjoner på nytt
  const { results } = await db.prepare(
    `SELECT o.station, o.time, ${HOUR_FIELDS.map((f) => `o.${f}`).join(', ')}, o.precip_1h_mm, o.flags ${OBS_SINCE} AND o.time >= ? AND o.time <= ?${only ? ` AND ${only}` : ''}
       ORDER BY o.station, o.time`)
    .bind(h0, to).all();
  const groups = new Map(), ends = new Map();
  // Målingen akkurat ved slutten (to) hentes bare for nedbøren den siste timen i timen før, og lager ingen time selv,
  // så samme time får samme nedbør enten utregningen slutter på timeskiftet eller rett etter
  for (const r of results) {
    const key = `${r.station}|${Math.floor(r.time / 3600) * 3600}`;
    if (r.time < to) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    // En måling av nedbøren den siste timen kl. HH:00 hører til timen før
    if (r.precip_1h_mm != null && r.time % 3600 === 0) {
      const prev = `${r.station}|${r.time - 3600}`;
      if (!ends.has(prev)) ends.set(prev, []);
      ends.get(prev).push(r);
    }
  }
  const list = [...groups].map(([key, rows]) => {
    const [station, hour] = key.split('|');
    const h = { station, hour: Number(hour), ...aggregate(rows), src: 'obs' };
    if (ends.has(key) && !rows.some((r) => r.precip_mm != null)) h.precip_mm = hourFrom1h([...rows, ...ends.get(key)], h.hour);
    return h;
  });
  await writeHours(db, list);
  return list.length;
}

// Stasjonene der nedbøren den siste timen tidligere ble lagret som precip_mm (formatene realtime og wfs-points)
const PRECIP_1H_STATIONS = `s.id IN (SELECT station FROM feeds WHERE format = 'realtime') OR s.source_ref LIKE 'wfs-points:%'`;
const FIX_KEY = 'precip-1h-fix';
/**
 * Retter nedbøren som ble telt flere ganger (før 28.12.2026), én gang: ett døgn per kjøring bakover, så langt
 * målingene finnes, flyttes precip_mm til precip_1h_mm i målingene for stasjonene over, og timene regnes ut på nytt.
 * Timer eldre enn målingene får ukjent nedbør. Tilstanden står i app_kv 'precip-1h-fix'.
 */
export async function precipFixJob(db, at = now()) {
  await ensureSchema(db);
  const row = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(FIX_KEY).first();
  const st = row ? JSON.parse(row.v) : {};
  if (st.done) return { done: true };
  const save = (v) => db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').bind(FIX_KEY, JSON.stringify(v)).run();
  const sel = `SELECT s.id FROM stations s WHERE ${PRECIP_1H_STATIONS}`;
  if (!st.started) {
    // Timer eldre enn målingene kan ikke regnes ut på nytt: nedbøren der blir ukjent
    const n = await db.prepare(`UPDATE obs_hour SET precip_mm = NULL WHERE hour < COALESCE((SELECT MIN(time) FROM obs WHERE obs.station = obs_hour.station), 0)
      AND src = 'obs' AND precip_mm IS NOT NULL AND station IN (${sel})`).run();
    const oldest = (await db.prepare(`SELECT MIN(time) AS t FROM obs WHERE station IN (${sel})`).first())?.t ?? null;
    const next = { started: true, unknown: n.meta?.changes ?? null, oldest, day: Math.floor(at / 86400) * 86400 + 86400, moved: 0 };
    await save(next);
    return next;
  }
  if (st.oldest == null || st.day <= Math.floor(st.oldest / 86400) * 86400) { await save({ ...st, done: true }); return { done: true }; }
  // Ett døgn om gangen, så hver kjøring rører et begrenset antall rader
  const from = st.day - 86400;
  const r = await db.prepare(`UPDATE obs SET precip_1h_mm = precip_mm, precip_mm = NULL
      WHERE time >= ? AND time < ? AND precip_mm IS NOT NULL AND precip_1h_mm IS NULL AND station IN (${sel})`).bind(from, st.day).run();
  const hours = await rollupHours(db, from, st.day, { only: `(${PRECIP_1H_STATIONS})` });
  const moved = (st.moved || 0) + (r.meta?.changes ?? 0);
  await save({ ...st, day: from, moved });
  return { day: from, moved, hours };
}

/**
 * Sletter målinger eldre enn KEEP_RAW_DAYS, ett døgn om gangen fra det eldste, til limit rader er slettet. Timene i
 * døgnet regnes ut på nytt fra målingene først, så målinger som kom sent (etter at timen ble regnet ut), er med i
 * timeverdien før de slettes. Et døgn slettes alltid helt, så en time aldri regnes ut fra en del av målingene.
 */
export async function thinObs(db, at = now(), limit = 20000) {
  const cut = at - KEEP_RAW_DAYS * 86400;
  let deleted = 0;
  while (deleted < limit) {
    const first = await db.prepare(
      'SELECT MIN(t) AS t FROM (SELECT (SELECT MIN(o.time) FROM obs o WHERE o.station = s.id AND o.time < ?) AS t FROM stations s)')
      .bind(cut).first();
    if (first?.t == null) break;
    const from = Math.floor(first.t / 3600) * 3600;
    const to = Math.min(Math.floor(cut / 3600) * 3600, from + 86400);
    if (to <= from) break;
    await rollupHours(db, from, to);
    const r = await db.prepare(
      `DELETE FROM obs WHERE station IN (SELECT id FROM stations) AND time >= ? AND time < ?
         AND EXISTS (SELECT 1 FROM obs_hour h WHERE h.station = obs.station AND h.hour = (obs.time / 3600) * 3600)`)
      .bind(from, to).run();
    const n = r.meta?.changes ?? 0;
    deleted += n;
    if (!n) break;
  }
  return deleted;
}

// Henting bakover finnes for to formater, og hvilke kilder det er, står bare i databasen: app_kv 'backfill' (JSON) =
// { series: { base, auth, src }, archive: { url, auth, src } }. Uten oppsett gjør jobbene ingenting.
// - series: kilder i formatet elements (stasjoner med source_ref «elements:<id>»). Timeverdier for sesongene
//   (april–september) fra FIRST_YEAR, nyeste først, så det som er mest brukt, kommer inn først. Høyst CALLS kall per
//   kjøring (hvert andre minutt, ca. 4 300 kall i døgnet), 92 dager per kall, så en sesong tar to kall. Et kvartal med
//   timeverdier er rundt 20 000 verdier, godt under grensen per svar.
// - archive: kilder i formatet measurements med egen kilde og nøkkel (se archiveBackfillJob).
// src er det som lagres i obs_hour.src for radene (standard er formatet).
// Kvote brukt opp eller kilden er opptatt (429/5xx): ingen forsøk telles, og jobben venter så lenge kilden ber om
// (Retry-After), ellers en time. Ventetiden ligger i app_kv.
class Busy extends Error {
  constructor(res, at) {
    super('opptatt');
    const ra = res.headers.get('Retry-After');
    const sec = ra == null ? NaN : /^\d+$/.test(ra.trim()) ? Number(ra) : Math.round(Date.parse(ra) / 1000 - at);
    this.until = at + Math.min(Number.isFinite(sec) && sec > 0 ? sec : 3600, 30 * 86400);
  }
}
const busy = (res) => res.status === 429 || res.status >= 500;
async function waiting(db, key, at) {
  const r = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(key).first();
  return r && Number(r.v) > at;
}
const pause = (db, key, until) => db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v')
  .bind(key, String(until)).run();

const SRC = /^[a-z0-9-]{1,30}$/;
/** Oppsettet for en av delene i app_kv 'backfill', eller null. */
export async function backfillConf(db, part) {
  const c = await kvConf(db, 'backfill', (c) => (c && typeof c === 'object' ? c : null));
  const p = c?.[part];
  if (!p || typeof p.auth !== 'string') return null;
  if (part === 'series' && !httpsUrl(String(p.base || '').replace(/\/?$/, '/'))) return null;
  if (part === 'archive' && !(httpsUrl(p.url) && p.url.includes('{ref}'))) return null;
  return { ...p, base: p.base ? String(p.base).replace(/\/$/, '') : null, src: SRC.test(p.src || '') ? p.src : part === 'series' ? 'elements' : 'measurements' };
}

export const FIRST_YEAR = 2016;
export const SEASON = ['04-01', '10-01'];
const CALLS = 6;
const DAYS = 92;
const DAYS_10M = 20;
const BACK_ELEMENTS = ['wind_speed', 'max(wind_speed_of_gust PT1H)', 'wind_from_direction', 'air_temperature',
  'dew_point_temperature', 'relative_humidity', 'air_pressure_at_sea_level', 'sum(precipitation_amount PT1H)',
  'surface_snow_thickness', 'mean(surface_downwelling_shortwave_flux_in_air PT1H)'].join(',');

/**
 * Legger sesongene i køen for stasjoner i formatet elements som ikke har dem. Gir antall nye perioder. Bare stasjoner innenfor et
 * område med punkt og radius (areas uten landkode) får historikk: stasjonene for hele landet gir ferske målinger, men
 * historikk for alle ville gitt titalls millioner skrevne rader uten å hjelpe analysen av flystedene.
 */
export async function queueBackfill(db, at = now()) {
  const year = new Date(at * 1000).getUTCFullYear();
  const today = new Date(at * 1000).toISOString().slice(0, 10);
  const { results: all } = await db.prepare(
    `SELECT id, lat, lon FROM stations WHERE source_ref >= 'elements:' AND source_ref < 'elements;'
       AND NOT EXISTS (SELECT 1 FROM backfill b WHERE b.station = stations.id)`).all();
  const { results: areas } = await db.prepare(`SELECT lat, lon, km FROM areas WHERE enabled = 1 AND country IS NULL`).all();
  const results = all.filter((s) => s.lat != null && areas.some((a) => distanceKm(a, s) <= a.km));
  const st = [];
  for (const { id } of results) {
    for (let y = FIRST_YEAR; y <= year; y++) {
      const start = `${y}-${SEASON[0]}`;
      let stop = `${y}-${SEASON[1]}`;
      if (start >= today) continue;
      if (stop > today) stop = today;
      st.push(db.prepare('INSERT OR IGNORE INTO backfill (station, start, stop) VALUES (?, ?, ?)').bind(id, start, stop));
    }
  }
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return st.length;
}

// Henting bakover i formatet measurements, for stasjoner med egen kilde og nøkkelen i oppsettet (archive.auth):
// timesnitt fra historikken (adressen archive.url med {ref}, {from} og {to}; høyst 100 rader per kall, så fire dager
// per kall). Kilden gir bare en viss tid bakover, uten at grensen er kjent: køen starter ARCHIVE_BACK_DAYS tilbake, og
// svarer kilden at starten er for tidlig, flyttes starten fram uten at det telles som feil. Ett kall per kjøring.
export const ARCHIVE_BACK_DAYS = 400;
const ARCHIVE_DAYS = 4;

export async function queueArchiveBackfill(db, auth, at = now()) {
  const today = new Date(at * 1000).toISOString().slice(0, 10);
  const { results } = await db.prepare(
    // Fra kildene (få rader), ikke fra alle stasjonene
    `SELECT DISTINCT s.id FROM feeds f JOIN stations s ON s.id = f.station
      WHERE f.enabled = 1 AND f.auth = ?1 AND f.pause_until BETWEEN 0 AND ?2 AND s.pause_until BETWEEN 0 AND ?2 AND s.source_ref >= 'measurements:' AND s.source_ref < 'measurements;'
        AND NOT EXISTS (SELECT 1 FROM backfill b WHERE b.station = s.id)`).bind(auth, at).all();
  const st = [];
  for (const { id } of results) {
    st.push(db.prepare('INSERT OR IGNORE INTO backfill (station, start, stop) VALUES (?, ?, ?)').bind(id, addDays(today, -ARCHIVE_BACK_DAYS), today));
  }
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return st.length;
}

/**
 * En fast, kort tekst om hvorfor svaret ikke kunne leses, uten innhold fra svaret utover en feilkode med bare små
 * bokstaver (for eksempel «kilde: wrong_pw»), så loggen sier hva som er galt uten å vise data eller nøkkelen.
 */
const ARCHIVE_CODES = new Set(['wrong_pw', 'low_batt', 'no_data', 'offline', 'no_access', 'wrong_station', 'too_many_requests']);
function archiveError(text, e) {
  try {
    const d = JSON.parse(text);
    const code = String(d?.errorCode || d?.error || '').toLowerCase().replace(/[^a-z0-9_ ]/g, '').slice(0, 60).trim();
    // Bare kjente koder går videre til loggen. Grensen bakover beholdes med antall dager, som jobben bruker.
    const early = /earlier than\s+(\d{1,4})\s*days/.exec(code);
    if (early) return `kilde: earlier than ${early[1]} days`;
    if (ARCHIVE_CODES.has(code)) return `kilde: ${code}`;
    if (code) return 'kilde: ukjent feil';
    return 'ukjent filformat';
  } catch { return e?.message === 'ikke JSON' ? 'ikke JSON' : 'ukjent svar'; }
}

export async function archiveBackfillJob(env, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  await ensureSchema(db);
  const cfg = await backfillConf(db, 'archive');
  if (!cfg) return { skipped: 'mangler oppsett' };
  if (!env[cfg.auth]) return { skipped: 'mangler nøkkel' };
  if (await waiting(db, 'backfill:archive', at)) return { waiting: true };
  await queueArchiveBackfill(db, cfg.auth, at);
  const b = await db.prepare(
    `SELECT b.station, b.start, b.stop, b.next, s.source_ref
       FROM (SELECT DISTINCT station FROM feeds f WHERE enabled = 1 AND auth = ?1 AND pause_until BETWEEN 0 AND ?2 AND ${STATION_ON('f', '?2')}) f
       JOIN stations s ON s.id = f.station
       JOIN backfill b ON b.station = s.id
      WHERE b.done = 0 AND b.tries < 5 AND s.source_ref >= 'measurements:' AND s.source_ref < 'measurements;'
      ORDER BY b.start DESC, b.tries, b.station LIMIT 1`).bind(cfg.auth, at).first();
  if (!b) return { calls: 0 };
  const from = b.next || b.start;
  const to = addDays(from, ARCHIVE_DAYS) < b.stop ? addDays(from, ARCHIVE_DAYS) : b.stop;
  const ref = b.source_ref.slice('measurements:'.length);
  const url = cfg.url.replace('{ref}', encodeURIComponent(ref)).replace('{from}', from).replace('{to}', addDays(to, -1));
  try {
    const headers = { Accept: 'application/json' };
    if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
    const res = await fetcher(authUrl(env, { auth: cfg.auth, url }, await authSpecs(db)), { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    if (busy(res)) throw new Busy(res, at);
    if (!res.ok) throw new Error(`svar ${res.status}`);
    const text = await res.text();
    let rows = [];
    // Ingen data for perioden (stasjonen fantes ikke ennå) er et gyldig, tomt svar
    try { rows = parseMeasurements(text, { ref }); } catch (e) {
      if (!/no data|no_data|"measurements"\s*:\s*\[\]/i.test(text)) throw new Error(archiveError(text, e));
    }
    const lo = Date.parse(from + 'T00:00:00Z') / 1000, hi = Date.parse(to + 'T00:00:00Z') / 1000;
    const list = rows.map((r) => withinLimits({ ...r, time: r.time - (r.time % 3600) })).filter((r) => r && r.time >= lo && r.time < hi)
      .map(({ ref: _r, ...r }) => ({ station: b.station, hour: r.time, ...r, n: 1, flags: 0, src: cfg.src }));
    await writeHours(db, list);
    await db.prepare('UPDATE backfill SET next = ?, done = ?, tries = 0 WHERE station = ? AND start = ?')
      .bind(to, to >= b.stop ? 1 : 0, b.station, b.start).run();
    return { calls: 1, hours: list.length };
  } catch (e) {
    if (e instanceof Busy) { await pause(db, 'backfill:archive', e.until); return { calls: 1, waiting: true }; }
    // Før grensen for hvor langt tilbake kilden gir data: hopp fram uten å telle det som feil
    if (/earlier than/.test(e?.message || '')) {
      // Står grensen i svaret («… than 30 days …»), hoppes det rett dit, ellers fire dager fram
      const days = Number((/earlier than\s+(\d+)\s*days/.exec(e.message) || [])[1]);
      const today = new Date(at * 1000).toISOString().slice(0, 10);
      const jump = days > 1 ? addDays(today, -(days - 1)) : to;
      const next = jump > to ? (jump < b.stop ? jump : b.stop) : to;
      await db.prepare('UPDATE backfill SET next = ?, done = ? WHERE station = ? AND start = ?')
        .bind(next, next >= b.stop ? 1 : 0, b.station, b.start).run();
      return { calls: 1, skipped: 'for tidlig' };
    }
    await db.prepare('UPDATE backfill SET tries = tries + 1 WHERE station = ? AND start = ?').bind(b.station, b.start).run();
    return { calls: 1, error: /^(svar \d{3}|kilde: [a-z0-9_ ]{1,60}|ikke JSON|ukjent filformat|ukjent svar)$/.test(e?.message) ? e.message : 'feil' };
  }
}

const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Én kjøring: høyst CALLS kall mot kilden i oppsettet (series), rett inn i obs_hour. */
export async function backfillJob(env, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  await ensureSchema(db);
  const cfg = await backfillConf(db, 'series');
  if (!cfg) return { skipped: 'mangler oppsett' };
  if (!env[cfg.auth]) return { skipped: 'mangler nøkkel' };
  if (await waiting(db, 'backfill:series', at)) return { waiting: true };
  await queueBackfill(db, at);
  const { results: todo } = await db.prepare(
    `SELECT b.station, b.start, b.stop, b.next, b.tries, b.res, s.source_ref FROM backfill b JOIN stations s ON s.id = b.station
      WHERE b.done = 0 AND b.tries < 5 AND s.source_ref >= 'elements:' AND s.source_ref < 'elements;' AND s.pause_until BETWEEN 0 AND ?1
        AND EXISTS (SELECT 1 FROM feeds f WHERE f.station IN ('*', s.id) AND f.enabled = 1 AND f.format = 'elements' AND f.pause_until BETWEEN 0 AND ?1)
        AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.station = s.id AND f.enabled = 1 AND f.format = 'elements' AND f.pause_until NOT BETWEEN 0 AND ?1)
      ORDER BY b.prio DESC, b.start DESC, b.tries, b.station LIMIT ?2`).bind(at, CALLS).all();
  let calls = 0, hours = 0, errors = 0;
  for (const b of todo) {
    const from = b.next || b.start;
    // Mange veistasjoner har bare verdier hvert tiende minutt. Da hentes de, færre dager per kall, og timeverdien er
    // målingen ved hel time.
    const reso = b.res === 'PT10M' ? 'PT10M' : 'PT1H';
    const days = reso === 'PT10M' ? DAYS_10M : DAYS;
    const to = addDays(from, days) < b.stop ? addDays(from, days) : b.stop;
    const sn = b.source_ref.slice('elements:'.length);
    const url = `${cfg.base}/observations/v0.jsonld?sources=${sn}&referencetime=${from}/${to}`
      + `&timeresolutions=${reso}&elements=${encodeURIComponent(BACK_ELEMENTS)}`;
    calls++;
    try {
      const headers = { Accept: 'application/json', Authorization: authHeader(env, { auth: cfg.auth, url }, await authSpecs(db)) };
      if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
      const res = await fetcher(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30000) });
      let rows = [];
      if (busy(res)) throw new Busy(res, at);
      if (res.ok) rows = parseElements(await res.text()).map(withinLimits).filter(Boolean);
      else if (res.status !== 404 && res.status !== 412) throw new Error(`svar ${res.status}`);
      if (reso === 'PT1H' && rows.length && !rows.some((r) => r.temp_c != null || r.wind_ms != null)) {
        await db.prepare("UPDATE backfill SET res = 'PT10M', tries = 0 WHERE station = ? AND start = ?").bind(b.station, b.start).run();
        continue;
      }
      const list = rows.filter((r) => r.time % 3600 === 0).map((r) => ({ station: b.station, hour: r.time, ...r, n: 1, flags: 0, src: cfg.src }));
      await writeHours(db, list);
      hours += list.length;
      await db.prepare('UPDATE backfill SET next = ?, done = ?, tries = 0 WHERE station = ? AND start = ?')
        .bind(to, to >= b.stop ? 1 : 0, b.station, b.start).run();
    } catch (e) {
      if (e instanceof Busy) { await pause(db, 'backfill:series', e.until); return { calls, hours, errors, waiting: true }; }
      errors++;
      await db.prepare('UPDATE backfill SET tries = tries + 1 WHERE station = ? AND start = ?').bind(b.station, b.start).run();
    }
  }
  return { calls, hours, errors };
}
