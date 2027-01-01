// Webkameraene ved stasjonene (src/cameras.js). Oppdiktede stasjoner, kameraer og adresser, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { putStation, stations } from '../../src/api.js';
import { cameraImage, toCamera, cameraArchiveJob, cameraShots, cameraShot, canShare, cameraNow } from '../../src/cameras.js';
import { memoryD1 } from './helpers.mjs';
import { updateCollection } from '../../src/collection.js';

// Den minste JPEG-en vasken godtar (src/metaclean.js): start, JFIF, ett skann og slutt. jpegWith legger bytene inn i
// bildedataene, så bildene blir ulike også etter vasken (bytes etter slutten tas bort).
const jpegWith = (...data) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0,
  0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0, ...data, 0xff, 0xd9]);
const JPEG = jpegWith();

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
  assert.equal(o[1].mode, 'image', 'krediteringen er valgfri');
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
  assert.equal(asked[0].init.redirect, 'follow', 'videresending fra kameraet følges, bildet sjekkes uansett');
  assert.equal(asked[0].init.cf.cacheTtl, 300, 'halve takten');
  // Lenke-kameraer, private kameraer for andre, avslåtte, uten kreditering og ukjente: ingen henting
  for (const [id, owner] of [['kam-1', true], ['kam-1', false], ['kam-4', true], ['finnes-ikke', true], ['../x', true]]) {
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
    new Response('<html>', { headers: { 'Content-Type': 'application/octet-stream' } }),
    new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(6 * 1024 * 1024) } }),
  ]) {
    // Prøv hver type feil uten ventetid fra forrige tilfelle.
    await db.prepare("UPDATE cameras SET retry_at = 0, image_fails = 0 WHERE id = 'kam-3'").run();
    const r = await cameraImage(env, 'kam-3', { fetcher: async () => res });
    assert.equal(r.status, 502);
  }
  await db.prepare("UPDATE cameras SET retry_at = 0, image_fails = 0 WHERE id = 'kam-3'").run();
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

test('kamerabildet vises uten metadata fra kameraet (produsent, modell, serienummer, tidspunkt, posisjon)', async () => {
  const db = await setup();
  await db.prepare("UPDATE cameras SET mode = 'image', no_cache = 1 WHERE id = 'kam-1'").run();
  const src = readFileSync(new URL('../fixtures/metaclean/test.jpg', import.meta.url));
  const r = await cameraImage({ WX_DB: db }, 'kam-1', { owner: true, fetcher: async () => new Response(src, { headers: { 'Content-Type': 'image/jpeg' } }) });
  assert.equal(r.status, 200);
  const b = Buffer.from(await r.arrayBuffer());
  assert.ok(src.includes('SERIE12345'));
  for (const x of ['SERIE12345', 'Testkamera', 'Testprodusent', 'Test Fotograf', '2026:06:01']) assert.ok(!b.includes(x), x);
});

