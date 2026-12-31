// Varselkart fra modellfilene: GRIB2-leseren (fc/src/grib.js), jobben (fc/src/gridmaps.js) og lesingen i wx
// (src/gridmaps.js). Oppdiktede filer (laget med eccodes, verdiene i grib-expected.json), oppdiktede adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGrib } from '../../fc/src/grib.js';
import { gridJob, crop, compute, pack, latestRun, fill, stepsOf, validSources, FIELDS, NI, NJ, BOX } from '../../fc/src/gridmaps.js';
import { gridModels, gridStep, resetGridCache } from '../../src/gridmaps.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const fx = (n) => new Uint8Array(readFileSync(new URL(`./fixtures/${n}`, import.meta.url)));
const EXPECTED = JSON.parse(readFileSync(new URL('./fixtures/grib-expected.json', import.meta.url)));
const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('GRIB2: CCSDS og enkel pakking gir de samme verdiene som referansen', () => {
  for (const name of ['ccsds', 'simple']) {
    const msgs = readGrib(fx(`${name}.grib2`));
    assert.equal(msgs.length, EXPECTED[name].length);
    msgs.forEach((m, k) => {
      const e = EXPECTED[name][k], n = m.values.length;
      assert.equal(n, e.n);
      [0, 1, 500, 5000, n - 1].forEach((i, x) => assert.ok(near(m.values[i], e.sample[x]), `${name} ${k} ${i}: ${m.values[i]} ≠ ${e.sample[x]}`));
    });
  }
  const s = readGrib(fx('simple.grib2'));
  assert.equal(s[0].grid.scan & 64, 64, 'sør først');
  assert.deepEqual([s[2].surface, s[3].surface], [1, 103]);
});

test('utklippet er det samme uansett retning i filen', () => {
  const a = readGrib(fx('ccsds.grib2'))[0], b = readGrib(fx('simple.grib2'))[0];
  const ca = crop(a), cb = crop(b);
  assert.equal(ca.length, NI * NJ);
  for (const i of [0, 77, 4000, NI * NJ - 1]) assert.ok(near(ca[i], cb[i], 1e-3), `${i}`);
});

const SRC = {
  id: 'modell-x', label: 'Modell X', credit: 'Kilde X', credit_url: 'https://x.example.invalid/', runs: [0, 12], delay_h: 6, steps: { to: 6, every: 3 },
  url: 'https://x.example.invalid/{ymd}/{hh}/{step}.grib2?b={w},{s},{e},{n}',
  fields: { u: { d: 0, c: 2, n: 2 }, v: { d: 0, c: 2, n: 3 }, temp: { d: 0, c: 0, n: 0, surface: 103, add: -273.15 }, precip: { d: 0, c: 1, n: 193, mul: 1000, accum: true } },
};

test('kilder, kjøringer, steg og adresser', () => {
  assert.equal(validSources([SRC, { ...SRC, id: 'Ugyldig id' }, { ...SRC, url: 'http://x.example.invalid/' }]).length, 1);
  assert.equal(latestRun(SRC, Date.UTC(2026, 6, 1, 5)), '2026-06-30T12');
  assert.equal(latestRun(SRC, Date.UTC(2026, 6, 1, 19)), '2026-07-01T12');
  assert.deepEqual(stepsOf(SRC), [0, 3, 6]);
  assert.equal(fill(SRC.url, '2026-07-01T12', 3), `https://x.example.invalid/20260701/12/3.grib2?b=${BOX.w},${BOX.s},${BOX.e},${BOX.n}`);
});

