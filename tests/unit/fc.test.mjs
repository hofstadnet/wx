// Varselmodulen (fc/): henting fra arkivet, kvoten, treffsikkerheten og kontrakten. Oppdiktede stasjoner og svar,
// ingen nettverk.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { requestUrl, parseRuns, weight, LEADS, VARS, H0, NH } from '../../fc/src/modelapi.js';
import { syncPoints, collect, plan, START, addDays, quotaKind } from '../../fc/src/collect.js';
import { verify, score, angle, recheckNoObs, RECHECK_DAYS } from '../../fc/src/verify.js';
import { toHours, toVerify, cloudbase } from '../../fc/src/contract.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const load = (n) => JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url)));
const fcSchema = ajv.compile(load('forecast')), verifySchema = ajv.compile(load('verify'));
const NOW = Date.UTC(2026, 6, 30, 12);
const M = ['m_one', 'm_two'];

/** Svar fra arkivet for dagene: vind 3 + lead, retning 200, temperatur 10. */
function runs(from, to, models = M) {
  const time = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) for (let h = 0; h < 24; h++) time.push(new Date(t + h * 36e5).toISOString().slice(0, 16));
  const hourly = { time };
  for (const m of models) for (const l of LEADS) for (const [v] of VARS) {
    const val = { wind_speed_10m: 3 + l, wind_gusts_10m: 6, wind_direction_10m: 200, temperature_2m: 10, dew_point_2m: 6, cloud_cover_low: 20, precipitation: 0 }[v];
    hourly[`${l ? `${v}_previous_day${l}` : v}_${m}`] = time.map(() => val);
  }
  return { hourly };
}
const env = async (stations, extra = {}) => {
  const db = await memoryD1(); await ensureSchema(db);
  return { FC_DB: db, FC_MODELS: M.join(','), WX: { stations: async () => stations, hours: async () => ({}) }, ...extra };
};
const ST = [
  { id: 'test-1', lat: 61.1, lon: 10.2, elevation_m: 800, visibility: 'all' },
  { id: 'test-2', lat: 61.2, lon: 10.3, elevation_m: null, visibility: 'all' },
  { id: 'test-privat', lat: 61.3, lon: 10.4, elevation_m: 900, visibility: 'owner' },
  { id: 'uten-pos', lat: null, lon: null, visibility: 'all' },
];

test('adressen har bare koordinater, høyde og feltene', () => {
  const u = new URL(requestUrl({ lat: 61.12346, lon: 10.2, elevation_m: 812.4 }, '2026-07-01', '2026-07-14', M));
  assert.equal(u.hostname, 'runs.example.invalid');
  assert.equal(u.searchParams.get('latitude'), '61.1235');
  assert.equal(u.searchParams.get('elevation'), '812');
  assert.equal(u.searchParams.get('timezone'), 'GMT');
  assert.ok(u.searchParams.get('hourly').includes('wind_speed_10m_previous_day3'));
  assert.deepEqual([...u.searchParams.keys()].sort(), ['elevation', 'end_date', 'hourly', 'latitude', 'longitude', 'models', 'start_date', 'timezone', 'wind_speed_unit']);
  assert.equal(weight(14, M), 6);
  assert.equal(weight(15, M), 12);
});

test('svaret blir én rad per modell, dag og ledetid, bare timene som lagres', () => {
  const rows = parseRuns(runs('2026-07-01', '2026-07-02'), M);
  assert.equal(rows.length, 2 * 2 * LEADS.length);
  const r = rows.find((x) => x.model === 'm_two' && x.lead_d === 2 && x.date === '2026-07-02');
  assert.equal(r.data.h0, H0);
  assert.equal(r.data.w.length, NH);
  assert.equal(r.data.w[0], 5);
  assert.equal(r.data.d[0], 200);
  // En modell uten data (tom for lengre ledetid) gir ingen rad
  const j = runs('2026-07-01', '2026-07-01');
  j.hourly.wind_speed_10m_previous_day3_m_one = j.hourly.time.map(() => null);
  assert.equal(parseRuns(j, M).filter((x) => x.model === 'm_one' && x.lead_d === 3).length, 0);
  assert.deepEqual(parseRuns(null, M), []);
});

test('stedene er de åpne stasjonene med posisjon', async () => {
  const e = await env(ST);
  const r = await syncPoints(e, NOW);
  assert.deepEqual(r, { stations: 2, takeoffs: 0, active: 2, flylogg: false });
  const { results } = await e.FC_DB.prepare('SELECT id FROM fc_points ORDER BY id').all();
  assert.deepEqual(results.map((x) => x.id), ['test-1', 'test-2']);
  e.WX.stations = async () => ST.slice(0, 1);
  assert.equal((await syncPoints(e, NOW)).active, 1);
});

test('innsamlingen henter framover, så bakover, og lagrer et varsel bare én gang', async () => {
  const e = await env(ST.slice(0, 1));
  await syncPoints(e, NOW);
  const calls = [];
  const fetcher = async (url) => {
    const q = new URL(url).searchParams;
    calls.push(q.get('start_date') + '..' + q.get('end_date'));
    return new Response(JSON.stringify(runs(q.get('start_date'), q.get('end_date'))), { status: 200 });
  };
  const r = await collect(e, { now: NOW, fetcher, calls: 2 });
  assert.deepEqual(calls, ['2026-07-23..2026-07-29', '2026-07-09..2026-07-22']);
  assert.equal(r.calls, 2);
  // Framover også den samlede modellen: én rad per dag og ledetid
  assert.equal(r.rows, (7 + 14) * 2 * LEADS.length + 7 * LEADS.length);
  assert.equal((await e.FC_DB.prepare("SELECT COUNT(*) AS n FROM fc_day WHERE model = 'samlet'").first()).n, 7 * LEADS.length);
  const p = await e.FC_DB.prepare('SELECT done_to, back_to FROM fc_points').first();
  assert.deepEqual(p, { done_to: '2026-07-29', back_to: '2026-07-09' });
  // Neste uke: framover fra der det slapp
  const later = NOW + 7 * 864e5;
  const w = await plan(e.FC_DB, later, 5);
  assert.equal(w[0].dir, 'fwd');
  assert.equal(w[0].from, '2026-07-30');
  // Et varsel som alt er lagret, overskrives ikke
  await e.FC_DB.prepare("UPDATE fc_day SET data = '{\"h0\":4,\"w\":[99]}' WHERE date = '2026-07-25'").run();
  await e.FC_DB.prepare("UPDATE fc_points SET done_to = '2026-07-20'").run();
  await collect(e, { now: later, fetcher, calls: 1 });
  const kept = await e.FC_DB.prepare("SELECT data FROM fc_day WHERE date = '2026-07-25' LIMIT 1").first();
  assert.equal(JSON.parse(kept.data).w[0], 99);
});

