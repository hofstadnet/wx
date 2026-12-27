// Vår egen modell (fc/src/blend.js) og læringen (fc/src/collect.js): vekter, retting, sammensetting, henting av
// perioder med målinger og testen på måneder den ikke har lært av. Oppdiktede modeller og stasjoner, ingen nettverk.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { weightsFrom, weightsFor, mix, blendRow, blendAhead, scorePoint, bestOf, evaluate, evalTable, season, BLEND, MIN_N, TEST_FROM } from '../../fc/src/blend.js';
import { syncPoints, collect, plan, trainStep, probeTrain, allModels, markBad, TRAIN } from '../../fc/src/collect.js';
import { requestUrl, weight, TRAIN_LEADS, TRAIN_VARS, LEADS, NH } from '../../fc/src/modelapi.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { modelName } from '../../fc/src/contract.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const load = (n) => JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url)));
const weightsSchema = ajv.compile(load('blend-weights')), evalSchema = ajv.compile(load('blend-eval'));
const M = ['m_one', 'm_two', 'm_three'];

// Summer i fc_verify for én modell: n timer med snittavvik bias og spredning sd
const ver = (model, v, { n = 400, bias = 0, sd = 1, lead = 1, month = '2026-07', point = 'p' } = {}) =>
  ({ point, model, lead_d: lead, var: v, month, n, se: n * bias, sae: n * (Math.abs(bias) + sd * 0.8), sse: n * (bias * bias + sd * sd), hit: 0 });

test('vektene: modellen som treffer best, får mest, og skjevheten trekkes fra', () => {
  const pool = [ver('m_one', 'wind', { sd: 1 }), ver('m_two', 'wind', { sd: 2 }), ver('m_three', 'wind', { n: 10, sd: 0.1 })];
  const W = weightsFrom(pool, pool, M, { lead: 1, month: '2026-07' });
  assert.ok(W.wind.m_one.w > W.wind.m_two.w * 3.5, '1/varians: sd 1 mot 2 gir fire ganger');
  assert.equal(W.wind.m_three, undefined, 'for få timer: ikke med');
  assert.ok(Math.abs(W.wind.m_one.w + W.wind.m_two.w - 1) < 1e-9);
  // Skjevheten ved stedet, trukket mot snittet for alle stedene når stedet har få timer
  const own = [ver('m_one', 'wind', { n: 300, bias: 2 })], all = [ver('m_one', 'wind', { n: 5000, bias: 0 }), ver('m_two', 'wind', { n: 5000 })];
  const w2 = weightsFrom(own, all, M, { lead: 1, month: '2026-07' });
  assert.ok(Math.abs(w2.wind.m_one.bias - 1) < 1e-9, '300 timer mot 300 i krymping: halvveis');
  assert.equal(w2.wind.m_two.bias, 0);
});

test('vektene: sommer og vinter læres hver for seg, og uten data blir alle like', () => {
  assert.equal(season('2026-07'), 'summer');
  assert.equal(season('2026-12'), 'winter');
  const rows = [ver('m_one', 'temp', { month: '2026-07', sd: 1 }), ver('m_two', 'temp', { month: '2026-07', sd: 3 }),
    ver('m_one', 'temp', { month: '2026-01', sd: 3 }), ver('m_two', 'temp', { month: '2026-01', sd: 1 })];
  assert.ok(weightsFrom(rows, rows, M, { month: '2026-06' }).temp.m_one.w > 0.8);
  assert.ok(weightsFrom(rows, rows, M, { month: '2026-12' }).temp.m_two.w > 0.8);
  assert.deepEqual(weightsFrom([], [], M, { month: '2026-07' }).wind, {});
  // Ingen vekter: vanlig snitt uten retting
  assert.deepEqual(mix({ a: { w: 2, g: 4, d: 0, t: 10, td: 5, p: 0 }, b: { w: 4, g: 6, d: 90, t: 12, td: 7, p: 1 } }, null),
    { w: 3, g: 5, d: 63, t: 11, td: 6, p: 0.5 }, 'retningen vektes også med vinden: sterkere vind teller mer');
});