test('feltene: vind fra u og v, temperatur i °C, nedbør per time fra summen, og pakket i én byte', () => {
  const msgs = readGrib(fx('ccsds.grib2'));
  const first = compute(SRC, msgs, 3, null);
  assert.equal(first.values.nedbor, undefined, 'ingen timeverdi uten forrige steg');
  const prev = { step: 0, acc: new Float32Array(NI * NJ) };
  const { values, acc } = compute(SRC, msgs, 3, prev);
  assert.ok(near(values.vind[0], Math.hypot(0.1, 0), 1e-2));
  assert.ok(near(values.temp[0], 270.0016 - 273.15, 1e-3));
  assert.ok(near(values.nedbor[NI * NJ - 1], (EXPECTED.ccsds[3].sample[4] * 1000) / 3, 1e-3));
  assert.equal(acc.length, NI * NJ);
  const p = pack(values), k = FIELDS.findIndex((f) => f.id === 'temp');
  assert.equal(p.length, FIELDS.length * NI * NJ);
  assert.equal(p[k * NI * NJ], Math.round((values.temp[0] - FIELDS[k].offset) / FIELDS[k].scale));
  assert.equal(p[FIELDS.findIndex((f) => f.id === 'sky') * NI * NJ], 255, 'manglende felt');
});

function memBucket() {
  const m = new Map();
  return {
    m,
    put: async (k, v) => { m.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v.buffer ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v)); },
    get: async (k) => (m.has(k) ? { body: m.get(k), arrayBuffer: async () => m.get(k).slice().buffer, json: async () => JSON.parse(new TextDecoder().decode(m.get(k))) } : null),
    delete: async (k) => { for (const x of [].concat(k)) m.delete(x); },
    list: async ({ prefix }) => ({ objects: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
  };
}

test('jobben lager stegene i rekkefølge, bytter manifestet når alt er ferdig, og sletter forrige kjøring', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('grid:sources', ?)").bind(JSON.stringify([SRC])).run();
  const GRID = memBucket();
  GRID.m.set('grid/modell-x/2026-06-30T12/0.bin', new Uint8Array(1));
  const asked = [];
  const fetcher = async (u) => { asked.push(u); return u.includes('/6.grib2') && asked.length < 4 ? new Response('', { status: 404 }) : new Response(fx('ccsds.grib2')); };
  const env = { GRID, FC_DB: db }, now = Date.UTC(2026, 6, 1, 19);
  const r1 = await gridJob(env, { now, fetcher });
  assert.equal(r1['modell-x'], '2/3', 'steg 6 finnes ikke ennå');
  assert.ok(!GRID.m.has('grid/index.json'));
  const r2 = await gridJob(env, { now, fetcher });
  assert.equal(r2['modell-x'], 'ny');
  const man = JSON.parse(new TextDecoder().decode(GRID.m.get('grid/modell-x/latest.json')));
  assert.equal(man.run, '2026-07-01T12:00:00Z');
  assert.deepEqual(man.steps.map((s) => s.valid), ['2026-07-01T12:00:00Z', '2026-07-01T15:00:00Z', '2026-07-01T18:00:00Z']);
  assert.deepEqual(man.have, ['vind', 'retning', 'temp', 'nedbor']);
  assert.ok(!GRID.m.has('grid/modell-x/2026-06-30T12/0.bin'), 'forrige kjøring er slettet');
  assert.ok(![...GRID.m.keys()].some((k) => k.endsWith('.f32')), 'mellomsummene er slettet');
  assert.equal(JSON.parse(new TextDecoder().decode(GRID.m.get('grid/index.json'))).models.length, 1);
  assert.equal((await gridJob(env, { now, fetcher }))['modell-x'], 'klar');
  assert.ok(asked.every((u) => u.startsWith('https://x.example.invalid/')));
});

