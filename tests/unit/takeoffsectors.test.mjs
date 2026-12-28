// Retningene per startsted fra Flylogg med fylke og kommune (src/takeoffsectors.js). Oppdiktede steder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { takeoffSectors } from '../../src/takeoffsectors.js';

const db = () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE app_kv (k TEXT PRIMARY KEY, v TEXT)');
  const st = (q) => ({ args: [], bind(...a) { this.args = a; return this; }, first: async function () { return sql.prepare(q).get(...this.args) ?? null; }, run: async function () { sql.prepare(q).run(...this.args); return {}; } });
  return { prepare: (q) => st(q) };
};

test('stedet slås opp én gang per posisjon og huskes', async () => {
  const sec = [{ from: 0, to: 90, quality: 'good' }];
  let sites = [{ id: 'provelia', name: 'Prøvelia', lat: 61.1, lon: 10.6, elevation_m: 800, sectors: sec }];
  const env = { WX_DB: db(), FLIGHTS: { launchSectors: async () => sites } };
  let n = 0;
  const geo = async () => { n++; return { country: 'NO', region: null, county: 'Testfylke', municipality: 'Testkommune', locality: null }; };
  const r = await takeoffSectors(env, geo);
  assert.equal(r[0].place.municipality, 'Testkommune');
  await takeoffSectors(env, geo);
  assert.equal(n, 1, 'ikke slått opp på nytt');
  sites = [{ ...sites[0], lat: 61.2 }];
  await takeoffSectors(env, geo);
  assert.equal(n, 2, 'ny posisjon slås opp');
});

test('uten Flylogg eller svar: tom liste', async () => {
  assert.deepEqual(await takeoffSectors({ WX_DB: db() }), []);
  assert.deepEqual(await takeoffSectors({ WX_DB: db(), FLIGHTS: { launchSectors: async () => { throw new Error('nede'); } } }), []);
});
