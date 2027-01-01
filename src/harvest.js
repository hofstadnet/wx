// Innsamleren. Kjøres hvert minutt og henter kildene som er klare (feeds.next_at), høyst MAX_PER_RUN om gangen.
// For hver kilde: betinget henting (ETag / If-Modified-Since), rådata urørt til R2, målingene i felles format til
// obs, og ny hentetid fra den lærte takten (src/schedule.js). Loggene har bare kildens interne id og status, aldri
// adressen.

import { FORMATS, ALL_STATIONS, formatId } from './formats/index.js';
import { ensureSchema, OBS_FIELDS } from './schema.js';
import { withinLimits } from './limits.js';
import { FEED_READY, STATION_ON, feedPaused, paused, plan, retryAfter } from './schedule.js';
import { flagsFor, FLAGS_SQL } from './quality.js';
import { authHeader, authUrl, authBody, authExtraHeaders, authSpecs } from './auth.js';
import { kvConf } from './kvconf.js';
import { registerConfig } from './sources.js';
import { rollupHours } from './history.js';

export const MAX_PER_RUN = 20;
// Ny henting startes ikke etter RUN_BUDGET_MS i kjøringen. Reservasjonen varer CLAIM_S, lenger enn en henting kan ta.
const RUN_BUDGET_MS = 40000;
const CLAIM_S = 120;
const TIMEOUT_MS = 15000;
export const MAX_BYTES = 1024 * 1024;
// Svar med mange stasjoner (hele landsdeler) kan være større
export const MAX_BYTES_MULTI = 4 * 1024 * 1024;
const now = () => Math.floor(Date.now() / 1000);

/** Kartet fra eldre format-id-er til nye (app_kv 'format-alias'), brukt mens databasen byttes over. */
export const formatAlias = async (db) => (await kvConf(db, 'format-alias', (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : null))) || {};

export async function harvest(env, { fetcher = fetch, at = now() } = {}) {
  const db = env.WX_DB;
  await ensureSchema(db);
  const { results: feeds } = await db
    .prepare(`SELECT f.*, s.tz FROM feeds f LEFT JOIN stations s ON s.id = f.station
              WHERE f.enabled = 1 AND f.next_at <= ?1 AND f.pause_until BETWEEN 0 AND ?1 AND ${STATION_ON('f', '?1')} ORDER BY f.next_at LIMIT ?2`)
    .bind(at, MAX_PER_RUN).all();
  const out = [];
  const started = Date.now();
  for (const feed of feeds) {
    // Ikke start nye hentinger når kjøringen nærmer seg neste (hvert minutt), så to kjøringer sjelden går samtidig
    if (Date.now() - started > RUN_BUDGET_MS) break;
    const result = await collectFeed(env, feed, { fetcher, at });
    if (result) out.push(result);
  }
  if (Date.now() - started <= RUN_BUDGET_MS) out.push(...await fillGaps(env, { fetcher, at }));
  return out;
}

// ---- Hull etter et opphold ----
//
// Er en kilde i formatet elements nede lenger enn CATCH_UP_S, tar den vanlige hentingen bare de siste CATCH_UP_S når
// kilden er tilbake. Resten av oppholdet lagres som et hull i app_kv «gap:<feed>» ({ from, to, errors }) og hentes
// etterpå, GAP_PER_RUN biter à CATCH_UP_S i hver kjøring, med samme adresse og nøkkel. Hull eldre enn GAP_MAX_S
// hentes ikke. Bare målingene lagres: stasjonsstatus fra et gammelt svar skrives ikke. 1.1.2027 var den største kilden
// nede i over sju timer.
export const GAP_PER_RUN = 2;
export const GAP_MAX_S = 3 * 86400;
const GAP_MAX_ERRORS = 20;

/** Lagrer hullet før den vanlige hentingen, når kilden var borte lenger enn den henter bakover. */
export async function noteGap(db, feed, result, at) {
  if (result?.kind === 'error' || !Number.isFinite(feed.last_obs) || !feed.last_obs) return null;
  if (!/[?&]referencetime=latest(&|$)/.test(feed.url || '')) return null;
  if (at - feed.last_obs <= CATCH_UP_S) return null;
  const gap = { from: Math.max(feed.last_obs, at - GAP_MAX_S), to: at - CATCH_UP_S + 600, errors: 0 };
  if (gap.to <= gap.from) return null;
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = ?2').bind(`gap:${feed.id}`, JSON.stringify(gap)).run();
  return gap;
}

