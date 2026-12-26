// Webkameraene ved stasjonene (src/cameras.js). Oppdiktede stasjoner, kameraer og adresser, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { putStation, stations } from '../../src/api.js';
import { cameraImage, toCamera } from '../../src/cameras.js';
import { memoryD1 } from './helpers.mjs';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

async function setup() {
  const db = await memoryD1();
  await putStation(db, 'mast-a', { name: 'Testmasten', kind: 'private', place: 'sted-a' });
  await putStation(db, 'mast-b', { name: 'Testmasten reserve', kind: 'private', place: 'sted-a' });
  await putStation(db, 'apen-1', { name: 'Åpen', kind: 'official', visibility: 'all' });
  await putStation(db, 'apen-2', { name: 'Uten kamera', kind: 'official', visibility: 'all' });
  const cam = (id, o) => db.prepare(`INSERT INTO cameras (id, station, place, name, mode, page_url, image_url, credit, credit_url, refresh_s, enabled, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, o.station ?? null, o.place ?? null, o.name, o.mode ?? 'link', o.page_url ?? null,
    o.image_url ?? null, o.credit ?? null, o.credit_url ?? null, o.refresh_s ?? null, o.enabled ?? 1, o.sort ?? 0).run();
  await cam('kam-1', { place: 'sted-a', name: 'Mot nord', page_url: 'http://kamera.example.invalid/side', image_url: 'http://kamera.example.invalid/1.jpg', credit: 'Testeieren', refresh_s: 1800 });
  await cam('kam-2', { place: 'sted-a', name: 'Mot sør', page_url: 'http://kamera.example.invalid/side', sort: 1 });
  await cam('kam-3', { station: 'apen-1', name: 'Utsikt', mode: 'image', image_url: 'https://bilde.example.invalid/siste.jpg', credit: 'Åpen kilde', credit_url: 'https://bilde.example.invalid/', refresh_s: 600 });
  await cam('kam-4', { station: 'apen-1', name: 'Av', page_url: 'https://bilde.example.invalid/', enabled: 0 });
  await cam('kam-5', { station: 'apen-2', name: 'Ingenting å vise' });
  await cam('kam-6', { station: 'apen-1', name: 'Bilde uten kreditering', mode: 'image', image_url: 'https://bilde.example.invalid/b.jpg', page_url: 'https://bilde.example.invalid/b', sort: 2 });
  return db;
}

test('kameraene følger stasjonen eller stedet, i rekkefølge, og bare de som er slått på og har noe å vise', async () => {
  const db = await setup();
  const own = await stations(db, { owner: true });
  const by = Object.fromEntries(own.map((s) => [s.id, s.cameras?.map((c) => c.id) ?? null]));
  assert.deepEqual(by, { 'mast-a': ['kam-1', 'kam-2'], 'mast-b': ['kam-1', 'kam-2'], 'apen-1': ['kam-3', 'kam-6'], 'apen-2': null });
  assert.ok(!('cameras' in own.find((s) => s.id === 'apen-2')), 'uten kamera er feltet ikke med');
});

test('bildeadressen går aldri ut, og et kamera som skal lenke, viser ikke bildet selv om adressen finnes', async () => {
  const db = await setup();
  const all = JSON.stringify(await stations(db, { owner: true }));
  assert.ok(!all.includes('1.jpg') && !all.includes('siste.jpg') && !all.includes('b.jpg'));
  const a = (await stations(db, { owner: true })).find((s) => s.id === 'mast-a').cameras[0];
  assert.deepEqual(a, { id: 'kam-1', name: 'Mot nord', mode: 'link', image: null, page_url: 'http://kamera.example.invalid/side', credit: 'Testeieren', credit_url: null, refresh_s: 1800 });
  const o = (await stations(db)).find((s) => s.id === 'apen-1').cameras;
  assert.equal(o[0].mode, 'image');
  assert.equal(o[0].image, '/api/v1/cameras/kam-3/image');
  assert.equal(o[1].mode, 'link', 'uten kreditering vises bare lenken');
});

test('kameraet ved en privat stasjon er like privat som stasjonen', async () => {
  const db = await setup();
  const other = await stations(db, { owner: false });
  assert.ok(!other.some((s) => s.id.startsWith('mast-')));
  assert.ok(!JSON.stringify(other).includes('kam-1'));
});

test('feltet følger datakontrakten', async () => {
  const db = await setup();
  const ajv = new Ajv({ allErrors: true, strict: true }); addFormats(ajv);
  for (const n of ['observation', 'station']) ajv.addSchema(JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url))));
  const v = ajv.getSchema('urn:wx:schema:v1:station');
  for (const s of await stations(db, { owner: true })) assert.ok(v(s), JSON.stringify(v.errors));
});

test('ugyldige adresser i databasen blir ikke lenker', () => {
  const c = toCamera({ id: 'x', name: '', mode: 'image', page_url: 'javascript:alert(1)', image_url: 'file:///etc/passwd', credit: 'K', credit_url: 'data:text/html,x' });
  assert.deepEqual(c, { id: 'x', name: 'Webkamera', mode: 'link', image: null, page_url: null, credit: 'K', credit_url: null, refresh_s: null });
});

test('bildet hentes gjennom Workeren med hurtiglager og uten noe fra brukeren, og bare for kameraer som viser bilder', async () => {
  const db = await setup();
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push({ url, init });
    return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Last-Modified': 'Sat, 26 Dec 2026 15:00:11 GMT', 'Set-Cookie': 'a=b' } });
  };
  const env = { WX_DB: db, USER_AGENT: 'wx-test' };
  const r = await cameraImage(env, 'kam-3', { owner: false, fetcher });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(r.headers.get('Last-Modified'), 'Sat, 26 Dec 2026 15:00:11 GMT');
  assert.equal(r.headers.get('Set-Cookie'), null);
  assert.match(r.headers.get('Cache-Control'), /^private/);
  assert.equal((await r.arrayBuffer()).byteLength, JPEG.length);
  assert.equal(asked[0].url, 'https://bilde.example.invalid/siste.jpg');
  assert.equal(asked[0].init.headers['User-Agent'], 'wx-test');
  assert.equal(asked[0].init.redirect, 'manual');
  assert.equal(asked[0].init.cf.cacheTtl, 300, 'halve takten');
  // Lenke-kameraer, private kameraer for andre, avslåtte, uten kreditering og ukjente: ingen henting
  for (const [id, owner] of [['kam-1', true], ['kam-1', false], ['kam-4', true], ['kam-6', true], ['finnes-ikke', true], ['../x', true]]) {
    assert.equal(await cameraImage(env, id, { owner, fetcher }), null, id);
  }
  assert.equal(asked.length, 1);
});

test('kilden svarer ikke med et bilde: 502, og innholdet sendes ikke videre', async () => {
  const db = await setup();
  const env = { WX_DB: db };
  for (const res of [
    new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
    new Response(null, { status: 302, headers: { Location: 'https://annen.example.invalid/' } }),
    new Response(JPEG, { status: 404, headers: { 'Content-Type': 'image/jpeg' } }),
    new Response(JPEG, { headers: { 'Content-Type': 'image/svg+xml' } }),
    new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(6 * 1024 * 1024) } }),
  ]) {
    const r = await cameraImage(env, 'kam-3', { fetcher: async () => res });
    assert.equal(r.status, 502);
  }
  const r = await cameraImage(env, 'kam-3', { fetcher: async () => { throw new Error('nede'); } });
  assert.equal(r.status, 502);
});

test('kamerakartet: bare https med {lat} og {lon}, ellers av', async () => {
  const { cameraMap, resetCameraMap } = await import('../../src/cameras.js');
  const db = await memoryD1();
  await putStation(db, 'x-1', { name: 'X', kind: 'official' });
  resetCameraMap();
  assert.deepEqual(await cameraMap(db), { enabled: false });
  for (const [conf, on] of [[{ url: 'http://kart.example.invalid/?{lat},{lon}' }, false], [{ url: 'https://kart.example.invalid/' }, false], ['ikke json', false],
    [{ url: 'https://kart.example.invalid/k?{lat},{lon},11', credit: 'Kartkilden', credit_url: 'javascript:x' }, true]]) {
    await db.prepare("INSERT OR REPLACE INTO app_kv (k, v) VALUES ('camera_map', ?)").bind(typeof conf === 'string' ? conf : JSON.stringify(conf)).run();
    resetCameraMap();
    const m = await cameraMap(db);
    assert.equal(m.enabled, on, JSON.stringify(conf));
    if (on) assert.deepEqual(m, { enabled: true, url: 'https://kart.example.invalid/k?{lat},{lon},11', label: 'Webkameraer i nærheten', credit: 'Kartkilden', credit_url: null });
  }
});
