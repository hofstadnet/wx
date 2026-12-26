// Luftrommet fra den felles luftromstjenesten (src/airspace.js): kontrakten, kopien når tjenesten ikke svarer, og
// at det sies fra når luftrommet mangler. Oppdiktede soner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { airspace, bboxOf } from '../../src/airspace.js';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/airspace.json', import.meta.url))));
const valid = (v) => assert.ok(schema(v), JSON.stringify(schema.errors));

const zone = {
  id: 'z1', country: 'NO', name: 'Prøvested TMA', type: 'TMA', typeLabel: 'Terminalområde', cls: 'D',
  lower: { value: 4500, unit: 'FT', ref: 'MSL' }, upper: { value: 105, unit: 'FL', ref: 'STD' }, lo: 1372, hi: 3200,
  loGnd: false, hiGnd: false, byNotam: false, onRequest: false, onDemand: false, activity: null,
  poly: [[16, 68], [17, 68], [17, 69]], bb: [16, 68, 17, 69], check: { about: 'cls', other: 'C' },
};
const ok = { ok: true, at: Date.UTC(2026, 11, 26, 6), credit: { label: 'Prøvekilden', href: 'https://kilde.example.invalid', license: 'CC BY-NC 4.0', licenseHref: 'https://lisens.example.invalid' }, notice: 'Kan være ufullstendig. AIP og NOTAM gjelder.', zones: [zone] };

function memCache() {
  const m = new Map();
  return { default: { put: async (r, res) => m.set(r.url, await res.text()), match: async (r) => (m.has(r.url) ? new Response(m.get(r.url)) : undefined) } };
}

test('området leses og avvises når det er feil', () => {
  assert.deepEqual(bboxOf('16.123,68,17,69'), [16.12, 68, 17, 69]);
  assert.equal(bboxOf('17,68,16,69'), null);
  assert.equal(bboxOf('a,b'), null);
});

test('svaret følger kontrakten og har kreditering og merknad', async () => {
  let asked;
  const env = { AIRSPACE: { zones: async (a) => { asked = a; return ok; } } };
  const r = await airspace(env, '16,68,17,69', { caches: memCache() });
  assert.equal(r.status, 200);
  valid(r.body);
  assert.deepEqual(asked, { bbox: [16, 68, 17, 69], maxLo: 6000 });
  assert.equal(r.body.credit.label, 'Prøvekilden');
  assert.equal(r.body.at, '2026-12-26T06:00:00Z');
  assert.equal(r.body.zones[0].check.other, 'C');
  assert.equal('bb' in r.body.zones[0], false);
  assert.equal(r.body.control_credit, null);
  assert.equal(r.body.coverage, 'unknown', 'en tjeneste uten feltet gir ukjent dekning');
});

test('dekningen fra tjenesten føres videre', async () => {
  const env = { AIRSPACE: { zones: async () => ({ ...ok, coverage: 'partial', truncated: true, old: false }) } };
  const r = await airspace(env, '16,68,17,69', { caches: memCache() });
  valid(r.body);
  assert.deepEqual([r.body.coverage, r.body.truncated, r.body.old], ['partial', true, false]);
});

test('soner som bare finnes i kontrollkilden, kommer med merket og med krediteringen for den', async () => {
  const extra = { ...zone, id: 'x-1', unconfirmed: true, check: { about: 'only' } };
  const lower = { ...zone, id: 'z2', check: { about: 'lo', other: 900, was: 1372 }, lo: 900 };
  const env = { AIRSPACE: { zones: async () => ({ ...ok, controlCredit: { label: 'Kontrollen', href: 'https://kontroll.example.invalid' }, zones: [zone, lower, extra] }) } };
  const r = await airspace(env, '16,68,17,69', { caches: memCache() });
  valid(r.body);
  assert.equal(r.body.control_credit.label, 'Kontrollen');
  assert.deepEqual(r.body.zones.map((z) => z.unconfirmed), [false, false, true]);
  assert.deepEqual(r.body.zones[1].check, { about: 'lo', other: 900, was: 1372 });
});

test('svarer ikke tjenesten, gis kopien med stale, ellers missing', async () => {
  const caches = memCache();
  await airspace({ AIRSPACE: { zones: async () => ok } }, '16,68,17,69', { caches });
  const down = { AIRSPACE: { zones: async () => { throw new Error('nede'); } } };
  const r = await airspace(down, '16,68,17,69', { caches });
  valid(r.body);
  assert.equal(r.body.stale, true);
  assert.equal(r.body.zones.length, 1);
  const none = await airspace(down, '10,60,11,61', { caches });
  valid(none.body);
  assert.equal(none.body.missing, true);
  assert.equal(none.body.zones.length, 0);
  const off = await airspace({}, '10,60,11,61', { caches });
  assert.equal(off.body.missing, true);
});

test('feil område gir 400', async () => {
  assert.equal((await airspace({}, 'x')).status, 400);
  const r = await airspace({ AIRSPACE: { zones: async () => ({ ok: false, error: 'Området er for stort' }) } }, '0,50,20,70', { caches: memCache() });
  assert.equal(r.status, 400);
  assert.equal((await airspace({}, '0,0,60,20')).status, 400);
});

test('stort utsnitt: delt i biter, hver sone én gang, og en bit som mangler gir ufullstendig dekning', async () => {
  const asked = [];
  const zone = (id) => ({ id, name: id, type: 'TMA', cls: 'D', lower: 'GND', upper: 'FL95', lo: 0, hi: 2900, poly: [[16, 68], [17, 68], [17, 69]] });
  const env = { AIRSPACE: { zones: async (a) => { asked.push(a.bbox); if (a.bbox[1] >= 68) throw new Error('nede'); return { ok: true, at: 1766700000000, coverage: 'full', zones: [zone('felles'), zone(`z${a.bbox.join('_')}`)] }; } } };
  const r = await airspace(env, '0,60,24,76', { caches: memCache() });
  assert.equal(asked.length, 6);
  for (const b of asked) { assert.ok(b[2] - b[0] <= 8); assert.ok(b[3] - b[1] <= 8); }
  assert.equal(r.body.zones.filter((z) => z.id === 'felles').length, 1);
  assert.equal(r.body.zones.length, 1 + 3);
  assert.equal(r.body.coverage, 'partial');
  assert.equal(r.body.missing, false);
});