/** Henter biter av hullene som står igjen. Gir én rad per bit som ble forsøkt. */
export async function fillGaps(env, { fetcher = fetch, at = now(), max = GAP_PER_RUN } = {}) {
  const db = env.WX_DB;
  const { results } = await db.prepare("SELECT k, v FROM app_kv WHERE k LIKE 'gap:%' ORDER BY k LIMIT 20").all();
  const out = [];
  for (const { k, v } of results) {
    if (out.length >= max) break;
    const id = k.slice(4);
    let gap;
    try { gap = JSON.parse(v); } catch { gap = null; }
    const feed = await db.prepare(`SELECT f.*, s.tz FROM feeds f LEFT JOIN stations s ON s.id = f.station
      WHERE f.id = ?1 AND f.enabled = 1 AND f.pause_until BETWEEN 0 AND ?2 AND ${STATION_ON('f', '?2')}`).bind(id, at).first();
    if (!gap || !feed || !(gap.to > gap.from) || at - gap.to > GAP_MAX_S || (gap.errors || 0) >= GAP_MAX_ERRORS) {
      await db.prepare('DELETE FROM app_kv WHERE k = ?').bind(k).run();
      continue;
    }
    const from = Math.max(gap.from, at - GAP_MAX_S), to = Math.min(gap.to, from + CATCH_UP_S);
    let r;
    try {
      r = await harvestOne(env, { ...feed, etag: null, last_modified: null, last_obs: null, keep_raw: 0 }, fetcher, at, { window: [from - 600, to] });
    } catch (e) {
      r = { kind: 'error', status: 0, error: e?.message || 'feil' };
    }
    const error = r.kind === 'error' && r.status !== 404;
    if (error) {
      await db.prepare('UPDATE app_kv SET v = ? WHERE k = ?').bind(JSON.stringify({ ...gap, errors: (gap.errors || 0) + 1 }), k).run();
    } else {
      if (r.rows) await rollupHours(db, from - 600, to);
      if (to >= gap.to) await db.prepare('DELETE FROM app_kv WHERE k = ?').bind(k).run();
      else await db.prepare('UPDATE app_kv SET v = ? WHERE k = ?').bind(JSON.stringify({ ...gap, from: to }), k).run();
    }
    console.log(JSON.stringify({ job: 'gap', feed: id, kind: r.kind, status: r.status ?? null, rows: r.rows ?? 0 }));
    out.push({ feed: id, gap: true, kind: r.kind, status: r.status ?? null, rows: r.rows ?? 0 });
    // En kilde som fortsatt feiler, får ikke flere forsøk i samme kjøring
    if (error) break;
  }
  return out;
}