test('kvoten stopper hentingen, og «limit exceeded» stopper til neste time', async () => {
  const e = await env(ST.slice(0, 2), { FC_BUDGET: '7' });
  await syncPoints(e, NOW);
  let n = 0;
  const ok = async (url) => { n++; const q = new URL(url).searchParams; return new Response(JSON.stringify(runs(q.get('start_date'), q.get('end_date')))); };
  const r = await collect(e, { now: NOW, fetcher: ok, calls: 10 });
  assert.equal(n, 1);
  assert.equal(r.used, 6);
  const e2 = await env(ST.slice(0, 2));
  await syncPoints(e2, NOW);
  let m = 0;
  const limited = async () => { m++; return new Response('{"reason":"Hourly API request limit exceeded","error":true}', { status: 429 }); };
  const r2 = await collect(e2, { now: NOW, fetcher: limited, calls: 10 });
  assert.equal(m, 1);
  assert.equal(r2.rows, 0);
  const p = await e2.FC_DB.prepare("SELECT done_to FROM fc_points WHERE id = 'test-1'").first();
  assert.equal(p.done_to, addDays('2026-07-30', -8), 'ingenting merket som hentet');
  // Venter en time, ikke resten av døgnet, og avvist kall teller ikke i kvoten
  assert.equal(r2.used, 0);
  assert.equal((await collect(e2, { now: NOW + 30 * 60e3, fetcher: limited, calls: 10 })).paused, true);
  assert.equal(m, 1);
  await collect(e2, { now: NOW + 61 * 60e3, fetcher: limited, calls: 10 });
  assert.equal(m, 2, 'prøver igjen etter en time');
  // Døgngrensen venter til neste døgn (UTC), minuttgrensen bare til neste kjøring
  assert.equal(quotaKind('Daily API request limit exceeded'), 'day');
  assert.equal(quotaKind('Minutely API request limit exceeded'), 'minute');
  const e3 = await env(ST.slice(0, 2));
  await syncPoints(e3, NOW);
  let k = 0;
  const minute = async () => { k++; return new Response('{"reason":"Minutely API request limit exceeded"}', { status: 429 }); };
  await collect(e3, { now: NOW, fetcher: minute, calls: 10 });
  await collect(e3, { now: NOW + 60e3, fetcher: minute, calls: 10 });
  assert.equal(k, 2, 'ingen pause etter minuttgrensen');
  const daily = async () => { k++; return new Response('{"reason":"Daily API request limit exceeded"}', { status: 429 }); };
  await collect(e3, { now: NOW + 120e3, fetcher: daily, calls: 10 });
  assert.equal((await collect(e3, { now: NOW + 5 * 3600e3, fetcher: daily, calls: 10 })).paused, true);
  assert.equal(k, 3);
});

test('én kjøring bruker høyst RUN_WEIGHT av kvoten', async () => {
  const e = await env(ST.slice(0, 2), { FC_RUN_WEIGHT: '7' });
  await syncPoints(e, NOW);
  let n = 0;
  const ok = async (url) => { n++; const q = new URL(url).searchParams; return new Response(JSON.stringify(runs(q.get('start_date'), q.get('end_date')))); };
  await collect(e, { now: NOW, fetcher: ok, calls: 10 });
  assert.equal(n, 1, 'ett kall koster 6, to ville vært 12');
});

test('bakover stopper ved starten av arkivet', async () => {
  const e = await env(ST.slice(0, 1));
  await syncPoints(e, NOW);
  await e.FC_DB.prepare('UPDATE fc_points SET done_to = ?1, back_to = ?2').bind('2026-07-29', addDays(START, 3)).run();
  const w = await plan(e.FC_DB, NOW, 5);
  assert.deepEqual(w.map((x) => [x.dir, x.from, x.to]), [['back', START, addDays(START, 2)]]);
  await e.FC_DB.prepare('UPDATE fc_points SET back_to = ?1').bind(START).run();
  assert.deepEqual(await plan(e.FC_DB, NOW, 5), []);
});

test('treffsikkerheten sammenligner med timen før, og retning bare i vind', () => {
  assert.equal(angle(350, 10), 20);
  assert.equal(angle(90, 270), 180);
  const date = '2026-07-01', t0 = Date.parse(date + 'T00:00:00Z') / 1000;
  const data = { h0: 4, w: [5, 5], g: [8, null], t: [10, 10], d: [200, 200] };
  const by = new Map([
    [t0 + 3 * 3600, { wind_ms: 4, gust_ms: 9, temp_c: 11, dir_deg: 260 }], // timen før kl. 04
    [t0 + 4 * 3600, { wind_ms: 1, gust_ms: null, temp_c: 9, dir_deg: 0 }], // for lite vind for retning
  ]);
  const s = score(data, by, date);
  assert.deepEqual(s.wind, { n: 2, se: 5, sae: 5, sse: 17, hit: 0 });
  assert.deepEqual(s.gust, { n: 1, se: -1, sae: 1, sse: 1, hit: 0 });
  assert.equal(s.temp.se, 0);
  assert.deepEqual(s.dir, { n: 1, se: 0, sae: 60, sse: 3600, hit: 0 });
});

