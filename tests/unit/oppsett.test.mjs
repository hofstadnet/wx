// Oppsettet for kildene fra databasen: nøkler mot verter (auth_keys), henting med nøkkel, automatisk innlegging av
// stasjoner med kreditering fra sources, source-feltet og eldre format-id-er. Oppdiktede kilder, nøkler og stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authUrl, authHeader, authBody, authExtraHeaders, authSpecs, authSpec, resetAuthSpecs } from '../../src/auth.js';
import { harvest } from '../../src/harvest.js';
import { putFeed, putStation, stations, observations, authKeyNames } from '../../src/api.js';
import { FORMATS, resolveFormat, formatId } from '../../src/formats/index.js';
import { publicSources, resetSources, registerConfig } from '../../src/sources.js';
import { ensureSchema } from '../../src/schema.js';
import { resetKvConf } from '../../src/kvconf.js';
import { memoryD1 } from './helpers.mjs';

const at = Date.UTC(2026, 6, 15, 12, 20) / 1000;
const KEYS = [
  ['A_ID', 'a.example.invalid', 'basic-user', null, null, null],
  ['B_PW', 'b.example.invalid', 'query', 'pw', null, null],
  ['C_KEY', 'c.example.invalid', 'query', 'api-key', null, JSON.stringify({ header: 'X-Api-Secret', secret: 'C_SECRET' })],
  ['D_PAR', 'd.example.invalid', 'query-pair', 'application_key', 'api_key', null],
  ['E_BODY', 'e.example.invalid', 'body', null, null, null],
  ['F_BAD', 'f.example.invalid', 'ukjent', null, null, null],
];

async function setup() {
  resetAuthSpecs(); resetSources(); resetKvConf();
  const db = await memoryD1();
  await ensureSchema(db);
  for (const k of KEYS) await db.prepare('INSERT INTO auth_keys (name, host, mode, param, param2, extra) VALUES (?, ?, ?, ?, ?, ?)').bind(...k).run();
  await db.prepare(`INSERT INTO sources (id, label, tag, grp, grp_label, local, credit, credit_url, config, sort) VALUES
    ('kilde-a', 'Kilde A', 'KA', 'gruppe-a', 'Gruppe A', 0, 'Kilde A, CC BY 4.0', 'https://kilde-a.example.invalid/', '{"prefix":"ka-","kind":"road","tz":"Europe/Stockholm"}', 1),
    ('kilde-b', 'Kilde B', '', NULL, NULL, 1, 'Kilde B', 'https://kilde-b.example.invalid/', NULL, 2)`).run();
  return db;
}

test('nøklene: bare til verten de hører til, bare over https, og ukjente eller ugyldige navn avvises', async () => {
  const db = await setup();
  const specs = await authSpecs(db);
  assert.deepEqual([...specs.keys()].sort(), ['A_ID', 'B_PW', 'C_KEY', 'D_PAR', 'E_BODY'], 'en ugyldig måte gir ingen nøkkel');
  assert.equal(authSpec(specs, 'toString'), undefined);
  assert.equal(authHeader({ A_ID: 'klient' }, { auth: 'A_ID', url: 'https://a.example.invalid/x' }, specs), `Basic ${btoa('klient:')}`);
  assert.throws(() => authHeader({ A_ID: 'k' }, { auth: 'A_ID', url: 'https://annen.example.invalid/x' }, specs), /annen vert/);
  assert.throws(() => authHeader({ A_ID: 'k' }, { auth: 'A_ID', url: 'http://a.example.invalid/x' }, specs), /https/);
  assert.throws(() => authHeader({}, { auth: 'A_ID', url: 'https://a.example.invalid/x' }, specs), /mangler nøkkel/);
  assert.throws(() => authHeader({ X: 'k' }, { auth: 'X', url: 'https://a.example.invalid/x' }, specs), /ukjent nøkkel/);
  assert.equal(new URL(authUrl({ B_PW: 'hemmelig' }, { auth: 'B_PW', url: 'https://b.example.invalid/live/?s=1' }, specs)).searchParams.get('pw'), 'hemmelig');
  const d = new URL(authUrl({ D_PAR: 'app-1:api-2' }, { auth: 'D_PAR', url: 'https://d.example.invalid/rt?mac=x' }, specs));
  assert.deepEqual([d.searchParams.get('application_key'), d.searchParams.get('api_key')], ['app-1', 'api-2']);
  assert.throws(() => authUrl({ D_PAR: 'utenkolon' }, { auth: 'D_PAR', url: 'https://d.example.invalid/rt' }, specs), /ugyldig nøkkel/);
  assert.deepEqual(authExtraHeaders({ C_KEY: 'k', C_SECRET: 's' }, { auth: 'C_KEY', url: 'https://c.example.invalid/v2/current/1' }, specs), { 'X-Api-Secret': 's' });
  assert.throws(() => authExtraHeaders({ C_KEY: 'k' }, { auth: 'C_KEY', url: 'https://c.example.invalid/v2/current/1' }, specs), /mangler nøkkel/);
  assert.equal(authBody({ E_BODY: 'k' }, { auth: 'E_BODY', url: 'https://e.example.invalid/data.json' }, specs), 'k');
  assert.throws(() => authBody({ A_ID: 'k' }, { auth: 'A_ID', url: 'https://a.example.invalid/x' }, specs), /mangler nøkkel/);
  assert.deepEqual(await authKeyNames(db), { keys: ['A_ID', 'B_PW', 'C_KEY', 'D_PAR', 'E_BODY'] });
});

