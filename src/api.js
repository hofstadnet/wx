// API-et og lesingen av databasen. Det eneste som leser obs: siden (via /api/v1/) og Flylogg (via RPC i index.js)
// bruker de samme funksjonene her, og får svar i datakontrakten (src/contract.js).

import { authSpec, authSpecs } from './auth.js';
import { FORMATS, ALL_STATIONS } from './formats/index.js';
import { loadSources } from './sources.js';
import { ensureSchema, OBS_FIELDS } from './schema.js';
import { toStation, toObservation, toHour, STATION_KINDS, VISIBILITY } from './contract.js';
import { HOUR_FIELDS } from './history.js';
import { SITES } from './classify.js';
import { camerasFor } from './cameras.js';
import { VISIBLE, viewerOf, visArgs, shareOk } from './viewer.js';

const MAX_RANGE = 31 * 86400;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

// Synligheten håndheves her, så API-et, RPC-en og alt som bygger på dem gir det samme. Bare eieren ser stasjoner med
// visibility «owner», og VIP ser «vip» (src/viewer.js). Den som ikke ser en stasjon, får samme svar som om den ikke fantes.
// VISIBLE og parametrene ?1–?4 står i src/viewer.js.

/** Stasjonene med siste måling, som brukeren kan se. Kildeadressene er ikke med. */
export async function stations(db, { owner = false } = {}) {
  const v = viewerOf(owner);
  await ensureSchema(db);
  const { results } = await db.prepare(
    `SELECT s.id, s.name, s.lat, s.lon, s.masl, s.credit, s.credit_url, s.visibility, s.kind, s.area, s.country, s.region, s.county, s.municipality, s.locality, s.number, COALESCE(s.sectors, s.sectors_auto) AS sectors, (s.sectors IS NULL AND s.sectors_auto IS NOT NULL) AS sectors_from_takeoff, s.source_status,
            s.source_ref, s.site, s.site_auto, s.place, s.sensor, s.info_url, s.alert, s.notify, s.owner_name, s.owner_url, s.battery_v AS batt_v, s.battery_at AS batt_at, s.battery_trend AS batt_trend,
            s.res_s, s.source, s.share, o.time, ${OBS_FIELDS.map((c) => 'o.' + c).join(', ')}, o.flags
       FROM stations s
       LEFT JOIN obs o ON o.station = s.id AND o.time = (SELECT MAX(time) FROM obs WHERE station = s.id)
      WHERE ${VISIBLE} AND s.duplicate_of IS NULL
      ORDER BY s.name`).bind(...visArgs(v)).all();
  // Kildene (få rader) hentes én gang og settes sammen her, i stedet for to underspørringer per stasjon
  const { results: fl } = await db.prepare('SELECT id, station, format, period_s, enabled, source FROM feeds ORDER BY id').all();
  // Kilden til stasjonen: sin egen (stations.source), ellers fra kilden for stasjonen, ellers fra en kilde med mange
  // stasjoner i samme format som source_ref (src/classify.js)
  const src = new Map(), bySrcFormat = new Map(), per = new Map();
  for (const f of fl) {
    if (f.source && f.station !== ALL_STATIONS && !src.has(f.station)) src.set(f.station, f.source);
    if (f.source && f.station === ALL_STATIONS && !bySrcFormat.has(f.format)) bySrcFormat.set(f.format, f.source);
    if (f.enabled === 1 && f.period_s != null && !(per.get(f.station) <= f.period_s)) per.set(f.station, f.period_s);
  }
  for (const r of results) {
    const fmt = r.source_ref ? String(r.source_ref).split(':')[0] : null;
    r.source_id = r.source || src.get(r.id) || (fmt && bySrcFormat.get(fmt)) || null;
    r.resolution_s = r.res_s ?? per.get(r.id) ?? null;
  }
  // Webkameraene ved stasjonene (src/cameras.js), bare for stasjonene brukeren ser
  const cams = await camerasFor(db, results, v);
  // Om brukeren kan dele bilder av stasjonen (src/viewer.js, shareOk)
  for (const r of results) r.share_ok = shareOk(r.share, v, r.visibility === 'all' || r.visibility === 'vip');
  for (const r of results) r.cameras = cams.get(r.id) ?? null;
  // Valget om varsel på e-post er bare for eieren
  return results.map((r) => (v.owner ? { ...toStation(r), notify: r.notify === 1 } : toStation(r)));
}