test('no_cache: bildet går rett gjennom uten hurtiglager', async () => {
  const db = await setup();
  await db.prepare("UPDATE cameras SET mode = 'image', no_cache = 1 WHERE id = 'kam-1'").run();
  const asked = [];
  const r = await cameraImage({ WX_DB: db }, 'kam-1', { owner: true, fetcher: async (url, init) => { asked.push(init); return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  assert.equal(asked[0].cache, 'no-store');
  assert.equal(asked[0].cf, undefined);
  assert.equal(await cameraImage({ WX_DB: db }, 'kam-1', { owner: false, fetcher: async () => { throw new Error('nei'); } }), null, 'privat stasjon: bare eieren');
});

test('nærhet avgjør bare hvor et kamera vises: et kamera ved et privat sted er privat til audience er all', async () => {
  const db = await setup();
  await putStation(db, 'nabo-1', { name: 'Nabo', kind: 'official', visibility: 'all' });
  await putStation(db, 'langt-1', { name: 'Langt unna', kind: 'official', visibility: 'all' });
  await db.prepare('UPDATE stations SET lat = ?, lon = ? WHERE id = ?').bind(61.03, 9.5, 'nabo-1').run();
  await db.prepare('UPDATE stations SET lat = ?, lon = ? WHERE id = ?').bind(61.2, 9.5, 'langt-1').run();
  // Kamera på det private stedet med posisjon og near_m, men uten utvidet publikum
  await db.prepare("UPDATE cameras SET mode = 'image', lat = 61.0, lon = 9.5, near_m = 4000, archive_h = 24 WHERE id = 'kam-1'").run();
  // Kamera fra en liste uten stasjon, 300 m fra naboen
  await db.prepare(`INSERT INTO cameras (id, name, mode, image_url, lat, lon, source) VALUES ('liste-1', 'Veikryss mot nord', 'image', 'https://bilde.example.invalid/v.jpg', 61.0327, 9.5, 'liste')`).run();
  const fetcher = async () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } });
  const RAW = { list: async () => ({ objects: [], truncated: false }) };
  const env = { WX_DB: db, RAW };
  const seen = async (owner) => Object.fromEntries((await stations(db, { owner })).map((s) => [s.id, s.cameras?.map((c) => c.id) ?? null]));
  let by = await seen(false);
  assert.deepEqual(by['nabo-1'], ['liste-1'], 'det private kameraet vises ikke via naboen');
  assert.equal(by['langt-1'], null);
  // Samme avgjørelse for siste bilde og tidslinja
  assert.equal(await cameraImage(env, 'kam-1', { owner: false, fetcher }), null);
  assert.equal(await cameraShots(env, 'kam-1', { owner: false }), null);
  assert.equal(await cameraShot(env, 'kam-1', String(Date.now() - 60e3), { owner: false }), null);
  assert.equal((await cameraImage(env, 'liste-1', { owner: false, fetcher })).status, 200);
  // Eieren ser det ved stedet
  assert.deepEqual((await stations(db, { owner: true })).find((s) => s.id === 'mast-a').cameras.map((c) => c.id), ['kam-1', 'kam-2']);
  // Med ja fra eieren (audience 'all'): alle innloggede, og nærmeste først ved naboen
  await db.prepare("UPDATE cameras SET audience = 'all' WHERE id = 'kam-1'").run();
  by = await seen(false);
  assert.deepEqual(by['nabo-1'], ['liste-1', 'kam-1']);
  // Ved naboen er kam-1 «i nærheten» med avstanden, ved sitt eget sted ikke. liste-1 er rundt 300 m unna: regnes som naboens eget.
  const nabo = (await stations(db, { owner: false })).find((s) => s.id === 'nabo-1').cameras;
  assert.equal(nabo.find((c) => c.id === 'liste-1').near_m, undefined);
  assert.ok(Math.abs(nabo.find((c) => c.id === 'kam-1').near_m - 3336) < 20);
  assert.equal((await stations(db, { owner: true })).find((s) => s.id === 'mast-a').cameras.find((c) => c.id === 'kam-1').near_m, undefined);
  assert.equal((await cameraImage(env, 'kam-1', { owner: false, fetcher })).status, 200);
  assert.ok(await cameraShots(env, 'kam-1', { owner: false }));
});