test('en kilde kan ikke lagres med nøkkel til en annen vert eller uten https', async () => {
  const db = await setup();
  await assert.rejects(putFeed(db, 'x', { station: '*', format: 'elements', url: 'https://annen.example.invalid/o', auth: 'A_ID' }, FORMATS), /ugyldig nøkkel/);
  await assert.rejects(putFeed(db, 'x', { station: '*', format: 'elements', url: 'http://a.example.invalid/o', auth: 'A_ID' }, FORMATS), /https/);
  await assert.rejects(putFeed(db, 'x', { station: '*', format: 'elements', url: 'https://a.example.invalid/o', auth: 'UKJENT' }, FORMATS), /ugyldig nøkkel/);
  await putFeed(db, 'x', { station: '*', format: 'elements', url: 'https://a.example.invalid/o', auth: 'A_ID' }, FORMATS);
});

test('henting med nøkkel: i hodet, på adressen med et hode til, og som to parametere, aldri i databasen', async () => {
  const db = await setup();
  await putStation(db, 'st-a', { name: 'A', kind: 'official', source_ref: 'elements:ST1' });
  await putStation(db, 'st-c', { name: 'C', kind: 'private' });
  await putStation(db, 'st-d', { name: 'D', kind: 'private' });
  await putFeed(db, 'f-a', { station: '*', format: 'elements', url: 'https://a.example.invalid/observations/v0.jsonld?sources=ST1', auth: 'A_ID', enabled: true }, FORMATS);
  await putFeed(db, 'f-c', { station: 'st-c', format: 'sensors', url: 'https://c.example.invalid/v2/current/1', auth: 'C_KEY', enabled: true }, FORMATS);
  await putFeed(db, 'f-d', { station: 'st-d', format: 'realtime', url: 'https://d.example.invalid/rt?mac=x', auth: 'D_PAR', enabled: true }, FORMATS);
  const seen = [];
  const t = at - 300;
  const env = { WX_DB: db, A_ID: 'klient', C_KEY: 'nokkel-c', C_SECRET: 'hemmelig-c', D_PAR: 'app-1:api-2' };
  await harvest(env, { at, fetcher: async (u, init) => {
    const url = new URL(u);
    seen.push({ host: url.hostname, url, headers: init.headers });
    if (url.hostname === 'a.example.invalid') {
      return Response.json({ data: [{ sourceId: 'ST1:0', referenceTime: new Date(t * 1000).toISOString(), observations: [{ elementId: 'wind_speed', value: 4.4, timeOffset: 'PT0H', timeResolution: 'PT10M' }] }] });
    }
    if (url.hostname === 'c.example.invalid') return Response.json({ sensors: [{ data_structure_type: 2, data: [{ ts: t, temp_out: 32, wind_speed_10_min_avg: 4 }] }] });
    const v = (value, unit) => ({ time: String(t), unit, value: String(value) });
    return Response.json({ code: 0, msg: 'success', time: String(at), data: { outdoor: { temperature: v(2.5, '℃') }, wind: { wind_speed: v(3, 'm/s') } } });
  } });
  const by = Object.fromEntries(seen.map((s) => [s.host, s]));
  assert.equal(by['a.example.invalid'].headers.Authorization, `Basic ${btoa('klient:')}`);
  assert.equal(by['c.example.invalid'].url.searchParams.get('api-key'), 'nokkel-c');
  assert.equal(by['c.example.invalid'].headers['X-Api-Secret'], 'hemmelig-c');
  assert.equal(by['d.example.invalid'].url.searchParams.get('api_key'), 'api-2');
  const { results } = await db.prepare('SELECT url FROM feeds').all();
  for (const r of results) assert.doesNotMatch(r.url, /klient|nokkel-c|hemmelig|app-1|api-2/);
  assert.equal((await observations(db, 'st-a', at - 3600, at))[0].wind_ms, 4.4);
  assert.equal((await observations(db, 'st-c', at - 3600, at, { owner: true }))[0].temp_c, 0);
  assert.deepEqual((await observations(db, 'st-d', at - 3600, at, { owner: true })).map((o) => [o.temp_c, o.wind_ms]), [[2.5, 3]]);
});

