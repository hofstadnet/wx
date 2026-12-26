// Modellværet: køen, jobben og kontrakten. Oppdiktede ruter og svar, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { cellOf, validCell, modelDate, parseArchive, groupNeed, queueModelDays, modelDay, modelJob, importModelDays, toModelDay, busyCells } from '../../src/model.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';
import { resetKvConf } from '../../src/kvconf.js';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/model-day.json', import.meta.url))));
const NOW = Date.UTC(2026, 6, 30);

/** Svar fra arkivet for dagene, med timene 0–23 lokal tid. */
function archive(dates, { wind = 3 } = {}) {
  const time = [], w = [];
  for (const d of dates) for (let h = 0; h < 24; h++) { time.push(`${d}T${String(h).padStart(2, '0')}:00`); w.push(wind + h / 10); }
  const n = time.length, f = (v) => new Array(n).fill(v);
  return { elevation: 812.4, hourly: { time, wind_speed_10m: w, wind_direction_10m: f(200), wind_gusts_10m: f(6.04), wind_speed_100m: f(5),
    wind_direction_100m: f(210), temperature_2m: f(12.34), dew_point_2m: f(5), cloud_cover_low: f(20), shortwave_radiation: f(300), precipitation: f(0) } };
}
const fakeFetch = (calls) => async (url) => {
  const q = new URL(url).searchParams;
  calls.push(q.get('latitude') + ',' + q.get('longitude') + ' ' + q.get('start_date') + '..' + q.get('end_date'));
  const dates = [];
  for (let t = Date.parse(q.get('start_date')); t <= Date.parse(q.get('end_date')); t += 864e5) dates.push(new Date(t).toISOString().slice(0, 10));
  return new Response(JSON.stringify(archive(dates)), { status: 200 });
};
// Oppdiktet oppsett for reanalysen (app_kv 'reanalysis'), som i databasen
const REANALYSIS = { url: 'https://archive.example.invalid/v1/archive', model: 'reanalyse_a' };
async function db() {
  const d = await memoryD1(); await ensureSchema(d);
  await d.prepare("INSERT INTO app_kv (k, v) VALUES ('reanalysis', ?)").bind(JSON.stringify(REANALYSIS)).run();
  resetKvConf();
  return d;
}

test('rutene og datoene', () => {
  assert.equal(cellOf(61.234, 9.46), '61.2,9.5');
  assert.equal(cellOf(0, 0), null);
  assert.ok(validCell('61.2,9.5'));
  assert.ok(!validCell('61.25,9.5'));
  assert.ok(!validCell("1.0,1.0'; DROP"));
  assert.ok(modelDate('2026-07-01', NOW));
  assert.ok(!modelDate('2026-07-28', NOW), 'for ny');
  assert.ok(!modelDate('1939-12-31', NOW));
  assert.ok(!modelDate('2026-02-30', NOW));
});

test('svaret fra arkivet gir dagtimene, og kontrakten har UTC-tid', () => {
  const day = parseArchive(archive(['2026-07-15'])).get('2026-07-15');
  assert.equal(day.w.length, 16);
  assert.equal(day.e, 812);
  assert.equal(day.t[0], 12.3);
  const out = toModelDay('61.2,9.5', '2026-07-15', day);
  assert.ok(schema(out), JSON.stringify(schema.errors));
  assert.equal(out.hours[0].time, '2026-07-15T04:00:00Z'); // 06 sommertid
  assert.equal(out.hours[0].local_hour, 6);
  const winter = toModelDay('61.2,9.5', '2026-01-15', day);
  assert.equal(winter.hours[0].time, '2026-01-15T05:00:00Z');
});

test('køen tar bare gyldige ruter og datoer, og prio øker', async () => {
  const d = await db();
  assert.equal(await queueModelDays(d, [['61.2,9.5', '2026-07-10'], ['61.2,9.5', '2026-07-10'], ['bad', '2026-07-10'], ['61.2,9.5', 'x']], 0, NOW), 1);
  assert.equal(await queueModelDays(d, [['61.2,9.5', '2026-07-10']], 0, NOW), 0);
  assert.equal(await queueModelDays(d, [['61.2,9.5', '2026-07-10']], 1, NOW), 1);
  assert.deepEqual(await modelDay(d, '61.2,9.5', '2026-07-10'), { day: null, queued: 1 });
  assert.deepEqual(await modelDay(d, '61.2,9.5', '2026-07-11'), { day: null, queued: null });
  await assert.rejects(modelDay(d, 'x', '2026-07-11'), RangeError);
});

