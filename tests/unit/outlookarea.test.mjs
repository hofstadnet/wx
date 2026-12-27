import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArea, outlookForArea } from '../../src/outlookarea.js';

const q = (s) => new URLSearchParams(s);
const site = (station, lat, lon) => ({ station, name: station, lat, lon, days: [{ date: '2026-12-27', score: 50 }] });
const OUT = { generated: '2026-12-27T06:00:00Z', sites: [site('a', 68.8, 16.5), site('b', 68.9, 16.6), site('c', 60.0, 10.0), site('skjult', 68.8, 16.5)] };
const META = new Map([
  ['a', { county: 'Nordfylket', region: 'Nord', municipality: 'Testby' }],
  ['b', { county: 'Nordfylket', region: 'Nord', municipality: 'Annenby' }],
  ['c', { county: 'Sørfylket', region: 'Sør', municipality: 'Sørby' }],
  ['x', { county: 'Sørfylket', region: 'Sør', municipality: 'Sørby' }],
]);

test('parseArea: gyldige og ugyldige valg', () => {
  assert.deepEqual(parseArea(q('')), { kind: 'none' });
  assert.deepEqual(parseArea(q('area=all')), { kind: 'all' });
  assert.deepEqual(parseArea(q('area=county:Nordfylket')), { kind: 'county', name: 'Nordfylket' });
  assert.deepEqual(parseArea(q('near=68.80,16.50&km=25')), { kind: 'near', lat: 68.8, lon: 16.5, km: 25 });
  assert.equal(parseArea(q('near=68.80,16.50&km=5000')), null);
  assert.equal(parseArea(q('near=x')), null);
  assert.equal(parseArea(q('area=land:Noe')), null);
  assert.deepEqual(parseArea(q('area=auto&fav=a,b,<x>')), { kind: 'auto', favs: ['a', 'b'] });
});

test('outlookForArea: bare synlige startsteder, områdene telles, og ingen er startvalget', () => {
  const r = outlookForArea(OUT, META, { kind: 'none' });
  assert.equal(r.sites.length, 0);
  assert.deepEqual(r.areas.counties, [{ name: 'Nordfylket', count: 2 }, { name: 'Sørfylket', count: 1 }]);
  assert.equal(outlookForArea(OUT, META, { kind: 'all' }).sites.length, 3, 'skjult stasjon er ikke med');
  assert.deepEqual(outlookForArea(OUT, META, { kind: 'municipality', name: 'Testby' }).sites.map((s) => s.station), ['a']);
});

test('outlookForArea: nær meg gir avstand, nærmest først, og ekkoer ikke posisjonen', () => {
  const r = outlookForArea(OUT, META, { kind: 'near', lat: 68.9, lon: 16.6, km: 50 });
  assert.deepEqual(r.sites.map((s) => s.station), ['b', 'a']);
  assert.equal(r.sites[0].distance_km, 0);
  assert.deepEqual(r.area, { kind: 'near', km: 50 });
});

test('outlookForArea: auto velger fylket med flest favoritter, ellers ingen', () => {
  assert.deepEqual(outlookForArea(OUT, META, { kind: 'auto', favs: ['c', 'x', 'a'] }).area, { kind: 'county', name: 'Sørfylket', auto: true });
  assert.deepEqual(outlookForArea(OUT, META, { kind: 'auto', favs: [] }).area, { kind: 'none', auto: true });
  assert.deepEqual(outlookForArea(OUT, META, { kind: 'auto', favs: ['skjult'] }).area, { kind: 'none', auto: true });
});

test('svaret følger skjemaet for flyværet', async () => {
  const { readFileSync } = await import('node:fs');
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const { default: addFormats } = await import('ajv-formats');
  const ajv = new Ajv({ allErrors: true, strict: false }); addFormats(ajv);
  const check = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/outlook.json', import.meta.url))));
  const base = { generated: '2026-12-27T06:00:00Z', limits: { WIND_MAX: 6 }, hours: [10, 18], sites: [{ station: 'a', name: 'A', lat: 68.8, lon: 16.5, elevation_m: 500, sectors: [], days: [] }] };
  const meta = new Map([['a', { county: 'Nordfylket', region: null, municipality: 'Testby' }]]);
  for (const area of [{ kind: 'all' }, { kind: 'near', lat: 68.8, lon: 16.5, km: 50 }, { kind: 'auto', favs: ['a'] }]) {
    const r = outlookForArea(base, meta, area);
    assert.ok(check(r), JSON.stringify(check.errors));
  }
});