const xmlDoc = (points) => JSON.stringify({ RESPONSE: { RESULT: [{ Punkt: points }] } });
const xmlPoint = (id, extra = {}) => ({
  Id: id, Name: `Testvägen ${id}`, Geometry: { WGS84: 'POINT (15.51 60.52)' },
  Observation: { Sample: new Date((at - 300) * 1000).toISOString(), Air: { Temperature: { Value: -3.4 } },
    Aggregated10minutes: { Wind: { SpeedAverage: { Value: 4.0 }, SpeedMax: { Value: 7.9 } } } },
  ...extra,
});
const XML_URL = 'https://e.example.invalid/v2/data.json?type=Punkt&lat=60.5&lon=15.5&km=40';

test('POST med nøkkelen i kroppen, og nye stasjoner legges inn med oppsettet og krediteringen fra kilden', async () => {
  const db = await setup();
  await putFeed(db, 'xq', { station: '*', format: 'xml-query', url: XML_URL, enabled: true, min_s: 600, auth: 'E_BODY', source: 'kilde-a' }, FORMATS);
  const calls = [];
  await harvest({ WX_DB: db, E_BODY: 'hemmelig-test' }, { at, fetcher: async (u, init) => {
    calls.push({ u, init });
    return new Response(xmlDoc([xmlPoint('TST1')]), { headers: { 'Content-Type': 'application/json' } });
  } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].u, 'https://e.example.invalid/v2/data.json');
  assert.equal(calls[0].init.method, 'POST');
  assert.match(calls[0].init.body, /hemmelig-test/);
  assert.match(calls[0].init.body, /objecttype="Punkt"/);
  const s = (await stations(db)).find((x) => x.id === 'ka-tst1');
  assert.deepEqual([s.kind, s.source, s.credit, s.credit_url], ['road', 'kilde-a', 'Kilde A, CC BY 4.0', 'https://kilde-a.example.invalid/']);
  const row = await db.prepare(`SELECT tz, source_ref FROM stations WHERE id = 'ka-tst1'`).first();
  assert.deepEqual({ ...row }, { tz: 'Europe/Stockholm', source_ref: 'xml-query:TST1' });
  assert.equal((await observations(db, 'ka-tst1', at - 3600, at))[0].gust_ms, 7.9);
  // Uten nøkkel blir det feil på kilden, ikke et kall
  await db.prepare('UPDATE feeds SET next_at = 0').run();
  const n = calls.length;
  await harvest({ WX_DB: db }, { at: at + 700, fetcher: async (u, init) => { calls.push({ u, init }); return new Response('{}'); } });
  assert.equal(calls.length, n);
});

test('uten oppsett hos kilden legges ingen stasjoner inn, og målinger for ukjente stasjoner lagres ikke', async () => {
  const db = await setup();
  await putFeed(db, 'xq', { station: '*', format: 'xml-query', url: XML_URL, enabled: true, auth: 'E_BODY', source: 'kilde-b' }, FORMATS);
  await harvest({ WX_DB: db, E_BODY: 'k' }, { at, fetcher: async () => new Response(xmlDoc([xmlPoint('TST1')]), { headers: { 'Content-Type': 'application/json' } }) });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM stations').first()).n, 0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 0);
  assert.equal(await registerConfig(db, 'kilde-b'), null);
  assert.equal(await registerConfig(db, null), null);
});