/** Målingene for én stasjon fra og med from til og med to (UTC-sekunder), høyst 31 dager. null når brukeren ikke ser stasjonen. */
export async function observations(db, station, from, to, { owner = false } = {}) {
  if (!ID.test(String(station))) throw new RangeError('ugyldig stasjon');
  from = Math.floor(Number(from)); to = Math.floor(Number(to));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new RangeError('ugyldig tidsrom');
  if (to - from > MAX_RANGE) throw new RangeError('høyst 31 dager');
  await ensureSchema(db);
  if (!(await db.prepare(`SELECT 1 AS ok FROM stations s WHERE s.id = ?5 AND ${VISIBLE}`).bind(...visArgs(viewerOf(owner)), station).first())) return null;
  const { results } = await db.prepare(
    `SELECT time, ${OBS_FIELDS.join(', ')}, flags FROM obs WHERE station = ? AND time BETWEEN ? AND ? ORDER BY time`)
    .bind(station, from, to).all();
  return results.map((r) => toObservation(station, r));
}

// Målingene for flere stasjoner i ett kall (de små vindgrafene i lista og på kartet): høyst MAX_MANY stasjoner og
// MAX_MANY_RANGE. Ett kall i stedet for ett per stasjon, så en side med mange favoritter holder seg under fartsgrensen
// i sonen (20 kall per 10 s per IP på /api/v1/).
export const MAX_MANY = 20;
export const MAX_MANY_RANGE = 2 * 86400;

/** Målingene for stasjonene i ids fra og med from til og med to. Stasjoner brukeren ikke ser, er ikke med i svaret. */
export async function observationsMany(db, ids, from, to, { owner = false } = {}) {
  ids = [...new Set(ids)].filter((x) => ID.test(String(x)));
  if (ids.length > MAX_MANY) throw new RangeError(`høyst ${MAX_MANY} stasjoner`);
  from = Math.floor(Number(from)); to = Math.floor(Number(to));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new RangeError('ugyldig tidsrom');
  if (to - from > MAX_MANY_RANGE) throw new RangeError('høyst to døgn');
  const out = {};
  if (!ids.length) return out;
  await ensureSchema(db);
  const q = ids.map(() => '?').join(', ');
  const { results: seen } = await db.prepare(`SELECT s.id FROM stations s WHERE ${VISIBLE} AND s.id IN (${q})`)
    .bind(...visArgs(viewerOf(owner)), ...ids).all();
  const ok = seen.map((r) => r.id);
  if (!ok.length) return out;
  for (const id of ok) out[id] = [];
  const { results } = await db.prepare(
    `SELECT station, time, ${OBS_FIELDS.join(', ')}, flags FROM obs WHERE station IN (${ok.map(() => '?').join(', ')}) AND time BETWEEN ? AND ? ORDER BY station, time`)
    .bind(...ok, from, to).all();
  for (const r of results) out[r.station].push(toObservation(r.station, r));
  return out;
}

const MAX_HOURS_RANGE = 366 * 86400;
const MAX_HOURS_STATIONS = 20;
// Samlet grense for stasjoner × timer per kall, så svaret holder seg godt under grensen for RPC (32 MiB). Én time er
// rundt 240 byte serialisert, så 50 000 gir rundt 12 MiB: for eksempel 20 stasjoner i 100 dager eller 6 i et år.
export const MAX_STATION_HOURS = 50000;

/** Om stasjonen finnes og brukeren ser den. */
export async function stationVisible(db, id, owner = false) {
  if (!ID.test(String(id))) return false;
  await ensureSchema(db);
  return !!(await db.prepare(`SELECT 1 AS ok FROM stations s WHERE s.id = ?5 AND ${VISIBLE}`).bind(...visArgs(viewerOf(owner)), String(id)).first());
}

/** Om brukeren kan dele bilder av stasjonen (som share i stasjonslista): false for stasjoner bare eieren ser, og etter stations.share. */
export async function stationShareable(db, id, owner = false) {
  if (!ID.test(String(id))) return false;
  const v = viewerOf(owner);
  const r = await db.prepare('SELECT share, visibility FROM stations WHERE id = ?1').bind(String(id)).first();
  return !!r && (r.visibility === 'all' || r.visibility === 'vip') && shareOk(r.share, v, true);
}

/**
 * Timeverdiene (obs_hour) for én eller flere stasjoner, høyst 20 stasjoner, 366 dager og MAX_STATION_HOURS stasjoner ×
 * timer per kall. Stasjoner brukeren ikke ser, er ikke med. Gir { stasjon: [timer] }.
 */