test('jobben for treffsikkerheten venter på målingene og legger sammen per måned', async () => {
  const e = await env(ST.slice(0, 1));
  await syncPoints(e, NOW);
  const fetcher = async (url) => { const q = new URL(url).searchParams; return new Response(JSON.stringify(runs(q.get('start_date'), q.get('end_date')))); };
  await collect(e, { now: NOW, fetcher, calls: 1 });
  const asked = [];
  e.WX.hours = async (ids, from, to) => {
    asked.push([ids, from, to]);
    const out = {};
    for (const id of ids) {
      out[id] = [];
      for (let t = from; t < to; t += 3600) out[id].push({ station: id, time: new Date(t * 1000).toISOString().replace('.000Z', 'Z'), wind_ms: 4, gust_ms: 6, temp_c: 10, dir_deg: 190 });
    }
    return out;
  };
  const r = await verify(e, { now: NOW });
  // 23.–28. juli er gamle nok, 29. venter
  assert.equal(r.days, 6 * 3 * LEADS.length, 'to modeller og den samlede');
  assert.equal(asked.length, 1);
  assert.ok(asked[0][2] - asked[0][1] <= 366 * 86400);
  const row = await e.FC_DB.prepare("SELECT n, se FROM fc_verify WHERE point = 'test-1' AND model = 'm_one' AND lead_d = 1 AND var = 'wind'").first();
  assert.equal(row.n, 6 * NH);
  assert.equal(Math.round(row.se), 0, 'vind 4 i varselet med ledetid 1 mot 4 målt');
  assert.equal((await verify(e, { now: NOW })).days, 0, 'ikke sjekket to ganger');
  const v = toVerify('test-1', (await e.FC_DB.prepare('SELECT model, lead_d, var, month, n, se, sae, sse, hit FROM fc_verify').all()).results);
  for (const x of v) assert.ok(verifySchema(x), JSON.stringify(verifySchema.errors));
  const dir = v.find((x) => x.var === 'dir' && x.model === 'm-one' && x.lead_d === 0);
  assert.equal(dir.hit_pct, 100);
  assert.equal(dir.bias, null);
});

test('timene ut følger kontrakten, med skybase fra høyden', () => {
  const [r] = parseRuns(runs('2026-07-01', '2026-07-01'), M).filter((x) => x.lead_d === 2);
  const hours = toHours({ id: 'test-1', lat: 61.1, lon: 10.2, elevation_m: 800 }, r);
  assert.equal(hours.length, NH);
  for (const h of hours) assert.ok(fcSchema(h), JSON.stringify(fcSchema.errors));
  assert.equal(hours[0].valid, '2026-07-01T04:00:00Z');
  assert.equal(hours[0].issued, '2026-06-29T04:00:00Z');
  assert.equal(hours[0].cloudbase_m, 1300);
  assert.equal(cloudbase(5, 6, 100), 100);
  assert.equal(cloudbase(5, 1, null), null);
});

test('treffsikkerheten tar høyst 40 dager per kjøring, og et avvist kall stopper ikke resten', async () => {
  const e = await env(ST.slice(0, 2));
  await syncPoints(e, NOW);
  const data = JSON.stringify({ h0: 4, w: [3], g: [5], t: [9], d: [200] });
  for (const p of ['test-1', 'test-2']) for (let i = 0; i < 60; i++) {
    await e.FC_DB.prepare("INSERT INTO fc_day (point, model, date, lead_d, data, at) VALUES (?1, 'm_one', ?2, 1, ?3, 0)").bind(p, addDays('2026-05-01', i), data).run();
  }
  const asked = [];
  e.WX.hours = async (ids, from, to) => {
    asked.push(ids.length * Math.ceil((to - from) / 3600));
    if (asked.length === 1) { const err = new RangeError('for mange'); throw err; }
    return Object.fromEntries(ids.map((id) => [id, [{ time: '2026-05-01T04:00:00Z', wind_ms: 3, gust_ms: 5, temp_c: 9, dir_deg: 200 }]]));
  };
  const r = await verify(e, { now: NOW });
  assert.equal(r.days, 80);
  assert.ok(asked[0] <= 50000);
  const left = await e.FC_DB.prepare('SELECT COUNT(*) AS n FROM fc_day WHERE verified = 0').first();
  assert.equal(left.n, 120 - 0, 'avvist kall: ingenting merket');
  await verify(e, { now: NOW });
  const after = await e.FC_DB.prepare("SELECT COUNT(*) AS n FROM fc_day WHERE verified > 0 AND date < '2026-06-10'").first();
  assert.equal(after.n, 80);
});

test('over grensen for steder blir startsteder og fjell med, i samme rekkefølge hver gang', async () => {
  const many = Array.from({ length: 450 }, (_, i) => ({ id: `s-${String(i).padStart(3, '0')}`, lat: 61, lon: 10, visibility: 'all', site: i === 449 ? 'takeoff' : null, kind: 'official' }));
  const e = await env(many);
  await syncPoints(e, NOW);
  const on = (await e.FC_DB.prepare('SELECT id FROM fc_points WHERE active = 1 ORDER BY id').all()).results.map((x) => x.id);
  assert.equal(on.length, 400);
  assert.ok(on.includes('s-449'));
  e.WX.stations = async () => [...many].reverse();
  await syncPoints(e, NOW);
  const again = (await e.FC_DB.prepare('SELECT id FROM fc_points WHERE active = 1 ORDER BY id').all()).results.map((x) => x.id);
  assert.deepEqual(again, on);
});

// ---------- Varselet framover ----------
import { ahead, FRESH_S } from '../../fc/src/ahead.js';
import { parseAhead, aheadUrl } from '../../fc/src/modelapi.js';

function aheadJson(models = M, wind = 4) {
  const time = [];
  for (let h = 0; h < 96; h++) time.push(new Date(Date.UTC(2026, 6, 29) + h * 36e5).toISOString().slice(0, 16));
  const hourly = { time };
  for (const m of models) for (const [v] of VARS) hourly[`${v}_${m}`] = time.map(() => ({ wind_speed_10m: wind, wind_direction_10m: 250, temperature_2m: 9, dew_point_2m: 5 }[v] ?? 1));
  return { hourly };
}

test('varselet framover: adresse og svar', () => {
  const u = new URL(aheadUrl({ lat: 61.1, lon: 10.2, elevation_m: 800 }, M));
  assert.equal(u.hostname, 'forecast.example.invalid');
  assert.equal(u.searchParams.get('past_days'), '1');
  const d = parseAhead(aheadJson(), M);
  assert.equal(d.time[0], '2026-07-29T00:00:00Z');
  assert.deepEqual(Object.keys(d.models), M);
  assert.equal(d.models.m_two.w[5], 4);
});

