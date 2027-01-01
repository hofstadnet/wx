// «Dagen forklart» (src/daytext.js). Oppdiktede områder, fakta, adresser og svar, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resetKvConf } from '../../src/kvconf.js';
import { resetAuthSpecs } from '../../src/auth.js';
import { checkDaytextConf, cleanFacts, checkText, daytextTrial, daytextJob, usage, areaFacts, templateText, daytextFor, areaLabel } from '../../src/daytext.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
const schema = new Ajv({ strict: false }).compile(JSON.parse(readFileSync(new URL('../../schema/v1/daytext.json', import.meta.url))));

const CONF = { url: 'https://tekst.example.invalid/v1/skriv', models: ['modell-a', 'modell-b'], auth: 'AI_TEXT_KEY', headers: { 'x-versjon': '2026-01-01' }, max_month: 3 };
const FACTS = { omrade: 'Testfjellet', dato: '2026-06-10', trekker_opp: ['termikktopp 1400 moh'], trekker_ned: ['kast 9 m/s, over grensen 8'], ellers: [] };
const ANSWER = { tittel: 'Termikk, men kast', tekst: 'Termikken når 1400 moh, men kastene på 9 m/s er over grensen 8.' };

async function setup(conf = CONF) {
  resetKvConf(); resetAuthSpecs();
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare("INSERT INTO auth_keys (name, host, mode, param) VALUES ('AI_TEXT_KEY', 'tekst.example.invalid', 'header', 'x-nokkel')").run();
  if (conf) await db.prepare("INSERT INTO app_kv (k, v) VALUES ('daytext', ?)").bind(JSON.stringify(conf)).run();
  return { WX_DB: db, AI_TEXT_KEY: 'test-nokkel' };
}
function fakeApi(answer = ANSWER, status = 200) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }], usage: { input_tokens: 700, output_tokens: 90 } }), { status });
  };
  return { calls, fetcher };
}

test('oppsettet: bare https, gyldige modeller og nøkkelnavn, tak 50 som standard', () => {
  assert.equal(checkDaytextConf({ ...CONF, url: 'http://tekst.example.invalid/' }), null);
  assert.equal(checkDaytextConf({ ...CONF, models: ['ugyldig modell'] }), null);
  assert.equal(checkDaytextConf({ ...CONF, auth: 'nøkkel' }), null);
  const c = checkDaytextConf({ ...CONF, max_month: undefined, headers: { 'x-versjon': '2026-01-01', 'Bad Header': 'x' } });
  assert.equal(c.max_month, 50); assert.equal(c.effort, 'low');
  assert.deepEqual(c.headers, { 'x-versjon': '2026-01-01' });
});

test('faktaene: tekst renses, og uten noe som trekker opp eller ned er det ingenting å skrive', () => {
  assert.equal(cleanFacts({ ...FACTS, trekker_opp: [], trekker_ned: [] }), null);
  assert.equal(cleanFacts({ ...FACTS, dato: '10.06.2026' }), null);
  assert.equal(cleanFacts({ ...FACTS, omrade: '<b>Testfjellet</b>' }).omrade, 'b Testfjellet /b');
});

test('kontrollen: oppdiktede tall, ord om sikkerhet og lengde stoppes', () => {
  const f = cleanFacts(FACTS);
  assert.deepEqual(checkText(f, ANSWER), []);
  assert.deepEqual(checkText(f, { tittel: 'Dag 10.06', tekst: 'Termikk til 1400 moh.' }), [], 'datoen teller');
  assert.match(checkText(f, { tittel: 'x', tekst: 'Termikk til 1500 moh.' })[0], /1500/);
  assert.match(checkText(f, { tittel: 'x', tekst: 'Det er trygt i dag.' }).join(), /trygt/);
  assert.match(checkText(f, { tittel: 'x', tekst: 'a'.repeat(400) }).join(), /for lang/);
  assert.match(checkText(f, { tittel: 'x', tekst: ' ' }).join(), /tom tekst/);
});

test('prøven: nøkkelen går bare til verten i oppsettet, og taket holder', async () => {
  const env = await setup();
  const { calls, fetcher } = fakeApi();
  const now = Date.parse('2026-06-10T08:00:00Z');
  const r = await daytextTrial(env, { model: 'modell-b', items: [1, 2, 3, 4].map((i) => ({ id: `d${i}`, facts: FACTS })), fetcher, now });
  assert.equal(r.model, 'modell-b');
  assert.equal(calls.length, 3, 'taket er 3');
  assert.equal(calls[0].url, CONF.url);
  assert.equal(calls[0].headers['x-nokkel'], 'test-nokkel');
  assert.equal(calls[0].body.model, 'modell-b');
  assert.deepEqual(r.results[0].issues, []);
  assert.equal(r.results[3].error, 'Taket for måneden er nådd');
  const u = await usage(env.WX_DB, now);
  assert.equal(u.reserved, 3); assert.equal(u.done, 3); assert.equal(u.tokens, 3 * 790);
});

