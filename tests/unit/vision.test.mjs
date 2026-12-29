// Bildevurderingen (src/vision.js). Oppdiktede stasjoner, kameraer, adresser og svar, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putStation } from '../../src/api.js';
import { resetKvConf } from '../../src/kvconf.js';
import { resetAuthSpecs } from '../../src/auth.js';
import { checkVisionConf, dueReason, sunElevation, clean, visionJob, visionTrial, visionResults, usage, assessShot } from '../../src/vision.js';
import { memoryD1 } from './helpers.mjs';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0xff, 0xd9]);
const CONF = { url: 'https://bilder.example.invalid/v1/vurder', model: 'test-modell', auth: 'VISION_KEY', headers: { 'x-versjon': '2026-01-01' }, max_month: 5 };
const ANSWER = { usable: true, sky_cover_pct: 40, cumulus: 'building', base_vs_top: 'above', lenticular: false, water: 'ripples', visibility: 'good', precip: 'none', near: 'Klart ved masta', far: 'Byger i sør', note: '' };

function memoryR2() {
  const m = new Map();
  return {
    m,
    async put(key, body, o = {}) { m.set(key, { body: new Uint8Array(body), httpMetadata: o.httpMetadata || {} }); },
    async get(key) { const v = m.get(key); return v ? { httpMetadata: v.httpMetadata, arrayBuffer: async () => v.body.buffer } : null; },
    async list({ prefix = '', startAfter } = {}) {
      return { objects: [...m.keys()].filter((k) => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort().map((key) => ({ key })), truncated: false };
    },
  };
}

async function setup({ conf = CONF, wind = 4, gust = 6 } = {}) {
  resetKvConf(); resetAuthSpecs();
  const db = await memoryD1();
  await putStation(db, 'mast-a', { name: 'Testmasten', kind: 'private', place: 'sted-a', lat: 68.8, lon: 16.4, visibility: 'all' });
  await db.prepare(`INSERT INTO cameras (id, place, name, mode, image_url, archive_h) VALUES ('kam-1', 'sted-a', 'Mot nord', 'image', 'http://kamera.example.invalid/1.jpg', 720)`).run();
  await db.prepare("INSERT INTO auth_keys (name, host, mode, param) VALUES ('VISION_KEY', 'bilder.example.invalid', 'header', 'x-nokkel')").run();
  if (conf) await db.prepare("INSERT INTO app_kv (k, v) VALUES ('vision', ?)").bind(JSON.stringify(conf)).run();
  const now = Date.parse('2026-06-10T08:20:00Z'); // 10:20 lokal tid
  for (const m of [5, 15, 25]) await db.prepare('INSERT INTO obs (station, time, wind_ms, gust_ms) VALUES (?, ?, ?, ?)').bind('mast-a', Math.floor(now / 1000) - m * 60, wind, gust).run();
  const RAW = memoryR2();
  for (const h of [3, 2, 1, 0]) await RAW.put(`cam/kam-1/${String(now - h * 3600e3 - 600e3).padStart(13, '0')}`, JPEG, { httpMetadata: { contentType: 'image/jpeg' } });
  return { db, RAW, now };
}

function fakeApi(answer = ANSWER) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 1600, output_tokens: 120 } }));
  };
  return { calls, fetcher };
}

test('oppsettet: bare https, gyldig modell og nøkkelnavn, og standardgrensene', () => {
  assert.equal(checkVisionConf({ ...CONF, url: 'http://bilder.example.invalid/' }), null);
  assert.equal(checkVisionConf({ ...CONF, auth: 'nøkkel' }), null);
  const c = checkVisionConf({ ...CONF, headers: { 'x-versjon': '2026-01-01', 'Bad Header': 'x', 'x-hemmelig': 'a b c' } });
  assert.deepEqual(c.headers, { 'x-versjon': '2026-01-01' });
  assert.equal(c.wind_max_ms, 8); assert.equal(c.gust_max_ms, 11); assert.equal(c.sun_min_deg, 5); assert.equal(c.noon_hour, 12);
});

test('solhøyden: høy midt på dagen om sommeren, under horisonten i mørketida', () => {
  assert.ok(sunElevation(68.8, 16.4, Date.parse('2026-06-21T10:40:00Z')) > 40);
  assert.ok(sunElevation(68.8, 16.4, Date.parse('2026-12-21T10:40:00Z')) < 0);
});