test('kameralista: feltene fra oppsettet, bare https og gyldige punkter, og de som forsvinner, slås av', async () => {
  const { cameraJob, parseCameraList } = await import('../../src/cameras.js');
  const db = await setup();
  const conf = { id: 'liste', url: 'https://liste.example.invalid/kameraer.json', fields: { id: 'K', name: 'N', direction: 'R', image: 'B', ok: 'S', ok_value: 'ja' },
    credit: 'Listekilden', credit_url: 'https://liste.example.invalid/', mode: 'image', refresh_s: 600, near_m: 1000 };
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('camera_sources', ?)").bind(JSON.stringify([conf])).run();
  const pt = (k, lon, lat, o = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { K: k, N: 'Bru', R: 'Nord', B: `https://bilde.example.invalid/${k}`, S: 'ja', ...o } });
  const list = { type: 'FeatureCollection', features: [pt('A_1', 9.5, 61.0), pt('B_2', 9.6, 61.1, { S: 'nei' }), pt('C', 9.6, 61.1, { B: 'http://usikker.example.invalid/c' }), pt('D', 200, 61)] };
  assert.equal(parseCameraList(conf, list).length, 2);
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } }); };
  const now = Date.parse('2026-12-26T12:00:00Z');
  assert.deepEqual(await cameraJob({ WX_DB: db }, { fetcher, now }), { liste: { n: 2, on: 1 } });
  const { results } = await db.prepare("SELECT id, name, enabled, credit, near_m FROM cameras WHERE source = 'liste' ORDER BY id").all();
  assert.deepEqual(results, [{ id: 'liste-a-1', name: 'Bru mot Nord', enabled: 1, credit: 'Listekilden', near_m: 1000 }, { id: 'liste-b-2', name: 'Bru mot Nord', enabled: 0, credit: 'Listekilden', near_m: 1000 }]);
  // Samme døgn: ingen ny henting. Neste døgn uten A_1: den slås av
  await cameraJob({ WX_DB: db }, { fetcher, now: now + 3600e3 });
  assert.equal(calls, 1);
  list.features = list.features.slice(1);
  await cameraJob({ WX_DB: db }, { fetcher, now: now + 25 * 3600e3 });
  assert.equal((await db.prepare("SELECT enabled FROM cameras WHERE id = 'liste-a-1'").first()).enabled, 0);
});

// ---- Tidslinja (archive_h): bildene i R2 de siste timene ----

/** R2 i minnet, bare det tidslinja bruker. */
function memoryR2() {
  const m = new Map();
  return {
    m,
    async put(key, body, o = {}) { m.set(key, { body: new Uint8Array(body), httpMetadata: o.httpMetadata || {}, customMetadata: o.customMetadata || {} }); },
    async get(key) { const v = m.get(key); return v ? { body: v.body, httpMetadata: v.httpMetadata } : null; },
    async delete(keys) { for (const k of [].concat(keys)) m.delete(k); },
    async list({ prefix = '', limit = 1000, cursor, startAfter } = {}) {
      const all = [...m.keys()].filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort();
      const from = cursor ? Number(cursor) : 0;
      const objects = all.slice(from, from + limit).map((key) => ({ key, customMetadata: m.get(key).customMetadata }));
      const truncated = from + limit < all.length;
      return { objects, truncated, cursor: truncated ? String(from + limit) : undefined };
    },
  };
}

test('Hent nå gir ett ferskt bilde uten lagring og avviser pause, lenker og nye klikk', async () => {
  const db = await setup(), RAW = memoryR2(), env = { WX_DB: db, RAW };
  const now = Date.UTC(2026, 4, 1);
  const calls = [];
  const fetcher = async (_, opts) => { calls.push(opts.cache); return new Response(JPEG); };
  const run = (id, seconds = 0) => cameraNow(env, id, { now: now + seconds * 1000, fetcher });
  assert.equal(await run('kam-1'), null);
  await db.prepare("UPDATE cameras SET pause_until = -1 WHERE id = 'kam-6'").run();
  assert.equal(await run('kam-6'), null);
  const pair = await Promise.all([run('kam-3'), run('kam-3')]);
  assert.equal(pair.filter(Boolean).length, 1);
  const res = pair.find(Boolean);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), JPEG);
  assert.equal(await run('kam-3', 599), null);
  assert.equal((await run('kam-3', 600)).status, 200);
  assert.deepEqual(calls, ['no-store', 'no-store']);
  assert.equal(RAW.m.size, 0);
});

