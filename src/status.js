// Driftsstatus for eieren (/stasjoner.html → Status): de faste jobbene, innsamlingen fra kildene, svartider og feil i
// API-et med mål (SLO), hvor ferske kildene er, størrelse og vekst, og sikkerhetskopien. Samme mønster som i Flylogg.
//
// Bare tall om systemet lagres: ingen bruker, IP, adresse, spørrestreng eller innhold fra forespørselen eller kilden.
// Delene av API-et er faste navn («v1/stations», «admin/feeds»), aldri id-er. Kildene telles per format, ikke per adresse.
// Svartidene samles i minnet og skrives noen sekunder senere, så hver forespørsel ikke gir en skriving. Stoppes Workeren
// før det, mangler de siste, så tallene er omtrentlige.
//
// /health er åpen (Access står bare foran /api/), for varslingen i .github/workflows/driftsvarsel.yml. Den sier bare
// om alt er i orden, og et samlet nivå (ok, degraded, down). Ingen jobbnavn, tall, tider, id-er eller tekst.

import { stoppedFeeds } from './health.js';
import { STATION_ON } from './schedule.js';
import { OBS_SINCE } from './history.js';
import { aiUsage } from './aiusage.js';

const DAY = 86400, KEEP_DAYS = 90;
const nowS = () => Math.floor(Date.now() / 1000);
export const dayOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);

// Tabellene metrics_api, metrics_feed, metrics_fresh og metrics_daily står sist i TABLES i src/schema.js.

// ---- API-et ----

/**
 * Delen av API-et for en adresse, eller null. Bare faste navn: id-er i stien tas bort, og alt som ikke ser ut som et
 * fast navn gir null. /api/token/v1/… telles for seg («token/v1/…»), så API-et med token kan skilles fra siden.
 */
export function areaOf(path) {
  if (!path.startsWith('/api/')) return null;
  let segs = path.slice(5).split('/'), pre = '';
  if (segs[0] === 'token') { segs = segs.slice(1); pre = 'token/'; }
  if (segs[0] === 'mcp' && segs.length === 1) return 'mcp';
  const ok = (s) => typeof s === 'string' && /^[a-z0-9-]{1,20}$/.test(s);
  if (!ok(segs[0])) return null;
  let area;
  if (segs[0] === 'v1') area = segs[1] === 'stations' && segs[3] ? `v1/${segs[3]}` : `v1/${segs[1]}`;
  else area = segs[1] ? `${segs[0]}/${segs[1]}` : segs[0];
  if (segs[0] === 'admin' && segs[1] === 'feeds' && segs[3] === 'test') area = 'admin/feed-test';
  return area.split('/').every(ok) ? pre + area : null;
}

export const SLOW_MS = 1500;
const FLUSH_AFTER = 5000;
let pending = new Map(), scheduled = 0;

/** Noterer ett svar. Ukjente adresser, innloggingen og avviste forespørsler telles ikke, så ingen utenfra kan fylle tabellen. */
export function record(env, ctx, path, status, ms, at = Date.now()) {
  const area = areaOf(path);
  if (!area || area === 'login' || [401, 403, 404, 405].includes(status)) return;
  const k = dayOf(at / 1000) + ' ' + area, x = pending.get(k) || { n: 0, errors: 0, slow: 0, ms: 0, max: 0, last: null };
  x.n++; x.ms += ms; x.max = Math.max(x.max, ms);
  if (ms >= SLOW_MS) x.slow++;
  if (status >= 500) { x.errors++; x.last = Math.floor(at / 1000); }
  pending.set(k, x);
  if (!ctx?.waitUntil || at - scheduled < FLUSH_AFTER + 3000) return;
  scheduled = at;
  ctx.waitUntil(new Promise((r) => setTimeout(r, FLUSH_AFTER)).then(() => flush(env.WX_DB)).catch(() => { /* målingen er ikke viktig nok til å feile på */ }));
}