test('stasjonene skrives bare når de er nye eller har flyttet seg, og like id-er gir én stasjon', async () => {
  const db = await setup();
  await putFeed(db, 'xq', { station: '*', format: 'xml-query', url: XML_URL, enabled: true, min_s: 600, auth: 'E_BODY', source: 'kilde-a' }, FORMATS);
  let points = [xmlPoint('TST1'), xmlPoint('tst1'), xmlPoint('TST9')];
  const env = { WX_DB: db, E_BODY: 'k' };
  const fetcher = async () => new Response(xmlDoc(points), { headers: { 'Content-Type': 'application/json' } });
  await harvest(env, { at, fetcher });
  assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM stations WHERE id LIKE 'ka-%'`).first()).n, 2);
  await db.prepare(`UPDATE stations SET name = 'Endret av eieren' WHERE id = 'ka-tst9'`).run();
  points = [xmlPoint('TST9', { Geometry: { WGS84: 'POINT (15.6 60.6)' } })];
  await db.prepare('UPDATE feeds SET next_at = 0').run();
  await harvest(env, { at: at + 700, fetcher });
  const s = await db.prepare(`SELECT name, lat FROM stations WHERE id = 'ka-tst9'`).first();
  assert.deepEqual([s.name, s.lat], ['Endret av eieren', 60.6]);
});

test('objekttypen mangler i adressen: kort, fast feiltekst og ingen henting', async () => {
  const db = await setup();
  await putFeed(db, 'xq', { station: '*', format: 'xml-query', url: 'https://e.example.invalid/v2/data.json?all=1', enabled: true, auth: 'E_BODY' }, FORMATS);
  let called = false;
  await harvest({ WX_DB: db, E_BODY: 'k' }, { at, fetcher: async () => { called = true; return new Response('{}'); } });
  assert.equal(called, false);
  assert.equal((await db.prepare('SELECT last_error FROM feeds').first()).last_error, 'ugyldig type');
});

test('kildene i API-et: fra databasen uten oppsettet, med de innebygde sist', async () => {
  const db = await setup();
  const { sources } = await publicSources(db);
  assert.deepEqual(sources.map((s) => s.id), ['kilde-a', 'kilde-b', 'private', 'other']);
  assert.deepEqual(sources[0], { id: 'kilde-a', label: 'Kilde A', tag: 'KA', group: 'gruppe-a', group_label: 'Gruppe A', local: false,
    credit: 'Kilde A, CC BY 4.0', credit_url: 'https://kilde-a.example.invalid/' });
  assert.equal(sources[1].local, true);
  assert.ok(!JSON.stringify(sources).includes('prefix'), 'oppsettet vises ikke');
});

test('eldre format-id-er virker via alias-kartet i databasen mens databasen byttes over', async () => {
  const db = await setup();
  await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('format-alias', '{"gammel-a":"elements"}')`).run();
  assert.equal(formatId('gammel-a', { 'gammel-a': 'elements' }), 'elements');
  assert.equal(resolveFormat('gammel-a', { 'gammel-a': 'elements' }), FORMATS.elements);
  assert.equal(resolveFormat('gammel-a'), undefined);
  await putStation(db, 'st-a', { name: 'A', kind: 'official', source_ref: 'gammel-a:ST1' });
  await db.prepare(`INSERT INTO feeds (id, station, format, url, enabled, source) VALUES ('f', '*', 'gammel-a', 'https://example.invalid/o', 1, 'kilde-b')`).run();
  const t = at - 300;
  await harvest({ WX_DB: db }, { at, fetcher: async () => Response.json({ data: [{ sourceId: 'ST1:0', referenceTime: new Date(t * 1000).toISOString(), observations: [{ elementId: 'wind_speed', value: 2.2, timeOffset: 'PT0H', timeResolution: 'PT10M' }] }] }) });
  assert.equal((await observations(db, 'st-a', at - 3600, at))[0].wind_ms, 2.2, 'source_ref følger id-en som står på kilden');
  assert.equal((await stations(db)).find((s) => s.id === 'st-a').source, 'kilde-b');
  // Uten alias er den eldre id-en ukjent
  resetKvConf();
  await db.prepare(`DELETE FROM app_kv WHERE k = 'format-alias'`).run();
  await db.prepare('UPDATE feeds SET next_at = 0').run();
  await harvest({ WX_DB: db }, { at: at + 600, fetcher: async () => Response.json({ data: [] }) });
  assert.equal((await db.prepare('SELECT last_error FROM feeds').first()).last_error, 'ukjent format');
});
