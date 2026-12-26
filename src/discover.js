// Automatisk innlegging av åpne stasjoner fra en kilde i formatet elements (src/formats/elements.js) som også har en
// stasjonsliste og en liste over tidsserier. Hvilken kilde det er, står bare i databasen: app_kv 'discover' (JSON) har
// { source, base, auth, prefix, feed_prefix, id_pattern, road_holder, tz }, og sources-raden for source har navnet og
// krediteringen. Uten oppsett gjør jobben ingenting. Hvilke områder som dekkes, står i tabellen areas (punkt og radius).
// Hvert femte minutt tas ett område som ikke er sjekket den siste uka:
//
// 1. Stasjonene (SensorSystem) nærmest punktet hentes fra /sources/, og de innenfor radiusen som er i drift, beholdes.
// 2. /observations/availableTimeSeries/ sier hvilke som måler vind nå, og med hvilken oppløsning (PT10M, PT1H, …).
//    Den fineste brukes.
// 3. Nye stasjoner legges inn (<prefix><id>, synlige for alle med tilgang). Stasjoner der en av eierne passer med
//    road_holder, blir veistasjoner. Stasjoner eieren har endret, røres ikke utover posisjon og høyde.
// 4. Kildene for stasjonene bygges på nytt: ett kall per oppløsning og høyst BATCH stasjoner, med referencetime=latest.
//
// Et område med landkode (areas.country, for eksempel NO) dekker hele landet i to kall: alle stasjonene i landet fra
// /sources/, og alle tidsseriene for vind og temperatur fra /observations/availableTimeSeries/. Da tas også stasjoner
// som bare måler temperatur. Historikk bakover hentes bare for stasjoner i områdene med punkt (src/history.js).
//
// Nøkkelen sendes bare til verten som står for den i auth_keys (src/auth.js). Feiler et kall, prøves området igjen.

import { ensureSchema } from './schema.js';
import { authHeader, authSpecs } from './auth.js';
import { kvConf, httpsUrl } from './kvconf.js';
import { loadSources } from './sources.js';

// Høyst så mange stasjoner per kall, så svaret holder seg godt under MAX_BYTES i innsamleren (se testen for størrelsen)
export const BATCH = 40;
export const RECHECK_S = 7 * 86400;
export const ELEMENTS = [
  'wind_speed', 'max(wind_speed_of_gust PT10M)', 'max(wind_speed_of_gust PT1H)', 'wind_from_direction', 'min(wind_speed PT10M)',
  'air_temperature', 'dew_point_temperature', 'relative_humidity', 'air_pressure_at_sea_level',
  'sum(precipitation_amount PT10M)', 'sum(precipitation_amount PT1H)', 'surface_snow_thickness',
  'mean(surface_downwelling_shortwave_flux_in_air PT1H)',
].join(',');
const RES = { PT1M: 60, PT10M: 600, PT1H: 3600 };
export const FORMAT = 'elements';

const now = () => Math.floor(Date.now() / 1000);
const REF = `${FORMAT}:`;

/** Oppsettet fra app_kv 'discover', med kreditering fra kilden, eller null når det mangler eller er ugyldig. */
export async function discoverConf(db) {
  const c = await kvConf(db, 'discover', (c) => {
    if (!c || !httpsUrl(c.base + '/') || typeof c.source !== 'string' || typeof c.auth !== 'string') return null;
    if (!/^[a-z0-9-]{1,20}$/.test(c.prefix || '') || !/^[a-z0-9-]{1,30}$/.test(c.feed_prefix || '')) return null;
    let id;
    try { id = new RegExp(c.id_pattern || '^[A-Za-z0-9]+$'); } catch { return null; }
    let road = null;
    try { road = c.road_holder ? new RegExp(c.road_holder, 'i') : null; } catch { return null; }
    return { base: c.base.replace(/\/$/, ''), source: c.source, auth: c.auth, prefix: c.prefix, feedPrefix: c.feed_prefix, id, road, tz: c.tz || 'Europe/Oslo' };
  });
  if (!c) return null;
  const src = (await loadSources(db)).find((s) => s.id === c.source);
  return { ...c, credit: src?.credit ?? null, creditUrl: src?.credit_url ?? null };
}

export const stationId = (cfg, sn) => `${cfg.prefix}${sn.toLowerCase()}`;

