// Været nå ved et startsted i Flylogg (src/takeoffnow.js, RPC takeoffNow). Oppdiktede stasjoner, kameraer og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { putStation } from '../../src/api.js';
import { ensureSchema } from '../../src/schema.js';
import { takeoffNow, viewerFrom } from '../../src/takeoffnow.js';
import { cameraImage } from '../../src/cameras.js';
import { memoryD1 } from './helpers.mjs';

const START = { lat: 61.2, lon: 10.4, elevation_m: 560 };
const now = Math.floor(Date.now() / 1000);

async function setup() {
  const db = await memoryD1();
  await ensureSchema(db);
  // To private målere på starten (bare VIP), en åpen stasjon i dalen 2 km unna, og en veistasjon 11 km unna
  await putStation(db, 'mast-a', { name: 'Toppen (A)', kind: 'private', visibility: 'vip', place: 'sted-a', lat: 61.2003, lon: 10.4004, masl: 540, credit: 'Eier Testesen' });
  await putStation(db, 'mast-b', { name: 'Toppen (B)', kind: 'private', visibility: 'vip', place: 'sted-a', lat: 61.2003, lon: 10.4004, masl: 540 });
  await putStation(db, 'dal-1', { name: 'Dalen', kind: 'official', visibility: 'all', lat: 61.19, lon: 10.43, masl: 50, credit: 'Åpen kilde' });
  await putStation(db, 'vei-st', { name: 'Veien', kind: 'road', visibility: 'all', lat: 61.1, lon: 10.4, masl: 60 });
  const obs = (s, w, flags = 0) => db.prepare('INSERT INTO obs (station, time, wind_ms, gust_ms, dir_deg, temp_c, flags) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(s, now - 300, w, w + 2, 200, -3, flags).run();
  await obs('mast-a', 4.2); await obs('mast-b', 0, 0xffff); await obs('dal-1', 2.1); await obs('vei-st', 1);
  const cam = (id, o) => db.prepare(`INSERT INTO cameras (id, station, place, name, mode, image_url, enabled, sort, audience, lat, lon, near_m)
    VALUES (?, ?, ?, ?, 'image', 'https://kamera.example.invalid/' || ?, ?, ?, ?, ?, ?, ?)`).bind(id, o.station ?? null, o.place ?? null, o.name, id, o.enabled ?? 1, o.sort ?? 0, o.audience ?? 'station', o.lat ?? null, o.lon ?? null, o.near_m ?? null).run();
  await cam('kam-1', { place: 'sted-a', name: 'Toppen mot nord' });
  await cam('kam-2', { place: 'sted-a', name: 'Toppen mot sør', sort: 1 });
  await cam('vei-4', { station: 'vei-st', name: 'Veien mot byen', audience: 'all' });
  await cam('vei-9', { station: 'dal-1', name: 'Dalen', audience: 'all' });
  // Et åpent kamera med posisjon 300 m fra dalstasjonen: hører til dalen, ikke starten
  await cam('geo-1', { name: 'Fritt kamera', audience: 'all', lat: 61.1903, lon: 10.4304, near_m: 3000 });
  return db;
}

test('vanlig bruker: åpne stasjoner, ingen private, og ingen kameraer bare fordi de er i nærheten', async () => {
  const db = await setup();
  const r = await takeoffNow(db, 'toppen', START, { rights: [] });
  assert.deepEqual(r.stations.map((s) => s.id), ['dal-1', 'vei-st']);
  assert.ok(r.stations.every((s) => !s.on_start));
  assert.deepEqual(r.cameras, [], 'veikameraet 11 km unna og dalkameraet hører ikke til starten');
});

test('VIP ser målerne og kameraene på starten, uten eiernavn', async () => {
  const db = await setup();
  const r = await takeoffNow(db, 'toppen', START, { rights: ['private'] });
  assert.deepEqual(r.stations.slice(0, 2).map((s) => [s.id, s.on_start]), [['mast-a', true], ['mast-b', true]]);
  assert.equal(r.stations[0].credit, null, 'ingen kreditering eller eier for private stasjoner');
  assert.ok(!JSON.stringify(r).includes('Testesen'));
  assert.deepEqual(r.cameras.map((c) => [c.id, c.on_start, c.linked]), [['kam-1', true, false], ['kam-2', true, false]]);
  assert.ok(!JSON.stringify(r).includes('example.invalid'), 'bildeadressen går aldri ut');
  assert.ok(r.stations[1].latest.quality.length > 0, 'kvalitetsflaggene følger målingen');
  assert.deepEqual((await takeoffNow(db, 'toppen', START, { owner: true })).cameras.map((c) => c.id), ['kam-1', 'kam-2']);
});

test('et kamera koblet for hånd kommer først, med hva det viser, og bare for dem som ser det', async () => {
  const db = await setup();
  await db.prepare("INSERT INTO camera_takeoffs (camera, takeoff, view, sort) VALUES ('vei-4', 'toppen', 'Ser mot toppen fra sør', 0), ('kam-2', 'nabo', 'Så vidt i bildet', 0)").run();
  const vip = await takeoffNow(db, 'toppen', START, { rights: ['private'] });
  assert.deepEqual(vip.cameras.map((c) => c.id), ['vei-4', 'kam-1', 'kam-2']);
  assert.deepEqual(vip.cameras[0], { id: 'vei-4', name: 'Veien mot byen', credit: null, view: 'Ser mot toppen fra sør', linked: true, on_start: false });
  // Koblet til et annet sted, men kameraet følger den private stasjonen: vanlige brukere ser det ikke
  assert.deepEqual((await takeoffNow(db, 'nabo', START, { rights: [] })).cameras, []);
  assert.deepEqual((await takeoffNow(db, 'nabo', START, { rights: ['private'] })).cameras.map((c) => c.id), ['kam-2', 'kam-1']);
});

test('unntak per person fra Konto skjuler stasjonen', async () => {
  const db = await setup();
  const { results } = await db.prepare("SELECT id, number FROM stations WHERE id = 'dal-1'").all();
  if (results[0]?.number == null) await db.prepare("UPDATE stations SET number = 77 WHERE id = 'dal-1'").run();
  const no = (await db.prepare("SELECT number FROM stations WHERE id = 'dal-1'").first()).number;
  const r = await takeoffNow(db, 'toppen', START, { rights: [], deny: [`station:${no}`] });
  assert.deepEqual(r.stations.map((s) => s.id), ['vei-st']);
});

test('viewerFrom tar bare eier eller rettighetene, og ugyldige kall stoppes', async () => {
  assert.equal(viewerFrom(null).owner, false);
  assert.equal(viewerFrom({ priv: true, allow: [], deny: [] }).priv, false, 'en ferdig seer godtas ikke fra RPC');
  assert.equal(viewerFrom({ rights: ['private'] }).priv, true);
  const db = await setup();
  await assert.rejects(takeoffNow(db, 'Ikke gyldig', START, null), RangeError);
  await assert.rejects(takeoffNow(db, 'toppen', { lat: 'x' }, null), RangeError);
});

test('kamerabildet via RPC følger den samme tilgangen', async () => {
  const db = await setup();
  const fetcher = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0, 0xff, 0xd9]), { headers: { 'Content-Type': 'image/jpeg' } });
  const env = { WX_DB: db, USER_AGENT: 'wx-test' };
  assert.equal(await cameraImage(env, 'kam-1', { owner: viewerFrom({ rights: [] }), fetcher }), null);
  assert.equal((await cameraImage(env, 'kam-1', { owner: viewerFrom({ rights: ['private'] }), fetcher })).status, 200);
});