export async function flush(db) {
  const l = [...pending];
  pending = new Map();
  if (!l.length) return;
  try {
    await db.batch(l.map(([k, x]) => db.prepare(`INSERT INTO metrics_api (day, area, n, errors, slow, ms, max_ms, last_error)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (day, area) DO UPDATE SET n = n + ?3, errors = errors + ?4,
      slow = slow + ?5, ms = ms + ?6, max_ms = MAX(max_ms, ?7), last_error = COALESCE(?8, last_error)`)
      .bind(k.slice(0, 10), k.slice(11), x.n, x.errors, x.slow, Math.round(x.ms), Math.round(x.max), x.last)));
  } catch (e) {
    // Tallene legges tilbake til neste gang, ellers mangler feilene nettopp når de er flest
    for (const [k, x] of l) {
      const y = pending.get(k);
      pending.set(k, !y ? x : { n: x.n + y.n, errors: x.errors + y.errors, slow: x.slow + y.slow, ms: x.ms + y.ms, max: Math.max(x.max, y.max), last: y.last || x.last });
    }
    throw e;
  }
}

// ---- Innsamlingen ----

/** Summerer én kjøring av innsamleren (svaret fra harvest) per format og legger det til dagens tall. */
export async function recordHarvest(db, results, formatOf, at = nowS()) {
  const per = new Map();
  for (const r of results) {
    const f = formatOf.get(r.feed);
    if (!f || !/^[a-z0-9-]{1,30}$/.test(f)) continue;
    const x = per.get(f) || { n: 0, new: 0, same: 0, errors: 0, rows: 0 };
    x.n++; x.rows += Number(r.rows) || 0;
    if (r.kind === 'new') x.new++; else if (r.kind === 'error') x.errors++; else x.same++;
    per.set(f, x);
  }
  if (!per.size) return;
  const day = dayOf(at);
  await db.batch([...per].map(([f, x]) => db.prepare(`INSERT INTO metrics_feed (day, format, n, new, same, errors, rows)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (day, format) DO UPDATE SET n = n + ?3, new = new + ?4, same = same + ?5,
    errors = errors + ?6, rows = rows + ?7`).bind(day, f, x.n, x.new, x.same, x.errors, x.rows)));
}

/** Hvor ferske de påslåtte kildene er nå, per format. Samme grense som kontrollen (stoppedFeeds i src/health.js). */
export async function freshness(db, at = nowS()) {
  const { results } = await db.prepare(`SELECT id, format FROM feeds f WHERE enabled = 1 AND pause_until BETWEEN 0 AND ?1 AND ${STATION_ON('f', '?1')}`).bind(at).all();
  const stopped = new Set((await stoppedFeeds(db, at)).map((s) => s.feed));
  const per = new Map();
  for (const f of results) {
    const x = per.get(f.format) || { format: f.format, total: 0, fresh: 0 };
    x.total++; if (!stopped.has(f.id)) x.fresh++;
    per.set(f.format, x);
  }
  return [...per.values()].sort((a, b) => a.format.localeCompare(b.format));
}

/** Timesmålingen av hvor ferske kildene er, lagt til dagens tall. */
export async function sampleFreshness(db, at = nowS()) {
  const list = await freshness(db, at), day = dayOf(at);
  if (list.length) await db.batch(list.map((x) => db.prepare(`INSERT INTO metrics_fresh (day, format, samples, total, fresh)
    VALUES (?1, ?2, 1, ?3, ?4) ON CONFLICT (day, format) DO UPDATE SET samples = samples + 1, total = total + ?3, fresh = fresh + ?4`)
    .bind(day, x.format, x.total, x.fresh)));
  return { formats: list.length, total: list.reduce((t, x) => t + x.total, 0), fresh: list.reduce((t, x) => t + x.fresh, 0) };
}

// ---- Størrelse ----

