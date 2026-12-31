// Treffsikkerheten per flysted (fc/src/siteverify.js): stasjonen på starten, stasjonene i nærheten for et startsted uten
// stasjon, sesongen, ledetiden, «best» bare når forskjellen er større enn støyen, og kontrakten. Oppdiktede steder.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { siteVerify, summarize, bestOf, MIN_HOURS } from '../../fc/src/siteverify.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/siteverify.json', import.meta.url))));

const POINTS = [
  // Stasjon på startstedet «start-a», og en stasjon i dalen
  ['test-topp', 61.1, 10.2, 800, 'station', null, 'start-a', 'Start A'],
  ['test-dal', 61.13, 10.22, 500, 'station', null, null, null],
  ['test-langt', 61.6, 10.2, 700, 'station', null, null, null],
  ['test-vei', 61.12, 10.21, 600, 'station', 'road', null, null],
  ['test-lav', 61.11, 10.19, 10, 'station', null, null, null],
  // Startsted uten stasjon
  ['to-start-b', 61.12, 10.2, 750, 'takeoff', 'takeoff', 'start-b', 'Start B'],
];

/** Rader i fc_verify: n timer med snittavvik mae og spredning sd for vind, og retning. */
function sums(point, model, month, n, mae, { sd = 0.5, lead = 1 } = {}) {
  const sse = n * (sd * sd + mae * mae);
  return [[point, model, lead, 'wind', month, n, n * 0.2, n * mae, sse, 0], [point, model, lead, 'dir', month, n - 10, 0, (n - 10) * 20, (n - 10) * 500, n - 20],
    [point, model, lead, 'gust', month, n, -n * 0.5, n * 1.5, n * 3, 0]];
}