export async function hours(db, stationIds, from, to, { owner = false } = {}) {
  const ids = [...new Set((Array.isArray(stationIds) ? stationIds : [stationIds]).map(String))];
  if (!ids.length || ids.length > MAX_HOURS_STATIONS || !ids.every((id) => ID.test(id))) throw new RangeError('ugyldige stasjoner');
  from = Math.floor(Number(from)); to = Math.floor(Number(to));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new RangeError('ugyldig tidsrom');
  if (to - from > MAX_HOURS_RANGE) throw new RangeError('høyst 366 dager');
  if (ids.length * Math.ceil((to - from + 1) / 3600) > MAX_STATION_HOURS) throw new RangeError(`høyst ${MAX_STATION_HOURS} stasjoner × timer per kall`);
  await ensureSchema(db);
  const { results: ok } = await db.prepare(
    `SELECT s.id FROM stations s WHERE s.id IN (SELECT value FROM json_each(?5)) AND ${VISIBLE}`).bind(...visArgs(viewerOf(owner)), JSON.stringify(ids)).all();
  const out = {};
  for (const { id } of ok) {
    const { results } = await db.prepare(
      `SELECT hour, ${HOUR_FIELDS.join(', ')}, n, flags FROM obs_hour WHERE station = ? AND hour BETWEEN ? AND ? ORDER BY hour`)
      .bind(id, from, to).all();
    out[id] = results.map((r) => toHour(id, r));
  }
  return out;
}

const rad = (d) => (d * Math.PI) / 180;
export function distanceKm(a, b) {
  const x = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** Stasjonene innenfor km fra punktet, nærmest først, med distance_km. */
export async function stationsNear(db, lat, lon, km, { owner = false } = {}) {
  // Number(null) og Number('') er 0, så manglende verdier må stoppes før omgjøringen
  if ([lat, lon, km].some((v) => v == null || String(v).trim() === '')) throw new RangeError('ugyldig punkt');
  lat = Number(lat); lon = Number(lon); km = Number(km);
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && km > 0 && km <= 200)) throw new RangeError('ugyldig punkt');
  const list = await stations(db, { owner });
  return list.filter((s) => s.lat != null && s.lon != null)
    .map((s) => ({ ...s, distance_km: Math.round(distanceKm({ lat, lon }, s) * 10) / 10 }))
    .filter((s) => s.distance_km <= km).sort((a, b) => a.distance_km - b.distance_km);
}

const deg = (v) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 360) throw new RangeError('ugyldig sektor'); return Math.round(n) % 360 === 0 && n === 360 ? 360 : Math.round(n); };
/**
 * Flybare sektorer fra skjemaet eller en kilde: en liste med { from, to, quality }, en JSON-tekst med den, eller tekst
 * som «200-280, 180-200:marginal». Gir null når ingen er satt. Gradene går med klokka og kan gå over nord.
 */
export function parseSectors(v) {
  if (v == null || v === '') return null;
  let list = v;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('[')) { try { list = JSON.parse(t); } catch { throw new RangeError('ugyldig sektor'); } }
    else list = t.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
      const m = /^(\d{1,3})\s*-\s*(\d{1,3})(?:\s*:\s*(good|marginal))?$/.exec(p);
      if (!m) throw new RangeError('ugyldig sektor');
      return { from: m[1], to: m[2], quality: m[3] || 'good' };
    });
  }
  if (!Array.isArray(list) || list.length > 8) throw new RangeError('ugyldig sektor');
  const out = list.map((s) => {
    const q = s.quality ?? 'good';
    if (!['good', 'marginal'].includes(q)) throw new RangeError('ugyldig sektor');
    return { from: deg(s.from), to: deg(s.to), quality: q };
  });
  return out.length ? out : null;
}

// Eieren legger inn stasjoner og kilder fra siden, så adressene aldri havner i repoet.

const STATION_COLS = ['name', 'lat', 'lon', 'masl', 'tz', 'credit', 'kind', 'visibility', 'credit_url', 'source_ref', 'sectors', 'area',
  'site', 'site_auto', 'place', 'sensor', 'info_url', 'notify', 'owner_name', 'owner_url', 'source'];
const FEED_COLS = ['station', 'format', 'url', 'enabled', 'min_s', 'max_s', 'keep_raw', 'auth', 'source'];