test('varselet framover lagres en time, har egen kvote og gir ingenting for ukjente stasjoner', async () => {
  const e = await env(ST, { FC_AHEAD_BUDGET: '2' });
  await syncPoints(e, NOW);
  let n = 0;
  const fetcher = async () => { n++; return new Response(JSON.stringify(aheadJson())); };
  const h = await ahead(e, 'test-1', { now: NOW, fetcher });
  assert.equal(h.length, 96 * 2);
  for (const x of h.slice(0, 3)) assert.ok(fcSchema(x), JSON.stringify(fcSchema.errors));
  assert.equal(h[0].cloudbase_m, 1300);
  await ahead(e, 'test-1', { now: NOW + 60e3, fetcher });
  assert.equal(n, 1, 'fra lageret');
  // Kvoten (2) er brukt: siste lagrede varsel vises
  const later = await ahead(e, 'test-1', { now: NOW + (FRESH_S + 60) * 1000, fetcher });
  assert.equal(n, 1);
  assert.equal(later.length, 96 * 2);
  assert.deepEqual(await ahead(e, 'test-privat', { now: NOW, fetcher }), []);
  assert.deepEqual(await ahead(e, 'finnes-ikke', { now: NOW, fetcher }), []);
  // Feil hos kilden: tomt, ingen unntak
  const e2 = await env(ST);
  await syncPoints(e2, NOW);
  assert.deepEqual(await ahead(e2, 'test-1', { now: NOW, fetcher: async () => new Response('x', { status: 500 }) }), []);
});

// ---------- Flyværet ----------
import { sectorFit, hourFit, rateSite, buildOutlook, readOutlook, osloOf, biasOf, sunTimes, daylit, CIVIL_DEG, meanDir, harsher, LIMITS } from '../../fc/src/outlook.js';
import { rankPoints } from '../../fc/src/collect.js';
const outlookSchema = ajv.compile(load('outlook'));

test('utvalget: startsteder, så målere nær dem, så fjell, veistasjoner sist', () => {
  const s = (id, o) => ({ id, lat: 61, lon: 10, elevation_m: 100, kind: 'official', site: null, ...o });
  const r = rankPoints([s('vei', { kind: 'road', elevation_m: 900 }), s('lav', { lat: 63 }), s('fjell', { lat: 62, elevation_m: 900 }),
    s('naer', { lat: 61.05 }), s('start', { site: 'takeoff', elevation_m: 500 })]);
  assert.deepEqual(r.map((x) => x.id), ['start', 'naer', 'fjell', 'lav', 'vei']);
});

test('sektor og time', () => {
  const sectors = [{ from: 200, to: 280, quality: 'good' }, { from: 330, to: 20, quality: 'marginal' }];
  assert.equal(sectorFit(240, sectors), 1);
  assert.equal(sectorFit(10, sectors), 0.5);
  assert.equal(sectorFit(100, sectors), 0);
  const p = { sectors, elevation: 500 };
  assert.deepEqual(hourFit({ wind_ms: 3, gust_ms: 5, dir_deg: 240, precip_mm: 0, cloudbase_m: 1500 }, p), { ok: 1, why: [], soft: [] });
  assert.deepEqual(hourFit({ wind_ms: 8, gust_ms: 12, dir_deg: 100, precip_mm: 1, cloudbase_m: 600 }, p).why, ['wind', 'gust', 'rain', 'base', 'dir']);
  assert.equal(osloOf(Date.UTC(2026, 6, 1, 22)).date, '2026-07-02');
  assert.equal(osloOf(Date.UTC(2026, 0, 1, 9)).hour, 10);
});

// Beslutning 0024: svak vind fra feil kant var grunnen på de fleste fløyne dagene regelen sa nei til
test('svak vind utenfor sektoren teller halvt, aldri helt, og sterkere vind fra feil kant stopper', () => {
  const p = { sectors: [{ from: 200, to: 280, quality: 'good' }], elevation: 500 };
  const h = (w) => hourFit({ wind_ms: w, gust_ms: w + 1, dir_deg: 100, precip_mm: 0, cloudbase_m: 1500 }, p);
  assert.equal(LIMITS.LIGHT_MS, 3);
  assert.deepEqual(h(0.5), { ok: 0.5, why: [], soft: ['dir'] });
  assert.deepEqual(h(3), { ok: 0.5, why: [], soft: ['dir'] }, '3 m/s er med');
  assert.deepEqual([h(3.1).ok, h(3.1).why], [0, ['dir']], 'over 3 m/s stopper som før');
  // Andre grenser gjelder fortsatt: svak vind fra feil kant med regn stopper
  assert.equal(hourFit({ wind_ms: 1, gust_ms: 2, dir_deg: 100, precip_mm: 1, cloudbase_m: 1500 }, p).ok, 0);
  // Innenfor sektoren er svak vind som før
  assert.equal(hourFit({ wind_ms: 1, gust_ms: 2, dir_deg: 240, precip_mm: 0, cloudbase_m: 1500 }, p).ok, 1);
});

test('manglende kast, nedbør, skybase eller retning gir ukjent, aldri innenfor grensene', () => {
  const p = { sectors: [{ from: 200, to: 280, quality: 'good' }], elevation: 500 };
  const full = { wind_ms: 3, gust_ms: 5, dir_deg: 240, precip_mm: 0, cloudbase_m: 1500 };
  for (const k of ['gust_ms', 'precip_mm', 'cloudbase_m', 'dir_deg', 'wind_ms']) {
    const f = hourFit({ ...full, [k]: null }, p);
    assert.equal(f.ok, 0, k);
    assert.ok(f.why.includes('unknown'), k);
  }
  assert.ok(hourFit(full, { sectors: p.sectors, elevation: null }).why.includes('unknown'), 'ukjent høyde');
});

test('kastgrensene: høyst 8 m/s, opp til 10 teller halvt, og høyst 6 over snittet', () => {
  const p = { sectors: [{ from: 200, to: 280, quality: 'good' }], elevation: 500 };
  const h = (w, g) => hourFit({ wind_ms: w, gust_ms: g, dir_deg: 240, precip_mm: 0, cloudbase_m: 1500 }, p);
  assert.equal(LIMITS.GUST_MAX, 8);
  assert.equal(LIMITS.GUST_HARD, 10);
  assert.equal(LIMITS.GUST_SPREAD, 6);
  assert.equal(h(3, 8.1).ok, 0.5, '8,1 m/s kast teller halvt');
  assert.deepEqual(h(3, 8.1).soft, ['gust']);
  assert.deepEqual(h(3, 10.1).why, ['gust'], 'over 10 m/s stopper');
  assert.equal(h(2, 7.5).ok, 1, '5,5 over snittet er innenfor');
  assert.deepEqual(h(1, 7.5).why, ['gust'], '6,5 over snittet stopper');
  assert.equal(h(3, 6).ok, 1);
});