test('manuell og planlagt arkivering deler reservasjon, validering og ventetid', async () => {
  const db = await setup(), RAW = memoryR2(), env = { WX_DB: db, RAW };
  await db.prepare("UPDATE cameras SET archive_h = 24 WHERE id = 'kam-3'").run();
  const now = Date.UTC(2026, 4, 1);
  const tags = [];
  const fetcher = async (_, opts) => {
    tags.push(opts.headers['If-None-Match']);
    if (tags.length === 1) return new Response(JPEG, { headers: { ETag: '"v1"' } });
    if (tags.length === 2) return new Response(null, { status: 304 });
    return new Response(null, { status: 429, headers: { 'Retry-After': '3600' } });
  };
  const run = (seconds) => cameraNow(env, 'kam-3', { now: now + seconds * 1000, fetcher });
  await Promise.all([run(0), cameraArchiveJob(env, { now, fetcher })]);
  assert.equal(tags.length, 1);
  assert.equal(await run(600), 'same');
  assert.equal(await run(1200), 'error');
  assert.equal(await run(2000), null);
  assert.deepEqual(tags, [undefined, '"v1"', '"v1"']);
  assert.equal(RAW.m.size, 1);
});

test('pause stanser bilde og tidslinje, og lagrede bilder beholder vanlig levetid', async () => {
  const db = await setup(), RAW = memoryR2(), env = { WX_DB: db, RAW };
  await db.prepare("UPDATE cameras SET archive_h = 2 WHERE id = 'kam-3'").run();
  const now = Date.UTC(2026, 4, 1), items = [{ kind: 'cameras', id: 'kam-3' }];
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(JPEG); };
  await cameraArchiveJob(env, { now, fetcher });
  await updateCollection(db, { items, seconds: 3600 }, now / 1000);
  assert.equal((await cameraImage(env, 'kam-3', { now, fetcher })).status, 423);
  await cameraArchiveJob(env, { now: now + 1800e3, fetcher });
  assert.equal(RAW.m.size, 1);
  assert.equal(calls, 1);
  assert.equal((await cameraImage(env, 'kam-3', { now: now + 3600e3, fetcher })).status, 200);
  await updateCollection(db, { items, seconds: -1 });
  await cameraArchiveJob(env, { now: now + 7201e3, fetcher });
  assert.equal(RAW.m.size, 0);
  assert.equal(calls, 2);
});

test('arkiv og visning deler ventetid etter feil, bare ett nytt forsøk, nullstill ved gyldig bilde', async () => {
  const db = await setup(), env = { WX_DB: db, RAW: memoryR2() }, t = Date.UTC(2026, 4, 1);
  await db.prepare("UPDATE cameras SET archive_h = 24 WHERE id = 'kam-3'").run();
  let calls = 0;
  const fetcher = async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503, headers: { 'Retry-After': '1800' } });
    if (calls === 2) throw new Error('nede');
    return new Response(JPEG);
  };
  const image = (seconds) => cameraImage(env, 'kam-3', { now: t + seconds * 1000, fetcher });
  await image(0);
  await cameraArchiveJob(env, { now: t + 1200e3, fetcher });
  await image(1799);
  assert.equal(calls, 1);
  await Promise.all([image(1800), image(1800)]);
  await image(2999);
  assert.equal(calls, 2);
  assert.equal((await image(3000)).status, 200);
  assert.equal((await db.prepare("SELECT image_fails FROM cameras WHERE id = 'kam-3'").first()).image_fails, 0);
});

test('tidslinja bruker kildefeltene ved ny henting, aldri vårt hentetidspunkt, og tåler like filer med nytt tidspunkt', async () => {
  for (const validators of [true, false]) {
    const db = await setup(), RAW = memoryR2(), env = { WX_DB: db, RAW };
    await db.prepare("UPDATE cameras SET archive_h = 24 WHERE id = 'kam-3'").run();
    const t = Date.UTC(2026, 4, 1), lm = new Date(t - 60000).toUTCString(), asked = [];
    const fetcher = async (_, opts) => {
      asked.push(opts.headers);
      if (validators && asked.length === 2) return new Response(null, { status: 304 });
      const headers = validators ? { ETag: '"v1"', 'Last-Modified': asked.length === 1 ? lm : new Date(t + 900e3).toUTCString() } : {};
      return new Response(JPEG, { headers });
    };
    for (const s of [0, 600, 900, 1200]) await cameraArchiveJob(env, { now: t + s * 1000, fetcher });
    assert.equal(asked.length, 3);
    assert.equal(asked[1]['If-None-Match'], validators ? '"v1"' : undefined);
    assert.equal(asked[1]['If-Modified-Since'], validators ? lm : undefined);
    assert.equal(RAW.m.size, 1);
    assert.equal((await db.prepare("SELECT image_fails FROM cameras WHERE id = 'kam-3'").first()).image_fails, 0);
  }
});