test('en time satt sammen: rettet for skjevheten, retningen som vektor og duggpunktet aldri over temperaturen', () => {
  const W = { wind: { a: { w: 0.5, bias: 1 }, b: { w: 0.5, bias: -1 } }, gust: {}, temp: { a: { w: 1, bias: -3 } }, dir: { a: { w: 0.5 }, b: { w: 0.5 } } };
  const r = mix({ a: { w: 5, g: 8, d: 350, t: 10, td: 12, p: 0 }, b: { w: 2, g: 4, d: 10, t: 8, td: 6, p: 0 } }, W);
  assert.equal(r.w, 3.5, '(5−1 + 2+1) / 2');
  assert.ok(r.d >= 350 || r.d <= 10, 'nordlig, ikke sørlig');
  assert.equal(r.t, 13, 'bare a har vekt for temperatur: 10 + 3');
  assert.ok(r.td <= r.t);
  assert.equal(r.g, 6, 'ingen vekter for kast: vanlig snitt');
  assert.equal(mix({ a: { w: null } }, W), null);
});

test('den samlede raden og timene framover', () => {
  const d = (w) => ({ h0: 4, w: [w, w], g: [w + 2, w + 2], d: [200, 200], t: [10, 10], td: [5, 5], c: [0, 0], p: [0, 0] });
  const row = blendRow([{ model: 'a', data: d(2) }, { model: 'b', data: JSON.stringify(d(4)) }], null);
  assert.deepEqual(row.w, [3, 3]);
  assert.equal(blendRow([{ model: 'a', data: d(2) }], null), null, 'én modell er ingen sammensetting');
  const h = (model, w) => ({ station: 's', lat: 61, lon: 10, model, issued: '2026-07-01T00:00:00Z', valid: '2026-07-01T12:00:00Z', wind_ms: w, gust_ms: w + 2, dir_deg: 200, temp_c: 10, dewpoint_c: 5, cloud_low_pct: 0, precip_mm: 0, cloudbase_m: 1000, thermal_top_m: null });
  const out = blendAhead([h('a', 2), h('b', 4)], null, (t, td) => 500 + (t - td) * 125);
  const b = out.find((x) => x.model === BLEND);
  assert.equal(b.wind_ms, 3);
  assert.equal(b.cloudbase_m, 1125);
});

test('læringen henter periodene med målinger bakover, med ledetid 1 og få felt', async () => {
  assert.deepEqual(trainStep(TRAIN[0][1]), { from: '2026-09-17', to: '2026-09-30', after: '2026-09-16' });
  assert.deepEqual(trainStep('2026-04-05'), { from: '2026-04-01', to: '2026-04-05', after: TRAIN[1][1] });
  assert.equal(trainStep(TRAIN[TRAIN.length - 1][0]).after, 'done');
  const u = new URL(requestUrl({ lat: 61, lon: 10 }, '2026-09-17', '2026-09-30', M, { leads: TRAIN_LEADS, vars: TRAIN_VARS }));
  assert.equal(u.searchParams.get('hourly').split(',').length, TRAIN_VARS.length);
  assert.ok(weight(14, M, { leads: TRAIN_LEADS, vars: TRAIN_VARS }) < weight(14, M) / 3);

  const db = await memoryD1(); await ensureSchema(db);
  const NOW = Date.UTC(2026, 11, 20, 12);
  const e = { FC_DB: db, FC_MODELS: 'm_one,m_two', WX: {
    stations: async () => [{ id: 'med', lat: 61, lon: 10, visibility: 'all' }, { id: 'uten', lat: 62, lon: 10, visibility: 'all' }],
    hours: async (ids) => Object.fromEntries(ids.map((id) => [id, id === 'med' ? [{ time: '2026-07-01T12:00:00Z' }] : []])),
  } };
  await syncPoints(e, NOW);
  assert.equal(await probeTrain(e), 2);
  const p = (await db.prepare('SELECT id, train_obs, train_next FROM fc_points ORDER BY id').all()).results;
  assert.deepEqual(p, [{ id: 'med', train_obs: 1, train_next: TRAIN[0][1] }, { id: 'uten', train_obs: 0, train_next: TRAIN[0][1] }]);
  // Framover først, så læringen, så bakover
  await db.prepare("UPDATE fc_points SET done_to = '2026-12-19'").run();
  const w = await plan(db, NOW, 5);
  assert.deepEqual(w.map((x) => x.dir), ['train', 'back', 'back']);
  assert.equal(w[0].p.id, 'med');
  // De ekstra modellene står bare i databasen, og en modell kilden ikke kjenner, tas ut
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('extra-models', '[\"m_x\",\"m_y\",\"ikke gyldig\"]')").run();
  assert.deepEqual(await allModels(e), ['m_one', 'm_two', 'm_x', 'm_y']);
  assert.equal(await markBad(db, '{"reason":"Invalid model m_y"}'), true);
  assert.equal(await markBad(db, '{"reason":"annet"}'), false);
  assert.deepEqual(await allModels(e), ['m_one', 'm_two', 'm_x']);
  // Ett læringskall lagrer ledetid 1 og flytter train_next
  let asked = null;
  const fetcher = async (url) => {
    asked = new URL(url).searchParams;
    const time = [];
    for (let t = Date.parse(asked.get('start_date')); t <= Date.parse(asked.get('end_date')); t += 864e5) for (let h = 0; h < 24; h++) time.push(new Date(t + h * 36e5).toISOString().slice(0, 16));
    const hourly = { time };
    for (const m of asked.get('models').split(',')) for (const [v] of TRAIN_VARS) hourly[`${v}_previous_day1_${m}`] = time.map(() => 3);
    return new Response(JSON.stringify({ hourly }));
  };
  await db.prepare("UPDATE fc_points SET active = 0 WHERE id = 'uten'").run();
  await db.prepare("UPDATE fc_points SET back_to = '2024-01-01'").run();
  const r = await collect(e, { now: NOW, fetcher, calls: 1 });
  assert.equal(r.calls, 1);
  assert.equal(asked.get('models'), 'm_one,m_two,m_x');
  const rows = (await db.prepare("SELECT DISTINCT lead_d FROM fc_day WHERE point = 'med'").all()).results;
  assert.deepEqual(rows, [{ lead_d: 1 }]);
  assert.equal((await db.prepare("SELECT train_next FROM fc_points WHERE id = 'med'").first()).train_next, '2026-09-16');
});

