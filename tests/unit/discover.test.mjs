// Automatisk innlegging av åpne stasjoner fra en kilde i formatet elements. Oppdiktet kilde og stasjoner, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoverJob, discoverConf, rebuildFeeds, BATCH } from '../../src/discover.js';
import { harvest } from '../../src/harvest.js';
import { stations, observations } from '../../src/api.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';
import { resetKvConf } from '../../src/kvconf.js';
import { resetAuthSpecs } from '../../src/auth.js';
import { resetSources } from '../../src/sources.js';

const HOST = 'kilde-a.example.invalid';
const CONF = { source: 'kilde-a', base: `https://${HOST}`, auth: 'KILDE_A_ID', prefix: 'ka-', feed_prefix: 'ka-auto-',
  id_pattern: '^ST\\d+$', road_holder: 'veieier', tz: 'Europe/Oslo' };

/** Databasen med kilden, nøkkelen og oppsettet for innleggingen. */
async function seeded({ conf = CONF } = {}) {
  resetKvConf(); resetAuthSpecs(); resetSources();
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare(`INSERT INTO sources (id, label, credit, credit_url) VALUES ('kilde-a', 'Kilde A', 'Kilde A, CC BY 4.0', 'https://kilde-a.example.invalid/')`).run();
  await db.prepare(`INSERT INTO auth_keys (name, host, mode) VALUES ('KILDE_A_ID', ?, 'basic-user')`).bind(HOST).run();
  if (conf) await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('discover', ?)`).bind(JSON.stringify(conf)).run();
  return db;
}

const at = Date.UTC(2026, 6, 15, 12, 5) / 1000;
const sources = { data: [
  { id: 'ST90001', name: 'TESTFJELLET', geometry: { coordinates: [16.0, 68.0] }, masl: 620, distance: 3, stationHolders: ['ETATEN'] },
  { id: 'ST90002', name: 'TESTDALEN BRU', geometry: { coordinates: [16.1, 68.05] }, masl: 20, distance: 8, stationHolders: ['VEIEIEREN'] },
  { id: 'ST90003', name: 'LANGT UNNA', geometry: { coordinates: [18, 69] }, masl: 5, distance: 80 },
  { id: 'ST90004', name: 'NEDLAGT', geometry: { coordinates: [16, 68] }, masl: 5, distance: 2, validTo: '2001-01-01T00:00:00.000Z' },
  { id: 'ST90005', name: 'BARE TEMPERATUR', geometry: { coordinates: [16, 68] }, masl: 5, distance: 2 },
] };
const series = { data: [
  { sourceId: 'ST90001:0', elementId: 'wind_speed', timeResolution: 'PT1H' },
  { sourceId: 'ST90001:0', elementId: 'wind_speed', timeResolution: 'PT10M' },
  { sourceId: 'ST90002:0', elementId: 'wind_speed', timeResolution: 'PT1H' },
  { sourceId: 'ST90002:0', elementId: 'wind_speed', timeResolution: 'PT10M', validTo: '2010-01-01T00:00:00.000Z' },
] };
const obs = { data: [
  { sourceId: 'ST90001:0', referenceTime: '2026-07-15T12:00:00.000Z', observations: [{ elementId: 'wind_speed', value: 6.1, timeOffset: 'PT0H' }, { elementId: 'surface_snow_thickness', value: 40, timeOffset: 'PT0H' }] },
  { sourceId: 'ST90002:0', referenceTime: '2026-07-15T12:00:00.000Z', observations: [{ elementId: 'wind_speed', value: 2.0, timeOffset: 'PT0H' }] },
] };

const kilde = (calls) => async (u, init) => {
  const url = new URL(u);
  calls.push(url.pathname);
  assert.equal(url.hostname, HOST);
  assert.equal(init.headers.Authorization, `Basic ${btoa('klient-0:')}`);
  if (url.pathname.startsWith('/sources/')) return Response.json(sources);
  if (url.pathname.startsWith('/observations/availableTimeSeries/')) return Response.json(series);
  return Response.json(obs);
};

test('finner stasjonene med vind i området, med fineste oppløsning og veistasjon fra eieren', async () => {
  const db = await seeded();
  await db.prepare(`INSERT INTO areas (id, lat, lon, km) VALUES ('omr-1', 68, 16, 30)`).run();
  const env = { WX_DB: db, KILDE_A_ID: 'klient-0' };
  const calls = [];
  const r = await discoverJob(env, { fetcher: kilde(calls), at });
  assert.deepEqual([r.found, r.added, r.feeds], [2, 2, 2]);
  const list = await stations(db);
  assert.deepEqual(list.map((s) => [s.id, s.name, s.kind, s.source, s.site]).sort(), [
    ['ka-st90001', 'Testfjellet', 'official', 'kilde-a', 'mountain'],
    ['ka-st90002', 'Testdalen Bru', 'road', 'kilde-a', 'road'],
  ]);
  assert.deepEqual([list[0].credit, list[0].credit_url], ['Kilde A, CC BY 4.0', 'https://kilde-a.example.invalid/']);
  const ref = await db.prepare(`SELECT source_ref, source FROM stations WHERE id = 'ka-st90001'`).first();
  assert.deepEqual({ ...ref }, { source_ref: 'elements:ST90001', source: 'kilde-a' });
  const { results: f } = await db.prepare(`SELECT id, min_s, url, format, auth, source FROM feeds ORDER BY id`).all();
  assert.deepEqual(f.map((x) => [x.id, x.min_s, x.format, x.auth, x.source]),
    [['ka-auto-3600-1', 3600, 'elements', 'KILDE_A_ID', 'kilde-a'], ['ka-auto-600-1', 600, 'elements', 'KILDE_A_ID', 'kilde-a']]);
  assert.match(f[1].url, /sources=ST90001&referencetime=latest/);
  // Neste time: området er sjekket, ingenting å gjøre
  assert.deepEqual(await discoverJob(env, { fetcher: kilde([]), at: at + 3600 }), { area: null });
  // Innsamleren henter begge med én kilde per oppløsning
  const seen = [];
  await harvest(env, { fetcher: kilde(seen), at });
  assert.equal(seen.length, 2);
  assert.deepEqual((await observations(db, 'ka-st90001', at - 3600, at)).map((o) => [o.wind_ms, o.snow_cm]), [[6.1, 40]]);
});

test('uten oppsett eller nøkkel hoppes jobben over, og feil fra kilden gir prøv igjen', async () => {
  const bare = await seeded({ conf: null });
  assert.deepEqual(await discoverJob({ WX_DB: bare, KILDE_A_ID: 'k' }), { skipped: 'mangler oppsett' });
  resetKvConf();
  const db = await seeded();
  assert.deepEqual(await discoverJob({ WX_DB: db }), { skipped: 'mangler nøkkel' });
  await db.prepare(`INSERT INTO areas (id, lat, lon, km) VALUES ('omr-1', 68, 16, 30)`).run();
  const r = await discoverJob({ WX_DB: db, KILDE_A_ID: 'k' }, { fetcher: async () => new Response('', { status: 503 }), at });
  assert.deepEqual(r, { area: 'omr-1', error: 'svar 503' });
  assert.equal((await db.prepare('SELECT last_at FROM areas').first()).last_at, null);
});

test('mange stasjoner deles på flere kall', async () => {
  const db = await seeded();
  const cfg = await discoverConf(db);
  for (let i = 0; i < BATCH + 5; i++) {
    await db.prepare(`INSERT INTO stations (id, name, kind, visibility, source_ref, res_s) VALUES (?, 'X', 'official', 'all', ?, 600)`)
      .bind(`ka-st${i}`, `elements:ST${i}`).run();
  }
  assert.equal(await rebuildFeeds(db, cfg), 2);
  // En stasjon med egen kilde er ikke med i fellesskallene
  await db.prepare(`INSERT INTO feeds (id, station, format, url) VALUES ('egen', 'ka-st0', 'elements', 'https://kilde-a.example.invalid/x')`).run();
  await rebuildFeeds(db, cfg);
  const { results } = await db.prepare(`SELECT url FROM feeds WHERE id LIKE 'ka-auto-%'`).all();
  assert.ok(results.every((r) => r.url.startsWith('https://kilde-a.example.invalid/observations/')));
  assert.ok(!results.some((r) => /sources=ST0[,&]|,ST0[,&]/.test(r.url)));
});

test('ugyldig oppsett gir ingen innlegging', async () => {
  for (const bad of [{ ...CONF, base: 'http://kilde-a.example.invalid' }, { ...CONF, prefix: 'Store bokstaver' }, { ...CONF, id_pattern: '(' }, { ...CONF, auth: null }]) {
    const db = await seeded({ conf: bad });
    assert.equal(await discoverConf(db), null, JSON.stringify(bad));
  }
});

test('en stasjon som er flyttet, får ny posisjon og høyde neste gang området sjekkes', async () => {
  const db = await seeded();
  await db.prepare(`INSERT INTO areas (id, name, lat, lon, km, enabled) VALUES ('a1', 'Test', 68, 16, 30, 1)`).run();
  await discoverJob({ WX_DB: db, KILDE_A_ID: 'klient-0' }, { fetcher: kilde([]), at });
  const moved = structuredClone(sources);
  moved.data[0].geometry.coordinates = [16.2, 68.1];
  moved.data[0].masl = 700;
  const f2 = async (u, init) => (new URL(u).pathname.startsWith('/sources/') ? Response.json(moved) : kilde([])(u, init));
  await discoverJob({ WX_DB: db, KILDE_A_ID: 'klient-0' }, { fetcher: f2, at: at + 8 * 86400 });
  const s = (await stations(db)).find((x) => x.id === 'ka-st90001');
  assert.deepEqual([s.lat, s.lon, s.elevation_m], [68.1, 16.2, 700]);
  assert.equal((await stations(db)).filter((x) => x.id === 'ka-st90001').length, 1);
});

test('hele landet: stasjoner med vind eller temperatur i to oppslag, nord først, og uten historikk utenfor områdene', async () => {
  const { queueBackfill } = await import('../../src/history.js');
  const db = await seeded();
  await db.prepare(`INSERT INTO areas (id, name, lat, lon, km, country) VALUES ('land-xx', 'Landet', 0, 0, 0, 'NO')`).run();
  await db.prepare(`INSERT INTO areas (id, name, lat, lon, km) VALUES ('omr-1', 'Område', 60, 10, 30)`).run();
  const src = { data: [
    { id: 'ST90010', name: 'NORDPUNKTET', geometry: { coordinates: [25, 70.5] }, masl: 12 },
    { id: 'ST90011', name: 'SØRPUNKTET', geometry: { coordinates: [10.1, 60.05] }, masl: 200, stationHolders: ['VEIEIEREN'] },
    { id: 'ST90012', name: 'NEDLAGT', geometry: { coordinates: [10, 61] }, validTo: '2020-01-01T00:00:00.000Z' },
  ] };
  const calls = [];
  const fetcher = async (u) => {
    const url = new URL(u);
    calls.push(url.pathname + url.search);
    if (url.pathname.startsWith('/sources/')) return Response.json(src);
    const el = url.searchParams.get('elements');
    if (el === 'wind_speed') return Response.json({ data: [{ sourceId: 'ST90010:0', timeResolution: 'PT10M' }, { sourceId: 'ST90012:0', timeResolution: 'PT10M' }] });
    return Response.json({ data: [{ sourceId: 'ST90011:0', timeResolution: 'PT1H' }, { sourceId: 'ST90010:0', timeResolution: 'PT1H' }] });
  };
  const r = await discoverJob({ WX_DB: db, KILDE_A_ID: 'k' }, { fetcher, at });
  assert.equal(r.area, 'land-xx');
  assert.deepEqual([r.found, r.added], [2, 2]);
  assert.equal(calls.length, 3);
  assert.match(calls[0], /country=NO/);
  const { results } = await db.prepare(`SELECT id, kind, res_s FROM stations ORDER BY id`).all();
  assert.deepEqual(results.map((s) => [s.id, s.kind, s.res_s]), [['ka-st90010', 'official', 600], ['ka-st90011', 'road', 3600]]);
  // Historikk bare for stasjonen innenfor området med punkt
  await queueBackfill(db, at);
  const { results: q } = await db.prepare('SELECT DISTINCT station FROM backfill').all();
  assert.deepEqual(q.map((x) => x.station), ['ka-st90011']);
});
