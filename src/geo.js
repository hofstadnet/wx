// Land, landsdel, fylke og kommune for stasjonene, slått opp fra posisjonen med åpne grensedata og lagret på stasjonen
// (stations.country, region, county, municipality, locality). Oppslagene står i app_kv 'geo' (JSON), aldri i repoet:
//   { "lookups": [ { "country": "XX", "tz": ["Europe/…"], "steps": [ { "url": "https://…{lat}…{lon}…", … } ] } ],
//     "names":   { "XX": { "<kode>": "<navn>" } },      koder fra et oppslag gjøres om til navn
//     "regions": { "XX": { "<fylke>": "<landsdel>" } } }
// Et steg henter JSON fra adressen. {lat}, {lon} og {bbox} (en liten boks rundt punktet, lat,lon,lat,lon,EPSG:4326) fylles
// inn. Med "feature": true leses egenskapene fra features[0].properties, ellers fra roten. Feltene county, municipality og
// locality gir navnet på egenskapen som har verdien. county_code og municipality_code gir en kode som slås opp i names.
// Landet med samme tidssone som stasjonen prøves først. Stasjonen merkes med geo_at også når ingen oppslag traff, så den
// ikke prøves igjen før den flyttes (da settes geo_at til null).

import { kvConf, httpsUrl } from './kvconf.js';

export const GEO_BATCH = 120;
const LEVELS = ['county', 'municipality', 'locality'];

function checkConf(c) {
  if (!c || !Array.isArray(c.lookups)) return null;
  const lookups = c.lookups.filter((l) => /^[A-Z]{2}$/.test(l?.country) && Array.isArray(l.steps) && l.steps.length
    && l.steps.every((s) => httpsUrl(s?.url)));
  return lookups.length ? { lookups, names: c.names || {}, regions: c.regions || {} } : null;
}
export const geoConf = (db) => kvConf(db, 'geo', checkConf);

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : typeof v === 'number' ? String(v) : null);

function fill(url, s) {
  const d = 0.00005;
  const bbox = [s.lat - d, s.lon - d, s.lat + d, s.lon + d].map((x) => x.toFixed(6)).join(',') + ',urn:ogc:def:crs:EPSG::4326';
  return url.replaceAll('{lat}', s.lat.toFixed(6)).replaceAll('{lon}', s.lon.toFixed(6)).replaceAll('{bbox}', encodeURIComponent(bbox));
}

/** Slår opp ett land for én stasjon. Gir feltene, eller null når punktet ikke ligger i landet. */
async function lookup(l, s, conf, fetchFn, headers) {
  const out = {};
  for (const step of l.steps) {
    const res = await fetchFn(fill(step.url, s), { headers, signal: AbortSignal.timeout(15000) });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`oppslaget svarte ${res.status}`);
    const body = await res.json().catch(() => null);
    const p = step.feature ? body?.features?.[0]?.properties : body;
    if (!p || typeof p !== 'object') return null;
    for (const k of LEVELS) {
      if (step[k] && out[k] == null) out[k] = clean(p[step[k]]);
      const code = step[`${k}_code`] && clean(p[step[`${k}_code`]]);
      if (code && out[k] == null) out[k] = clean(conf.names[l.country]?.[code]) ?? code;
    }
  }
  if (!out.county && !out.municipality) return null;
  return { country: l.country, region: clean(conf.regions[l.country]?.[out.county]) ?? null, ...out };
}

/**
 * Stedsnivåene for et punkt, med samme oppslag som stasjonene: { country, region, county, municipality, locality }
 * (schema/v1/place.json), eller null når punktet ikke ligger i et land med oppslag, oppsettet mangler eller oppslaget
 * feiler. Brukes av Flylogg for startstedene (RPC WxApi.placeOf), så Flylogg ikke har et eget oppslag. Lagres ikke her.
 */
export async function geoOf(env, lat, lon, fetchFn = fetch) {
  lat = Number(lat); lon = Number(lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const conf = await geoConf(env.WX_DB);
  if (!conf) return null;
  const headers = { Accept: 'application/json' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  for (const l of conf.lookups) {
    try {
      const hit = await lookup(l, { lat, lon }, conf, fetchFn, headers);
      if (hit) return { country: hit.country, region: hit.region ?? null, county: hit.county ?? null, municipality: hit.municipality ?? null, locality: hit.locality ?? null };
    } catch { return null; }
  }
  return null;
}

/** Fyller inn stedsnivåene for inntil GEO_BATCH stasjoner som ikke er slått opp. Gir antallet som ble merket. */
export async function geoJob(env, fetchFn = fetch, limit = GEO_BATCH) {
  const db = env.WX_DB;
  const { results } = await db.prepare(
    `SELECT id, lat, lon, tz FROM stations WHERE geo_at IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY id LIMIT ?`)
    .bind(limit).all();
  if (!results.length) return { done: 0 };
  const conf = await geoConf(db);
  if (!conf) return { skipped: 'mangler oppsett' };
  const headers = { Accept: 'application/json' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const at = Math.floor(Date.now() / 1000);
  let found = 0, done = 0;
  for (const s of results) {
    const order = [...conf.lookups].sort((a, b) => (b.tz || []).includes(s.tz) - (a.tz || []).includes(s.tz));
    let hit = null;
    for (const l of order) {
      hit = await lookup(l, s, conf, fetchFn, headers);
      if (hit) break;
    }
    const v = hit || {};
    await db.prepare(`UPDATE stations SET country = ?, region = ?, county = ?, municipality = ?, locality = COALESCE(?, locality), geo_at = ?
                        WHERE id = ? AND geo_at IS NULL`)
      .bind(v.country ?? null, v.region ?? null, v.county ?? null, v.municipality ?? null, v.locality ?? null, at, s.id).run();
    done++;
    if (hit) found++;
  }
  return { done, found };
}