test('når et bilde vurderes: dagslys og vind innenfor grensene, og alltid ved middagstid', () => {
  const c = checkVisionConf(CONF);
  const pos = { lat: 68.8, lon: 16.4 };
  const summer = Date.parse('2026-06-10T08:20:00Z'); // 10:20 lokal tid
  assert.equal(dueReason(c, { ...pos, wind: { wind: 5, gust: 8 } }, summer), 'flyable');
  assert.equal(dueReason(c, { ...pos, wind: { wind: 20, gust: 25 } }, summer), null, 'ved 20 m/s trengs ingen vurdering');
  assert.equal(dueReason(c, { ...pos, wind: { wind: 6, gust: 14 } }, summer), null, 'for sterke kast');
  assert.equal(dueReason(c, { ...pos, wind: null }, summer), null, 'uten målinger');
  assert.equal(dueReason(c, { ...pos, wind: { wind: 3, gust: 4 } }, Date.parse('2026-12-21T08:20:00Z')), null, 'mørketid');
  assert.equal(dueReason(c, { ...pos, wind: { wind: 20, gust: 30 } }, Date.parse('2026-12-21T11:10:00Z')), 'noon', 'ett bilde hver dag');  // Hver time i dagslys uansett vind, med tussmørke som grense i mørketida
  const h = checkVisionConf({ ...CONF, hourly: true, sun_min_deg: -6 });
  assert.equal(dueReason(h, { ...pos, wind: { wind: 20, gust: 25 } }, summer), 'hour');
  assert.equal(dueReason(h, { ...pos, wind: null }, Date.parse('2026-12-21T10:10:00Z')), 'hour', 'tussmørke midt på dagen');
  assert.equal(dueReason(h, { ...pos, wind: null }, Date.parse('2026-12-21T16:10:00Z')), null, 'mørkt');
  assert.equal(checkVisionConf({ ...CONF, hourly: 'ja' }).hourly, false);
});

test('jobben: sender det siste bildet med nøkkelen bare til verten i oppsettet, og lagrer svaret', async () => {
  const { db, RAW, now } = await setup();
  const { calls, fetcher } = fakeApi();
  const r = await visionJob({ WX_DB: db, RAW, VISION_KEY: 'hemmelig-test' }, { fetcher, now });
  assert.deepEqual(r, { assessed: 1, skipped: 0, failed: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, CONF.url);
  assert.equal(calls[0].headers['x-nokkel'], 'hemmelig-test');
  assert.equal(calls[0].headers['x-versjon'], '2026-01-01');
  assert.equal(calls[0].body.model, 'test-modell');
  assert.equal(calls[0].body.messages[0].content[0].type, 'image');
  const saved = await visionResults(db, 'kam-1', 0, now);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].reason, 'flyable');
  assert.equal(saved[0].cumulus, 'building');
  assert.equal(saved[0].tokens, 1720);
  assert.equal(new Date(saved[0].at).getTime(), now - 600e3, 'det siste bildet');
});

test('jobben: av uten nøkkel, uten oppsett, ved sterk vind, og når nøkkelen hører til en annen vert', async () => {
  const api = fakeApi();
  let s = await setup();
  assert.equal((await visionJob({ WX_DB: s.db, RAW: s.RAW }, { fetcher: api.fetcher, now: s.now })).off, true);
  s = await setup({ conf: null });
  assert.equal((await visionJob({ WX_DB: s.db, RAW: s.RAW, VISION_KEY: 'k' }, { fetcher: api.fetcher, now: s.now })).off, true);
  s = await setup({ wind: 20, gust: 26 });
  assert.equal((await visionJob({ WX_DB: s.db, RAW: s.RAW, VISION_KEY: 'k' }, { fetcher: api.fetcher, now: s.now })).assessed, 0);
  s = await setup({ conf: { ...CONF, url: 'https://annen.example.invalid/v1' } });
  assert.equal((await visionJob({ WX_DB: s.db, RAW: s.RAW, VISION_KEY: 'k' }, { fetcher: api.fetcher, now: s.now })).failed, 1);
  assert.equal(api.calls.length, 0, 'ingenting sendt');
});