test('wx: lista og rutenettene følger nivået', async () => {
  resetGridCache();
  const RAW = memBucket(), run = '2026-07-01T12';
  const man = { id: 'modell-x', label: 'Modell X', credit: 'Kilde X', credit_url: null, run: `${run}:00:00Z`, grid: { n: 72, w: 0, d: 0.25, ni: NI, nj: NJ }, fields: FIELDS, have: ['vind'],
    steps: [{ step: 0, valid: '2026-07-01T12:00:00Z' }, { step: 24, valid: '2026-07-02T12:00:00Z' }, { step: 48, valid: '2026-07-03T12:00:00Z' }] };
  RAW.m.set('grid/index.json', new TextEncoder().encode(JSON.stringify({ models: [man] })));
  for (const s of man.steps) RAW.m.set(`grid/modell-x/${run}/${s.step}.bin`, new Uint8Array([s.step]));
  const env = { RAW }, until = Date.parse('2026-07-02T22:00:00Z');
  const all = await gridModels(env, {}), basic = await gridModels(env, { until });
  assert.equal(all[0].steps.length, 3);
  assert.deepEqual(basic[0].steps, ['2026-07-01T12:00:00Z', '2026-07-02T12:00:00Z']);
  const ok = await gridStep(env, 'modell-x', '2026-07-02T12:00:00Z', { until });
  assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [24]);
  assert.equal(await gridStep(env, 'modell-x', '2026-07-03T12:00:00Z', { until }), null, 'etter grensen');
  assert.equal(await gridStep(env, '../x', '2026-07-02T12:00:00Z', {}), null);
  assert.equal(await gridStep(env, 'modell-x', '2026-07-02T13:00:00Z', {}), null, 'ingen kart den timen');
  // Kjøringen i adressen (?r=): bare den som ligger ute nå, så en gammel time aldri vises under en ny kjøring
  assert.ok(await gridStep(env, 'modell-x', '2026-07-02T12:00:00Z', { run: `${run}:00:00Z` }));
  assert.equal(await gridStep(env, 'modell-x', '2026-07-02T12:00:00Z', { run: '2026-07-01T00:00:00Z' }), null, 'annen kjøring');
});

test('vindretningen regnes fra samme komponenter som styrken, som retningen vinden kommer fra', () => {
  const at = (u, v) => {
    const msgs = [{ discipline: 0, category: 2, number: 2, grid: { la1: 72, lo1: 0, di: 0.25, dj: 0.25, ni: NI, nj: NJ, scan: 0 }, values: new Float32Array(NI * NJ).fill(u) },
      { discipline: 0, category: 2, number: 3, grid: { la1: 72, lo1: 0, di: 0.25, dj: 0.25, ni: NI, nj: NJ, scan: 0 }, values: new Float32Array(NI * NJ).fill(v) }];
    const src = { fields: { u: { d: 0, c: 2, n: 2 }, v: { d: 0, c: 2, n: 3 } } };
    const { values } = compute(src, msgs, 0, null);
    return { dir: values.retning[0], speed: values.vind[0] };
  };
  // Vind mot sør (v < 0) kommer fra nord, mot øst (u > 0) fra vest
  assert.equal(Math.round(at(0, -5).dir), 0);
  assert.equal(Math.round(at(5, 0).dir), 270);
  assert.equal(Math.round(at(0, 5).dir), 180);
  assert.equal(Math.round(at(-5, 0).dir), 90);
  assert.ok(Number.isNaN(at(0, 0).dir), 'stille har ingen retning');
  const k = FIELDS.findIndex((f) => f.id === 'retning');
  const p = pack({ retning: new Float32Array(NI * NJ).fill(271) });
  assert.equal(FIELDS[k].offset + p[k * NI * NJ] * FIELDS[k].scale, 272);
});

test('svaret fra /api/v1/fields med modellene følger skjemaet', async () => {
  resetGridCache();
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const ajv = new Ajv({ strict: false });
  const v = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/fields.json', import.meta.url))));
  const RAW = memBucket();
  RAW.m.set('grid/index.json', new TextEncoder().encode(JSON.stringify({ models: [{ id: 'modell-x', label: 'Modell X', credit: 'Kilde X', credit_url: null, run: '2026-07-01T12:00:00Z',
    grid: { n: 72, w: 0, d: 0.25, ni: NI, nj: NJ }, fields: FIELDS, have: ['vind'], steps: [{ step: 0, valid: '2026-07-01T12:00:00Z' }] }] })));
  const d = { enabled: false, layers: [], models: await gridModels({ RAW }, {}) };
  assert.ok(v(d), JSON.stringify(v.errors));
});