async function setup(rows) {
  const db = await memoryD1(); await ensureSchema(db);
  for (const [id, lat, lon, el, kind, site, takeoff, tname] of POINTS) {
    await db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, done_to, back_to, added_at, site, name, takeoff, takeoff_name)
      VALUES (?1, ?2, ?3, ?4, ?5, '2026-01-01', '2026-01-01', 0, ?6, ?1, ?7, ?8)`).bind(id, lat, lon, el, kind, site, takeoff, tname).run();
  }
  for (const r of rows) {
    await db.prepare('INSERT INTO fc_verify (point, model, lead_d, var, month, n, se, sae, sse, hit) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)').bind(...r).run();
  }
  return { FC_DB: db };
}

test('stasjonen på startstedet: tydelig best, retning i grader og timer, og kontrakten', async () => {
  const e = await setup([...sums('test-topp', 'modell_a', '2026-07', 300, 1.2), ...sums('test-topp', 'modell_b', '2026-07', 300, 2.0),
    ...sums('test-topp', 'modell_c', '2026-08', 40, 0.5), ...sums('test-dal', 'modell_a', '2026-07', 300, 5)]);
  const r = await siteVerify(e, 'start-a', { now: Date.UTC(2026, 11, 31) });
  assert.ok(schema(r), JSON.stringify(schema.errors));
  assert.equal(r.basis, 'on');
  assert.equal(r.name, 'Start A');
  assert.deepEqual(r.stations.map((s) => s.id), ['test-topp']);
  assert.deepEqual(r.models.map((m) => m.model), ['modell-a', 'modell-b', 'modell-c'], 'nok timer først, så minst avvik');
  assert.equal(r.best, 'modell-a');
  assert.deepEqual(r.models[0].wind, { mae: 1.2, bias: 0.2, rmse: 1.3, hours: 300 });
  assert.deepEqual(r.models[0].dir, { mae: 20, hit_pct: 97, hours: 290 });
  assert.equal(r.models[2].enough, false);
  assert.equal(r.from_month, '2026-07');
  assert.equal(r.to_month, '2026-08');
  // Stasjonen selv gir det samme
  assert.equal((await siteVerify(e, 'test-topp')).basis, 'station');
});

test('startsted uten stasjon: nærmeste stasjoner innen 15 km og 400 m, ikke vei, og lagt sammen', async () => {
  const e = await setup([...sums('test-topp', 'modell_a', '2026-07', 100, 1), ...sums('test-dal', 'modell_a', '2026-07', 100, 3),
    ...sums('test-langt', 'modell_a', '2026-07', 100, 9), ...sums('test-vei', 'modell_a', '2026-07', 100, 9), ...sums('test-lav', 'modell_a', '2026-07', 100, 9)]);
  const r = await siteVerify(e, 'start-b');
  assert.ok(schema(r), JSON.stringify(schema.errors));
  assert.equal(r.basis, 'near');
  assert.deepEqual(r.stations.map((s) => s.id).sort(), ['test-dal', 'test-topp']);
  assert.equal(r.models[0].wind.mae, 2, 'snittet av 1 og 3 med like mange timer');
  assert.equal(r.models[0].hours, 200);
  // Stasjoner den som spør ikke ser, tas ut
  const s = await siteVerify(e, 'start-b', { skip: ['test-dal'] });
  assert.deepEqual(s.stations.map((x) => x.id), ['test-topp']);
  assert.equal(s.models[0].wind.mae, 1);
});

test('sesongen og ledetiden velger ut, ukjent sted gir null, ugyldig valg gir RangeError', async () => {
  const e = await setup([...sums('test-topp', 'modell_a', '2026-07', 200, 1), ...sums('test-topp', 'modell_a', '2026-12', 200, 3),
    ...sums('test-topp', 'modell_a', '2026-07', 200, 2, { lead: 0 })]);
  assert.equal((await siteVerify(e, 'start-a')).models[0].wind.mae, 1, 'bare april–september');
  assert.equal((await siteVerify(e, 'start-a', { season: 'all' })).models[0].wind.mae, 2);
  assert.equal((await siteVerify(e, 'start-a', { lead: 0 })).models[0].wind.mae, 2);
  assert.equal(await siteVerify(e, 'finnes-ikke'), null);
  await assert.rejects(siteVerify(e, 'start-a', { lead: 5 }), RangeError);
  await assert.rejects(siteVerify(e, 'start-a', { season: 'vinter' }), RangeError);
  const none = await siteVerify(e, 'start-a', { lead: 3 });
  assert.ok(schema(none), JSON.stringify(schema.errors));
  assert.deepEqual([none.models, none.best, none.from_month], [[], null, null]);
});

test('best bare når forskjellen er større enn støyen, ellers omtrent like', () => {
  const rows = (a, b, n, sd) => [['modell_a', 'wind', '2026-07', n, 0, n * a, n * (sd * sd + a * a), 0], ['modell_b', 'wind', '2026-07', n, 0, n * b, n * (sd * sd + b * b), 0]]
    .map(([model, v, month, nn, se, sae, sse, hit]) => ({ model, var: v, month, n: nn, se, sae, sse, hit }));
  assert.equal(bestOf(summarize(rows(1.2, 1.25, 2000, 0.5))).best, null, 'under 0,1 m/s er likt');
  assert.deepEqual(bestOf(summarize(rows(1.2, 1.25, 2000, 0.5))).close, ['modell-a', 'modell-b']);
  assert.equal(bestOf(summarize(rows(1.2, 1.6, 2000, 0.8))).best, 'modell-a');
  // Få timer og stor spredning: 0,4 m/s er innenfor støyen
  assert.equal(bestOf(summarize(rows(1.2, 1.6, 120, 2))).best, null);
  // Under MIN_HOURS er ingen best
  assert.equal(bestOf(summarize(rows(1, 3, MIN_HOURS - 1, 0.1))).best, null);
});

// Stiene i wx (src/index.js): valgene sjekkes, og stasjoner den som spør ikke ser, tas ut av svaret
test('stiene i wx: stasjon og startsted, ugyldige valg, og stasjoner som er skjult for den som spør', async () => {
  const { register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(s, c);
  }`));
  const { default: worker } = await import('../../src/index.js');
  const { putStation } = await import('../../src/api.js');
  const { clearKontoCache } = await import('../../src/access.js');
  clearKontoCache();
  const db = await memoryD1();
  await putStation(db, 'apen-1', { name: 'Åpendalen', kind: 'official', lat: 60, lon: 10 });
  await putStation(db, 'skjult-1', { name: 'Skjult', kind: 'private', lat: 60.01, lon: 10, visibility: 'owner' });
  await putStation(db, 'skjult-2', { name: 'Skjult 2', kind: 'private', lat: 60.02, lon: 10, visibility: 'vip' });
  const asked = [];
  const env = {
    WX_DB: db, OWNER_EMAIL: 'eier@example.invalid', DEV_USER: 'pilot@example.invalid',
    ACCOUNT: { access: async () => ({ ok: true, allowed: true, level: { id: 'basic' }, rights: [], deny: [] }) },
    FC: { siteVerify: async (id, o) => {
      asked.push([id, o]);
      if (id === 'ukjent') return null;
      if (id === 'apen-1' || id === 'skjult-1') return { id, basis: 'station', stations: [{ id }], models: [] };
      // «runde»: neste stasjon i nærheten er også skjult, så svaret må sjekkes på nytt. «alltid»: aldri uten skjulte
      const near = id === 'runde' ? ['apen-1', 'skjult-1', 'skjult-2'] : id === 'alltid' ? Array.from({ length: 12 }, (_, i) => `skjult-${i + 1}`) : ['apen-1', 'skjult-1'];
      const all = near.filter((x) => !(o.skip || []).includes(x)).slice(0, 2).map((x) => ({ id: x }));
      return { id, basis: 'near', stations: all, models: [] };
    } },
  };
  const get = (p) => worker.fetch(new Request(`http://localhost${p}`), env);
  assert.equal((await get('/api/v1/stations/apen-1/verify-site?lead=0&season=all')).status, 200);
  assert.deepEqual(asked.at(-1), ['apen-1', { lead: 0, season: 'all' }]);
  assert.equal((await get('/api/v1/stations/skjult-1/verify-site')).status, 404, 'en stasjon brukeren ikke ser');
  assert.equal((await get('/api/v1/stations/apen-1/verify-site?lead=7')).status, 400);
  assert.equal((await get('/api/v1/takeoffs/start-b/verify?season=vinter')).status, 400);
  assert.equal((await get('/api/v1/takeoffs/ukjent/verify')).status, 404);
  assert.equal((await get('/api/v1/takeoffs/start-b/verify-site')).status, 404, 'bare verify for startsteder');
  const r = await (await get('/api/v1/takeoffs/start-b/verify')).json();
  assert.deepEqual(r.stations.map((s) => s.id), ['apen-1']);
  assert.deepEqual(asked.at(-1), ['start-b', { lead: 1, season: 'summer', skip: ['skjult-1'] }]);
  // Stasjons-id under /takeoffs/ sjekkes også, og nye stasjoner i neste runde sjekkes på nytt
  assert.equal((await get('/api/v1/takeoffs/skjult-1/verify')).status, 404, 'skjult stasjon via startstedsstien');
  const r2 = await (await get('/api/v1/takeoffs/runde/verify')).json();
  assert.deepEqual(r2.stations.map((s) => s.id), ['apen-1']);
  assert.deepEqual(asked.at(-1), ['runde', { lead: 1, season: 'summer', skip: ['skjult-1', 'skjult-2'] }]);
  assert.equal((await get('/api/v1/takeoffs/alltid/verify')).status, 404, 'gir seg etter noen runder');
});