test('taket for måneden stopper både jobben og prøven', async () => {
  const { db, RAW, now } = await setup({ conf: { ...CONF, max_month: 2 } });
  const { calls, fetcher } = fakeApi();
  const env = { WX_DB: db, RAW, VISION_KEY: 'k' };
  const t = await visionTrial(env, { camera: 'kam-1', from: now - 5 * 3600e3, to: now, every_h: 1, limit: 2, fetcher, now });
  assert.equal(t.results.length, 2);
  assert.equal((await visionTrial(env, { camera: 'kam-1', limit: 1, fetcher, now })).error, 'Taket for måneden er nådd');
  assert.equal((await visionJob(env, { fetcher, now })).assessed, 0);
  assert.equal(calls.length, 2);
});

test('svaret renses: bare kjente verdier, korte tekster uten tegn som kan bli HTML', () => {
  const r = clean({ usable: true, sky_cover_pct: 140, cumulus: 'huge', water: 'whitecaps', near: '<b>Sol</b>', extra: 'x' });
  assert.equal(r.sky_cover_pct, null); assert.equal(r.cumulus, null); assert.equal(r.water, 'whitecaps');
  assert.equal(r.near, ' b Sol /b '); assert.ok(!('extra' in r));
});

test('en bestilt prøve i databasen kjøres én gang av jobben og slettes', async () => {
  const { db, RAW, now } = await setup({ wind: 20, gust: 26 });
  const { calls, fetcher } = fakeApi();
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('vision_trial', ?)").bind(JSON.stringify({ camera: 'kam-1', from: now - 5 * 3600e3, to: now, every_h: 1, limit: 3 })).run();
  const env = { WX_DB: db, RAW, VISION_KEY: 'k' };
  const r = await visionJob(env, { fetcher, now });
  assert.equal(r.trial, 3); assert.equal(r.assessed, 0, 'sterk vind: ingen vanlig vurdering');
  assert.equal(await db.prepare("SELECT v FROM app_kv WHERE k = 'vision_trial'").first(), null);
  assert.equal((await visionJob(env, { fetcher, now })).trial, undefined);
  assert.equal(calls.length, 3);
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('vision_trial', ?)").bind(JSON.stringify([{ camera: 'kam-1', limit: 1, from: 0, to: now, force: true }, { camera: 'ukjent' }])).run();
  const r2 = await visionJob(env, { fetcher, now });
  assert.equal(r2.trial, 1); assert.equal(r2.error, 'Ukjent kamera');
});

test('taket holder ved gjentatte og samtidige kall, og kall som feiler, teller med', async () => {
  const { db, RAW, now } = await setup({ conf: { ...CONF, max_month: 2 } });
  const { calls, fetcher } = fakeApi();
  const env = { WX_DB: db, RAW, VISION_KEY: 'k' };
  const conf = checkVisionConf({ ...CONF, max_month: 2 });
  const cam = { id: 'kam-1' };
  const shots = [...RAW.m.keys()].map((k) => Number(k.split('/')[2]));
  // Samme bilde tre ganger: sendes bare én gang uten force
  for (let i = 0; i < 3; i++) await assessShot(env, conf, cam, shots[0], 'trial', { fetcher, now });
  assert.equal(calls.length, 1);
  // Tre samtidige kall med force: bare én plass igjen
  const rs = await Promise.all(shots.slice(1, 4).map((at) => assessShot(env, conf, cam, at, 'trial', { fetcher, now, force: true })));
  assert.equal(calls.length, 2);
  assert.equal(rs.filter((r) => r === 'cap').length, 2);
  assert.deepEqual(await usage(db, now), { month: '2026-06', reserved: 2, done: 2, failed: 0, tokens: 3440 });

  // Et kall som feiler, bruker også en plass
  const s2 = await setup({ conf: { ...CONF, max_month: 1 } });
  const bad = async () => new Response('nei', { status: 500 });
  const env2 = { WX_DB: s2.db, RAW: s2.RAW, VISION_KEY: 'k' };
  const r = await visionJob(env2, { fetcher: bad, now: s2.now });
  assert.equal(r.failed, 1);
  assert.equal((await visionJob(env2, { fetcher: fakeApi().fetcher, now: s2.now })).capped, true);
  assert.deepEqual(await usage(s2.db, s2.now), { month: '2026-06', reserved: 1, done: 0, failed: 1, tokens: 0 });
});
