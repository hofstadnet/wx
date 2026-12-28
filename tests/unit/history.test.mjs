// Timeverdier, tynning, henting bakover og stasjoner i nærheten. Oppdiktede stasjoner og verdier, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { aggregate, rollupHours, precipFixJob, thinObs, backfillJob, archiveBackfillJob, queueBackfill, KEEP_RAW_DAYS, FIRST_YEAR, HOUR_FIELDS, ARCHIVE_BACK_DAYS, backfillConf } from '../../src/history.js';
import { putStation, putFeed, hours, stationsNear } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { resetKvConf } from '../../src/kvconf.js';
import { resetAuthSpecs } from '../../src/auth.js';
import { storeObs } from '../../src/harvest.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const SERIES_HOST = 'serie.example.invalid';
const ARCHIVE_HOST = 'arkiv.example.invalid';
const BACKFILL = {
  series: { base: `https://${SERIES_HOST}`, auth: 'SERIE_ID', src: 'kilde-a' },
  archive: { url: `https://${ARCHIVE_HOST}/archive/?s={ref}&start_date={from}&stop_date={to}&utc&m=JSON`, auth: 'ARKIV_PW', src: 'kilde-b' },
};
/** Nøklene og oppsettet for henting bakover i databasen. */
async function seedBackfill(db, conf = BACKFILL) {
  resetKvConf(); resetAuthSpecs();
  await ensureSchema(db);
  await db.prepare(`INSERT INTO auth_keys (name, host, mode, param) VALUES ('SERIE_ID', ?, 'basic-user', NULL), ('ARKIV_PW', ?, 'query', 'pw')`)
    .bind(SERIES_HOST, ARCHIVE_HOST).run();
  if (conf) await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('backfill', ?)`).bind(JSON.stringify(conf)).run();
}

const H = Date.UTC(2026, 6, 15, 12) / 1000;

test('timeverdien: middel, høyeste kast, laveste vind, vektormiddel av retning, sum av nedbør, siste snødybde', () => {
  const h = aggregate([
    { wind_ms: 4, gust_ms: 6, wind_min_ms: 2, dir_deg: 350, temp_c: 10, precip_mm: 0.2, snow_cm: 10 },
    { wind_ms: 6, gust_ms: 9, wind_min_ms: 3, dir_deg: 10, temp_c: 12, precip_mm: 0.4, snow_cm: 9 },
    { wind_ms: null, gust_ms: null, dir_deg: null, temp_c: null },
  ]);
  assert.deepEqual([h.n, h.wind_ms, h.gust_ms, h.wind_min_ms, h.dir_deg, h.temp_c, h.precip_mm, h.snow_cm], [3, 5, 9, 2, 2, 11, 0.6, 9]);
  assert.equal(aggregate([{ wind_ms: 0, dir_deg: 90 }, { wind_ms: 0, dir_deg: 270 }]).dir_deg, null, 'motsatte retninger uten vind gir ingen retning');
  assert.equal(aggregate([{ wind_ms: 0 }]).wind_ms, 0, 'null vind er en verdi');
});

test('nedbøren den siste timen telles én gang: siste måling i timen, eller ukjent når den mangler', async () => {
  // Seks avlesninger av samme timesum gir 1 mm, ikke 6
  const six = Array.from({ length: 6 }, (_, i) => ({ time: H + i * 600 + 300, precip_1h_mm: 1 }));
  assert.equal(aggregate(six).precip_mm, 1);
  // Timeskifte og nullstilling: den siste målingen i timen gjelder
  assert.equal(aggregate([{ time: H + 600, precip_1h_mm: 0.8 }, { time: H + 3300, precip_1h_mm: 0 }]).precip_mm, 0);
  // Siste avlesning før de ti siste minuttene: for usikkert, timen er ukjent
  assert.equal(aggregate([{ time: H + 600, precip_1h_mm: 2 }, { time: H + 1800, precip_1h_mm: 2 }]).precip_mm, null);
  // Målinger hver tiende minutt fra kl. HH:00: den kl. HH+1:00 er summen for timen
  const db0 = await memoryD1();
  await putStation(db0, 'st-t', { name: 'Testtime', kind: 'official', masl: 100, lat: 68, lon: 16 });
  await storeObs(db0, 'st-t', [0, 600, 1200, 1800, 2400, 3600].map((d, i) => ({ time: H + d, temp_c: 1, precip_1h_mm: i === 5 ? 2.4 : 0.5 })));
  // Utregningen som slutter akkurat på timeskiftet, gir det samme som en som slutter rett etter, og lager ingen ny time
  await rollupHours(db0, H, H + 3600);
  assert.equal((await db0.prepare('SELECT precip_mm FROM obs_hour WHERE station = ? AND hour = ?').bind('st-t', H).first()).precip_mm, 2.4);
  assert.equal(await db0.prepare('SELECT 1 FROM obs_hour WHERE station = ? AND hour = ?').bind('st-t', H + 3600).first(), null);
  await rollupHours(db0, H, H + 3601);
  assert.equal((await db0.prepare('SELECT precip_mm FROM obs_hour WHERE station = ? AND hour = ?').bind('st-t', H).first()).precip_mm, 2.4);
  // Hele kjeden: parser og timeberegning sammen
  const { parseRealtime } = await import('../../src/formats/realtime.js');
  const rows = [300, 1500, 2700, 3300].flatMap((d) => parseRealtime(JSON.stringify({ code: 0, time: String(H + d), data: {
    outdoor: { temperature: { time: String(H + d), unit: '℃', value: '3' } }, rainfall: { hourly: { time: String(H + d), unit: 'mm', value: '1.0' } } } })));
  assert.equal(aggregate(rows).precip_mm, 1);
  const db = await memoryD1();
  await putStation(db, 'st-r', { name: 'Testregn', kind: 'private', masl: 100, lat: 68, lon: 16 });
  await storeObs(db, 'st-r', rows);
  await rollupHours(db, H, H + 3600);
  assert.equal((await db.prepare('SELECT precip_mm FROM obs_hour WHERE station = ?').bind('st-r').first()).precip_mm, 1);
});

test('timene bygges av målingene, og gamle målinger tynnes bare når timen finnes', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official', masl: 500, lat: 68, lon: 16 });
  await storeObs(db, 'st-1', [{ time: H + 60, wind_ms: 4 }, { time: H + 660, wind_ms: 6 }, { time: H + 3700, wind_ms: 1 }]);
  assert.equal(await rollupHours(db, H, H + 3600), 1, 'bare timer som er ferdige');
  const old = H - (KEEP_RAW_DAYS + 2) * 86400;
  await storeObs(db, 'st-1', [{ time: old + 60, wind_ms: 3 }, { time: old + 3660, wind_ms: 3 }]);
  await rollupHours(db, old, old + 3600);
  assert.equal(await thinObs(db, H), 2, 'de gamle timene bygges og tynnes');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 3);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs_hour WHERE hour < ?').bind(H).first()).n, 2);
  const h = await hours(db, ['st-1'], H - 86400, H + 7200);
  assert.deepEqual(h['st-1'].map((x) => [x.time, x.wind_ms, x.n]), [['2026-07-15T12:00:00Z', 5, 2]]);
});

test('en måling som kom etter at timen ble regnet ut, er med i timen før den slettes', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official' });
  const old = H - (KEEP_RAW_DAYS + 2) * 86400;
  await storeObs(db, 'st-1', [{ time: old + 60, wind_ms: 2 }]);
  await rollupHours(db, old, old + 3600);
  await storeObs(db, 'st-1', [{ time: old + 1800, wind_ms: 6 }]);
  assert.equal(await thinObs(db, H), 2);
  const h = await db.prepare('SELECT wind_ms, n FROM obs_hour WHERE station = ? AND hour = ?').bind('st-1', old).first();
  assert.deepEqual([h.wind_ms, h.n], [4, 2]);
});

test('en time regnet fra færre målinger skriver ikke over en hel time', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official' });
  await storeObs(db, 'st-1', [{ time: H + 60, wind_ms: 2 }, { time: H + 660, wind_ms: 6 }]);
  await rollupHours(db, H, H + 3600);
  await db.prepare('DELETE FROM obs WHERE time = ?').bind(H + 660).run();
  await rollupHours(db, H, H + 3600);
  const h = await db.prepare('SELECT wind_ms, n FROM obs_hour WHERE station = ? AND hour = ?').bind('st-1', H).first();
  assert.deepEqual([h.wind_ms, h.n], [4, 2]);
});

test('timeverdiene følger kontrakten, og private stasjoner er skjult', async () => {
  const ajv = new Ajv({ allErrors: true, strict: true }); addFormats(ajv);
  const v = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/observation-hour.json', import.meta.url))));
  const props = Object.keys(v.schema.properties).filter((k) => !['station', 'time', 'n', 'quality'].includes(k));
  assert.deepEqual([...HOUR_FIELDS].sort(), props.sort());
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Åpen', kind: 'official' });
  await putStation(db, 'pr-1', { name: 'Privat', kind: 'private' });
  for (const s of ['st-1', 'pr-1']) await storeObs(db, s, [{ time: H + 60, wind_ms: 4, dir_deg: 200, temp_c: 5 }]);
  await rollupHours(db, H, H + 3600);
  const h = await hours(db, ['st-1', 'pr-1'], H, H + 3600);
  assert.deepEqual(Object.keys(h), ['st-1']);
  for (const x of h['st-1']) assert.ok(v(x), JSON.stringify(v.errors));
  assert.deepEqual(Object.keys(await hours(db, ['st-1', 'pr-1'], H, H + 3600, { owner: true })).sort(), ['pr-1', 'st-1']);
  await assert.rejects(hours(db, ['st-1'], H, H + 400 * 86400), RangeError);
  await assert.rejects(hours(db, Array.from({ length: 10 }, (_, i) => `s-${i}`), H, H + 300 * 86400), /stasjoner × timer/);
  await assert.rejects(hours(db, Array.from({ length: 21 }, (_, i) => `s-${i}`), H, H + 1), RangeError);
});

test('stasjoner i nærheten, nærmest først, uten private for andre', async () => {
  const db = await memoryD1();
  await putStation(db, 'a-1', { name: 'Nær', kind: 'official', lat: 68.0, lon: 16.0 });
  await putStation(db, 'a-2', { name: 'Litt unna', kind: 'official', lat: 68.2, lon: 16.0 });
  await putStation(db, 'a-3', { name: 'Langt unna', kind: 'official', lat: 69.5, lon: 16.0 });
  await putStation(db, 'p-1', { name: 'Privat', kind: 'private', lat: 68.0, lon: 16.0 });
  const near = await stationsNear(db, 68.01, 16.0, 40);
  assert.deepEqual(near.map((s) => [s.id, s.distance_km]), [['a-1', 1.1], ['a-2', 21.1]]);
  await assert.rejects(stationsNear(db, 100, 0, 10), RangeError);
});

test('henting bakover: sesongene fra første år, nyeste først, rett inn som timeverdier', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare(`INSERT OR IGNORE INTO areas (id, lat, lon, km) VALUES ('omr-test', 68, 16, 30)`).run();
  await db.prepare(`INSERT INTO stations (id, name, kind, visibility, lat, lon, source_ref) VALUES ('a-90001', 'Test', 'official', 'all', 68, 16, 'elements:ST90001')`).run();
  await db.prepare(`INSERT INTO feeds (id, station, format, url, enabled) VALUES ('serie-nord', '*', 'elements', 'https://serie.example.invalid/observations/v0.jsonld', 1)`).run();
  await seedBackfill(db);
  const at = Date.UTC(2026, 11, 25) / 1000;
  const env = { WX_DB: db, SERIE_ID: 'klient-0' };
  const seen = [];
  const fetcher = async (u, init) => {
    const url = new URL(u);
    assert.equal(url.hostname, SERIES_HOST);
    assert.equal(init.headers.Authorization, `Basic ${btoa('klient-0:')}`);
    seen.push(url.searchParams.get('referencetime'));
    const [from] = url.searchParams.get('referencetime').split('/');
    return Response.json({ data: [{ sourceId: 'ST90001:0', referenceTime: `${from}T12:00:00.000Z`, observations: [
      { elementId: 'wind_speed', value: 3.3, timeOffset: 'PT0H' }, { elementId: 'air_temperature', value: 99, timeOffset: 'PT0H' }] }] });
  };
  const r = await backfillJob(env, { fetcher, at });
  assert.deepEqual(r, { calls: 6, hours: 6, errors: 0 });
  assert.deepEqual(seen, ['2026-04-01/2026-07-02', '2025-04-01/2025-07-02', '2024-04-01/2024-07-02', '2023-04-01/2023-07-02',
    '2022-04-01/2022-07-02', '2021-04-01/2021-07-02']);
  const h = await db.prepare(`SELECT hour, wind_ms, temp_c, src FROM obs_hour WHERE hour = ?`).bind(Date.UTC(2026, 3, 1, 12) / 1000).first();
  assert.deepEqual([h.wind_ms, h.temp_c, h.src], [3.3, null, 'kilde-a'], 'urimelige verdier blir null');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backfill').first()).n, 2026 - FIRST_YEAR + 1);
  assert.equal(await queueBackfill(db, at), 0, 'køen legges bare inn én gang');
  // Feil fra kilden: prøves igjen, og gir opp etter fem forsøk
  for (let i = 0; i < 6; i++) await backfillJob(env, { fetcher: async () => new Response('', { status: 400 }), at });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM backfill WHERE tries >= 5').first()).n, 6);
  // Kvote brukt opp eller kilden er opptatt: ingen forsøk telles, og jobben venter så lenge kilden ber om
  await db.prepare('UPDATE backfill SET tries = 0').run();
  const r429 = await backfillJob(env, { fetcher: async () => new Response('', { status: 429, headers: { 'Retry-After': '1800' } }), at });
  assert.equal(r429.waiting, true);
  assert.equal((await db.prepare('SELECT MAX(tries) AS n FROM backfill').first()).n, 0);
  let called = false;
  assert.deepEqual(await backfillJob(env, { fetcher: async () => { called = true; return Response.json({ data: [] }); }, at: at + 1700 }), { waiting: true });
  assert.equal(called, false);
  await backfillJob(env, { fetcher: async () => { called = true; return Response.json({ data: [] }); }, at: at + 1900 });
  assert.equal(called, true);
  // Historikken skriver ikke over timeverdier fra egne målinger
  const H = Date.UTC(2026, 3, 1, 12) / 1000;
  await db.prepare(`UPDATE obs_hour SET src = 'obs', wind_ms = 7.7 WHERE hour = ?`).bind(H).run();
  await db.prepare(`UPDATE backfill SET done = 0, next = NULL, tries = 0`).run();
  await backfillJob(env, { fetcher, at: at + 4000 });
  assert.equal((await db.prepare('SELECT wind_ms FROM obs_hour WHERE hour = ?').bind(H).first()).wind_ms, 7.7);
  assert.deepEqual(await backfillJob({ WX_DB: db }), { skipped: 'mangler nøkkel' });
  const bare = await memoryD1();
  await seedBackfill(bare, null);
  assert.deepEqual(await backfillJob({ WX_DB: bare, SERIE_ID: 'k' }), { skipped: 'mangler oppsett' });
  assert.deepEqual(await archiveBackfillJob({ WX_DB: bare, ARKIV_PW: 'k' }), { skipped: 'mangler oppsett' });
});

test('ugyldig oppsett for henting bakover brukes ikke', async () => {
  for (const conf of [{ series: { ...BACKFILL.series, base: 'http://serie.example.invalid' } }, { archive: { ...BACKFILL.archive, url: 'https://arkiv.example.invalid/uten-ref' } }, { series: { base: BACKFILL.series.base } }]) {
    const db = await memoryD1();
    await seedBackfill(db, conf);
    assert.equal(await backfillConf(db, conf.series ? 'series' : 'archive'), null, JSON.stringify(conf));
  }
});

test('henting bakover stopper når kilden er slått av, også for perioder som alt står i køen', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare(`INSERT OR IGNORE INTO areas (id, lat, lon, km) VALUES ('omr-test', 68, 16, 30)`).run();
  await db.prepare(`INSERT INTO stations (id, name, kind, visibility, lat, lon, source_ref) VALUES ('a-90001', 'Test', 'official', 'all', 68, 16, 'elements:ST90001')`).run();
  await db.prepare(`INSERT INTO feeds (id, station, format, url, enabled) VALUES ('serie-nord', '*', 'elements', 'https://serie.example.invalid/observations/v0.jsonld', 1)`).run();
  await seedBackfill(db);
  const at = Date.UTC(2026, 11, 25) / 1000;
  await queueBackfill(db, at);
  await db.prepare(`UPDATE feeds SET enabled = 0`).run();
  let calls = 0;
  const r = await backfillJob({ WX_DB: db, SERIE_ID: 'klient-0' }, { at, fetcher: async () => { calls++; return Response.json({ data: [] }); } });
  assert.equal(calls, 0);
  assert.equal(r.calls ?? 0, 0);
});

test('henting bakover: stasjon med bare timinutters verdier hentes med dem, og forrang går først', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare(`INSERT OR IGNORE INTO areas (id, lat, lon, km) VALUES ('omr-test', 68, 16, 30)`).run();
  for (const n of ['90001', '90002']) {
    await db.prepare(`INSERT INTO stations (id, name, kind, visibility, lat, lon, source_ref) VALUES (?, 'Test', 'road', 'all', 68, 16, ?)`).bind(`a-${n}`, `elements:ST${n}`).run();
  }
  await db.prepare(`INSERT INTO feeds (id, station, format, url, enabled) VALUES ('serie-nord', '*', 'elements', 'https://serie.example.invalid/observations/v0.jsonld', 1)`).run();
  await seedBackfill(db);
  const at = Date.UTC(2026, 11, 25) / 1000;
  const env = { WX_DB: db, SERIE_ID: 'klient-0' };
  await queueBackfill(db, at);
  await db.prepare(`UPDATE backfill SET prio = 1 WHERE station = 'a-90002' AND start = '2024-04-01'`).run();
  const seen = [];
  const fetcher = async (u) => {
    const url = new URL(u);
    const res = url.searchParams.get('timeresolutions');
    seen.push(`${url.searchParams.get('sources')} ${res} ${url.searchParams.get('referencetime')}`);
    const [from] = url.searchParams.get('referencetime').split('/');
    const obs = res === 'PT10M' ? [{ elementId: 'air_temperature', value: 12.5, timeOffset: 'PT0H', timeResolution: 'PT10M' }]
      : [{ elementId: 'surface_snow_thickness', value: 0, timeOffset: 'PT0H', timeResolution: 'PT1H' }];
    return Response.json({ data: [{ sourceId: 'X:0', referenceTime: `${from}T12:00:00.000Z`, observations: obs },
      { sourceId: 'X:0', referenceTime: `${from}T12:10:00.000Z`, observations: obs }] });
  };
  await backfillJob(env, { fetcher, at });
  assert.equal(seen[0], 'ST90002 PT1H 2024-04-01/2024-07-02', 'forrang først');
  seen.length = 0;
  await backfillJob(env, { fetcher, at });
  assert.equal(seen[0], 'ST90002 PT10M 2024-04-01/2024-04-21', 'uten temperatur og vind: timinutters verdier, 20 dager');
  const h = await db.prepare(`SELECT temp_c FROM obs_hour WHERE station = 'a-90002' AND hour = ?`).bind(Date.UTC(2024, 3, 1, 12) / 1000).first();
  assert.equal(h.temp_c, 12.5);
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM obs_hour WHERE hour = ?`).bind(Date.UTC(2024, 3, 1, 12, 10) / 1000).first()).n, 0, 'bare hel time');
});