/** Én ordinær henting. Bare eierens knapp kan gå foran den lærte takten. */
export async function collectFeed(env, feed, { fetcher = fetch, at = now(), manual = false } = {}) {
  const db = env.WX_DB;
  // Begge veier må vinne samme reservasjon, også når neste planlagte tid er uendret.
  const claim = await db.prepare(`UPDATE feeds AS f SET next_at = ?1, claim_until = ?1
    WHERE id = ?2 AND next_at = ?3 AND enabled = 1 AND pause_until BETWEEN 0 AND ?4 AND ${STATION_ON('f', '?4')}
    AND claim_until <= ?4 AND ${manual ? FEED_READY : 'next_at'} <= ?4`)
    .bind(at + CLAIM_S, feed.id, feed.next_at, at).run();
  if (!claim.meta?.changes) return null;
  let result;
  try {
    result = await harvestOne(env, feed, fetcher, at);
  } catch (e) {
    result = { kind: 'error', status: 0, error: e?.message || 'feil' };
  }
  const next = plan(feed, result, at);
  await noteGap(db, feed, result, at).catch(() => null);
  // Kilden svarer igjen: de andre hentingene fra samme kilde som venter etter feil fra kilden (5xx eller ingen svar),
  // prøves med en gang, ikke først når ventetiden (opptil MAX_ERROR_WAIT) er ute. 1.1.2027 ville de ellers ventet i
  // opptil seks timer etter at kilden var oppe igjen. Retry-After (429) og andre feil rører vi ikke.
  if (result.kind !== 'error' && feed.fails > 0 && feed.source) {
    await db.prepare(`UPDATE feeds SET next_at = ?1 WHERE source = ?2 AND id <> ?3 AND enabled = 1 AND fails > 0
      AND next_at > ?1 AND claim_until <= ?1 AND (last_status = 0 OR last_status BETWEEN 500 AND 599) AND last_status <> 429`)
      .bind(at, feed.source, feed.id).run().catch(() => null);
  }
  await db.prepare(`UPDATE feeds SET claim_until = 0, next_at = ?, period_s = ?, last_obs = ?, misses = ?, fails = ?, last_at = ?,
                      last_status = ?, last_error = ?, etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified)
                    WHERE id = ? AND claim_until = ?`)
    .bind(next.next_at, next.period_s, next.last_obs, next.misses, next.fails, at, result.status ?? null,
      result.kind === 'error' ? errorText(result) : null, result.etag ?? null, result.lastModified ?? null, feed.id, at + CLAIM_S).run();
  console.log(JSON.stringify({ job: 'harvest', feed: feed.id, kind: result.kind, status: result.status ?? null, rows: result.rows ?? 0 }));
  return { feed: feed.id, ...result, next_at: next.next_at };
}

// Bare egne, faste tekster lagres, så verken adressen eller innhold fra kilden havner i databasen eller loggen.
const ERRORS = new Set(['ukjent format', 'feil fra kilden', 'ugyldig type', 'ugyldig område', 'ugyldig nøkkel', 'kilden mangler nøkkel', 'for stor', 'ukjent nøkkel', 'nøkkelen hører til en annen vert', 'nøkkelen krever https', 'mangler nøkkel',
  'ikke JSON', 'ukjent filformat', 'flere stasjoner i svaret', 'for få felt', 'mangler tid', 'tidsavbrudd', 'filen er ufullstendig', 'ingen gyldige verdier']);
export function errorText(result) {
  if (result.error && ERRORS.has(result.error)) return result.error;
  if (result.error === 'The operation was aborted due to timeout') return 'tidsavbrudd';
  if (result.status) return `svar ${result.status}`;
  return 'feil';
}

/** Én henting uten å lagre noe, for testknappen på siden. En henting som ikke er slått på (enabled), kan testes før den
 *  godkjennes, men aldri når hentingen eller stasjonen er satt på pause. */
export async function testFeed(env, feed, fetcher = fetch, at = now()) {
  if (feedPaused(feed, at)) throw new RangeError(paused(feed, at) ? 'Hentingen er på pause.' : 'Stasjonen er på pause.');
  try {
    const r = await harvestOne(env, { ...feed, etag: null, last_modified: null, last_obs: null, keep_raw: 0 }, fetcher, at, { dryRun: true });
    return { ok: r.kind !== 'error', status: r.status ?? null, error: r.kind === 'error' ? errorText(r) : null, rows: r.rows ?? 0, latest: r.latest ?? null };
  } catch (e) {
    return { ok: false, status: null, error: errorText({ error: e?.message }), rows: 0, latest: null };
  }
}

/** Hvor langt bakover et kall i formatet elements kan gå etter et opphold. 24 tidspunkt à 10 min for 40 stasjoner med
 *  alle elementene er rundt 3,4 MB, under MAX_BYTES_MULTI (se testen av størrelsen i tests/unit/drift.test.mjs). */
export const CATCH_UP_S = 4 * 3600;

/**
 * Adressen for kallet. Kilder i formatet elements med referencetime=latest gir bare nyeste måling per stasjon, og
 * mister de andre når kallet kommer sent. De spør i stedet om de siste 40 minuttene (timeverdier: to timer). Etter et
 * opphold, når kilden har vært nede, spør de fra siste måling, høyst CATCH_UP_S bakover, så timene i oppholdet kommer
 * med når kilden er oppe igjen (1.1.2027 var den største kilden nede i over sju timer). Ble svaret for stort sist,
 * brukes det vanlige vinduet.
 */