test('soloppgang og solnedgang, mørketid og midnattssol', () => {
  const t = sunTimes(63.4, 10.4, '2026-12-25'); // Trondheim: opp ~10:02, ned ~14:33 norsk tid
  assert.ok(Math.abs(t.rise - Date.UTC(2026, 11, 25, 9, 2)) < 5 * 60e3);
  assert.ok(Math.abs(t.set - Date.UTC(2026, 11, 25, 13, 33)) < 5 * 60e3);
  assert.deepEqual(sunTimes(69.6, 18.9, '2026-12-25'), { night: true });
  assert.deepEqual(sunTimes(69.6, 18.9, '2026-06-21'), { day: true });
  assert.equal(daylit(Date.UTC(2026, 11, 25, 13), t), true, '13–14 norsk tid');
  assert.equal(daylit(Date.UTC(2026, 11, 25, 14), t), false, '14–15 norsk tid: sola går ned 14:33');
});

test('i mørketida vurderes timene midt på dagen med sola over −6°, merket som skumring', () => {
  // Harstad 29.12.: sola står ikke opp, men borgerlig tussmørke varer et par timer rundt kl. 12
  assert.deepEqual(sunTimes(68.8, 16.4, '2026-12-29'), { night: true });
  const civil = sunTimes(68.8, 16.4, '2026-12-29', CIVIL_DEG);
  assert.ok(civil.rise < Date.UTC(2026, 11, 29, 10, 0) && civil.set > Date.UTC(2026, 11, 29, 12, 0), 'lyst 11–13 norsk tid');
  const site = { ...SITE, lat: 68.8, lon: 16.4 };
  const now = Date.UTC(2026, 11, 28, 20);
  const d = rateSite(site, fcHours(now), {}, now).find((x) => x.date === '2026-12-29');
  assert.ok(d.hours_n >= 1 && d.score != null);
  assert.equal(d.twilight, true);
  // Lenger nord, uten noe lys å fly i: mørketid som før
  const far = rateSite({ ...SITE, lat: 78.2, lon: 15.6 }, fcHours(now), {}, now).find((x) => x.date === '2026-12-29');
  assert.equal(far.score, null);
  assert.equal(far.reason, 'dark');
  // Om sommeren er det ingen skumring blant timene
  const summer = Date.UTC(2026, 6, 1, 4);
  assert.equal(rateSite(SITE, fcHours(summer), {}, summer)[0].twilight, undefined);
});

test('vindretningen er vektorsnitt: 350° og 10° gir nord', () => {
  assert.equal(meanDir([350, 10]), 0);
  assert.equal(meanDir([340, 350, 10, 20]), 0);
  assert.equal(meanDir([90, 270]), null);
});

test('rettingen gjør bare varselet strengere', () => {
  assert.equal(harsher(4, 3), 4, 'modellen har varslet for mye: ingenting trekkes fra');
  assert.equal(harsher(4, -2), 6, 'modellen har varslet for lite: legges til');
  assert.equal(harsher(null, -2), null);
});

function fcHours(now, { wind = 4, gust = 6, dir = 240, model = ['modell-b', 'modell-a'], from = now } = {}) {
  const out = [], h0 = from - (from % 3600e3);
  for (let t = h0; t < h0 + 96 * 3600e3; t += 3600e3) for (const m of model) {
    out.push({ model: m, valid: new Date(t).toISOString(), wind_ms: typeof wind === 'function' ? wind(m) : wind, gust_ms: typeof gust === 'function' ? gust(m) : gust, dir_deg: dir, precip_mm: 0, cloudbase_m: 2000 });
  }
  return out;
}
const SITE = { lat: 61, lon: 10, sectors: [{ from: 200, to: 280, quality: 'good' }], elevation_m: 500 };

test('dagene for et startsted er tre etterfølgende datoer i norsk tid, også når sommertida begynner eller slutter', () => {
  // Kvelden 28. mars 2026 (natta til sommertid, 23 timer) og tidlig 25. oktober 2026 (natta til vintertid, 25 timer)
  for (const [now, want] of [[Date.UTC(2026, 2, 28, 22, 30), ['2026-03-28', '2026-03-29', '2026-03-30']],
    [Date.UTC(2026, 9, 24, 22, 30), ['2026-10-25', '2026-10-26', '2026-10-27']]]) {
    assert.deepEqual(rateSite(SITE, fcHours(now), {}, now).map((x) => x.date), want);
  }
});

test('dagene for et startsted: andel timer innenfor grensene, enighet og beste vindu', () => {
  const now = Date.UTC(2026, 6, 1, 4); // 06 norsk tid
  const d = rateSite(SITE, fcHours(now), {}, now);
  assert.equal(d.length, 3);
  assert.equal(d[0].date, '2026-07-01');
  assert.equal(d[0].score, 100);
  assert.equal(d[0].agree, 2);
  assert.equal(d[0].hours_n, 9);
  assert.deepEqual(d[0].best, [10, 18]);
  const hrs = fcHours(now, { wind: (m) => (m === 'modell-a' ? 8 : 4) });
  assert.equal(rateSite(SITE, hrs, {}, now)[0].score, 50);
  assert.equal(rateSite(SITE, hrs, {}, now)[0].agree, 1);
  assert.deepEqual(rateSite(SITE, hrs, {}, now)[0].yes, ['modell-b']);
  const wrong = rateSite(SITE, fcHours(now, { dir: 90 }), {}, now)[0];
  assert.equal(wrong.score, 0);
  assert.equal(wrong.reason, 'dir');
  assert.deepEqual(biasOf([{ model: 'modell-a', lead_d: 0, var: 'wind', n: 200, se: 300 }, { model: 'modell-c', lead_d: 0, var: 'wind', n: 10, se: 30 }]), { 'modell-a': { 0: { wind: 1.5 } } });
});

test('rettingen gjør aldri varselet mildere, men kan gjøre det strengere', () => {
  const now = Date.UTC(2026, 6, 1, 4);
  const hrs = fcHours(now, { wind: (m) => (m === 'modell-a' ? 8 : 4) });
  // modell-a har varslet 3 m/s for mye her før: vi trekker likevel ikke fra
  const milder = rateSite(SITE, hrs, { 'modell-a': { 0: { wind: 3, gust: 3 } } }, now)[0];
  assert.equal(milder.score, 50);
  assert.equal(milder.corrected, false);
  // modell-b har varslet 3 m/s for lite: 4 blir 7, over grensen
  const harder = rateSite(SITE, hrs, { 'modell-b': { 0: { wind: -3 } } }, now)[0];
  assert.equal(harder.score, 0);
  assert.equal(harder.corrected, true);
});

