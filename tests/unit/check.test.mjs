import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMATS } from '../../src/formats/index.js';

test('formatene har nøytrale navn', () => {
  for (const name of Object.keys(FORMATS)) assert.match(name, /^[a-z0-9-]+$/);
});

test('sjekken stopper kildenavn fra lista uten å vise ordet, også i filnavn og pull requesten', async () => {
  const { check, loadTerms, termLines } = await import('../../scripts/check-sources.mjs');
  const terms = loadTerms({ SOURCE_TERMS: 'Kilde-Q, fjellnett\n# kommentar\n' });
  assert.deepEqual(terms, ['kilde-q', 'fjellnett']);
  assert.deepEqual(termLines('a\nhenter fra KILDE-Q\nb', terms), [2]);
  const files = { 'src/a.js': 'const x = 1;\n// fra Fjellnett\n', 'src/kilde-q.js': '', 'docs/b.md': 'se https://data.example.invalid/' };
  const bad = check({ files: Object.keys(files), read: (f) => files[f], terms, prText: 'Tittel\nhenter fra kilde-q' });
  assert.deepEqual(bad, ['src/a.js:2: navn på en kilde', 'src/kilde-q.js: navnet på fila', 'pull requesten, linje 2: navn på en kilde']);
  for (const b of bad) for (const t of terms) assert.ok(!b.toLowerCase().includes(t) || b.startsWith('src/kilde-q.js'), b);
  assert.deepEqual(check({ files: ['x'], read: () => 'https:/' + '/ukjent.example.net/a', terms: [] }), ['x:1: ukjent adresse']);
});
