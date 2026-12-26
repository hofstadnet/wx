// Stedsnivåene fra posisjonen: oppslag i rekkefølge etter tidssone, koder til navn og landsdel, og nytt oppslag når
// stasjonen flyttes. Oppdiktede oppslag og stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geoJob } from '../../src/geo.js';
import { putStation, stations } from '../../src/api.js';
import { resetKvConf } from '../../src/kvconf.js';
import { memoryD1 } from './helpers.mjs';

const conf = {
  lookups: [
    { country: 'AA', tz: ['Europe/Oslo'], steps: [{ url: 'https://a.example.invalid/punkt?n={lat}&e={lon}', county: 'fylke', municipality: 'kommune' }] },
    { country: 'BB', tz: ['Europe/Stockholm'], steps: [{ url: 'https://b.example.invalid/wfs?bbox={bbox}', feature: true, county_code: 'lk', municipality_code: 'kk' }] },
  ],
  names: { BB: { 25: 'Testlän', 2584: 'Testkommun' } },
  regions: { AA: { Testfylke: 'Nordlandsdelen' }, BB: { Testlän: 'Testland' } },
};
async function setup() {
  resetKvConf();
  const db = await memoryD1();
  await putStation(db, 'st-a', { name: 'A', kind: 'official', visibility: 'all', lat: 68.8, lon: 16.5, tz: 'Europe/Oslo' });
  await putStation(db, 'st-b', { name: 'B', kind: 'official', visibility: 'all', lat: 67.85, lon: 20.3, tz: 'Europe/Oslo' });
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?)').bind('geo', JSON.stringify(conf)).run();
  return db;
}
const fetcher = (calls) => async (u) => {
  calls.push(String(u));
  const url = new URL(u);
  if (url.hostname.startsWith('a.')) return Number(url.searchParams.get('n')) > 68 ? Response.json({ fylke: 'Testfylke', kommune: 'Testby' }) : new Response('', { status: 404 });
  return Response.json({ features: [{ properties: { lk: '25', kk: '2584' } }] });
};

test('oppslagene fyller land, landsdel, fylke og kommune, og prøver landet med samme tidssone først', async () => {
  const db = await setup();
  const calls = [];
  assert.deepEqual(await geoJob({ WX_DB: db }, fetcher(calls)), { done: 2, found: 2 });
  const s = Object.fromEntries((await stations(db)).map((x) => [x.id, x]));
  assert.deepEqual([s['st-a'].country, s['st-a'].region, s['st-a'].county, s['st-a'].municipality, s['st-a'].locality], ['AA', 'Nordlandsdelen', 'Testfylke', 'Testby', null]);
  assert.deepEqual([s['st-b'].country, s['st-b'].region, s['st-b'].county, s['st-b'].municipality], ['BB', 'Testland', 'Testlän', 'Testkommun']);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /bbox=67\.84995/);
  assert.deepEqual(await geoJob({ WX_DB: db }, fetcher(calls)), { done: 0 });
});

test('en stasjon som flyttes, slås opp på nytt, og uten oppsett gjøres ingenting', async () => {
  const db = await setup();
  await geoJob({ WX_DB: db }, fetcher([]));
  await putStation(db, 'st-a', { name: 'A2' });
  assert.equal((await db.prepare('SELECT geo_at FROM stations WHERE id = ?').bind('st-a').first()).geo_at > 0, true);
  await putStation(db, 'st-a', { lat: 67.85, lon: 20.3 });
  assert.equal((await db.prepare('SELECT geo_at FROM stations WHERE id = ?').bind('st-a').first()).geo_at, null);
  await db.prepare('DELETE FROM app_kv WHERE k = ?').bind('geo').run();
  resetKvConf();
  assert.deepEqual(await geoJob({ WX_DB: db }, fetcher([])), { skipped: 'mangler oppsett' });
});