export function requestUrl(feed, at, id = feed.format, window = null) {
  if (id !== 'elements' || !/[?&]referencetime=latest(&|$)/.test(feed.url)) return feed.url;
  const u = new URL(feed.url);
  const iso = (t) => new Date(t * 1000).toISOString().slice(0, 19) + 'Z';
  // Et hull som hentes etterpå (fillGaps): akkurat det tidsrommet
  if (window) {
    u.searchParams.set('referencetime', `${iso(window[0])}/${iso(window[1])}`);
    u.searchParams.delete('maxage');
    return u.href;
  }
  // 40 minutter dekker sene 10-minuttersverdier. Timeverdier trenger to timer.
  let back = (feed.min_s || 0) >= 3600 ? 7200 : 2400;
  if (Number.isFinite(feed.last_obs) && feed.last_obs > 0 && feed.last_error !== 'for stor') {
    back = Math.max(back, Math.min(CATCH_UP_S, at - feed.last_obs + 600));
  }
  u.searchParams.set('referencetime', `${iso(at - back)}/${iso(at + 60)}`);
  u.searchParams.delete('maxage');
  return u.href;
}

/** Leser svaret, men stopper så snart det blir større enn max byte. Gir null når det er for stort. */
export async function readLimited(res, max) {
  const len = Number(res.headers.get('Content-Length'));
  if (Number.isFinite(len) && len > max) { await res.body?.cancel(); return null; }
  if (!res.body) return new ArrayBuffer(0);
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out.buffer;
}

