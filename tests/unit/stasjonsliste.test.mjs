// Stasjonslista: hurtiglager i Workeren, bare endrede stasjoner med since, og private stasjoner bare for eieren.
// Oppdiktede stasjoner, ingen ekte kilder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { putStation } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { memoryD1 } from './helpers.mjs';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));
const { default: worker } = await import('../../src/index.js');
const { StationCache, FRESH_MS, STALE_MS, STALE_USER_MS, SKEW_MS } = await import('../../src/stationcache.js');

const OWNER = 'eier@example.invalid', PILOT = 'pilot@example.invalid';
const S = Math.floor(Date.now() / 1000);

async function setup() {
  const db = await memoryD1();
  await putStation(db, 'privat-1', { name: 'Privatfjellet', kind: 'private', lat: 60, lon: 10 });
  await putStation(db, 'apen-1', { name: 'Åpendalen', kind: 'official', lat: 60.01, lon: 10 });
  await putStation(db, 'apen-2', { name: 'Åpenåsen', kind: 'official', lat: 60.02, lon: 10 });
  await storeObs(db, 'privat-1', [{ time: S - 60, wind_ms: 4 }]);
  await storeObs(db, 'apen-1', [{ time: S - 60, wind_ms: 3 }]);
  await storeObs(db, 'apen-2', [{ time: S - 3600, wind_ms: 2 }]);
  // Teller spørringene mot stasjonstabellen, så hurtiglageret kan sjekkes
  let reads = 0;
  const counted = { ...db, prepare: (sql) => { if (/FROM stations s\s+LEFT JOIN obs/.test(sql)) reads++; return db.prepare(sql); } };
  const env = { WX_DB: counted, OWNER_EMAIL: OWNER, DEV_USER: OWNER, ACCOUNT: { access: async (e) => ({ ok: true, allowed: e === PILOT, level: { id: 'basic' }, rights: [] }) } };
  return { db, env, reads: () => reads };
}
const get = (path) => new Request(`http://localhost${path}`);
test('bare eieren kan se og endre henting, og skriving krever riktig opphav', async () => {
  const { env } = await setup(), pilot = { ...env, DEV_USER: PILOT };
  const path = '/api/admin/collection';
  const post = (origin) => new Request('http://localhost' + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal((await worker.fetch(get(path), env)).status, 200);
  assert.equal((await worker.fetch(get(path), pilot)).status, 404);
  assert.equal((await worker.fetch(post('http://localhost'), pilot)).status, 404);
  assert.equal((await worker.fetch(post('https://test.example.invalid'), env)).status, 403);
  assert.equal((await worker.fetch(post('http://localhost'), env)).status, 400);
});
test('Hent nå krever eier, samme opphav og én aktiv rad', async () => {
  const { db, env } = await setup();
  await db.prepare("INSERT INTO feeds (id, station, format, url) VALUES ('a','apen-1','fields-now','https://test.example.invalid/')").run();
  const path = '/api/admin/collection/now';
  const post = (body, origin = 'http://localhost') => new Request('http://localhost' + path, { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const item = { kind: 'feeds', id: 'a' };
  assert.equal((await worker.fetch(get(path), env)).status, 404);
  assert.equal((await worker.fetch(post(item), { ...env, DEV_USER: PILOT })).status, 404);
  assert.equal((await worker.fetch(post(item, 'https://test.example.invalid'), env)).status, 403);
  assert.equal((await worker.fetch(post({ items: [item] }), env)).status, 400);
  assert.equal((await worker.fetch(post(item), env)).status, 409);
});
const ids = async (r) => (await r.json()).map((s) => s.id).sort();

test('since gir bare det som er endret etter lista siden har', async () => {
  let list = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }];
  const c = new StationCache(async () => list);
  const t0 = 1e12;
  const first = await c.changes('u', 0, t0);
  assert.equal(first.full, true, 'uten liste fra før: alt');
  assert.deepEqual((await c.changes('u', first.built, t0 + 1000)).stations, [], 'innen hurtiglageret: ingenting nytt');
  // Første liste har ingen endringer, så since rett etter gir tomt
  list = [{ id: 'a', v: 2 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }];
  const d = await c.changes('u', first.built, t0 + FRESH_MS + 1);
  assert.equal(d.full, false);
  assert.deepEqual(d.stations.map((s) => s.id), ['a', 'c'], 'endret og ny');
  assert.ok(d.built > first.built);
  // Like etter byggingen (annet isolat, litt annen klokke) kommer endringene en gang til, aldri for få
  assert.deepEqual((await c.changes('u', d.built, t0 + FRESH_MS + 2)).stations.map((s) => s.id), ['a', 'c']);
  // Eldre enn det isolatet kjenner, eller nyere enn siste bygging: hele lista
  assert.equal((await c.changes('u', first.built - 1, t0 + FRESH_MS + 3)).full, true);
  assert.equal((await c.changes('u', d.built + 1, t0 + FRESH_MS + 3)).full, true);
  // En fjernet stasjon gir hele lista til alle med eldre liste
  list = [{ id: 'a', v: 2 }, { id: 'c', v: 1 }];
  const e = await c.changes('u', d.built, t0 + 2 * FRESH_MS + 4);
  assert.equal(e.full, true);
  assert.deepEqual(e.stations.map((s) => s.id), ['a', 'c']);
});

test('feiler databasen, får andre enn eieren forrige liste i ett minutt, så feilen', async () => {
  let fail = false;
  const c = new StationCache(async () => { if (fail) throw new Error('opptatt'); return [{ id: 'a' }]; });
  await c.get('u', 0);
  fail = true;
  let stale = 0;
  assert.deepEqual((await c.get('u', FRESH_MS + 1, () => stale++)).list, [{ id: 'a' }]);
  assert.equal(stale, 1);
  await assert.rejects(c.get('u', STALE_USER_MS + 1), 'andre: kort reserve');
});

test('eieren har reserve i ti minutter', async () => {
  let fail = false;
  const c = new StationCache(async () => { if (fail) throw new Error('opptatt'); return [{ id: 'a' }]; });
  await c.get('o', 0);
  fail = true;
  assert.deepEqual((await c.get('o', STALE_USER_MS + 1)).list, [{ id: 'a' }]);
  await assert.rejects(c.get('o', STALE_MS + 1));
});

test('lista caches kort i Workeren, og eieren og andre har hver sin', async () => {
  const { env, reads } = await setup();
  const before = reads();
  assert.deepEqual(await ids(await worker.fetch(get('/api/v1/stations'), env)), ['apen-1', 'apen-2', 'privat-1']);
  assert.deepEqual(await ids(await worker.fetch(get('/api/v1/stations'), env)), ['apen-1', 'apen-2', 'privat-1']);
  assert.equal(reads() - before, 1, 'andre kall innen hurtiglageret leser ikke databasen');
  // En annen bruker får aldri eierens liste fra hurtiglageret
  const pilot = { ...env, DEV_USER: PILOT };
  const list = await ids(await worker.fetch(get('/api/v1/stations'), pilot));
  assert.deepEqual(list, ['apen-1', 'apen-2']);
  const full = await (await worker.fetch(get('/api/v1/stations?since=0'), pilot)).json();
  assert.equal(full.full, true);
  assert.deepEqual(full.stations.map((s) => s.id).sort(), ['apen-1', 'apen-2'], 'heller ikke i svaret med since');
});

test('ids gir bare de stasjonene, og aldri dem brukeren ikke ser', async () => {
  const { env } = await setup();
  assert.deepEqual(await ids(await worker.fetch(get('/api/v1/stations?ids=privat-1,apen-2,finnes-ikke'), env)), ['apen-2', 'privat-1']);
  const pilot = { ...env, DEV_USER: PILOT };
  assert.deepEqual(await ids(await worker.fetch(get('/api/v1/stations?ids=privat-1,apen-2'), pilot)), ['apen-2']);
  assert.deepEqual(await ids(await worker.fetch(get('/api/v1/stations?ids=<x>'), pilot)), []);
});

test('since gir 400 ved ugyldig tid, og en endring fra eieren tømmer hurtiglageret', async () => {
  const { env, reads } = await setup();
  assert.equal((await worker.fetch(get('/api/v1/stations?since=tull'), env)).status, 400);
  await worker.fetch(get('/api/v1/stations'), env);
  const n = reads();
  const put = new Request('http://localhost/api/admin/stations/apen-3', { method: 'PUT', headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ny', kind: 'official' }) });
  assert.equal((await worker.fetch(put, env)).status, 200);
  assert.ok((await ids(await worker.fetch(get('/api/v1/stations'), env))).includes('apen-3'));
  assert.equal(reads() - n, 1);
});