test('timer uten dagslys og timer som har vært, er ikke med', () => {
  // Trondheim 25. desember kl. 15:30 norsk tid: sola er under −6°, i dag har ingen timer igjen
  const site = { ...SITE, lat: 63.4, lon: 10.4 };
  const now = Date.UTC(2026, 11, 25, 14, 30);
  const d = rateSite(site, fcHours(now, { from: now - 12 * 3600e3 }), {}, now);
  assert.equal(d[0].today, true);
  assert.equal(d[0].score, null);
  assert.equal(d[0].reason, 'past');
  // I morgen: timene 09–10 til 14–15 ligger hele mellom sola over −6° (ca. 09:10) og under −6° (ca. 15:25), og de
  // første og siste er skumring
  assert.equal(d[1].hours_n, 6);
  assert.deepEqual(d[1].best, [10, 15]);
  assert.equal(d[1].twilight, true);
  // Kl. 12:30: 13, 14 og 15 er igjen
  const mid = rateSite(site, fcHours(now, { from: now - 12 * 3600e3 }), {}, Date.UTC(2026, 11, 25, 11, 30))[0];
  assert.equal(mid.hours_n, 3);
  // Mørketid uten lys å fly i (Svalbard): ingen timer, ingen poeng
  const dark = rateSite({ ...SITE, lat: 78.2, lon: 15.6 }, fcHours(now, { from: now - 12 * 3600e3 }), {}, now)[1];
  assert.equal(dark.score, null);
  assert.equal(dark.reason, 'dark');
});

test('en modell uten kast får ikke full poengsum', () => {
  const now = Date.UTC(2026, 6, 1, 4);
  const d = rateSite(SITE, fcHours(now, { gust: (m) => (m === 'modell-a' ? null : 6) }), {}, now)[0];
  assert.equal(d.score, 50);
  assert.equal(d.agree, 1);
});

test('flyværet regnes for startsteder med sektorer og følger kontrakten', async () => {
  const now = Date.UTC(2026, 6, 1, 4);
  const st = [...ST.slice(0, 2), { id: 'test-start', name: 'Teststart', lat: 61.4, lon: 10.5, elevation_m: 600, visibility: 'all', site: 'takeoff', sectors: [{ from: 200, to: 280, quality: 'good' }] },
    { id: 'start-uten', name: 'Uten sektor', lat: 61.5, lon: 10.5, elevation_m: 600, visibility: 'all', site: 'takeoff', sectors: null },
    // Fjellstasjon på et startsted (sektorer satt for flyging) tas med; veistasjoner aldri
    { id: 'test-fjell', name: 'Testfjell', lat: 61.6, lon: 10.5, elevation_m: 900, visibility: 'all', site: 'mountain', sectors: [{ from: 200, to: 280, quality: 'good' }] },
    { id: 'test-vei', name: 'Testvei', lat: 61.7, lon: 10.5, elevation_m: 300, visibility: 'all', site: 'road', sectors: [{ from: 200, to: 280, quality: 'good' }] }];
  const e = await env(st);
  // «Uten sektor» står på et startsted i Flylogg og får retningene og navnet derfra
  e.WX.takeoffSectors = async () => [{ id: 'provestart', name: 'Prøvestart', lat: 61.5, lon: 10.5, elevation_m: 620, sectors: [{ from: 200, to: 280, quality: 'good' }] },
    { id: 'ensom', name: 'Ensom start', lat: 61.9, lon: 10.9, elevation_m: 700, sectors: [{ from: 200, to: 280, quality: 'good' }], place: { municipality: 'Testkommune' } }];
  await syncPoints(e, now);
  const time = [];
  for (let h = -24; h < 72; h++) time.push(new Date(now - (now % 3600e3) + h * 3600e3).toISOString().slice(0, 16));
  const hourly = { time };
  for (const m of M) for (const [v] of VARS) hourly[`${v}_${m}`] = time.map(() => ({ wind_speed_10m: 3, wind_gusts_10m: 5, wind_direction_10m: 230, temperature_2m: 12, dew_point_2m: 4, precipitation: 0 }[v] ?? 10));
  const r = await buildOutlook(e, { now, fetcher: async () => new Response(JSON.stringify({ hourly })) });
  assert.equal(r.sites, 4);
  const o = await readOutlook(e.FC_DB);
  assert.ok(outlookSchema(o), JSON.stringify(outlookSchema.errors));
  // Timene og svaret per dag for rutenettet i Flyvær, med samme regel som «Kan det passe nå?»: rolig vind fra sektoren
  // hele dagen kan passe, med timene i DAY_HOURS
  const day = o.sites.find((x) => x.station === 'test-start').days[0];
  assert.equal(day.fit.state, 'yes');
  assert.ok(day.fit_hours.length >= 3 && day.fit_hours.every((h) => h.state === 'yes' && h.hour >= 10 && h.hour <= 18));
  assert.deepEqual(o.sites.map((x) => x.name).sort(), ['Teststart', 'Testfjell', 'Prøvestart', 'Ensom start'].sort());
  const ensom = o.sites.find((x) => x.station === 'to-ensom');
  assert.equal(ensom.kind, 'takeoff');
  assert.equal(ensom.place.municipality, 'Testkommune');
  assert.deepEqual(o.sites.find((x) => x.station === 'start-uten').takeoff, { id: 'provestart', name: 'Prøvestart' });
  assert.equal(o.sites.find((x) => x.name === 'Teststart').days[0].score, 100);
  assert.equal(o.sites[0].days[0].models, 2);
});

// ---------- Oppsettet for modellene (fc/src/models.js) ----------
import { parseConf, publicModels, setModels, resetModels, loadModels, modelName, modelApiId, thermalModels, defaultThermal } from '../../fc/src/models.js';
import { useTestModels, TEST_MODELS, TEST_API } from './models-fixture.mjs';

