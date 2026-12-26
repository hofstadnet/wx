// Flere stasjoner i Sverige: retningen fra samme vindmåler som snittet, lagring av mange stasjoner med få kall, ingen
// ny skriving av målinger vi alt har, og høyden fra høydemodellen. Oppdiktede målepunkter og posisjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXmlQuery } from '../../src/formats/xmlquery.js';
import { onlyNew, storeMany } from '../../src/harvest.js';
import { elevationJob } from '../../src/elevation.js';
import { resetKvConf } from '../../src/kvconf.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const sample = '2026-07-15T12:10:00Z';
const doc = (o) => JSON.stringify({ RESPONSE: { RESULT: [{ Punkt: [{ Id: 'TST1', Name: 'Testvägen', Geometry: { WGS84: 'POINT (15.5 60.5)' }, Observation: { Sample: sample, ...o } }] }] } });

test('formatet xml-query: retningen fra måleren i samme høyde som snittet, ellers den høyeste', () => {
  const agg = { Aggregated10minutes: { Wind: { Height: 10, SpeedAverage: { Value: 5 } } } };
  const two = [{ Height: 3, Speed: { Value: 2 }, Direction: { Value: 90 } }, { Height: 10, Speed: { Value: 5.2 }, Direction: { Value: 250 } }];
  assert.equal(parseXmlQuery(doc({ Wind: two, ...agg }))[0].dir_deg, 250);
  assert.equal(parseXmlQuery(doc({ Wind: two }))[0].dir_deg, 250);
  assert.equal(parseXmlQuery(doc({ Wind: two }))[0].wind_ms, 5.2);
  assert.equal(parseXmlQuery(doc({ Wind: { Speed: { Value: 3 }, Direction: { Value: 10 } } }))[0].dir_deg, 10);
});

test('mange stasjoner: lagres i felles bunker, og målinger vi alt har, filtreres bort', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const t = 1784117400;
  const by = new Map([['c-a', [{ station: 'c-a', time: t, temp_c: 1 }]], ['c-b', [{ station: 'c-b', time: t, temp_c: 2 }]]]);
  await storeMany(db, by);
  const { results } = await db.prepare('SELECT station, temp_c FROM obs ORDER BY station').all();
  assert.deepEqual(results.map((r) => [r.station, r.temp_c]), [['c-a', 1], ['c-b', 2]]);
  const rows = await onlyNew(db, [{ station: 'c-a', time: t }, { station: 'c-a', time: t + 600 }, { station: 'c-c', time: t }]);
  assert.deepEqual(rows.map((o) => [o.station, o.time]), [['c-a', t + 600], ['c-c', t]]);
});

test('høyden: fylles fra høydemodellen bare der den mangler, og merkes', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.batch([
    db.prepare(`INSERT INTO stations (id, name, lat, lon, kind) VALUES ('c-a', 'A', 60.5, 15.5, 'road')`),
    db.prepare(`INSERT INTO stations (id, name, lat, lon, masl, kind) VALUES ('b-1', 'B', 61, 14, 700, 'official')`),
    db.prepare(`INSERT INTO stations (id, name, kind) VALUES ('x-1', 'Uten posisjon', 'official')`),
  ]);
  // Uten oppsett (app_kv 'elevation') hentes ingenting
  resetKvConf();
  assert.deepEqual(await elevationJob({ WX_DB: db }, async () => { throw new Error('skal ikke kalles'); }), { skipped: 'mangler oppsett' });
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('elevation', ?)").bind(JSON.stringify({ url: 'https://elevation.example.invalid/v1/elevation' })).run();
  resetKvConf();
  let url;
  const r = await elevationJob({ WX_DB: db }, async (u) => { url = String(u); return Response.json({ elevation: [412.6] }); });
  assert.equal(r.filled, 1);
  assert.ok(url.startsWith('https://elevation.example.invalid/v1/elevation') && url.includes('latitude=60.50000'));
  const { results } = await db.prepare('SELECT id, masl, masl_src FROM stations ORDER BY id').all();
  assert.deepEqual(results.map((s) => [s.id, s.masl, s.masl_src]), [['b-1', 700, null], ['c-a', 413, 'dem'], ['x-1', null, null]]);
  assert.deepEqual(await elevationJob({ WX_DB: db }, async () => { throw new Error('skal ikke kalles'); }), { filled: 0 });
  await db.prepare(`INSERT INTO stations (id, name, lat, lon, kind) VALUES ('c-b', 'C', 60, 15, 'road')`).run();
  await assert.rejects(elevationJob({ WX_DB: db }, async () => Response.json({ elevation: [] })), /ukjent svar/);
});

test('timeverdiene: en time som er lik den lagrede, skrives ikke på nytt', async () => {
  const { rollupHours } = await import('../../src/history.js');
  const db = await memoryD1();
  await ensureSchema(db);
  const h = 1784116800;
  await db.batch([
    db.prepare(`INSERT INTO stations (id, name) VALUES ('st-a', 'A')`),
    db.prepare(`INSERT INTO obs (station, time, wind_ms, temp_c) VALUES ('st-a', ?, 3, 5)`).bind(h + 600),
    db.prepare(`INSERT INTO obs (station, time, wind_ms, temp_c) VALUES ('st-a', ?, 5, 6)`).bind(h + 1200),
    db.prepare('CREATE TABLE cnt (n INTEGER)'), db.prepare('INSERT INTO cnt VALUES (0)'),
    db.prepare('CREATE TRIGGER t_upd AFTER UPDATE ON obs_hour BEGIN UPDATE cnt SET n = n + 1; END'),
  ]);
  await rollupHours(db, h, h + 3600);
  await rollupHours(db, h, h + 3600);
  assert.equal((await db.prepare('SELECT n FROM cnt').first()).n, 0);
  await db.prepare(`INSERT INTO obs (station, time, wind_ms, temp_c) VALUES ('st-a', ?, 7, 6)`).bind(h + 1800).run();
  await rollupHours(db, h, h + 3600);
  assert.equal((await db.prepare('SELECT n FROM cnt').first()).n, 1);
  assert.equal((await db.prepare('SELECT n FROM obs_hour').first()).n, 3);
});

test('målingene: en rad som allerede er lagret likt, skrives ikke på nytt', async () => {
  const { storeObs } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await ensureSchema(db);
  await db.batch([
    db.prepare('CREATE TABLE cnt (n INTEGER)'), db.prepare('INSERT INTO cnt VALUES (0)'),
    db.prepare('CREATE TRIGGER t_obs AFTER UPDATE ON obs BEGIN UPDATE cnt SET n = n + 1; END'),
  ]);
  const t = 1784116800;
  await storeObs(db, 'st-a', [{ time: t, wind_ms: 3, temp_c: 5 }]);
  await storeObs(db, 'st-a', [{ time: t, wind_ms: 3, temp_c: 5 }]);
  await storeObs(db, 'st-a', [{ time: t, wind_ms: 3 }]);
  assert.equal((await db.prepare('SELECT n FROM cnt').first()).n, 0);
  await storeObs(db, 'st-a', [{ time: t, rh_pct: 80 }]);
  assert.equal((await db.prepare('SELECT n FROM cnt').first()).n, 1);
  const o = await db.prepare('SELECT wind_ms, temp_c, rh_pct FROM obs').first();
  assert.deepEqual({ ...o }, { wind_ms: 3, temp_c: 5, rh_pct: 80 });
});