test('testen: vekter fra månedene før, sammenlignet med hver modell og den beste fra læringen', async () => {
  // To modeller med motsatt skjevhet: rettet og satt sammen treffer den samlede bedre enn begge
  const rows = [], obs = new Map();
  const dates = ['2026-08-01', '2026-08-02'];
  for (const date of dates) {
    const t0 = Date.parse(date + 'T00:00:00Z') / 1000;
    for (let k = 0; k < NH; k++) obs.set(t0 + (4 + k - 1) * 3600, { wind_ms: 4 + (k % 3), gust_ms: 7, temp_c: 10 });
    const mk = (b, j) => ({ h0: 4, w: Array.from({ length: NH }, (_, k) => 4 + (k % 3) + b + ((k + j) % 2 ? 0.5 : -0.5)), g: Array(NH).fill(7 + b), d: Array(NH).fill(200), t: Array(NH).fill(10 + b), td: Array(NH).fill(5), p: Array(NH).fill(0) });
    rows.push({ model: 'm_one', date, data: mk(2, 0) }, { model: 'm_two', date, data: mk(-1, 1) });
  }
  const train = [ver('m_one', 'wind', { bias: 2, sd: 0.5 }), ver('m_two', 'wind', { bias: -1, sd: 0.5 }), ver('m_one', 'temp', { bias: 2, sd: 0.2 }), ver('m_two', 'temp', { bias: -1, sd: 0.2 }),
    ver('m_one', 'gust', { bias: 2, sd: 0.2 }), ver('m_two', 'gust', { bias: -1, sd: 0.2 })];
  const W = weightsFrom(train, train, M, { lead: 1, month: '2026-08' });
  const s = scorePoint(rows, obs, W, bestOf(train));
  const rmse = (v, m) => Math.sqrt(s[v][m].sse / s[v][m].n);
  assert.ok(rmse('wind', BLEND) < rmse('wind', 'm_one') && rmse('wind', BLEND) < rmse('wind', 'm_two'));
  assert.ok(rmse('wind', BLEND) < rmse('wind', 'beste'));
  assert.ok(rmse('temp', BLEND) < 0.01, 'temperaturen rettes helt');
  assert.equal(bestOf(train).wind, 'm_two', 'samme spredning, minst skjevhet');

  // Hele testen mot databasen: bare måneder før TEST_FROM læres
  const db = await memoryD1(); await ensureSchema(db);
  for (const r of train) await db.prepare('INSERT INTO fc_verify (point, model, lead_d, var, month, n, se, sae, sse, hit) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind('p', r.model, r.lead_d, r.var, '2026-07', r.n, r.se, r.sae, r.sse, 0).run();
  // En måned etter TEST_FROM som ville gitt helt andre vekter, skal ikke telle
  await db.prepare("INSERT INTO fc_verify (point, model, lead_d, var, month, n, se, sae, sse, hit) VALUES ('p', 'm_one', 1, 'wind', ?, 9999, 0, 0, 0, 0)").bind(TEST_FROM).run();
  for (const r of rows) await db.prepare('INSERT INTO fc_day (point, model, date, lead_d, data, at, verified) VALUES (?, ?, ?, 1, ?, 0, 1)').bind('p', r.model, r.date, JSON.stringify(r.data)).run();
  // Et sted med testmånedene, men ennå uten læringsdata, venter og tas ikke som ferdig
  for (const r of rows) await db.prepare('INSERT INTO fc_day (point, model, date, lead_d, data, at, verified) VALUES (?, ?, ?, 1, ?, 0, 1)').bind('q', r.model, r.date, JSON.stringify(r.data)).run();
  const e = { FC_DB: db, WX: { hours: async () => ({ p: [...obs].map(([t, o]) => ({ time: new Date(t * 1000).toISOString(), ...o })) }) } };
  const res = await evaluate(e, { models: M, now: Date.UTC(2026, 11, 20) });
  assert.deepEqual(res, { points: 1, done: 1 });
  assert.deepEqual(await evaluate(e, { models: M, now: Date.UTC(2026, 11, 20, 1) }), { points: 0, done: 1 }, 'samme sted ikke to ganger, og q venter');
  await db.prepare("INSERT INTO fc_verify (point, model, lead_d, var, month, n, se, sae, sse, hit) VALUES ('q', 'm_one', 1, 'wind', '2026-07', 10, 0, 0, 0, 0)").run();
  assert.deepEqual(await evaluate(e, { models: M, now: Date.UTC(2026, 11, 20, 2) }), { points: 1, done: 2 }, 'q tas når læringsdataene finnes');
  const t = evalTable(JSON.parse((await db.prepare("SELECT v FROM fc_kv WHERE k = 'blend-eval'").first()).v));
  for (const v of Object.keys(t.vars)) t.vars[v] = t.vars[v].map((x) => ({ ...x, model: modelName(x.model) }));
  assert.ok(evalSchema(t), JSON.stringify(evalSchema.errors));
  assert.equal(t.vars.wind[0].model, BLEND, 'den samlede er best på vind');
  const own = await weightsFor(db, 'p', M, { lead: 1, month: '2026-08', before: TEST_FROM });
  const out = Object.fromEntries(Object.entries(own).map(([v, per]) => [v, Object.fromEntries(Object.entries(per).map(([m, x]) => [modelName(m), { weight: x.w, bias: x.bias, n: x.n }]))]));
  assert.ok(weightsSchema(out), JSON.stringify(weightsSchema.errors));
  assert.ok(Math.abs(own.wind.m_one.bias - 2 * 400 / 700) < 1e-9 || own.wind.m_one.bias > 1, 'skjevheten fra juli, ikke fra testmåneden');
  assert.ok(MIN_N <= 400);
  assert.ok(LEADS.includes(1));
});

test('ekstra modeller fra oppsettet: collect false er med i læringen og varselet framover, ikke i arkivet', async () => {
  const { setModels, resetModels } = await import('../../fc/src/models.js');
  setModels([{ id: 'en', api: 'm_one' }, { id: 'to', api: 'm_two' }, { id: 'ekstra', api: 'm_extra', collect: false }], {});
  const db = await memoryD1(); await ensureSchema(db);
  const e = { FC_DB: db };
  assert.deepEqual(await allModels(e), ['m_one', 'm_two', 'm_extra']);
  assert.equal(await markBad(db, 'unknown model m_extra'), true);
  assert.deepEqual(await allModels(e), ['m_one', 'm_two']);
  resetModels();
});