test('oppsettet for modellene gjøres gyldig, og siden får aldri adressene eller navnene hos leverandøren', () => {
  const c = parseConf([...TEST_MODELS, { id: 'Ugyldig id', api: 'x_y' }, { id: 'ok-id', api: 'ugyldig navn' }], { ...TEST_API, forecast_url: 'http://usikker.example.invalid/' });
  assert.deepEqual(c.models.map((m) => m.id), TEST_MODELS.map((m) => m.id));
  assert.equal(c.api.forecast_url, null, 'bare https');
  setModels(TEST_MODELS, TEST_API);
  assert.equal(modelName('modell_b'), 'modell-b');
  assert.equal(modelName('ukjent_navn'), 'ukjent-navn');
  assert.equal(modelApiId('modell-c'), 'modell_c');
  assert.deepEqual(Object.keys(thermalModels()), ['modell-a', 'modell-b', 'modell-c', 'modell-d']);
  assert.equal(defaultThermal(), 'modell-a');
  const pub = publicModels();
  const valid = ajv.compile(load('models'));
  assert.ok(valid(pub), JSON.stringify(valid.errors));
  assert.ok(!JSON.stringify(pub).includes('example.invalid/v1'), 'ingen adresser til leverandøren');
  assert.ok(!JSON.stringify(pub).includes('modell_'), 'ingen navn hos leverandøren');
  assert.deepEqual(pub.models.map((m) => m.color), [0, 1, 2, 3, 4]);
});

test('uten oppsett i fc_kv hentes ingenting, og oppsettet leses fra fc_kv', async () => {
  resetModels();
  const e = await env(ST, { FC_MODELS: '' });
  await syncPoints(e, NOW);
  const r = await collect(e, { now: NOW, fetcher: async () => { throw new Error('skal ikke kalles'); } });
  assert.deepEqual(r, { skipped: 'mangler oppsett' });
  assert.deepEqual(await ahead(e, 'test-1', { now: NOW, fetcher: async () => { throw new Error('skal ikke kalles'); } }), []);
  resetModels();
  await e.FC_DB.batch([
    e.FC_DB.prepare("INSERT INTO fc_kv (k, v) VALUES ('models', ?)").bind(JSON.stringify(TEST_MODELS)),
    e.FC_DB.prepare("INSERT INTO fc_kv (k, v) VALUES ('model-api', ?)").bind(JSON.stringify(TEST_API)),
  ]);
  const c = await loadModels(e.FC_DB, Date.now());
  assert.equal(c.models.length, TEST_MODELS.length);
  assert.equal(c.api.runs_url, TEST_API.runs_url);
  useTestModels();
});

test('flyværet: to atskilte tidsrom blir ikke til ett', () => {
  const now = Date.UTC(2026, 5, 1, 4); // 06 norsk tid
  const rainy = new Set([Date.UTC(2026, 5, 1, 11), Date.UTC(2026, 5, 1, 12)]); // timene som slutter kl. 13 og 14
  const hrs = fcHours(now, { model: ['modell-a'] }).map((h) => (rainy.has(Date.parse(h.valid)) ? { ...h, precip_mm: 2 } : h));
  const d = rateSite(SITE, hrs, {}, now)[0];
  assert.deepEqual(d.best, [10, 18], 'best spenner fortsatt over hele dagen');
  assert.deepEqual(d.periods, [{ from: '2026-06-01T07:00:00Z', to: '2026-06-01T10:00:00Z' }, { from: '2026-06-01T12:00:00Z', to: '2026-06-01T16:00:00Z' }]);
  // En time som mangler i varselet, deler også tidsrommet
  const gap = fcHours(now, { model: ['modell-a'] }).filter((h) => Date.parse(h.valid) !== Date.UTC(2026, 5, 1, 10));
  assert.equal(rateSite(SITE, gap, {}, now)[0].periods.length, 2);
  // Uenige modeller: bare timer minst halvparten har innenfor, teller
  const split = fcHours(now, { model: ['modell-a', 'modell-b', 'modell-c'], wind: (m) => (m === 'modell-a' ? 4 : 9) });
  assert.deepEqual(rateSite(SITE, split, {}, now)[0].periods, []);
  // Ingen timer innenfor grensene
  assert.deepEqual(rateSite(SITE, fcHours(now, { dir: 90 }), {}, now)[0].periods, []);
});

test('flyværet: tidsrommene følger klokkeomstillingen og midnatt', () => {
  for (const [now, hour] of [[Date.UTC(2026, 2, 29, 3), 7], [Date.UTC(2026, 9, 25, 3), 8]]) { // vår (UTC+2) og høst (UTC+1)
    const d = rateSite(SITE, fcHours(now, { model: ['modell-a'] }), {}, now)[0];
    assert.equal(d.periods.length, 1);
    assert.equal(new Date(d.periods[0].from).getUTCHours(), hour, 'starter kl. 09 norsk tid');
    assert.equal(d.date, new Date(now).toISOString().slice(0, 10));
  }
  // Rett før midnatt: i dag har bare passerte timer, dagene er regnet fra norsk dato
  const late = Date.UTC(2026, 5, 1, 21, 30); // 23:30 norsk tid
  const d = rateSite(SITE, fcHours(late, { model: ['modell-a'], from: late - 18 * 3600e3 }), {}, late);
  assert.equal(d[0].date, '2026-06-01');
  assert.equal(d[0].reason, 'past');
  assert.equal(d[1].date, '2026-06-02');
  assert.equal(d[1].periods.length, 1);
});