test('tidslinja: av som standard, ingen lagring og ingen shots i kontrakten', async () => {
  const db = await setup();
  const RAW = memoryR2();
  let calls = 0;
  const r = await cameraArchiveJob({ WX_DB: db, RAW }, { fetcher: async () => { calls++; return new Response(JPEG); } });
  assert.deepEqual(r, { saved: 0, removed: 0 });
  assert.equal(calls, 0);
  assert.equal(toCamera({ id: 'k', name: 'K', mode: 'image', image_url: 'https://x.example.invalid/a.jpg' }).shots, undefined);
  assert.equal(await cameraShots({ WX_DB: db, RAW }, 'kam-3', { owner: true }), null);
});

test('tidslinja: lagrer nye bilder, hopper over like, sletter gamle og følger synligheten', async () => {
  const db = await setup();
  await db.prepare("UPDATE cameras SET archive_h = 24 WHERE id = 'kam-3'").run();
  await db.prepare("UPDATE cameras SET mode = 'image', archive_h = 2 WHERE id = 'kam-1'").run();
  const RAW = memoryR2();
  const t0 = Date.parse('2026-01-10T12:00:00Z');
  let n = 0;
  const fetcher = async (url) => {
    n++;
    const lm = new Date(t0 - 60e3).toUTCString();
    return new Response(jpegWith(url.length % 7), { headers: { 'Content-Type': 'image/jpeg', 'Last-Modified': lm } });
  };
  const env = { WX_DB: db, RAW };
  assert.deepEqual(await cameraArchiveJob(env, { fetcher, now: t0 }), { saved: 2, removed: 0 });
  // Fem minutter senere: kam-3 (takt 10 min) og kam-1 (30 min) er ikke gamle nok
  assert.deepEqual(await cameraArchiveJob(env, { fetcher, now: t0 + 5 * 60e3 }), { saved: 0, removed: 0 });
  assert.equal(n, 2);
  // Etter en takt: hentes igjen, men samme bilde lagres ikke to ganger
  assert.deepEqual(await cameraArchiveJob(env, { fetcher, now: t0 + 11 * 60e3 }), { saved: 0, removed: 0 });
  assert.equal(n, 3);
  const shots = await cameraShots(env, 'kam-3', { now: t0 + 60e3 });
  assert.equal(shots.archive_h, 24);
  assert.equal(shots.shots.length, 1);
  assert.equal(shots.shots[0].at, new Date(t0 - 60e3).toISOString());
  assert.match(shots.shots[0].image, /^\/api\/v1\/cameras\/kam-3\/shots\/\d+$/);
  const ajv = new Ajv({ strict: false }); addFormats(ajv);
  assert.ok(ajv.validate(JSON.parse(readFileSync(new URL('../../schema/v1/camera-shots.json', import.meta.url))), shots), JSON.stringify(ajv.errors));
  const one = await cameraShot(env, 'kam-3', shots.shots[0].image.split('/').pop(), { now: t0 + 60e3 });
  assert.equal(one.headers.get('Content-Type'), 'image/jpeg');
  assert.match(one.headers.get('Cache-Control'), /private/);
  // Privat sted: bare eieren ser tidslinja
  assert.equal(await cameraShots(env, 'kam-1', { now: t0 }), null);
  assert.equal((await cameraShots(env, 'kam-1', { owner: true, now: t0 })).shots.length, 1);
  // Ukjent tidspunkt og tull gir null
  assert.equal(await cameraShot(env, 'kam-3', '123', { now: t0 }), null);
  assert.equal(await cameraShot(env, 'kam-3', '../x', { now: t0 }), null);
  // Tre timer senere er bildet fra kam-1 (2 t) slettet, kam-3 (24 t) står
  const later = await cameraArchiveJob(env, { fetcher: async () => new Response(null, { status: 500 }), now: t0 + 3 * 3600e3 });
  assert.equal(later.removed, 1);
  assert.equal([...RAW.m.keys()].filter((k) => k.startsWith('cam/kam-1/')).length, 0);
  // Slås tidslinja av, slettes resten
  await db.prepare('UPDATE cameras SET archive_h = 0').run();
  assert.equal((await cameraArchiveJob(env, { fetcher, now: t0 + 3 * 3600e3 })).removed, 1);
  assert.equal(RAW.m.size, 0);
  assert.equal(await cameraShots(env, 'kam-3', { owner: true }), null);
});