test('prøven: av uten oppsett eller nøkkel, ukjent modell avvises, og annen vert får ikke nøkkelen', async () => {
  const { calls, fetcher } = fakeApi();
  assert.ok((await daytextTrial(await setup(null), { items: [{ facts: FACTS }], fetcher })).error);
  const env = await setup();
  assert.ok((await daytextTrial({ ...env, AI_TEXT_KEY: '' }, { items: [{ facts: FACTS }], fetcher })).error);
  assert.equal((await daytextTrial(env, { model: 'annen', items: [{ facts: FACTS }], fetcher })).error, 'Ukjent modell');
  const other = await setup({ ...CONF, url: 'https://annen.example.invalid/v1' });
  const r = await daytextTrial(other, { items: [{ id: 'a', facts: FACTS }], fetcher });
  assert.equal(r.results[0].error, 'nøkkelen hører til en annen vert');
  assert.equal(calls.length, 0);
});

test('prøven: feilsvar telles som feilet', async () => {
  const env = await setup();
  const { fetcher } = fakeApi(ANSWER, 500);
  const now = Date.parse('2026-06-10T08:00:00Z');
  const r = await daytextTrial(env, { items: [{ id: 'a', facts: FACTS }], fetcher, now });
  assert.equal(r.results[0].error, 'svar 500');
  assert.equal((await usage(env.WX_DB, now)).failed, 1);
});

test('jobben: en bestilt prøve kjøres én gang, slettes og svaret lagres', async () => {
  const env = await setup();
  const { calls, fetcher } = fakeApi();
  assert.equal(await daytextJob(env, { fetcher }), null);
  await env.WX_DB.prepare("INSERT INTO app_kv (k, v) VALUES ('daytext_trial', ?)").bind(JSON.stringify([{ model: 'modell-a', items: [{ id: 'a', facts: FACTS }] }, { model: 'modell-b', items: [{ id: 'a', facts: FACTS }] }])).run();
  assert.deepEqual(await daytextJob(env, { fetcher }), { trial: 2, failed: 0 });
  assert.equal(calls.length, 2);
  assert.equal(await env.WX_DB.prepare("SELECT v FROM app_kv WHERE k = 'daytext_trial'").first(), null);
  const res = JSON.parse((await env.WX_DB.prepare("SELECT v FROM app_kv WHERE k = 'daytext_trial_result'").first()).v);
  assert.equal(res.runs.length, 2); assert.equal(res.runs[1].model, 'modell-b');
  assert.equal(await daytextJob(env, { fetcher }), null);
});

const OUTLOOK = { limits: { WIND_MAX: 6, GUST_MAX: 8 }, sites: [
  { station: 'a', name: 'Testtoppen', elevation_m: 500, days: [{ date: '2026-06-10', score: 72, agree: 3, models: 4, periods: [{ h: [12, 15] }], wind_ms: [2, 3, 4.5], gust_max_ms: 7.2, dir_deg: 270, reason: null, thermal: { ceiling_m: 1600, cape_max: 100 } }] },
  { station: 'b', name: 'Teståsen', elevation_m: 400, days: [{ date: '2026-06-10', score: 20, agree: 0, models: 4, wind_ms: [5, 7, 9], gust_max_ms: 12, reason: 'gust', thermal: { ceiling_m: 900 } }] },
  { station: 'c', name: 'Testnuten', elevation_m: 700, days: [{ date: '2026-06-10', score: null, reason: 'dark' }] },
] };

// Med fit (rutenettet på Fremover) følger konklusjonen svaret for beste sted, så teksten aldri sier noe annet enn ruta
test('faktaene: konklusjonen følger svaret i rutenettet når det finnes', () => {
  const at = (h) => new Date(Date.UTC(2026, 5, 10, h - 2)).toISOString().replace('.000Z', 'Z'); // norsk sommertid
  const site = (name, score, fit) => ({ station: name, name, elevation_m: 500, days: [{ date: '2026-06-10', score, agree: 2, models: 4, wind_ms: [2, 3, 4], gust_max_ms: 6, reason: null, fit }] });
  const yes = areaFacts({ sites: [site('Lavtoppen', 40, { state: 'yes', from: at(11), to: at(15), reason: null }), site('Høytoppen', 70, { state: 'maybe', from: at(12), to: at(13), reason: 'dir' })] }, '2026-06-10');
  assert.equal(yes.konklusjon, 'bra');
  assert.ok(yes.trekker_opp.includes('Lavtoppen kan passe kl. 11–15, minst tre timer på rad'));
  assert.deepEqual(checkText(yes, templateText(yes)), []);
  const maybe = areaFacts({ sites: [site('Høytoppen', 70, { state: 'maybe', from: at(12), to: at(13), reason: 'dir' })] }, '2026-06-10');
  assert.equal(maybe.konklusjon, 'blandet', 'høy andel uten tre timer på rad er ikke «bra»');
  assert.equal(areaFacts({ sites: [site('Høytoppen', 10, { state: 'no', from: null, to: null, reason: 'wind' })] }, '2026-06-10').konklusjon, 'dårlig');
});