/** Kilden (sources.id) fra skjemaet, sjekket mot databasen, eller null. */
async function sourceRef(db, v) {
  if (v == null || v === '') return null;
  if (!(await loadSources(db)).some((s) => s.id === v)) throw new RangeError('ukjent kilde');
  return v;
}

/**
 * Legger inn eller endrer en stasjon. Bare feltene som er med i body, endres: et felt som mangler, beholder verdien
 * det har. Tom tekst eller null fjerner verdien. Tom beliggenhet (site) betyr «foreslå selv» (src/classify.js).
 */
export async function putStation(db, id, body) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  if (!body || typeof body !== 'object') throw new RangeError('mangler innhold');
  await ensureSchema(db);
  const old = await db.prepare(`SELECT ${STATION_COLS.join(', ')} FROM stations WHERE id = ?`).bind(id).first();
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
  const m = { ...(old || {}) };
  // site_auto følger av site og settes aldri direkte
  for (const c of STATION_COLS) if (c !== 'site_auto' && has(c)) m[c] = body[c] === '' ? null : body[c];
  if (!m.name || String(m.name).length > 80) throw new RangeError('mangler navn');
  if (m.tz) new Intl.DateTimeFormat('en', { timeZone: m.tz });
  if (m.kind && !STATION_KINDS.includes(m.kind)) throw new RangeError('ukjent type');
  if (m.visibility && !VISIBILITY.includes(m.visibility)) throw new RangeError('ukjent synlighet');
  for (const k of ['credit_url', 'info_url', 'owner_url']) {
    if (!m[k]) continue;
    let u;
    try { u = new URL(m[k]); } catch { throw new RangeError('ugyldig lenke'); }
    if (!['http:', 'https:'].includes(u.protocol) || String(m[k]).length > 300) throw new RangeError('ugyldig lenke');
  }
  if (m.site != null && !SITES.includes(m.site)) throw new RangeError('ukjent beliggenhet');
  if (m.place != null && !ID.test(String(m.place))) throw new RangeError('ugyldig sted');
  if (m.sensor != null && String(m.sensor).length > 40) throw new RangeError('for langt sensornavn');
  if (m.source_ref != null && !/^[a-z0-9-]{1,20}:[A-Za-z0-9_-]{1,40}$/.test(String(m.source_ref))) throw new RangeError('ugyldig kilde-id');
  if (m.area != null && String(m.area).length > 60) throw new RangeError('for langt områdenavn');
  if (m.owner_name != null && String(m.owner_name).length > 80) throw new RangeError('for langt eiernavn');
  for (const k of ['lat', 'lon', 'masl']) if (m[k] != null && !Number.isFinite(Number(m[k]))) throw new RangeError('ugyldig tall');
  if (m.lat != null && Math.abs(Number(m.lat)) > 90) throw new RangeError('ugyldig breddegrad');
  if (m.lon != null && Math.abs(Number(m.lon)) > 180) throw new RangeError('ugyldig lengdegrad');
  if (m.masl != null && (Number(m.masl) < -500 || Number(m.masl) > 9000)) throw new RangeError('ugyldig høyde');
  if ((m.lat == null) !== (m.lon == null)) throw new RangeError('posisjonen trenger både bredde- og lengdegrad');
  if (has('source')) m.source = await sourceRef(db, body.source);
  if (has('sectors')) { const sec = parseSectors(body.sectors); m.sectors = sec ? JSON.stringify(sec) : null; }
  if (has('notify')) m.notify = body.notify === true || body.notify === 1 || body.notify === '1' ? 1 : 0;
  m.notify = m.notify ? 1 : 0;
  if (has('site')) m.site_auto = m.site ? 0 : 1;
  else if (m.site_auto == null) m.site_auto = 1;
  for (const k of ['area', 'sensor', 'name', 'owner_name']) if (m[k] != null) m[k] = String(m[k]).trim() || null;
  m.tz = m.tz || 'Europe/Oslo';
  m.kind = m.kind || 'private';
  // Private stasjoner er bare for eieren til eieren velger noe annet
  m.visibility = m.visibility || (m.kind === 'private' ? 'owner' : 'all');
  const v = STATION_COLS.map((c) => m[c] ?? null);
  await db.prepare(`INSERT INTO stations (id, ${STATION_COLS.join(', ')}) VALUES (?, ${STATION_COLS.map(() => '?').join(', ')})
                    ON CONFLICT (id) DO UPDATE SET ${STATION_COLS.map((c) => `${c} = excluded.${c}`).join(', ')},
                      geo_at = CASE WHEN stations.lat IS excluded.lat AND stations.lon IS excluded.lon THEN stations.geo_at END,
                      locality_at = CASE WHEN stations.lat IS excluded.lat AND stations.lon IS excluded.lon THEN stations.locality_at END`)
    .bind(id, ...v).run();
}

