// Synligheten: stasjoner som bare er for eieren, finnes ikke for andre brukere eller i RPC-en. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putStation, stations, observations, stationVisible } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { memoryD1 } from './helpers.mjs';

async function setup() {
  const db = await memoryD1();
  await putStation(db, 'privat-1', { name: 'Privat', kind: 'private', credit: 'Eieren', credit_url: 'https://example.invalid/a' });
  await putStation(db, 'apen-1', { name: 'Åpen', kind: 'official' });
  await putStation(db, 'delt-1', { name: 'Delt', kind: 'private', visibility: 'all' });
  for (const s of ['privat-1', 'apen-1', 'delt-1']) await storeObs(db, s, [{ time: 1000, wind_ms: 3 }]);
  return db;
}

test('privat stasjon er bare for eieren som standard', async () => {
  const db = await setup();
  const own = await stations(db, { owner: true });
  assert.deepEqual(own.map((s) => [s.id, s.visibility]), [['delt-1', 'all'], ['privat-1', 'owner'], ['apen-1', 'all']]);
  assert.equal(own.find((s) => s.id === 'privat-1').credit_url, 'https://example.invalid/a');
  const other = await stations(db, { owner: false });
  assert.deepEqual(other.map((s) => s.id), ['delt-1', 'apen-1']);
  assert.deepEqual((await stations(db)).map((s) => s.id), ['delt-1', 'apen-1'], 'uten owner er det som for andre');
});

test('målingene fra en stasjon bare for eieren svarer som en ukjent stasjon', async () => {
  const db = await setup();
  assert.equal((await observations(db, 'privat-1', 0, 2000, { owner: true })).length, 1);
  assert.equal(await observations(db, 'privat-1', 0, 2000, { owner: false }), null);
  assert.equal(await observations(db, 'finnes-ikke', 0, 2000, { owner: false }), null);
  assert.equal((await observations(db, 'delt-1', 0, 2000)).length, 1);
});

test('eieren kan dele stasjonen og trekke den tilbake', async () => {
  const db = await setup();
  await putStation(db, 'privat-1', { name: 'Privat', kind: 'private', visibility: 'all' });
  assert.ok((await stations(db)).some((s) => s.id === 'privat-1'));
  await putStation(db, 'privat-1', { name: 'Privat', kind: 'private', visibility: 'owner' });
  assert.ok(!(await stations(db)).some((s) => s.id === 'privat-1'));
});

test('ugyldig synlighet og lenke stoppes', async () => {
  const db = await memoryD1();
  await assert.rejects(putStation(db, 'x-1', { name: 'X', visibility: 'alle' }), RangeError);
  await assert.rejects(putStation(db, 'x-1', { name: 'X', credit_url: 'javascript:alert(1)' }), RangeError);
});

test('varsel og treffsikkerhet bare for stasjoner brukeren ser', async () => {
  const db = await setup();
  assert.equal(await stationVisible(db, 'apen-1'), true);
  assert.equal(await stationVisible(db, 'privat-1'), false);
  assert.equal(await stationVisible(db, 'privat-1', true), true);
  assert.equal(await stationVisible(db, 'finnes-ikke', true), false);
  assert.equal(await stationVisible(db, "x' OR 1=1", true), false);
});