async function getJson(env, cfg, fetcher, path) {
  const url = cfg.base + path;
  const headers = { Accept: 'application/json', Authorization: authHeader(env, { auth: cfg.auth, url }, await authSpecs(env.WX_DB)) };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const res = await fetcher(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20000) });
  if (res.status === 404 || res.status === 412) return { data: [] };
  if (!res.ok) throw new Error(`svar ${res.status}`);
  return res.json();
}

/** Ett område: finner stasjonene med vind, legger inn de nye og gir antallet. */
export async function discoverArea(env, area, cfg, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  const geo = encodeURIComponent(`nearest(POINT(${area.lon} ${area.lat}))`);
  const src = await getJson(env, cfg, fetcher, `/sources/v0.jsonld?types=SensorSystem&geometry=${geo}&nearestmaxcount=60&fields=id,name,geometry,masl,validTo,stationHolders,distance`);
  const iso = new Date(at * 1000).toISOString();
  const near = (src.data || []).filter((s) => cfg.id.test(s.id) && (s.distance ?? Infinity) <= area.km
    && (!s.validTo || s.validTo > iso) && Array.isArray(s.geometry?.coordinates));
  if (!near.length) return { found: 0, added: 0 };
  const series = await getJson(env, cfg, fetcher,
    `/observations/availableTimeSeries/v0.jsonld?sources=${near.map((s) => s.id).join(',')}&elements=wind_speed`);
  const res = new Map();
  for (const t of series.data || []) {
    if (t.validTo && t.validTo < iso) continue;
    const sn = String(t.sourceId || '').split(':')[0];
    const r = RES[t.timeResolution];
    if (r && (!res.has(sn) || r < res.get(sn))) res.set(sn, r);
  }
  let added = 0;
  for (const s of near) {
    const r = res.get(s.id);
    if (!r) continue;
    const road = !!cfg.road && (s.stationHolders || []).some((h) => cfg.road.test(h));
    const [lon, lat] = s.geometry.coordinates;
    const name = String(s.name || s.id).toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()).slice(0, 80);
    if (!(await db.prepare('SELECT 1 AS ok FROM stations WHERE id = ?').bind(stationId(cfg, s.id)).first())) added++;
    await db.prepare(
      `INSERT INTO stations (id, name, lat, lon, masl, tz, credit, kind, visibility, credit_url, source_ref, res_s, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'all', ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, masl = excluded.masl, res_s = excluded.res_s`)
      .bind(stationId(cfg, s.id), name, lat, lon, s.masl ?? null, cfg.tz, cfg.credit, road ? 'road' : 'official', cfg.creditUrl, REF + s.id, r, cfg.source).run();
  }
  return { found: res.size, added };
}

const titleCase = (s) => String(s).toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase()).slice(0, 80);

/** Hele landet: stasjonene i drift som måler vind eller temperatur nå, lagt inn med få kall. */
export async function discoverCountry(env, area, cfg, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  if (!/^[A-Z]{2}$/.test(area.country || '')) throw new Error('ugyldig land');
  const iso = new Date(at * 1000).toISOString();
  const src = await getJson(env, cfg, fetcher,
    `/sources/v0.jsonld?types=SensorSystem&country=${area.country}&fields=id,name,geometry,masl,validTo,stationHolders`);
  const active = new Map((src.data || []).filter((s) => cfg.id.test(s.id) && (!s.validTo || s.validTo > iso)
    && Array.isArray(s.geometry?.coordinates)).map((s) => [s.id, s]));
  const res = new Map();
  for (const el of ['wind_speed', 'air_temperature']) {
    const series = await getJson(env, cfg, fetcher, `/observations/availableTimeSeries/v0.jsonld?elements=${el}`);
    for (const t of series.data || []) {
      if (t.validTo && t.validTo < iso) continue;
      const sn = String(t.sourceId || '').split(':')[0];
      const r = RES[t.timeResolution];
      if (r && active.has(sn) && (!res.has(sn) || r < res.get(sn))) res.set(sn, r);
    }
  }
  const { results: known } = await db.prepare(`SELECT id FROM stations WHERE source_ref >= ? AND source_ref < ?`).bind(REF, FORMAT + ';').all();
  const have = new Set(known.map((k) => k.id));
  const st = [];
  let added = 0;
  for (const [sn, r] of res) {
    const s = active.get(sn);
    const road = !!cfg.road && (s.stationHolders || []).some((h) => cfg.road.test(h));
    const [lon, lat] = s.geometry.coordinates;
    if (!have.has(stationId(cfg, sn))) added++;
    st.push(db.prepare(
      `INSERT INTO stations (id, name, lat, lon, masl, tz, credit, kind, visibility, credit_url, source_ref, res_s, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'all', ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon, masl = excluded.masl, res_s = excluded.res_s
       WHERE stations.lat IS NOT excluded.lat OR stations.lon IS NOT excluded.lon OR stations.masl IS NOT excluded.masl
          OR stations.res_s IS NOT excluded.res_s`)
      .bind(stationId(cfg, sn), titleCase(s.name || sn), lat, lon, s.masl ?? null, cfg.tz, cfg.credit, road ? 'road' : 'official', cfg.creditUrl, REF + sn, r, cfg.source));
  }
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return { found: res.size, added };
}