export async function putFeed(db, id, body, formats) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  if (!formats[body?.format]) throw new RangeError('ukjent format');
  let u;
  try { u = new URL(body.url); } catch { throw new RangeError('ugyldig adresse'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new RangeError('ugyldig adresse');
  const auth = body.auth || null;
  await ensureSchema(db);
  const spec = auth && authSpec(await authSpecs(db), auth);
  if (auth && (!spec || spec.host !== u.hostname)) throw new RangeError('ugyldig nøkkel for denne adressen');
  if (auth && u.protocol !== 'https:') throw new RangeError('kilder med nøkkel krever https');
  const source = await sourceRef(db, body.source);
  if (body.station === ALL_STATIONS) {
    if (!FORMATS[body.format]?.multi) throw new RangeError('bare formater med mange stasjoner kan ha stasjon *');
  } else {
    const st = await db.prepare('SELECT id FROM stations WHERE id = ?').bind(body.station).first();
    if (!st) throw new RangeError('ukjent stasjon');
  }
  const v = [body.station, body.format, u.href, body.enabled ? 1 : 0,
    Math.max(30, Number(body.min_s) || 60), Math.max(60, Number(body.max_s) || 3600), body.keep_raw === false ? 0 : 1, auth, source];
  await db.prepare(`INSERT INTO feeds (id, ${FEED_COLS.join(', ')}) VALUES (?, ${FEED_COLS.map(() => '?').join(', ')})
                    ON CONFLICT (id) DO UPDATE SET ${FEED_COLS.map((c) => `${c} = excluded.${c}`).join(', ')}, next_at = 0`)
    .bind(id, ...v).run();
}

/** Kildene for eieren, med status og lært takt. */
export async function feeds(db) {
  await ensureSchema(db);
  const { results } = await db.prepare(
    `SELECT id, station, format, url, auth, source, enabled, pause_until, min_s, max_s, period_s, next_at, last_obs, last_at, last_status, last_error, fails, misses
       FROM feeds ORDER BY station, id`).all();
  return results;
}

/** Én kilde med alt innsamleren trenger, for test eller manuell henting. */
export async function feedForTest(db, id) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  await ensureSchema(db);
  const f = await db.prepare('SELECT f.*, s.tz, s.pause_until AS station_pause_until FROM feeds f LEFT JOIN stations s ON s.id = f.station WHERE f.id = ?').bind(id).first();
  if (!f) throw new RangeError('ukjent kilde');
  return f;
}

/** Slår en kilde av eller på. På betyr neste henting med en gang. */
export async function setFeedEnabled(db, id, enabled) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  await ensureSchema(db);
  const r = await db.prepare('UPDATE feeds SET enabled = ?, next_at = 0, fails = 0, misses = 0 WHERE id = ?').bind(enabled ? 1 : 0, id).run();
  if (!r.meta?.changes) throw new RangeError('ukjent kilde');
}

export async function deleteFeed(db, id) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  await ensureSchema(db);
  await db.prepare('DELETE FROM feeds WHERE id = ?').bind(id).run();
}

/** Sletter en stasjon og målingene. Kildene må slettes først, så ingenting forsvinner ved et feiltrykk. */
export async function deleteStation(db, id) {
  if (!ID.test(id)) throw new RangeError('ugyldig id');
  await ensureSchema(db);
  const f = await db.prepare('SELECT COUNT(*) AS n FROM feeds WHERE station = ?').bind(id).first();
  if (f?.n) throw new RangeError('slett kildene til stasjonen først');
  // Alt som hører til stasjonen, i én transaksjon, så en senere stasjon med samme id aldri arver historikken
  await db.batch(['obs', 'obs_hour', 'backfill'].map((t) => db.prepare(`DELETE FROM ${t} WHERE station = ?`).bind(id))
    .concat(db.prepare('DELETE FROM stations WHERE id = ?').bind(id)));
}

/** Navnene på nøklene kilder kan bruke (tabellen auth_keys), for valglista på styringssiden. Aldri vertene eller verdiene. */
export async function authKeyNames(db) {
  await ensureSchema(db);
  return { keys: [...(await authSpecs(db)).keys()].sort() };
}
