// Stedsnivåene fra posisjonen: oppslag i rekkefølge etter tidssone, koder til navn og landsdel, og nytt oppslag når
// stasjonen flyttes. Oppdiktede oppslag og stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geoJob, geoOf } from '../../src/geo.js';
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

test('nærmeste sted fra tabellen places, innen største avstand, og på nytt når stasjonen flyttes', async () => {
  const { localityJob } = await import('../../src/places.js');
  const db = await setup();
  assert.deepEqual(await localityJob({ WX_DB: db }), { skipped: 'ingen steder' });
  // st-a (68.8, 16.5): en gård 2,4 km unna og et tettsted 4,5 km unna. st-b (67.85, 20.3): bare en grend 1,1 km unna.
  for (const [id, name, lat, lon, pop] of [[1, 'Gården', 68.82, 16.52, 0], [2, 'Nærby', 68.84, 16.5, 900], [3, 'Fjernby', 68.95, 16.5, 5000], [4, 'Annenby', 67.86, 20.32, 0]]) {
    await db.prepare('INSERT INTO places (id, cc, name, lat, lon, pop) VALUES (?, ?, ?, ?, ?, ?)').bind(id, 'AA', name, lat, lon, pop).run();
  }
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?)').bind('places', JSON.stringify({ max_km: 5, near_km: 5 })).run();
  assert.deepEqual(await localityJob({ WX_DB: db }), { done: 2, found: 2 });
  const s = Object.fromEntries((await stations(db)).map((x) => [x.id, x]));
  assert.equal(s['st-a'].locality, 'Nærby');
  assert.equal(s['st-b'].locality, 'Annenby');
  assert.deepEqual(await localityJob({ WX_DB: db }), { done: 0, found: 0 });
  // Geo-oppslaget overskriver ikke stedet når oppslaget ikke gir noe
  await geoJob({ WX_DB: db }, fetcher([]));
  assert.equal((await stations(db)).find((x) => x.id === 'st-a').locality, 'Nærby');
  // Flyttet langt fra alle steder: tomt
  await putStation(db, 'st-a', { lat: 69.5, lon: 18 });
  assert.deepEqual(await localityJob({ WX_DB: db }), { done: 1, found: 0 });
  assert.equal((await stations(db)).find((x) => x.id === 'st-a').locality, null);
});

test('krediteringen av datasett kommer fra databasen og tåler feil oppsett', async () => {
  const { publicSources, resetSources } = await import('../../src/sources.js');
  resetSources();
  const { ensureSchema } = await import('../../src/schema.js');
  const db = await memoryD1();
  await ensureSchema(db);
  assert.deepEqual((await publicSources(db)).datasets, []);
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?)').bind('datasets', JSON.stringify([
    { credit: 'Stedsnavn fra Testkilde, CC BY 4.0', credit_url: 'https://steder.example.invalid/', description: 'Nærmeste sted' },
    { credit: '' }, { credit: 'Uten lenke', credit_url: 'http://usikker.example.invalid/' }])).run();
  assert.deepEqual((await publicSources(db)).datasets, [
    { credit: 'Stedsnavn fra Testkilde, CC BY 4.0', credit_url: 'https://steder.example.invalid/', description: 'Nærmeste sted' },
    { credit: 'Uten lenke', credit_url: null, description: null }]);
});

test('geoOf slår opp et punkt for Flylogg uten å lagre noe, og gir null utenfor landene og ved feil', async () => {
  const db = await setup();
  const calls = [];
  assert.deepEqual(await geoOf({ WX_DB: db }, 68.9, 16.2, fetcher(calls)),
    { country: 'AA', region: 'Nordlandsdelen', county: 'Testfylke', municipality: 'Testby', locality: null });
  assert.equal(await geoOf({ WX_DB: db }, 'x', 16, fetcher(calls)), null);
  assert.equal(await geoOf({ WX_DB: db }, 68.9, 16.2, async () => new Response('', { status: 500 })), null);
  // Ingen stasjoner er endret
  assert.ok((await stations(db)).every((x) => x.country == null));
});
