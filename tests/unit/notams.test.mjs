// NOTAM fra den felles luftromstjenesten (src/notams.js): kontrakten, og at det sies fra når NOTAM mangler.
// Oppdiktede NOTAM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { notams } from '../../src/notams.js';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/notams.json', import.meta.url))));
const valid = (v) => assert.ok(schema(v), JSON.stringify(schema.errors));

const N = { id: 'n1', series: 'A', number: '0001/26', type: 'N', fir: 'XXAA', loc: 'XXBB', starts: Date.UTC(2026, 11, 26, 6), ends: null, estimated: false,
  schedule: null, lower: '000', upper: '050', text: 'OPPDIKTET <b>PRØVE</b>', icao: 'A) XXBB', bb: [16, 68, 16, 68], issued: 1, updated: 2, cancelled: null, qcode: 'QWELW', circle: { lat: 68.5, lon: 16.5, nm: 5 } };
const ok = { ok: true, available: true, updatedAt: Date.UTC(2026, 11, 26, 18), stale: false, lastError: null, credit: { label: 'Prøvekilden', href: 'https://kilde.example.invalid/' }, notice: 'Prøvemerknad.', notams: [N] };

test('svaret følger kontrakten, med bare feltene der og teksten som tekst', async () => {
  let asked;
  const r = await notams({ AIRSPACE: { notams: async (a) => { asked = a; return ok; } } }, '16,68,17,69');
  assert.deepEqual(asked, { bbox: [16, 68, 17, 69] });
  valid(r.body);
  assert.equal(r.body.available, true);
  assert.deepEqual(r.body.notams[0], { id: 'n1', number: 'A0001/26', loc: 'XXBB', fir: 'XXAA', starts: '2026-12-26T06:00:00Z', ends: null, estimated: false, schedule: null, lower: '000', upper: '050', text: 'OPPDIKTET <b>PRØVE</b>', qcode: 'QWELW', circle: { lat: 68.5, lon: 16.5, nm: 5 }, area: null });
  assert.equal(r.body.updated_at, '2026-12-26T18:00:00Z');
});

test('ikke tilgjengelig, nede eller uten binding: NOTAM mangler, og det sies aldri at det ikke finnes noen', async () => {
  const off = await notams({ AIRSPACE: { notams: async () => ({ ok: true, available: false, reason: 'bare testdata', updatedAt: null, stale: true, notams: [N] }) } }, '16,68,17,69');
  valid(off.body);
  assert.deepEqual([off.body.available, off.body.reason, off.body.notams.length], [false, 'bare testdata', 0]);
  const down = await notams({ AIRSPACE: { notams: async () => { throw new Error('nede'); } } }, '16,68,17,69');
  valid(down.body);
  assert.deepEqual([down.body.missing, down.body.available], [true, false]);
  const none = await notams({}, '16,68,17,69');
  assert.equal(none.body.missing, true);
  assert.equal((await notams({}, 'x')).status, 400);
  assert.equal((await notams({}, '0,0,60,20')).status, 400);
});

test('Q-kode og sirkel bare når de er gyldige: hele regionen og rare verdier blir null', async () => {
  const bad = [{ ...N, id: 'a', qcode: 'X', circle: { lat: 68, lon: 16, nm: 999 } }, { ...N, id: 'b', qcode: null, circle: { lat: 'x', lon: 16, nm: 1 } }, { ...N, id: 'c', circle: undefined }];
  const r = await notams({ AIRSPACE: { notams: async () => ({ ...ok, notams: bad }) } }, '16,68,17,69');
  valid(r.body);
  assert.deepEqual(r.body.notams.map((x) => [x.qcode, x.circle]), [[null, null], [null, null], ['QWELW', null]]);
});

test('stort utsnitt: delt i biter på høyst 8 grader, hver NOTAM én gang, og en bit som feilet gjør svaret usikkert', async () => {
  const asked = [];
  const env = { AIRSPACE: { notams: async (a) => { asked.push(a.bbox); if (a.bbox[0] >= 20) throw new Error('nede'); return { ...ok, notams: [N, { ...N, id: `x${a.bbox[0]}` }] }; } } };
  const r = await notams(env, '0,60,30,70');
  valid(r.body);
  assert.equal(asked.length, 8);
  for (const b of asked) { assert.ok(b[2] - b[0] <= 8); assert.ok(b[3] - b[1] <= 8); }
  assert.equal(r.body.notams.filter((x) => x.id === N.id).length, 1);
  assert.equal(r.body.notams.length, 1 + 3);
  assert.equal(r.body.stale, true);
});

test('område fra teksten går videre når det er gyldig', async () => {
  const area = [[18.3, 68.85], [18.37, 68.86], [18.52, 68.79]];
  const r = await notams({ AIRSPACE: { notams: async () => ({ ...ok, notams: [{ ...N, area }, { ...N, id: 'y', area: [[1, 2]] }] }) } }, '16,68,17,69');
  valid(r.body);
  assert.deepEqual(r.body.notams.map((x) => x.area), [area, null]);
});