test('jobben henter flere dager per kall og tømmer køen', async () => {
  const d = await db();
  await queueModelDays(d, [['61.2,9.5', '2026-07-01'], ['61.2,9.5', '2026-07-03'], ['61.2,9.5', '2026-07-20'], ['62.0,10.0', '2026-07-02']], 0, NOW);
  const calls = [];
  const r = await modelJob({ WX_DB: d }, { now: NOW, fetcher: fakeFetch(calls) });
  assert.equal(r.days, 4);
  assert.equal(r.left, 0);
  assert.equal(calls.length, 3);
  assert.ok(calls.includes('61.2,9.5 2026-07-01..2026-07-03'));
  const got = await modelDay(d, '61.2,9.5', '2026-07-03');
  assert.ok(schema(got.day), JSON.stringify(schema.errors));
  assert.equal(got.day.hours.length, 16);
  assert.equal(await queueModelDays(d, [['61.2,9.5', '2026-07-03']], 1, NOW), 0, 'dagen finnes');
});

test('kvoten stopper jobben uten å telle forsøk', async () => {
  const d = await db();
  await queueModelDays(d, [['61.2,9.5', '2026-07-01']], 0, NOW);
  const r = await modelJob({ WX_DB: d }, { now: NOW, fetcher: async () => new Response('{}', { status: 429 }) });
  assert.equal(r.days, 0);
  assert.equal((await d.prepare('SELECT tries FROM model_need').first()).tries, 0);
});

test('grupperingen holder seg innen 14 dager', () => {
  const rows = ['2026-07-01', '2026-07-14', '2026-07-15'].map((date) => ({ cell: '61.2,9.5', date }));
  assert.deepEqual(groupNeed(rows, 10).map((g) => g.dates.length), [2, 1]);
});

test('grupperingen holder prioritetene for seg og datoene stigende', () => {
  const c = '61.2,9.5';
  const rows = [{ cell: c, date: '2026-07-10', prio: 1 }, { cell: c, date: '2026-07-12', prio: 1 }, { cell: c, date: '2026-07-05', prio: 0 }, { cell: c, date: '2026-07-11', prio: 0 }];
  const g = groupNeed(rows, 10);
  assert.deepEqual(g.map((x) => [x.from, x.to, x.dates.length]), [['2026-07-10', '2026-07-12', 2], ['2026-07-05', '2026-07-11', 2]]);
  for (const x of g) assert.ok(x.from <= x.to);
});

test('dager som har feilet tre ganger, prøves igjen etter en uke', async () => {
  const d = await db();
  await queueModelDays(d, [['61.2,9.5', '2026-07-01']], 0, NOW);
  await d.prepare('UPDATE model_need SET tries = 3, at = ?').bind(NOW / 1000 - 3 * 86400).run();
  const calls = [];
  assert.equal((await modelJob({ WX_DB: d }, { now: NOW, fetcher: fakeFetch(calls) })).days, 0);
  await d.prepare('UPDATE model_need SET at = ?').bind(NOW / 1000 - 8 * 86400).run();
  assert.equal((await modelJob({ WX_DB: d }, { now: NOW, fetcher: fakeFetch(calls) })).days, 1);
});

test('flyttingen tar lagrede dager og hopper over feil', async () => {
  const d = await db();
  await queueModelDays(d, [['61.2,9.5', '2026-07-01']], 1, NOW);
  const data = parseArchive(archive(['2026-07-01'])).get('2026-07-01');
  assert.equal(await importModelDays(d, [{ cell: '61.2,9.5', date: '2026-07-01', data }, { cell: 'x', date: '2026-07-01', data }, { cell: '61.2,9.5', date: '2026-07-02', data: {} }], NOW), 1);
  const got = await modelDay(d, '61.2,9.5', '2026-07-01');
  assert.equal(got.day.hours[0].wind_ms, 3.6);
  assert.equal((await d.prepare('SELECT COUNT(*) AS n FROM model_need').first()).n, 0);
});

test('rutene med flest dager, til varselet i Flylogg', async () => {
  const d = await db();
  const ins = (cell, date) => d.prepare('INSERT INTO model_days (cell, date, data, at) VALUES (?, ?, ?, 0)').bind(cell, date, '{"w":[]}').run();
  for (const date of ['2026-07-01', '2026-07-02', '2026-07-03']) await ins('61.2,9.5', date);
  for (const date of ['2026-07-02', '2026-07-03']) await ins('60.1,10.2', date);
  await ins('59.9,10.7', '2023-01-01');
  assert.deepEqual(await busyCells(d, '2026-01-01', 25), [{ cell: '61.2,9.5', n: 3 }, { cell: '60.1,10.2', n: 2 }]);
  assert.deepEqual(await busyCells(d, '2026-01-01', 1), [{ cell: '61.2,9.5', n: 3 }]);
  assert.equal((await busyCells(d, '2020-01-01', 1000)).length, 3);
  await assert.rejects(busyCells(d, 'i går'), RangeError);
});

test('uten oppsett for reanalysen hopper jobben over uten kall', async () => {
  const d = await memoryD1(); await ensureSchema(d);
  resetKvConf();
  await queueModelDays(d, [['61.2,9.5', '2026-07-01']], 0, NOW);
  assert.deepEqual(await modelJob({ WX_DB: d }, { now: NOW, fetcher: async () => { throw new Error('skal ikke kalles'); } }), { skipped: 'mangler oppsett' });
  resetKvConf();
});
