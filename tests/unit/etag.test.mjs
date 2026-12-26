// ETag på stasjonslista: 304 når ingenting er nytt, og aldri samme tagg for eier og vanlig bruker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { jsonTagged } from '../../src/etag.js';

const req = (inm, method = 'GET') => new Request('https://example.invalid/api/v1/stations', { method, headers: inm ? { 'If-None-Match': inm } : {} });
const data = [{ id: 'test-1', name: 'Oppdiktet stasjon' }];

test('første svar har kropp, ETag og privat cache', async () => {
  const r = await jsonTagged(req(), data, 'u');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('ETag'), /^W\/"u-[0-9a-f]{24}"$/);
  assert.equal(r.headers.get('Cache-Control'), 'private, no-cache');
  assert.match(r.headers.get('Vary'), /Cookie/);
  assert.deepEqual(await r.json(), data);
});

test('samme tagg gir 304 uten kropp, ny data gir 200', async () => {
  const tag = (await jsonTagged(req(), data, 'u')).headers.get('ETag');
  const r = await jsonTagged(req(tag), data, 'u');
  assert.equal(r.status, 304);
  assert.equal(await r.text(), '');
  const r2 = await jsonTagged(req(tag), [...data, { id: 'test-2' }], 'u');
  assert.equal(r2.status, 200);
  assert.equal((await jsonTagged(req(tag.replace(/^W\//, '')), data, 'u')).status, 304);
});

test('taggen til en vanlig bruker gjelder aldri for eieren, selv med lik kropp', async () => {
  const tag = (await jsonTagged(req(), data, 'u')).headers.get('ETag');
  const r = await jsonTagged(req(tag), data, 'o');
  assert.equal(r.status, 200);
  assert.notEqual(r.headers.get('ETag'), tag);
});

test('HEAD gir tagg uten kropp', async () => {
  const r = await jsonTagged(req(null, 'HEAD'), data, 'u');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '');
});