test('svaret følger datakontrakten', async () => {
  const db = await setup();
  await db.prepare("INSERT INTO camera_takeoffs (camera, takeoff, view) VALUES ('vei-4', 'toppen', 'Ser mot toppen')").run();
  const ajv = new Ajv({ allErrors: true, strict: true }); addFormats(ajv);
  const v = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/takeoffnow.json', import.meta.url))));
  for (const who of [null, { rights: ['private'] }, { owner: true }]) { const r = await takeoffNow(db, 'toppen', START, who); assert.ok(v(r), JSON.stringify(v.errors)); }
});

test('ringen regnes som på stasjonskortet: sektorene, fargen og hvordan retningen passer', async () => {
  const db = await setup();
  // Vinden kommer fra 200°: rett inn i en sektor 180–240 og 2,1 m/s i dalen, 1 m/s ved veien uten sektorer
  await putStation(db, 'dal-1', { name: 'Dalen', kind: 'official', visibility: 'all', lat: 61.19, lon: 10.43, masl: 50, credit: 'Åpen kilde', sectors: '180-240, 240-260:marginal' });
  const r = await takeoffNow(db, 'toppen', START, { rights: ['private'] });
  const by = Object.fromEntries(r.stations.map((s) => [s.id, s]));
  assert.deepEqual(by['dal-1'].sectors, [{ from: 180, to: 240, q: 'good' }, { from: 240, to: 260, q: 'marginal' }]);
  assert.equal(by['dal-1'].tone, 'ok');
  assert.equal(by['dal-1'].fit, 'Rett inn');
  assert.deepEqual(by['vei-st'].sectors, []);
  assert.equal(by['vei-st'].tone, 'calm', 'uten sektorer ingen grønn pil');
  assert.equal(by['vei-st'].fit, null);
  // Den fastlåste måleren (kvalitetsflagg) er nøytral og får grunnen, ikke «Rett inn»
  assert.equal(by['mast-b'].tone, 'calm');
  assert.equal(by['mast-b'].fit, null);
});
