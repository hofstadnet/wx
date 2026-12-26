import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorCode, errorKind, errorAt } from '../../src/errors.js';

test('feilen til loggen: fast kategori og sted i koden, aldri teksten', () => {
  const e = new Error('D1 DB is overloaded. Requests queued for too long. https://example.invalid/hemmelig?x=1');
  assert.equal(errorCode(e), 'Error');
  assert.equal(errorKind(e), 'overloaded');
  assert.equal(errorKind(new TypeError("Cannot read properties of undefined (reading 'x')")), 'code');
  assert.equal(errorKind(new Error('noe helt annet med innhold')), 'other');
  const s = new Error('x');
  s.stack = 'Error: x https://example.invalid/\n    at async stations (index.js:120:5)\n    at handleApi (index.js:300:1)';
  assert.equal(errorAt(s), 'stations@index.js < handleApi');
  assert.equal(errorKind(new Error('Cannot perform I/O on behalf of a different request.')), 'io_context');
  assert.equal(errorKind(new Error('internal error; reference = abc')), 'internal');
  assert.equal(errorAt({}), null);
  for (const v of [errorKind(e), errorAt(s)]) assert.doesNotMatch(v, /example|hemmelig/);
});
