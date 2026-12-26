// Hvem som ser hvilke stasjoner (src/viewer.js): alle, VIP og unntak per person. Oppdiktede stasjoner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { VISIBLE, viewerOf, visArgs, scopeOf, viewerFromScope } from '../../src/viewer.js';

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE stations (id TEXT, number INTEGER, visibility TEXT);
  INSERT INTO stations VALUES ('apen', 10001, 'all'), ('vip', 10002, 'vip'), ('eier', 10003, 'owner'), ('uten', NULL, 'all');`);
const seen = (u) => db.prepare(`SELECT id FROM stations s WHERE ${VISIBLE} ORDER BY id`).all(...visArgs(viewerOf(u))).map((r) => r.id);

test('eieren ser alt, Basic det åpne, VIP også vip', () => {
  assert.deepEqual(seen({ owner: true }), ['apen', 'eier', 'uten', 'vip']);
  assert.deepEqual(seen({ owner: false, rights: [] }), ['apen', 'uten']);
  assert.deepEqual(seen({ owner: false, rights: ['private'] }), ['apen', 'uten', 'vip']);
  assert.deepEqual(seen(false), ['apen', 'uten']);
});

test('unntak per person: gi og skjule enkeltstasjoner etter nummer', () => {
  assert.deepEqual(seen({ owner: false, rights: ['station:10003'] }), ['apen', 'eier', 'uten']);
  assert.deepEqual(seen({ owner: false, rights: ['private'], deny: ['station:10001', 'station:10002'] }), ['uten']);
  assert.deepEqual(seen({ owner: false, rights: ['station:abc', 'tull'] }), ['apen', 'uten']);
});

test('hurtiglageret skiller visningene, og nøkkelen kan leses tilbake', () => {
  const v = viewerOf({ owner: false, rights: ['private', 'station:5'], deny: ['station:7'] });
  assert.equal(scopeOf(v), 'v:5:7');
  assert.deepEqual(viewerFromScope('v:5:7'), v);
  assert.equal(scopeOf(viewerOf({ owner: true })), 'o');
  assert.equal(scopeOf(viewerOf({ owner: false })), 'u');
  assert.deepEqual(viewerFromScope('u'), viewerOf(false));
});