test('tidslinja: shots og archive_h er med i stasjonen og følger skjemaet', async () => {
  const db = await setup();
  await db.prepare("UPDATE cameras SET archive_h = 500 WHERE id = 'kam-3'").run();
  const c = toCamera({ id: 'kam-3', name: 'Utsikt', mode: 'image', image_url: 'https://bilde.example.invalid/siste.jpg', archive_h: 500 });
  assert.equal(c.archive_h, 500);
  assert.equal(toCamera({ id: 'k', name: 'K', mode: 'image', image_url: 'https://x.example.invalid/a.jpg', archive_h: 5000 }).archive_h, 720, 'høyst 30 dager, som personvernsiden lover');
  assert.equal(c.shots, '/api/v1/cameras/kam-3/shots');
  const link = toCamera({ id: 'kam-2', name: 'L', mode: 'link', page_url: 'https://x.example.invalid/', archive_h: 24 });
  assert.equal(link.shots, undefined);
});

test('tidslinja tåler mange kameraer og objekter: 31 kameraer på tur, feiing fra lagret markør, aldri eldre enn archive_h', async () => {
  const db = await setup();
  const t0 = Date.parse('2026-01-10T12:00:00Z');
  for (let i = 0; i < 31; i++) {
    await db.prepare(`INSERT INTO cameras (id, name, mode, image_url, refresh_s, archive_h, lat, lon)
      VALUES (?, 'Syntetisk', 'image', ?, 1800, 24, 60, 10)`).bind(`syn-${i}`, `https://bilde.example.invalid/${i}.jpg`).run();
  }
  const RAW = memoryR2();
  // 20 500 gamle objekter fra et kamera uten tidslinje, og ett 25 timer gammelt bilde fra et kamera med
  for (let i = 0; i < 20500; i++) RAW.m.set(`cam/borte/${String(t0 - 3 * 86400e3 + i).padStart(13, '0')}`, { body: JPEG, httpMetadata: {}, customMetadata: {} });
  RAW.m.set(`cam/syn-0/${String(t0 - 25 * 3600e3).padStart(13, '0')}`, { body: JPEG, httpMetadata: {}, customMetadata: {} });
  const env = { WX_DB: db, RAW };
  // Selv før jobben har kjørt, vises ikke bilder eldre enn ett døgn
  assert.equal((await cameraShots(env, 'syn-0', { now: t0 })).shots.length, 0);
  assert.equal(await cameraShot(env, 'syn-0', String(t0 - 25 * 3600e3), { now: t0 }), null);
  let n = 0;
  const fetcher = async (u) => { n++; return new Response(jpegWith(n % 251, (n >> 8) % 251), { headers: { 'Content-Type': 'image/jpeg' } }); };
  const r1 = await cameraArchiveJob(env, { fetcher, now: t0 });
  assert.equal(r1.saved, 30, 'høyst 30 per kjøring');
  // Neste kjøring tar kameraet som ventet
  const r2 = await cameraArchiveJob(env, { fetcher, now: t0 + 5 * 60e3 });
  assert.equal(r2.saved, 1);
  assert.equal([...RAW.m.keys()].filter((k) => /^cam\/syn-\d+\//.test(k) && Number(k.split('/')[2]) >= t0 - 86400e3).length, 31);
  // Feiingen fortsetter fra markøren til alt det gamle er borte
  for (let i = 0; i < 25 && [...RAW.m.keys()].some((k) => k.startsWith('cam/borte/')); i++) await cameraArchiveJob(env, { fetcher, now: t0 + (2 + i) * 5 * 60e3 });
  assert.equal([...RAW.m.keys()].filter((k) => k.startsWith('cam/borte/')).length, 0);
  assert.equal([...RAW.m.keys()].filter((k) => k.startsWith('cam/syn-0/')).every((k) => Number(k.split('/')[2]) >= t0 - 86400e3), true);
  // Tidslinja slått av: bildene slettes, og ingenting vises
  await db.prepare("UPDATE cameras SET archive_h = 0 WHERE id LIKE 'syn-%'").run();
  for (let i = 0; i < 3; i++) await cameraArchiveJob(env, { fetcher, now: t0 + 3 * 3600e3 + i * 300e3 });
  assert.equal([...RAW.m.keys()].filter((k) => k.startsWith('cam/syn-')).length, 0);
  assert.equal(await cameraShots(env, 'syn-1', { now: t0 }), null);
});

test('tidslinja med 30 dager: 20 dager gamle bilder vises, eldre enn 30 dager feies bort, forrige bilde finnes fra siste døgn', async () => {
  const db = await setup();
  await db.prepare("UPDATE cameras SET archive_h = 720 WHERE id = 'kam-3'").run();
  const t0 = Date.parse('2026-02-10T12:00:00Z');
  const RAW = memoryR2();
  const put = (at) => RAW.m.set(`cam/kam-3/${String(at).padStart(13, '0')}`, { body: JPEG, httpMetadata: {}, customMetadata: { got: String(at) } });
  for (let d = 0; d < 35; d++) put(t0 - d * 86400e3 - 3600e3);
  const env = { WX_DB: db, RAW };
  let n = 0;
  const fetcher = async () => { n++; return new Response(JPEG); };
  // Forrige bilde er en time gammelt og takten 10 min, så et nytt hentes
  const r = await cameraArchiveJob(env, { fetcher, now: t0 });
  assert.equal(n, 1);
  assert.equal(r.removed, 5, '31–35 dager gamle');
  const shots = await cameraShots(env, 'kam-3', { owner: true, now: t0 });
  assert.equal(shots.archive_h, 720);
  assert.equal(shots.shots.length, 31, '30 dager gamle pluss det nye');
  assert.ok(await cameraShot(env, 'kam-3', String(t0 - 20 * 86400e3 - 3600e3), { owner: true, now: t0 }));
});

test('kameraer som sier image/jpg eller octet-stream: typen tas fra bytene', async () => {
  const db = await setup();
  for (const type of ['image/jpg', 'application/octet-stream', '']) {
    const r = await cameraImage({ WX_DB: db }, 'kam-3', { fetcher: async () => new Response(JPEG, { headers: type ? { 'Content-Type': type } : {} }) });
    assert.equal(r.status, 200, type);
    assert.equal(r.headers.get('Content-Type'), 'image/jpeg');
  }
});

test('deling av bildet: share i databasen avgjør, ellers bare kameraer fra en kameraliste, og bare med bilde', () => {
  const img = { id: 'k', name: 'K', mode: 'image', image_url: 'https://x.example.invalid/a.jpg' };
  assert.equal(canShare({}), false, 'lagt inn for hånd: ikke før eieren har sagt ja');
  assert.equal(canShare({ source: 'liste-a' }), true);
  assert.equal(canShare({ source: 'liste-a', share: 0 }), false);
  assert.equal(canShare({ share: 1 }), true);
  assert.equal(toCamera(img).share, undefined);
  assert.equal(toCamera({ ...img, share: 1 }).share, true);
  assert.equal(toCamera({ ...img, mode: 'link', source: 'liste-a' }).share, undefined, 'bare lenke: ingenting å dele');
  // share 2: bare VIP og høyere (rettigheten «private») og eieren
  assert.equal(canShare({ share: 2 }), false);
  assert.equal(canShare({ share: 2 }, { owner: false, priv: false }), false, 'Basic og Premium');
  assert.equal(canShare({ share: 2 }, { owner: false, priv: true }), true, 'VIP');
  assert.equal(canShare({ share: 2 }, { owner: true, priv: true }), true, 'eieren');
  assert.equal(toCamera({ ...img, share: 2 }, { owner: false, priv: false }).share, undefined);
  assert.equal(toCamera({ ...img, share: 2 }, { owner: false, priv: true }).share, true);
});

test('deling av stasjonen: share false i svaret bare når brukeren ikke kan dele', async () => {
  const { shareOk } = await import('../../src/viewer.js');
  const { toStation } = await import('../../src/contract.js');
  const basic = { owner: false, priv: false }, vip = { owner: false, priv: true };
  assert.equal(shareOk(null, basic, true), true);
  assert.equal(shareOk(2, basic, true), false);
  assert.equal(shareOk(2, vip, true), true);
  assert.equal(shareOk(0, vip, true), false);
  const row = { id: 'st-1', name: 'Teststasjon', kind: 'mast', visibility: 'vip' };
  assert.equal(toStation({ ...row, share_ok: false }).share, false);
  assert.equal('share' in toStation({ ...row, share_ok: true }), false);
  assert.equal('share' in toStation(row), false);
});

test('direktevisning: ferskt bilde fra tidslinja uten kall til kilden, eldre bilde merkes når kilden svikter', async () => {
  const db = await setup(), RAW = memoryR2(), env = { WX_DB: db, RAW }, t = Date.UTC(2026, 4, 1);
  await db.prepare("UPDATE cameras SET archive_h = 24, refresh_s = 600 WHERE id = 'kam-3'").run();
  let calls = 0, fail = false;
  const fetcher = async () => { calls++; if (fail) throw new Error('nede'); return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); };
  await cameraArchiveJob(env, { now: t, fetcher });
  assert.equal(calls, 1);
  for (const s of [1, 60, 599]) {
    const r = await cameraImage(env, 'kam-3', { now: t + s * 1000, fetcher });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('X-Camera-Stale'), null);
    assert.equal(r.headers.get('Last-Modified'), new Date(t).toUTCString());
  }
  assert.equal(calls, 1, 'tidslinjejobben er den eneste som henter mens bildet er ferskt');
  fail = true;
  const old = await cameraImage(env, 'kam-3', { now: t + 900e3, fetcher });
  assert.equal(calls, 2);
  assert.equal(old.status, 200);
  assert.equal(old.headers.get('X-Camera-Stale'), '1');
  assert.equal(old.headers.get('Last-Modified'), new Date(t).toUTCString());
});

test('direktevisning uten hurtiglager: høyst én henting per LIVE_S for alle som ser på', async () => {
  const { LIVE_S } = await import('../../src/cameras.js');
  const db = await setup(), t = Date.UTC(2026, 4, 1);
  await db.prepare("UPDATE cameras SET no_cache = 1 WHERE id = 'kam-3'").run();
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); };
  const view = (s) => cameraImage({ WX_DB: db }, 'kam-3', { now: t + s * 1000, fetcher });
  const first = await Promise.all([view(0), view(0), view(1)]);
  assert.deepEqual(first.map((r) => r.status), [200, 503, 503]);
  assert.equal(first[1].headers.get('Retry-After'), String(LIVE_S));
  assert.equal((await view(LIVE_S)).status, 200);
  assert.equal(calls, 2);
});