test('faktaene for området: konklusjonen og vurderingene kommer fra koden', () => {
  const f = areaFacts(OUTLOOK, '2026-06-10', 'startstedene innen 50 km fra Testbyen');
  assert.equal(f.konklusjon, 'bra');
  assert.ok(f.trekker_opp.includes('Testtoppen har 72 % av timene innenfor grensene, best kl. 11–15'));
  assert.ok(f.trekker_opp.some((x) => x.startsWith('termikk til ca. 1600 moh på Testtoppen, 1100 m over')));
  assert.ok(f.trekker_ned.includes('for sterke kast er det som oftest stopper timene på Teståsen'));
  assert.ok(f.ellers.some((x) => x.includes('vest på Testtoppen')));
  assert.deepEqual(checkText(f, templateText(f)), [], 'malteksten består kontrollen');
  assert.equal(areaFacts(OUTLOOK, '2026-06-11'), null);
  const bad = areaFacts({ sites: [OUTLOOK.sites[1]] }, '2026-06-10');
  assert.equal(bad.konklusjon, 'dårlig');
  assert.match(templateText(bad).tittel, /dårlig/);
  assert.ok(templateText(bad).tekst.length <= 350);
  assert.equal(areaLabel({ kind: 'club', km: 50, name: 'Testbyen' }), 'startstedene innen 50 km fra Testbyen');
});

test('teksten på Flyvær: skrives én gang per fakta, deles fra lageret og faller til malen ved feil', async () => {
  const env = await setup({ ...CONF, max_month: 2, audience: 'all' });
  await env.WX_DB.prepare('INSERT INTO app_kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind('daytext', JSON.stringify({ ...CONF, max_month: 2, audience: 'all' })).run();
  const f = areaFacts(OUTLOOK, '2026-06-10', 'området');
  const good = { tittel: 'Dagen ser bra ut', tekst: 'Testtoppen har 72 % av timene innenfor grensene, best kl. 11–15.' };
  const { calls, fetcher } = fakeApi(good);
  const now = Date.parse('2026-06-10T06:00:00Z');
  const a = await daytextFor(env, f, { fetcher, now });
  assert.equal(a.ai, true); assert.equal(a.tekst, good.tekst); assert.equal(a.konklusjon, 'bra');
  assert.ok(schema({ date: '2026-06-10', text: a }), 'følger kontrakten');
  assert.ok(schema({ text: null }));
  const b = await daytextFor(env, f, { fetcher, now });
  assert.equal(b.tekst, good.tekst); assert.equal(calls.length, 1, 'fra lageret');
  // En tekst med oppdiktet tall vises ikke: malteksten lagres i stedet
  const f2 = areaFacts({ ...OUTLOOK, sites: OUTLOOK.sites.slice(0, 1) }, '2026-06-10', 'området');
  const wrong = fakeApi({ tittel: 'Bra', tekst: 'Termikk til 2500 moh.' });
  const c = await daytextFor(env, f2, { fetcher: wrong.fetcher, now });
  assert.equal(c.ai, false); assert.equal(c.tekst, templateText(f2).tekst);
  // Taket (2) er nådd: malen, uten kall
  const f3 = { ...f2, omrade: 'et annet område' };
  const d = await daytextFor(env, f3, { fetcher, now });
  assert.equal(d.ai, false); assert.equal(calls.length, 1);
  // Uten nøkkel: malen
  assert.equal((await daytextFor({ ...env, AI_TEXT_KEY: '' }, f3, { fetcher, now })).ai, false);
});

test('oppsettet: teksten på Flyvær er av til audience er satt', () => {
  assert.equal(checkDaytextConf(CONF).audience, 'off');
  assert.equal(checkDaytextConf({ ...CONF, audience: 'owner' }).audience, 'owner');
  assert.equal(checkDaytextConf({ ...CONF, audience: 'alle' }).audience, 'off');
});