export async function harvestOne(env, feed, fetcher, at, { dryRun = false, window = null } = {}) {
  // feed.format kan være en eldre id mens databasen byttes over. source_ref bruker alltid id-en som står på kilden.
  const id = formatId(feed.format, await formatAlias(env.WX_DB));
  const format = id && FORMATS[id];
  if (!format) return { kind: 'error', status: 0, error: 'ukjent format' };
  const specs = await authSpecs(env.WX_DB);
  const headers = { Accept: 'text/plain, */*;q=0.5' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  if (feed.etag) headers['If-None-Match'] = feed.etag;
  if (feed.last_modified) headers['If-Modified-Since'] = feed.last_modified;
  const auth = authHeader(env, feed, specs);
  if (auth) headers.Authorization = auth;
  Object.assign(headers, authExtraHeaders(env, feed, specs));

  let target = authUrl(env, { ...feed, url: requestUrl(feed, at, id, window) }, specs);
  const init = { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (format.request) {
    // Formater som spør med POST: nøkkelen havner bare i kroppen til kallet, aldri i adressen, databasen eller loggene
    const { endpoint, body, contentType, accept } = format.request(feed.url, authBody(env, feed, specs));
    target = endpoint;
    Object.assign(init, { method: 'POST', body });
    headers['Content-Type'] = contentType;
    headers.Accept = accept;
  }
  const res = await fetcher(target, init);
  if (res.status === 304) return { kind: 'same', status: 304 };
  if (!res.ok) {
    // Kvote brukt opp eller tjeneren er opptatt: vent minst så lenge kilden ber om (Retry-After, sekunder eller dato)
    const sec = retryAfter(res, at);
    return { kind: 'error', status: res.status, ...(sec ? { retryAfter: sec } : {}) };
  }
  const buf = await readLimited(res, format.multi ? MAX_BYTES_MULTI : MAX_BYTES);
  if (!buf) return { kind: 'error', status: res.status, error: 'for stor' };
  // JSON er alltid UTF-8. Tekstfilene og HTML-rapportene fra programmer på private stasjoner er ofte Latin-1.
  const json = /json/i.test(res.headers.get('Content-Type') || '') || format.multi;
  const text = new TextDecoder(json ? 'utf-8' : 'latin1').decode(buf);
  const etag = res.headers.get('ETag');
  const lastModified = res.headers.get('Last-Modified');
  const lm = lastModified ? Math.floor(Date.parse(lastModified) / 1000) : NaN;

  // Filer uten eget tidsstempel (timefilen og HTML-rapporten) får tiden fra Last-Modified.
  // Uten den vet vi ikke hvor gammel filen er, og da lagres ingenting, så en gammel fil aldri ser fersk ut.
  if (format.needsLastModified && !Number.isFinite(lm)) return { kind: 'error', status: res.status, error: 'mangler tid' };
  const parsed = format.parse(text, { tz: feed.tz || 'Europe/Oslo', lastMinute: lm });
  // Målinger kan ikke ha tid fram i tid. Ett minutt slingringsmonn for klokka.
  let rows = parsed.filter((o) => Number.isFinite(o.time) && o.time <= at + 60 && o.time >= at - 7 * 86400)
    .map(withinLimits).filter(Boolean);
  // Filen ble lest, men ingen måling har rimelig tid og verdier: feil i filen, ikke «ingenting nytt»
  if (parsed.length && !rows.length) throw new Error('ingen gyldige verdier');
  if (parsed.stations && feed.station === ALL_STATIONS && !dryRun) await registerStations(env.WX_DB, feed.format, parsed.stations, feed.source);
  if (format.multi && feed.station === ALL_STATIONS) {
    rows = await mapRefs(env.WX_DB, feed.format, rows, at);
    if (!dryRun && !window) await storeStatus(env.WX_DB, feed.format, parsed, rows);
  } else if (format.multi) {
    // Egen kilde for én stasjon: bare målingene som hører til stasjonen (source_ref), så et svar med flere stasjoner
    // aldri havner på feil stasjon. Uten source_ref godtas bare svar med én stasjon.
    const st = await env.WX_DB.prepare('SELECT source_ref FROM stations WHERE id = ?').bind(feed.station).first();
    if (st?.source_ref) rows = rows.filter((o) => o.ref == null || `${feed.format}:${o.ref}` === st.source_ref);
    else if (new Set(rows.map((o) => o.ref).filter((r) => r != null)).size > 1) throw new Error('flere stasjoner i svaret');
  }
  if (format.multi && feed.station !== ALL_STATIONS && !dryRun) {
    // Egen kilde for én stasjon: status fra svaret gjelder den stasjonen
    const code = (parsed.statuses || [])[0]?.[1];
    await env.WX_DB.prepare('UPDATE stations SET source_status = ?1 WHERE id = ?2 AND source_status IS NOT ?1')
      .bind(rows.length ? null : code ? STATUS[code] || 'Ingen tall nå' : null, feed.station).run();
  }
  const newest = rows.reduce((m, o) => Math.max(m, o.time), 0);
  if (dryRun) {
    const latest = rows.find((o) => o.time === newest) || null;
    return { kind: newest ? 'new' : 'same', status: res.status, rows: rows.length, latest };
  }
  // Ett svar med mange stasjoner lagres alltid: stasjonene oppdateres i ulik takt, så at den raskeste ikke har noe
  // nytt, betyr ikke at de andre ikke har det. Lagringen tåler samme måling flere ganger.
  const many = rows.some((o) => o.station);
  if (!newest || (!many && feed.last_obs && newest <= feed.last_obs)) return { kind: 'same', status: res.status, etag, lastModified };

  if (feed.keep_raw && env.RAW) await storeRaw(env.RAW, feed.id, at, buf);
  if (many) {
    if (format.wholeRows) rows = await onlyNew(env.WX_DB, rows);
    const by = new Map();
    for (const o of rows) { if (!by.has(o.station)) by.set(o.station, []); by.get(o.station).push(o); }
    await storeMany(env.WX_DB, by);
  } else await storeObs(env.WX_DB, feed.station, rows);
  if (many && feed.last_obs && newest <= feed.last_obs) return { kind: 'same', status: res.status, rows: rows.length, etag, lastModified };
  return { kind: 'new', status: res.status, obsTime: newest, rows: rows.length, etag, lastModified };
}

/** Målingene fra et svar med mange stasjoner, koblet til stasjonene som er lagt inn (source_ref). Resten forkastes. */
export async function mapRefs(db, format, rows, at = now()) {
  const refs = [...new Set(rows.map((o) => `${format}:${o.ref}`))];
  if (!refs.length) return [];
  // Stasjoner med en egen kilde (for eksempel med nøkkel og finere oppløsning) hentes bare derfra, så de to ikke blandes.
  // Stasjoner på pause (stations.pause_until) får ingenting, selv om resten av svaret lagres.
  const { results } = await db.prepare(
    `SELECT s.id, s.source_ref FROM json_each(?1) j CROSS JOIN stations s ON s.source_ref = j.value
      WHERE s.pause_until BETWEEN 0 AND ?2 AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.station = s.id AND f.enabled = 1)`)
    .bind(JSON.stringify(refs), at).all();
  const id = new Map(results.map((r) => [r.source_ref, r.id]));
  return rows.filter((o) => id.has(`${format}:${o.ref}`)).map((o) => ({ ...o, station: id.get(`${format}:${o.ref}`) }));
}

// Kilder som selv lister stasjonene sine: nye stasjoner legges inn med oppsettet til kilden (sources.config: prefiks,
// type og tidssone, src/sources.js), synlige for alle med tilgang. Uten oppsett legges ingen inn. Stasjoner som finnes,
// røres ikke utover posisjonen, så det eieren har endret, blir stående.
async function registerStations(db, format, list, sourceId) {
  const r = await registerConfig(db, sourceId);
  if (!r || !list.length) return;
  // Id-en hos oss er små bokstaver og bindestrek. To målepunkter som da blir like, gir bare én stasjon (den første).
  const seen = new Set();
  const uniq = list.filter((s) => { const id = r.prefix + s.ref.toLowerCase().replace(/[^a-z0-9-]/g, '-'); s.id = id; return !seen.has(id) && seen.add(id); });
  // Bare nye stasjoner og flyttede posisjoner skrives, så et svar med hundrevis av stasjoner ikke gir like mange skrivinger
  const { results: known } = await db.prepare(`SELECT id, lat, lon, source_ref FROM stations WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(uniq.map((s) => s.id))).all();
  const have = new Map(known.map((k) => [k.id, k]));
  const changed = uniq.filter((s) => { const k = have.get(s.id); return !k || (k.source_ref === `${format}:${s.ref}` && (k.lat !== s.lat || k.lon !== s.lon)); });
  const st = changed.map((s) => db.prepare(
    `INSERT INTO stations (id, name, lat, lon, masl, kind, visibility, credit, credit_url, tz, source_ref, source)
     VALUES (?, ?, ?, ?, ?, ?, 'all', ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET lat = excluded.lat, lon = excluded.lon,
       geo_at = CASE WHEN stations.lat IS excluded.lat AND stations.lon IS excluded.lon THEN stations.geo_at END,
                      locality_at = CASE WHEN stations.lat IS excluded.lat AND stations.lon IS excluded.lon THEN stations.locality_at END`)
    .bind(s.id, s.name, s.lat, s.lon, Number.isFinite(s.masl) ? s.masl : null, r.kind, r.credit, r.credit_url, r.tz, `${format}:${s.ref}`, r.source));
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
}

// Feilkodene fra kilden blir faste tekster på stasjonen (stations.source_status). Ukjente koder blir «Ingen tall nå».
const STATUS = { low_batt: 'Lavt batteri: stasjonen sender ikke', no_data: 'Ingen nye tall fra stasjonen', offline: 'Stasjonen er frakoblet' };
/** Status per stasjon i et svar med mange stasjoner: tekst for dem med feil, null for dem med tall. */
async function storeStatus(db, format, parsed, rows) {
  const st = [];
  for (const [ref, code] of parsed.statuses || []) {
    // Bare når teksten endres, så en stasjon som er tom i timevis, ikke gir en skriving per henting
    st.push(db.prepare(`UPDATE stations SET source_status = ?1 WHERE source_ref = ?2 AND source_status IS NOT ?1
                          AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.station = stations.id AND f.enabled = 1)`)
      .bind(STATUS[code] || 'Ingen tall nå', `${format}:${ref}`));
  }
  for (const id of new Set(rows.map((o) => o.station))) st.push(db.prepare('UPDATE stations SET source_status = NULL WHERE id = ? AND source_status IS NOT NULL').bind(id));
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
}

/** Rådata urørt, gzip, under raw/<kilde>/<år>/<måned>/<dag>/<tid>.gz. */
export async function storeRaw(bucket, feedId, at, buf) {
  const d = new Date(at * 1000).toISOString();
  const key = `raw/${feedId}/${d.slice(0, 4)}/${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(11, 19).replace(/:/g, '')}.gz`;
  const gz = await new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  await bucket.put(key, gz, { httpMetadata: { contentType: 'application/gzip' } });
  return key;
}

/** Skriver målingene. Finnes raden fra før, fylles bare felt som mangler eller er nyere fra denne kilden. */
/** Målingene som ikke finnes fra før (samme stasjon og tid). */
export async function onlyNew(db, rows) {
  if (!rows.length) return rows;
  const { results } = await db.prepare(
    `SELECT o.station, o.time FROM json_each(?) j
       JOIN obs o ON o.station = json_extract(j.value, '$[0]') AND o.time = json_extract(j.value, '$[1]')`)
    .bind(JSON.stringify(rows.map((o) => [o.station, o.time]))).all();
  const have = new Set(results.map((r) => `${r.station} ${r.time}`));
  return rows.filter((o) => !have.has(`${o.station} ${o.time}`));
}

/** Lagrer målinger for mange stasjoner med få kall: ett oppslag for alle stasjonene og skrivingen i felles bunker. */
export async function storeMany(db, byStation) {
  const ids = [...byStation.keys()];
  if (!ids.length) return;
  const { results } = await db.prepare('SELECT s.id FROM json_each(?) j CROSS JOIN stations s ON s.id = j.value WHERE s.no_temp = 1')
    .bind(JSON.stringify(ids)).all();
  const noTemp = new Set(results.map((r) => r.id));
  const stmts = [];
  for (const [station, rows] of byStation) stmts.push(...obsStatements(db, station, rows, noTemp.has(station)));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

export async function storeObs(db, station, rows) {
  // Stasjoner uten temperaturmåler sender 0,0: det lagres som manglende
  const st = await db.prepare('SELECT no_temp FROM stations WHERE id = ?').bind(station).first();
  const stmts = obsStatements(db, station, rows, !!st?.no_temp);
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

function obsStatements(db, station, rows, noTemp) {
  const st = { no_temp: noTemp };
  const masked = st?.no_temp ? rows.filter((o) => o.temp_c === 0).map((o) => o.time) : [];
  if (masked.length) rows = rows.map((o) => (o.temp_c === 0 ? { ...o, temp_c: null } : o));
  const cols = OBS_FIELDS.join(', ');
  const marks = OBS_FIELDS.map(() => '?').join(', ');
  const upd = OBS_FIELDS.map((c) => `${c} = COALESCE(excluded.${c}, obs.${c})`).join(', ');
  // En rad som finnes fra før, skrives bare når et felt får en ny verdi eller et nytt flagg. Kildene sender ofte de samme
  // målingene flere ganger, og hver skriving teller mot grensen for skrevne rader.
  const changed = OBS_FIELDS.map((c) => `(excluded.${c} IS NOT NULL AND excluded.${c} IS NOT obs.${c})`)
    .concat('(obs.flags | excluded.flags) IS NOT obs.flags').join(' OR ');
  const sql = `INSERT INTO obs (station, time, ${cols}, flags) VALUES (?, ?, ${marks}, ?)
               ON CONFLICT (station, time) DO UPDATE SET ${upd}, flags = obs.flags | excluded.flags WHERE ${changed}`;
  const stmts = rows.map((o) => db.prepare(sql).bind(station, o.time, ...OBS_FIELDS.map((c) => o[c] ?? null), flagsFor(o)));
  // Flaggene regnes på nytt fra den sammenslåtte raden: temperatur og fukt kan komme fra hver sin fil. Bare rader der
  // flaggene faktisk endres, skrives.
  if (rows.length) {
    stmts.push(db.prepare(`UPDATE obs SET flags = ${FLAGS_SQL} WHERE station = ? AND time IN (SELECT value FROM json_each(?)) AND flags IS NOT (${FLAGS_SQL})`)
      .bind(station, JSON.stringify(rows.map((o) => o.time))));
  }
  for (const t of masked) stmts.push(db.prepare('UPDATE obs SET temp_masked = 1 WHERE station = ? AND time = ? AND temp_c IS NULL').bind(station, t));
  return stmts;
}