/** Bygger kildene for stasjonene på nytt: ett kall per oppløsning og høyst BATCH stasjoner. */
export async function rebuildFeeds(db, cfg) {
  const { results } = await db.prepare(
    `SELECT source_ref, res_s FROM stations WHERE source_ref >= ? AND source_ref < ? AND res_s IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.station = stations.id) ORDER BY res_s, lat DESC, source_ref`).bind(REF, FORMAT + ';').all();
  const want = new Map();
  const byRes = new Map();
  for (const r of results) { if (!byRes.has(r.res_s)) byRes.set(r.res_s, []); byRes.get(r.res_s).push(r.source_ref.slice(REF.length)); }
  for (const [res, sns] of byRes) {
    for (let i = 0; i < sns.length; i += BATCH) {
      const id = `${cfg.feedPrefix}${res}-${i / BATCH + 1}`;
      const url = `${cfg.base}/observations/v0.jsonld?sources=${sns.slice(i, i + BATCH).join(',')}&referencetime=latest&maxage=PT6H`
        + `&elements=${encodeURIComponent(ELEMENTS)}`;
      want.set(id, { url, res });
    }
  }
  const { results: old } = await db.prepare(`SELECT id FROM feeds WHERE substr(id, 1, ?) = ?`).bind(cfg.feedPrefix.length, cfg.feedPrefix).all();
  const st = [];
  for (const { id } of old) if (!want.has(id)) st.push(db.prepare('DELETE FROM feeds WHERE id = ?').bind(id));
  for (const [id, { url, res }] of want) {
    st.push(db.prepare(
      `INSERT INTO feeds (id, station, format, url, auth, enabled, min_s, max_s, keep_raw, source) VALUES (?, '*', ?, ?, ?, 1, ?, ?, 0, ?)
       ON CONFLICT (id) DO UPDATE SET url = excluded.url, min_s = excluded.min_s, max_s = excluded.max_s, source = excluded.source,
         next_at = CASE WHEN feeds.url = excluded.url THEN feeds.next_at ELSE 0 END,
         fails = CASE WHEN feeds.url = excluded.url THEN feeds.fails ELSE 0 END`)
      .bind(id, FORMAT, url, cfg.auth, Math.max(300, res), Math.max(3600, res * 2), cfg.source));
  }
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return want.size;
}

/** Jobben: ett område som ikke er sjekket den siste uka. */
export async function discoverJob(env, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  await ensureSchema(db);
  const cfg = await discoverConf(db);
  if (!cfg) return { skipped: 'mangler oppsett' };
  if (!env[cfg.auth]) return { skipped: 'mangler nøkkel' };
  const area = await db.prepare(
    `SELECT id, lat, lon, km, country FROM areas WHERE enabled = 1 AND (last_at IS NULL OR last_at < ?) ORDER BY last_at IS NOT NULL, last_at, id LIMIT 1`)
    .bind(at - RECHECK_S).first();
  if (!area) return { area: null };
  try {
    const r = area.country ? await discoverCountry(env, area, cfg, { fetcher, at }) : await discoverArea(env, area, cfg, { fetcher, at });
    await db.prepare('UPDATE areas SET last_at = ?, last_error = NULL WHERE id = ?').bind(at, area.id).run();
    const feeds = await rebuildFeeds(db, cfg);
    return { area: area.id, ...r, feeds };
  } catch (e) {
    const msg = /^svar \d{3}$/.test(e?.message) ? e.message : 'feil';
    await db.prepare('UPDATE areas SET last_error = ? WHERE id = ?').bind(msg, area.id).run();
    return { area: area.id, error: msg };
  }
}
