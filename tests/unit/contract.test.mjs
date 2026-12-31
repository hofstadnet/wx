// Det API-et og RPC gir ut, skal følge skjemaene i schema/v1/. Formatene sjekkes mot de samme feltene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { harvest } from '../../src/harvest.js';
import { putStation, putFeed, stations, observations, observationsMany } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { OBS_FIELDS } from '../../src/schema.js';
import { currentFile, hourFile, memoryD1 } from './helpers.mjs';

const load = (n) => JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url)));
const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
for (const n of ['observation', 'station', 'forecast', 'model-day', 'lapse', 'sources', 'airspace', 'notams', 'place']) ajv.addSchema(load(n));
const valid = (n, v) => {
  const f = ajv.getSchema(`urn:wx:schema:v1:${n}`);
  assert.ok(f(v), JSON.stringify(f.errors));
};

test('måleverdiene i databasen er de samme som i kontrakten', () => {
  const props = Object.keys(load('observation').properties).filter((k) => !['station', 'time', 'quality'].includes(k));
  assert.deepEqual([...OBS_FIELDS].sort(), props.sort());
});

test('formatene gir bare felt fra kontrakten', () => {
  const allowed = new Set(['time', ...OBS_FIELDS]);
  const rows = [
    ...FORMATS['fields-now'].parse(currentFile(), { tz: 'Europe/Oslo' }),
    ...FORMATS['fields-hour'].parse(hourFile(), { lastMinute: 1.8e9 }),
  ];
  for (const r of rows) for (const k of Object.keys(r)) assert.ok(allowed.has(k), k);
});

test('stasjoner og målinger fra API-et følger kontrakten', async () => {
  const db = await memoryD1();
  await putStation(db, 'test-1', { name: 'Testfjellet', lat: 60.5, lon: 10.2, masl: 500, credit: 'Testklubben' });
  await putStation(db, 'test-2', { name: 'Uten målinger' });
  await putFeed(db, 'test-1-naa', { station: 'test-1', format: 'fields-now', url: 'https://stasjon.example.invalid/a', enabled: true }, FORMATS);
  const at = Date.UTC(2026, 6, 15, 12, 31, 0) / 1000;
  await harvest({ WX_DB: db }, { fetcher: async () => new Response(currentFile({ t: -1, rh: 97 })), at });

  const list = await stations(db, { owner: true });
  assert.equal(list.length, 2);
  for (const s of list) valid('station', s);
  const s1 = list.find((s) => s.id === 'test-1');
  assert.deepEqual(s1.latest.quality, ['icing']);
  assert.equal(s1.latest.time, '2026-07-15T12:30:05Z');
  assert.equal(list.find((s) => s.id === 'test-2').latest, null);

  const obs = await observations(db, 'test-1', at - 3600, at, { owner: true });
  assert.equal(obs.length, 1);
  for (const o of obs) valid('observation', o);

  // Flere stasjoner i ett kall: samme målinger, og en stasjon uten målinger får en tom liste
  const many = await observationsMany(db, ['test-1', 'test-2', 'finnes-ikke'], at - 3600, at, { owner: true });
  assert.deepEqual(Object.keys(many).sort(), ['test-1', 'test-2']);
  assert.deepEqual(many['test-1'], obs);
  assert.deepEqual(many['test-2'], []);
  await assert.rejects(observationsMany(db, Array.from({ length: 21 }, (_, i) => `s-${i}`), at - 3600, at), RangeError);
  await assert.rejects(observationsMany(db, ['test-1'], at - 3 * 86400, at), RangeError);
});

test('flere stasjoner i ett kall viser bare stasjonene brukeren ser', async () => {
  const db = await memoryD1();
  await putStation(db, 'apen-1', { name: 'Åpen', visibility: 'all' });
  await putStation(db, 'egen-1', { name: 'Bare eieren', visibility: 'owner' });
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(Object.keys(await observationsMany(db, ['apen-1', 'egen-1'], now - 3600, now, { owner: false })), ['apen-1']);
  assert.deepEqual(Object.keys(await observationsMany(db, ['apen-1', 'egen-1'], now - 3600, now, { owner: true })).sort(), ['apen-1', 'egen-1']);
});

test('eksempelet i docs/kontrakt.md følger skjemaet', () => {
  const md = readFileSync(new URL('../../docs/kontrakt.md', import.meta.url), 'utf8');
  const blocks = [...md.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  assert.ok(blocks.length >= 2);
  valid('station', blocks[0]);
  valid('forecast', blocks[1]);
  valid('model-day', blocks[2]);
  valid('lapse', blocks[3]);
});

test('temperaturfallet følger kontrakten', async () => {
  const { lapseNear } = await import('../../src/lapse.js');
  const { storeObs } = await import('../../src/harvest.js');
  const db = await memoryD1();
  const at = Date.UTC(2026, 6, 1, 11) / 1000;
  await putStation(db, 'st-dal', { name: 'Dalen', kind: 'official', lat: 68.8, lon: 16.4, masl: 50 });
  await putStation(db, 'st-topp', { name: 'Toppen', kind: 'official', lat: 68.85, lon: 16.4, masl: 1050 });
  await storeObs(db, 'st-dal', [{ time: at - 600, temp_c: 18 }]);
  await storeObs(db, 'st-topp', [{ time: at - 600, temp_c: 10 }]);
  valid('lapse', await lapseNear(db, 68.8, 16.4, { at }));
  valid('lapse', await lapseNear(db, 60, 10, { at }));
});

test('stedsnivåene for et punkt (RPC placeOf) følger schema/v1/place.json', () => {
  valid('place', { country: 'AA', region: 'Nordlandsdelen', county: 'Testfylke', municipality: 'Testby', locality: null });
  valid('place', null);
});