test('historikk i arkivformatet: timesnitt fire dager per kall, fram fra grensen kilden gir, bare med nøkkel og egen kilde', async () => {
  const db = await memoryD1();
  await seedBackfill(db);
  await putStation(db, 'b-9001', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001' });
  await putStation(db, 'b-9002', { name: 'Uten nøkkel', kind: 'official', source_ref: 'measurements:9002' });
  await putFeed(db, 'b-9001-live', { station: 'b-9001', format: 'measurements', url: `https://${ARCHIVE_HOST}/live/?s=9001&m=JSON&utc`, auth: 'ARKIV_PW', enabled: true }, FORMATS);
  const at = Date.UTC(2026, 11, 25, 4) / 1000;
  const first = new Date(at * 1000 - ARCHIVE_BACK_DAYS * 86400e3).toISOString().slice(0, 10);
  const calls = [];
  const fetcher = async (u) => {
    const url = new URL(u);
    calls.push(url);
    assert.equal(url.hostname, ARCHIVE_HOST);
    const start = url.searchParams.get('start_date');
    // Kilden gir bare data fra fire dager etter starten i køen
    if (start < new Date(Date.parse(first) + 4 * 86400e3).toISOString().slice(0, 10)) {
      return Response.json({ error: "Start time can't be earlier than 396 days from now!" });
    }
    const t0 = Date.parse(start + 'T00:00:00Z');
    return Response.json({ stationId: 9001, speedUnit: 'm/s', measurements: Array.from({ length: 96 }, (_, i) => ({
      dateTime: new Date(t0 + i * 3600e3).toISOString().slice(0, 19).replace('T', ' '), speed: 4, gust: 7, min: 2, direction: 220, temperature: -3, battery: 3.9 })) });
  };
  const env = { WX_DB: db, ARKIV_PW: 'hemmelig' };
  const r0 = await archiveBackfillJob(env, { fetcher, at });
  assert.equal(r0.skipped, 'for tidlig');
  assert.equal(calls[0].searchParams.get('start_date'), first);
  // Grensen fra svaret (396 dager) gir neste start rett på den første dagen kilden har
  const next = (await db.prepare(`SELECT next FROM backfill WHERE station = 'b-9001'`).first()).next;
  assert.equal(next, new Date(at * 1000 - 395 * 86400e3).toISOString().slice(0, 10));
  const r = await archiveBackfillJob(env, { fetcher, at: at + 300 });
  assert.deepEqual([r.calls, r.hours], [1, 96]);
  assert.equal(calls[1].searchParams.get('pw'), 'hemmelig');
  assert.equal(calls[1].searchParams.get('s'), '9001');
  const from = Date.parse(calls[1].searchParams.get('start_date') + 'T00:00:00Z') / 1000;
  assert.equal(calls[1].searchParams.get('stop_date'), new Date((from + 3 * 86400) * 1000).toISOString().slice(0, 10));
  const h = (await hours(db, ['b-9001'], from, from + 4 * 86400))['b-9001'];
  assert.equal(h.length, 96);
  assert.deepEqual([h[0].wind_ms, h[0].gust_ms, h[0].wind_min_ms, h[0].battery_v], [4, 7, 2, 3.9]);
  assert.equal((await db.prepare(`SELECT src FROM obs_hour WHERE station = 'b-9001' LIMIT 1`).first()).src, 'kilde-b');
  assert.equal((await db.prepare('SELECT MAX(tries) AS n FROM backfill').first()).n, 0, 'grensen telles ikke som feil');
  // Ingen kø for stasjonen uten egen kilde med nøkkel
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM backfill WHERE station = 'b-9002'`).first()).n, 0);
  assert.equal((await archiveBackfillJob({ WX_DB: db }, { fetcher, at })).skipped, 'mangler nøkkel');
});

test('historikk i arkivformatet uten stasjons-id i svaret, og feilkoder fra kilden blir korte, faste tekster', async () => {
  const db = await memoryD1();
  await seedBackfill(db);
  await putStation(db, 'b-9001', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001' });
  await putFeed(db, 'b-9001-live', { station: 'b-9001', format: 'measurements', url: `https://${ARCHIVE_HOST}/live/?s=9001`, auth: 'ARKIV_PW', enabled: true }, FORMATS);
  const at = Date.UTC(2026, 11, 25, 4) / 1000;
  const env = { WX_DB: db, ARKIV_PW: 'hemmelig' };
  const r = await archiveBackfillJob(env, { at, fetcher: async (u) => Response.json({ measurements: [{ dateTime: `${new URL(u).searchParams.get('start_date')} 10:00:00`, speed: 3 }] }) });
  assert.equal(r.hours, 1);
  const bad = await archiveBackfillJob(env, { at, fetcher: async () => Response.json({ error: 'Wrong PW! 9001', errorCode: 'WRONG_PW' }) });
  assert.equal(bad.error, 'kilde: wrong_pw');
  const txt = await archiveBackfillJob(env, { at, fetcher: async () => new Response('Error: something hemmelig') });
  assert.equal(txt.error, 'ikke JSON');
});

test('målingene har ingen egen indeks på tid, og tidsrommene leses stasjon for stasjon i primærnøkkelen', async () => {
  const { OBS_SINCE } = await import('../../src/history.js');
  const db = await memoryD1();
  await db.prepare('CREATE TABLE obs (station TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (station, time)) WITHOUT ROWID').run();
  await db.prepare('CREATE INDEX obs_time ON obs (time)').run();
  await ensureSchema(db);
  const idx = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'obs'`).all();
  assert.deepEqual(idx.results, [], 'obs_time skal være tatt bort, den koster én ekstra skrevet rad per måling');
  // Planen: stations ytterst, og obs slås opp i primærnøkkelen med både stasjon og tid, aldri hele tabellen
  const plan = await db.prepare(`EXPLAIN QUERY PLAN SELECT o.station, COUNT(*) ${OBS_SINCE} AND o.time >= ? GROUP BY o.station`).bind(0).all();
  const steps = plan.results.map((r) => r.detail).join(' | ');
  assert.match(steps, /SCAN s\b/);
  assert.match(steps, /SEARCH o USING PRIMARY KEY \(station=\? AND time>\?\)/);
});

test('tynningen sletter gamle målinger for alle stasjoner uten indeks på tid', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const at = 1784116800, old = at - (KEEP_RAW_DAYS + 2) * 86400;
  for (const id of ['st-a', 'st-b']) {
    await db.prepare(`INSERT INTO stations (id, name) VALUES (?, ?)`).bind(id, id).run();
    await db.prepare(`INSERT INTO obs (station, time, wind_ms) VALUES (?, ?, 3), (?, ?, 4)`).bind(id, old + 600, id, at - 600).run();
  }
  assert.equal(await thinObs(db, at), 2);
  const left = await db.prepare('SELECT station, time FROM obs ORDER BY station').all();
  assert.deepEqual(left.results.map((r) => r.time), [at - 600, at - 600]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs_hour').first()).n, 2);
});

test('engangsrettingen flytter nedbøren den siste timen og regner timene ut på nytt, og rører ikke andre stasjoner', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-e', { name: 'Testegen', kind: 'private', masl: 100, lat: 68, lon: 16 });
  await putStation(db, 'st-o', { name: 'Testoffisiell', kind: 'official', masl: 100, lat: 68, lon: 16 });
  await db.prepare(`INSERT INTO feeds (id, station, format, url) VALUES ('f-e', 'st-e', 'realtime', 'https://e.example.invalid/rt')`).run();
  const day = Math.floor(H / 86400) * 86400;
  // Slik det ble lagret før: samme timesum seks ganger som nedbør siden forrige måling
  const six = Array.from({ length: 6 }, (_, i) => ({ time: H + i * 600 + 300, temp_c: 2, precip_mm: 1 }));
  await storeObs(db, 'st-e', six);
  await storeObs(db, 'st-o', six.map((o) => ({ ...o, precip_mm: 0.2 })));
  await rollupHours(db, H, H + 3600);
  const q = (st) => db.prepare('SELECT precip_mm FROM obs_hour WHERE station = ? AND hour = ?').bind(st, H).first();
  assert.equal((await q('st-e')).precip_mm, 6, 'feilen slik den var');
  let r, runs = 0;
  do { r = await precipFixJob(db, day + 2 * 86400); runs++; } while (!r.done && runs < 10);
  assert.ok(r.done);
  assert.equal((await q('st-e')).precip_mm, 1);
  assert.equal((await q('st-o')).precip_mm, 1.2, 'nedbør siden forrige måling summeres fortsatt');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs WHERE station = ? AND precip_1h_mm = 1').bind('st-e').first()).n, 6);
  assert.deepEqual(await precipFixJob(db, day + 3 * 86400), { done: true }, 'bare én gang');
});