/** Måler størrelsen og antallet nå, lagrer det som dagens måling og rydder tall eldre enn KEEP_DAYS. */
export async function measure(db, at = nowS(), { wait = sleep } = {}) {
  const count = async (sql, ...b) => (await db.prepare(sql).bind(...b).first())?.n ?? null;
  const size = await db.prepare('SELECT COUNT(*) AS n FROM stations').all();
  // De store tabellene telles i biter av stasjoner langs primærnøkkelen, så ingen spørring holder databasen i flere
  // sekunder. En hel telling av obs_hour (11 mill. rader) tok 4–5 s, og 29.12.2026 feilet innsamleren og målingen
  // samtidig to ganger, uten at målingen fikk lagret noe.
  const bounds = await rangeBounds(db);
  const big = async (table) => {
    let n = 0;
    for (const [lo, hi] of bounds) {
      n += (await whenFree(() => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE station >= ?1${hi == null ? '' : ' AND station < ?2'}`)
        .bind(...(hi == null ? [lo] : [lo, hi])).first(), { wait }))?.n ?? 0;
      await wait(PAUSE_MS);
    }
    return n;
  };
  const d = {
    dbBytes: size.meta?.size_after ?? null,
    stations: size.results[0].n,
    stationsAll: await count("SELECT COUNT(*) AS n FROM stations WHERE visibility = 'all'"),
    feeds: await count('SELECT COUNT(*) AS n FROM feeds'),
    feedsOn: await count('SELECT COUNT(*) AS n FROM feeds WHERE enabled = 1'),
    obs: await big('obs'),
    // Stasjon for stasjon i primærnøkkelen, så ikke hele tabellen leses
    obsDay: await count(`SELECT COUNT(*) AS n ${OBS_SINCE} AND o.time >= ?`, at - DAY),
    obsHour: await big('obs_hour'),
    modelDays: await count('SELECT COUNT(*) AS n FROM model_days'),
  };
  const cut = dayOf(at - KEEP_DAYS * DAY);
  await whenFree(() => db.batch([
    db.prepare('INSERT INTO metrics_daily (day, data, at) VALUES (?1, ?2, ?3) ON CONFLICT (day) DO UPDATE SET data = ?2, at = ?3')
      .bind(dayOf(at), JSON.stringify(d), at),
    // Skrevet ut, så vakten i tests/unit/datasikring.test.mjs ser at det bare er måletabellene
    db.prepare('DELETE FROM metrics_api WHERE day < ?').bind(cut),
    db.prepare('DELETE FROM metrics_feed WHERE day < ?').bind(cut),
    db.prepare('DELETE FROM metrics_fresh WHERE day < ?').bind(cut),
    db.prepare('DELETE FROM metrics_daily WHERE day < ?').bind(dayOf(at - 400 * DAY)),
  ]), { wait });
  return d;
}

const PAUSE_MS = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const busy = (e) => /overloaded|too many requests queued/i.test(String(e?.message || ''));
/**
 * Kjører fn, og prøver igjen med økende pause når databasen er opptatt («overloaded»). Målingen 29.12.2026 feilet slik
 * hver time mens innsamleren og kopien skrev, fordi den ga opp ved første svar om at køen var full.
 */
export async function whenFree(fn, { tries = 5, wait = sleep, first = 2000 } = {}) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (!busy(e) || i >= tries - 1) throw e;
      await wait(first * 2 ** i);
    }
  }
}

const RANGE = 100;
/** Grensene for bitene: hver RANGE-ende stasjon (id), fra '' til slutten. Stasjoner som er slettet, telles også. */
export async function rangeBounds(db, size = RANGE) {
  const { results } = await db.prepare('SELECT id FROM stations ORDER BY id').all();
  const cuts = results.filter((_, i) => i > 0 && i % size === 0).map((r) => r.id);
  const lows = ['', ...cuts];
  return lows.map((lo, i) => [lo, cuts[i] ?? null]);
}

/**
 * Om dagens måling mangler etter kl. 03 UTC. Målingen går 03:51, men en kjøring som stoppes uten å lagre (29.12.2026
 * ble ingenting lagret, verken resultat eller feil), skal tas igjen ved neste hele time i stedet for neste natt.
 */
export async function measureDue(db, at = nowS()) {
  if (new Date(at * 1000).getUTCHours() < 3) return false;
  return !(await db.prepare('SELECT 1 AS x FROM metrics_daily WHERE day = ?').bind(dayOf(at)).first());
}

// ---- De faste jobbene ----

// Hvor mange timer det kan gå mellom to vellykkede kjøringer før noe er galt. Takten står i src/index.js (scheduled).
export const JOBS = {
  harvest: 0.25, model: 2, rollup: 2, health: 2, fresh: 2, backup: 1, backfill: 1, 'backfill-archive': 1, discover: 1,
  elevation: 2, thin: 26, measure: 26, report: 1, cameras: 2, 'camera-archive': 1, vision: 2,
};
// Jobber som ikke gjør wx usunn når de feiler: sendingen til den felles statussiden er nede når den siden er nede
export const OUTSIDE_HEALTH = new Set(['report']);

// Feilmeldingen fra en jobb kan nevne en adresse (for eksempel fra fetch). Den tas bort før noe lagres.
export function cleanError(e) {
  const m = String((e && e.message) || e || 'feil').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[adresse]')
    .replace(/\b[\w.-]+\.(?:no|com|net|org|se|invalid|io|dev)\b\S*/gi, '[adresse]');
  return `${e?.name && e.name !== 'Error' ? e.name + ': ' : ''}${m}`.slice(0, 120);
}

// Bare tall, sannhetsverdier og korte, faste ord fra svaret til jobben lagres
function cleanInfo(r) {
  if (Array.isArray(r)) return { n: r.length };
  if (typeof r === 'number') return { n: r };
  if (!r || typeof r !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(r).slice(0, 8)) {
    if (!/^[a-z_]{1,20}$/i.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string' && /^[\p{L}\p{N} .:_-]{0,40}$/u.test(v)) out[k] = v;
  }
  return out;
}

/** Lagrer utfallet av en kjøring i app_kv «job:<id>»: { at, ms, ok (siste vellykkede), error, info }. */
export async function saveJob(db, id, { at, ms, error = null, info = null }) {
  const key = 'job:' + id;
  const before = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(key).first();
  const prev = before ? JSON.parse(before.v) : null;
  const row = { at, ms, error, info: error ? prev?.info ?? null : cleanInfo(info), ok: error ? prev?.ok ?? null : at, fails: error ? (prev?.fails || 0) + 1 : 0 };
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = ?2').bind(key, JSON.stringify(row)).run();
  return row;
}

/** Tilstanden: ok, failed (siste kjøring feilet), late (for lenge siden den gikk bra) eller never. */
export function jobState(id, row, at = nowS()) {
  if (!row) return 'never';
  if (row.error) return 'failed';
  return at - row.ok > (JOBS[id] ?? 2) * 3600 ? 'late' : 'ok';
}

// ---- Mål (SLO) ----

// API-et: andelen kall som ikke feiler på serveren, og andelen som svarer under SLOW_MS, siste 28 dager.
// Kildene: andelen av de påslåtte kildene som var ferske ved timesmålingene. Feilbudsjettet er det som kan gå galt før
// målet er brutt: ved 99,5 % er det 5 av 1000 kall.
export const SLO_DAYS = 28;
export const SLO = { availability: 0.995, latency: 0.99, freshness: 0.95 };

export function slo(api, fresh, at = nowS()) {
  const from = dayOf(at - SLO_DAYS * DAY);
  const a = api.filter((d) => d.day > from), f = fresh.filter((d) => d.day > from);
  const sum = (l, x) => l.reduce((t, d) => t + (d[x] || 0), 0);
  const one = (id, n, bad) => ({ id, target: SLO[id], days: SLO_DAYS, n, bad, value: n ? 1 - bad / n : null,
    budget: n ? 1 - (bad / n) / (1 - SLO[id]) : null });
  const n = sum(a, 'n'), total = sum(f, 'total');
  return [one('availability', n, sum(a, 'errors')), one('latency', n, sum(a, 'slow')), one('freshness', total, total - sum(f, 'fresh'))];
}

// Varsel når feilbudsjettet brukes opp fort: i dag og i går har minst 2 % av kallene feilet (fire ganger det målet
// tåler) og minst 10, og den siste feilen er nyere enn 30 minutter. Uten nye feil blir det ok igjen av seg selv etter en halvtime, så
// tilstanden viser det som skjer nå. Utfallet står fortsatt som hendelse i Logg på statussiden.
const BURN = { rate: 4, min: 10, fresh: 30 * 60, recentMin: 3, recent: 15 * 60 };
export function burning(api, at = nowS()) {
  const l = api.filter((d) => d.day >= dayOf(at - DAY)), errors = l.reduce((t, d) => t + d.errors, 0), n = l.reduce((t, d) => t + d.n, 0);
  const last = Math.max(0, ...l.map((d) => d.last_error || 0));
  // Også når flere kall har feilet nylig: minst BURN.recentMin feil i døgnet og den siste innen BURN.recent sekunder.
  // Det fanger korte utfall som er for små for regelen over, og går over av seg selv et kvarter etter siste feil.
  if (errors >= BURN.recentMin && at - last < BURN.recent) return 'burning';
  return errors >= BURN.min && errors / n >= BURN.rate * (1 - SLO.availability) && at - last < BURN.fresh ? 'burning' : 'ok';
}

// Kildene er «low» når færre enn 80 % av de påslåtte er ferske nå. Uten påslåtte kilder er det ingenting å melde.
export const FRESH_LOW = 0.8;
export function sourcesState(list) {
  const total = list.reduce((t, x) => t + x.total, 0), fresh = list.reduce((t, x) => t + x.fresh, 0);
  return total && fresh / total < FRESH_LOW ? 'low' : 'ok';
}

// ---- Svarene ----

let healthMemo = null;
/** Den åpne helsesjekken: bare ok og samlet nivå. Huskes ett minutt i Workeren, så sjekken koster nesten ingenting. */
export async function health(db, at = nowS()) {
  if (healthMemo && at - healthMemo.at < 60) return healthMemo.body;
  const [jobRows, api, fr] = await Promise.all([
    db.prepare("SELECT k, v FROM app_kv WHERE k LIKE 'job:%'").all(),
    db.prepare('SELECT day, n, errors, last_error FROM metrics_api WHERE day >= ?').bind(dayOf(at - DAY)).all(),
    freshness(db, at),
  ]);
  const last = Object.fromEntries(jobRows.results.map((x) => [x.k.slice(4), JSON.parse(x.v)]));
  const jobs = Object.fromEntries(Object.keys(JOBS).map((id) => [id, jobState(id, last[id], at)]));
  const errors = { api: burning(api.results, at) }, sources = sourcesState(fr);
  // «never» er ikke en feil: en ny jobb har ikke rukket å gå ennå. Bare samlet nivå ut, ikke navnene på jobbene.
  const failing = Object.entries(jobs).filter(([id, x]) => (x === 'failed' || x === 'late') && !OUTSIDE_HEALTH.has(id)).length;
  const bad = errors.api !== 'ok' || sources !== 'ok';
  const body = { ok: !failing && !bad, state: failing > 1 || (failing && bad) ? 'down' : failing || bad ? 'degraded' : 'ok' };
  healthMemo = { at, body };
  return body;
}

/** Hele oversikten for eieren (GET /api/admin/status). */
export async function status(db, at = nowS()) {
  await flush(db).catch(() => {});
  const week = dayOf(at - 7 * DAY), slo28 = dayOf(at - SLO_DAYS * DAY);
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results);
  const [days, perArea, traffic, sloApi, sloFresh, feedDays, feedWeek, jobRows, backupRow, fr, stopped] = await Promise.all([
    q('SELECT day, data, at FROM metrics_daily ORDER BY day DESC LIMIT 400'),
    q(`SELECT area, SUM(n) AS n, SUM(errors) AS errors, SUM(slow) AS slow, SUM(ms) AS ms, MAX(max_ms) AS max, MAX(last_error) AS last
         FROM metrics_api WHERE day > ? GROUP BY area ORDER BY SUM(n) DESC`, week),
    q('SELECT day, SUM(n) AS n, SUM(errors) AS errors, SUM(slow) AS slow, SUM(ms) AS ms FROM metrics_api GROUP BY day ORDER BY day'),
    q('SELECT day, n, errors, slow, last_error FROM metrics_api WHERE day > ?', slo28),
    q('SELECT day, total, fresh FROM metrics_fresh WHERE day > ?', slo28),
    q('SELECT day, SUM(n) AS n, SUM(new) AS new, SUM(errors) AS errors, SUM(rows) AS rows FROM metrics_feed GROUP BY day ORDER BY day'),
    q(`SELECT format, SUM(n) AS n, SUM(new) AS new, SUM(same) AS same, SUM(errors) AS errors, SUM(rows) AS rows
         FROM metrics_feed WHERE day > ? GROUP BY format ORDER BY format`, week),
    q("SELECT k, v FROM app_kv WHERE k LIKE 'job:%'"),
    db.prepare("SELECT v FROM app_kv WHERE k = 'backup'").first(),
    freshness(db, at),
    stoppedFeeds(db, at),
  ]);
  const last = Object.fromEntries(jobRows.map((x) => [x.k.slice(4), JSON.parse(x.v)]));
  const b = backupRow ? JSON.parse(backupRow.v) : null;
  // Kildene som har stoppet, med format og sist målt. Bare eieren ser dette, og bare id-ene fra databasen, aldri adressene.
  const fmt = new Map((await q('SELECT id, format FROM feeds WHERE enabled = 1')).map((f) => [f.id, f.format]));
  return {
    at, slowMs: SLOW_MS,
    slo: slo(sloApi, sloFresh, at),
    errors: { api: burning(sloApi, at) },
    sources: { state: sourcesState(fr), formats: fr, stopped: stopped.map((s) => ({ feed: s.feed, format: fmt.get(s.feed) ?? null, since: s.since })) },
    jobs: Object.keys(JOBS).map((id) => ({ id, state: jobState(id, last[id], at), hours: JOBS[id], ...(last[id] || {}) })),
    api: perArea.map((x) => ({ area: x.area, n: x.n, errors: x.errors, slow: x.slow, avg: Math.round(x.ms / x.n), max: x.max, lastError: x.last })),
    traffic: traffic.map((x) => ({ day: x.day, n: x.n, errors: x.errors, slow: x.slow, avg: Math.round(x.ms / x.n) })),
    harvest: { days: feedDays, week: feedWeek },
    days: days.map((x) => ({ ...JSON.parse(x.data), day: x.day, at: x.at })).reverse(),
    backup: b && { date: b.date, started: b.started, done: !!b.done, parts: b.parts?.length ?? b.part ?? 0,
      rows: Object.values(b.rows || {}).reduce((t, n) => t + n, 0), state: !b.done ? (at - b.started > DAY ? 'late' : 'running') : at - b.started > 8 * DAY ? 'late' : 'ok' },
  };
}

// ---- Sammendraget til den felles statussiden (kontrakten hofstadnet-status/1, docs/status.md) ----

export const STATUS_SCHEMA = 'hofstadnet-status/1';
const round = (v, d = 4) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

const iso = (t) => (Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : null);
const ms0 = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const int0 = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
export const DETAIL_DAYS = 30;

/**
 * Detaljene til grafene og den samlede loggen i Avansert på statussiden (detail i hofstadnet-status/1). Bygd av det
 * status() alt har lest. Tokenene lages i Konto, så de er ikke med her.
 */
export async function detail(db, s, { at = nowS(), owner = '' } = {}) {
  const from = dayOf(at - DETAIL_DAYS * DAY);
  const events = [
    ...s.jobs.filter((j) => j.error && j.at >= at - DETAIL_DAYS * DAY).map((j) => ({ at: iso(j.at), kind: 'error', action: `job.${j.id}`, by: 'system' })),
    // last_error i metrics_api er sekunder
    ...s.api.filter((a) => a.lastError && a.lastError >= at - 7 * DAY).map((a) => ({ at: iso(a.lastError), kind: 'error', action: `api.${a.area}`.slice(0, 41), by: 'system' })),
  ].filter((e) => e.at && /^[a-z][a-z0-9._/-]{0,40}$/.test(e.action)).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 100);
  return {
    api_days: s.traffic.filter((d) => d.day >= from).slice(-31).map((d) => ({ day: d.day, requests: d.n, errors: d.errors, slow: d.slow, avg_ms: ms0(d.avg) })),
    areas_7d: s.api.slice(0, 40).filter((a) => /^[a-z0-9][a-z0-9/_-]{0,40}$/.test(a.area)).map((a) => ({
      area: a.area, requests: a.n, errors: a.errors, slow: a.slow, avg_ms: ms0(a.avg), max_ms: ms0(a.max), last_error_at: iso(a.lastError) })),
    size_days: s.days.filter((d) => d.day >= from).slice(-31).map((d) => ({ day: d.day, db_bytes: int0(d.dbBytes), rows: int0(d.obs) })),
    harvest_days: s.harvest.days.filter((d) => d.day >= from).slice(-31).map((d) => ({ day: d.day, runs: d.n || 0, new: d.new || 0, errors: d.errors || 0 })),
    // every_h: grensen i JOBS, så Status selv ser når en jobb har stoppet (Alarmer i Status)
    jobs: s.jobs.slice(0, 40).map((j) => ({ id: j.id, state: j.state, last_at: iso(j.at), ok_at: iso(j.ok), ms: ms0(j.ms), n: int0(j.info?.n), every_h: j.hours <= 26 ? j.hours : null, error: j.error ? cleanError(j.error) : null, ...fetchOf(j.id) })),
    events,
  };
}

// Jobbene som henter data, med et kort navn til «Henter nå» på statussiden. Navnene sier hva som hentes, aldri fra hvem.
export const FETCH_JOBS = {
  harvest: 'Målinger', model: 'Modellvær', discover: 'Nye stasjoner', backfill: 'Timeverdier bakover', 'backfill-archive': 'Målinger bakover',
  cameras: 'Kameralister', 'camera-archive': 'Webkamerabilder', 'fc-collect': 'Værvarsler', 'fc-grid': 'Varselkart',
};
const fetchOf = (id) => (FETCH_JOBS[id] ? { fetch: true, label: FETCH_JOBS[id] } : {});

// Henting bakover per del (backfill-tabellen): hvor mange perioder som er ferdige av alle, hvor mange som blir ferdige
// per døgn, og omtrent hvor mye hver periode legger til, så Status kan regne prognosen for størrelse og kostnad. En
// periode som er gitt opp (tries >= 5), regnes som ferdig fordi den ikke hentes mer. Ingen kilder eller stasjoner ut.
const BACKFILL_PARTS = [
  { id: 'series', label: 'Timeverdier bakover', from: 'elements:', to: 'elements;', job: 'backfill' },
  { id: 'archive', label: 'Målinger bakover', from: 'measurements:', to: 'measurements;', job: 'backfill-archive' },
];
const BACKFILL_KV = 'status:backfill';
/** Tempoet måles mot en lagret telling som byttes ut når den er minst et døgn gammel; før 6 timer brukes forrige tempo. */
export function backfillPace(prev, done, at) {
  if (!prev || !Number.isFinite(prev.at)) return { keep: { at, done, per_day: {} }, per_day: {} };
  const age = at - prev.at;
  const per = {};
  for (const [id, n] of Object.entries(done)) {
    per[id] = age >= 6 * 3600 && Number.isFinite(prev.done?.[id]) ? Math.max(0, Math.round(((n - prev.done[id]) / age) * DAY * 10) / 10) : prev.per_day?.[id] ?? null;
  }
  return { keep: age >= DAY ? { at, done, per_day: per } : null, per_day: per };
}

export async function backfillProgress(db, { at = nowS(), bytesPerRow = null } = {}) {
  const rows = await Promise.all(BACKFILL_PARTS.map((p) => db.prepare(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN b.done = 1 OR b.tries >= 5 THEN 1 ELSE 0 END) AS done,
            AVG(julianday(b.stop) - julianday(b.start)) AS days
       FROM backfill b JOIN stations s ON s.id = b.station WHERE s.source_ref >= ? AND s.source_ref < ?`).bind(p.from, p.to).first()));
  const parts = BACKFILL_PARTS.map((p, i) => ({ ...p, total: rows[i]?.total || 0, done: rows[i]?.done || 0, days: rows[i]?.days })).filter((p) => p.total > 0);
  if (!parts.length) return [];
  const prevRow = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(BACKFILL_KV).first().catch(() => null);
  let prev = null; try { prev = prevRow ? JSON.parse(prevRow.v) : null; } catch { prev = null; }
  const { keep, per_day } = backfillPace(prev, Object.fromEntries(parts.map((p) => [p.id, p.done])), at);
  if (keep) await db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').bind(BACKFILL_KV, JSON.stringify(keep)).run().catch(() => {});
  return parts.map((p) => {
    // Hver periode fylles som timeverdier (én rad per time og stasjon)
    const rowsPer = Number.isFinite(p.days) ? Math.round(p.days * 24) : null;
    return { id: p.id, label: p.label, job: p.job, done: p.done, total: p.total, per_day: per_day[p.id] ?? null,
      rows_per_unit: rowsPer, bytes_per_unit: rowsPer != null && bytesPerRow ? Math.round(rowsPer * bytesPerRow) : null, store: 'd1' };
  });
}

async function detailWithFc(db, s, opts, fc) {
  const d = await detail(db, s, opts);
  return { ...d, jobs: [...d.jobs, ...fcJobs(fc)].slice(0, 40) };
}

/** Sammendraget: bare tilstander og tall, aldri navn på kilder eller stasjoner eller adresser. */
/** Jobbene i varselmodulen (wx-fc, jobs() i FcApi) til detail.jobs. Bare id-er som begynner med fc-, og kjente felt.
 *  De står ikke i jobs, så de endrer ikke tilstanden til Været, men Status sier fra når de stopper eller feiler. */
export function fcJobs(list) {
  if (!Array.isArray(list)) return [];
  const t = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
  return list.filter((j) => j && /^fc-[a-z0-9-]{1,27}$/.test(j.id) && ['ok', 'failed', 'late', 'never'].includes(j.state)).slice(0, 20)
    .map((j) => ({ id: j.id, state: j.state, last_at: t(j.last_at), ok_at: t(j.ok_at), ms: null, n: null,
      every_h: Number.isFinite(j.every_h) && j.every_h > 0 ? j.every_h : null, error: ['tidsfrist', 'feil'].includes(j.error) ? j.error : null, ...fetchOf(j.id) }));
}

export async function snapshot(db, { version = null, at = nowS(), owner = '', fc = [] } = {}) {
  const s = await status(db, at);
  const jobs = Object.fromEntries(s.jobs.map((j) => [j.id, j.state]));
  const api = s.traffic.filter((d) => d.day >= dayOf(at - DAY));
  const sum = (x) => api.reduce((t, d) => t + (d[x] || 0), 0), requests = sum('n');
  const total = s.sources.formats.reduce((t, x) => t + x.total, 0), fresh = s.sources.formats.reduce((t, x) => t + x.fresh, 0);
  const failing = Object.entries(jobs).filter(([id, x]) => (x === 'failed' || x === 'late') && !OUTSIDE_HEALTH.has(id)).length;
  const bad = s.errors.api !== 'ok' || s.sources.state !== 'ok';
  const d = s.days[s.days.length - 1];
  const slo28 = Object.fromEntries(s.slo.map((x) => [x.id, round(x.value)]));
  return {
    schema: STATUS_SCHEMA, service: 'wx', version, at: new Date(at * 1000).toISOString(),
    ok: !failing && !bad, state: failing > 1 || (failing && bad) ? 'down' : failing || bad ? 'degraded' : 'ok',
    jobs,
    sources: total ? { total, fresh } : null,
    api_24h: { requests, errors: sum('errors'), slow: sum('slow'), avg_ms: requests ? Math.round(api.reduce((t, x) => t + x.avg * x.n, 0) / requests) : null },
    slo_28d: { availability: slo28.availability ?? null, latency: slo28.latency ?? null, freshness: slo28.freshness ?? null },
    errors: { api: s.errors.api },
    backup: s.backup ? { state: s.backup.state, age_h: Math.round((at - s.backup.started) / 3600) } : null,
    size: d ? { db_bytes: d.dbBytes ?? null, rows: d.obs ?? null } : null,
    detail: { ...(await detailWithFc(db, s, { at, owner }, fc)),
      backfill: await backfillProgress(db, { at, bytesPerRow: d?.dbBytes && d?.obs ? d.dbBytes / d.obs : null }).catch(() => []),
      // Kall og tokens i «Dagen forklart» og bildevurderingen, til KI-kostnaden i Status
      ai: await aiUsage(db, at * 1000).catch(() => []) },
  };
}

/**
 * Sender sammendraget til den felles statussiden over service binding (env.STATUS, RPC report). Uten binding sendes
 * ingenting. Sendingen har egen frist og kjøres som egen jobb, så en feil der aldri stopper innsamlingen eller API-et.
 */
export async function sendStatus(env, { version = null, at = nowS(), timeoutMs = 10e3 } = {}) {
  if (!env.STATUS?.report) return { skipped: 'ingen binding' };
  // Jobbene i varselmodulen, med kort frist: svarer den ikke, sendes rapporten uten dem
  let fc = [];
  if (env.FC?.jobs) {
    let t;
    fc = await Promise.race([env.FC.jobs(), new Promise((ok) => { t = setTimeout(() => ok([]), 3000); })]).catch(() => []).finally(() => clearTimeout(t));
  }
  const snap = await snapshot(env.WX_DB, { version, at, owner: env.OWNER_EMAIL, fc });
  let timer, r;
  try {
    r = await Promise.race([env.STATUS.report(snap), new Promise((_, no) => { timer = setTimeout(() => no(new Error('tidsavbrudd')), timeoutMs); })]);
  } finally { clearTimeout(timer); }
  // Bare { ok: true } betyr at Status har godtatt og lagret rapporten. Et avslag eller et tomt svar er en feil i jobben.
  if (r?.ok !== true) throw new Error(r?.ok === false ? `avvist: ${String(r.error || 'ukjent').slice(0, 80)}` : 'ingen kvittering');
  return { sent: true, state: snap.state };
}