test('dager uten målinger sjekkes igjen bare de siste ukene, ikke hele arkivet hver uke', async () => {
  const e = await env(ST.slice(0, 1));
  const now = Date.parse('2026-12-28T05:00:00Z');
  const ins = (date, v) => e.FC_DB.prepare('INSERT INTO fc_day (point, model, date, lead_d, data, at, verified) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('p-1', 'm', date, 1, '{}', 0, v).run();
  await ins('2026-12-20', 2); await ins('2026-11-01', 2); await ins('2025-06-01', 2); await ins('2026-12-21', 1);
  assert.equal(RECHECK_DAYS, 45);
  assert.equal(await recheckNoObs(e.FC_DB, now), 1);
  const rows = (await e.FC_DB.prepare('SELECT date, verified FROM fc_day ORDER BY date').all()).results;
  assert.deepEqual(rows.map((r) => [r.date, r.verified]), [['2025-06-01', 2], ['2026-11-01', 2], ['2026-12-20', 0], ['2026-12-21', 1]]);
});

test('stasjonen på et startsted i Flylogg får retningene derfra, bare den nærmeste, og ikke veistasjoner', async () => {
  const { onTakeoff } = await import('../../fc/src/collect.js');
  const sec = [{ from: 67.5, to: 202.5, quality: 'good' }];
  const list = [
    { id: 'a', lat: 61, lon: 10, elevation_m: 800 },
    { id: 'b', lat: 61.001, lon: 10, elevation_m: 800 },
    { id: 'vei', lat: 61, lon: 10, kind: 'road' },
    { id: 'eget', lat: 62, lon: 10, sectors: [{ from: 0, to: 90, quality: 'good' }] },
    { id: 'dal', lat: 63, lon: 10, elevation_m: 100 },
  ];
  const tk = onTakeoff(list, [
    { id: 'provelia', name: 'Prøvelia', lat: 61, lon: 10, elevation_m: 810, sectors: sec },
    { id: 'egetsted', name: 'Eget sted', lat: 62.001, lon: 10, sectors: sec },
    { id: 'hoyt', name: 'Høyt', lat: 63, lon: 10, elevation_m: 900, sectors: sec },
    { id: 'tomt', name: 'Tomt', lat: 61, lon: 10, sectors: [] },
  ]);
  assert.deepEqual([...tk.entries()], [
    ['a', { id: 'provelia', name: 'Prøvelia', sectors: sec }],
    ['eget', { id: 'egetsted', name: 'Eget sted', sectors: null }],
  ]);
  assert.equal(onTakeoff(list, null).size, 0);
});

test('stedene får sektorene og navnet til startstedet over wx', async () => {
  const sec = [{ from: 67.5, to: 202.5, quality: 'good' }];
  const e = await env([{ ...ST[0], site: 'mountain', sectors: undefined }]);
  e.WX.takeoffSectors = async () => [{ id: 'provelia', name: 'Prøvelia', lat: ST[0].lat, lon: ST[0].lon, elevation_m: null, sectors: sec }];
  await syncPoints(e, NOW);
  const p = await e.FC_DB.prepare('SELECT sectors, takeoff, takeoff_name FROM fc_points').first();
  assert.deepEqual({ ...p, sectors: JSON.parse(p.sectors) }, { sectors: sec, takeoff: 'provelia', takeoff_name: 'Prøvelia' });
  // Uten svar fra Flylogg som før
  e.WX.takeoffSectors = async () => { throw new Error('nede'); };
  await syncPoints(e, NOW);
  assert.equal((await e.FC_DB.prepare('SELECT takeoff FROM fc_points').first()).takeoff, null);
});

test('startsteder uten stasjon på starten blir egne punkter til flyværet, uten arkiv', async () => {
  const sec = [{ from: 67.5, to: 202.5, quality: 'good' }];
  const e = await env([{ ...ST[0], site: 'mountain' }]);
  e.WX.takeoffSectors = async () => [
    { id: 'provelia', name: 'Prøvelia', lat: ST[0].lat, lon: ST[0].lon, elevation_m: null, sectors: sec },
    { id: 'fjernt', name: 'Fjernt', lat: 62.5, lon: 11.5, elevation_m: 700, sectors: sec, place: { county: 'Testfylke', municipality: 'Testkommune' } },
    { id: 'uten', name: 'Uten retninger', lat: 63, lon: 11, sectors: [] },
  ];
  const r = await syncPoints(e, NOW);
  assert.equal(r.takeoffs, 1);
  const p = await e.FC_DB.prepare("SELECT kind, name, takeoff, place, train_obs, back_to FROM fc_points WHERE id = 'to-fjernt'").first();
  assert.deepEqual({ ...p, place: JSON.parse(p.place) }, { kind: 'takeoff', name: 'Fjernt', takeoff: 'fjernt', train_obs: 0, back_to: START,
    place: { country: null, region: null, county: 'Testfylke', municipality: 'Testkommune', locality: null } });
  // Ingen henting fra arkivet for punktet
  assert.ok((await plan(e.FC_DB, NOW, 50)).every((w) => w.p.id !== 'to-fjernt'));
  // Et startsted som forsvinner fra Flylogg, slås av; uten svar fra Flylogg beholdes punktene
  e.WX.takeoffSectors = async () => { throw new Error('nede'); };
  await syncPoints(e, NOW);
  assert.equal((await e.FC_DB.prepare("SELECT active FROM fc_points WHERE id = 'to-fjernt'").first()).active, 1);
  e.WX.takeoffSectors = async () => [{ id: 'provelia', name: 'Prøvelia', lat: ST[0].lat, lon: ST[0].lon, sectors: sec }];
  await syncPoints(e, NOW);
  assert.equal((await e.FC_DB.prepare("SELECT active FROM fc_points WHERE id = 'to-fjernt'").first()).active, 0);
});

test('navnene i flyværet er uten koden til eieren', async () => {
  const { placeName } = await import('../../fc/src/outlook.js');
  assert.equal(placeName('KLUBB Testtoppen'), 'Testtoppen');
  assert.equal(placeName('Teståsen DROP'), 'Teståsen');
  assert.equal(placeName('Testdalen'), 'Testdalen');
  assert.equal(placeName('ABC'), 'ABC', 'bare kode: beholdes');
  assert.equal(placeName('Øvre Testli'), 'Øvre Testli');
  assert.equal(placeName(null), null);
});

test('rettingen for kjent feil gjør aldri flyværet mer positivt', () => {
  const now = Date.UTC(2026, 6, 1, 4);
  // 3 m/s og kast 7,5: innenfor. Rettingen for for lite kast (+1) gir 8,5, som bare teller halvt, og den strengeste gjelder
  const hrs = fcHours(now, { wind: 3, gust: 7.5, model: ['modell-a'] });
  const plain = rateSite(SITE, hrs, {}, now)[0];
  const corr = rateSite(SITE, hrs, { 'modell-a': { 0: { gust: -1 } } }, now)[0];
  assert.equal(plain.score, 100);
  assert.equal(corr.score, 50);
  assert.equal(corr.corrected, true);
  // For mye varslet kast (positiv skjevhet) trekkes aldri fra
  assert.equal(rateSite(SITE, fcHours(now, { wind: 3, gust: 9, model: ['modell-a'] }), { 'modell-a': { 0: { gust: 2 } } }, now)[0].score, 50);
});
