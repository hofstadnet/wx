// E-posten kvelden før om favorittene (src/fitalert.js og fc/src/favfit.js): bare eieren, bare «kan passe», svaret fra
// raden kvelden før i treffsikkerheten, og én gang per kveld.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { fitAlertJob, windowsOf, mailOf, plainName, oslo, nextDate, favoritesOf, compass, KV } from '../../src/fitalert.js';
import { favoritesFit } from '../../fc/src/favfit.js';
import { ensureSchema as fcSchema } from '../../fc/src/schema.js';
import { clean } from '../../public/sync.js';
import { memoryD1 } from './helpers.mjs';
import { ensureSchema } from '../../src/schema.js';

// 29.12.2026 kl. 18:37 norsk tid (vinter, UTC+1)
const NOW = Date.UTC(2026, 11, 29, 17, 37);
const hour = (iso, wind, gust, dir) => ({ valid: iso, state: 'yes', share: 1, models: 3, wind_ms: wind, gust_ms: gust, dir_deg: dir, why: null });
/** Et sted som fra FcApi.favoritesFit: i morgen kl. 10–13 norsk tid kan passe. */
const site = (name, takeoff) => ({ takeoff, name,
  hours: [hour('2026-12-30T10:00:00Z', 3, 6, 220), hour('2026-12-30T11:00:00Z', 4, 7, 230), hour('2026-12-30T12:00:00Z', 5, 8, 240)],
  windows: [{ from: '2026-12-30T09:00:00Z', to: '2026-12-30T12:00:00Z', state: 'yes' }] });

async function env({ prefs = { favorites: { v: ['a', 'b'] }, fitAlert: { v: { on: true } } }, fit = { checked: 2, missing: 0, sites: [site('Heia', 'heia')] }, ok = true } = {}) {
  const db = await memoryD1();
  await ensureSchema(db);
  const sent = [], asked = [];
  return {
    sent, asked,
    WX_DB: db, ALERT_TO: 'eier@example.invalid', ALERT_FROM: 'varsel@example.invalid', WX_HOSTNAME: 'wx.example.invalid',
    EMAIL: { send: async (m) => { sent.push(m); } },
    ACCOUNT: { ownerPrefs: async (s) => (ok ? { ok: true, prefs } : { ok: false, prefs: {} }) },
    FC: { favoritesFit: async (ids, date) => { asked.push({ ids, date }); return typeof fit === 'function' ? fit() : fit; } },
  };
}

test('vind, kast og retning i tidsrommet', () => {
  assert.deepEqual(oslo(NOW), { date: '2026-12-29', hour: 18 });
  assert.equal(nextDate('2026-12-31'), '2027-01-01');
  const w = windowsOf(site('Heia', 'heia'));
  assert.equal(w.length, 1);
  assert.equal(w[0].wind_ms, 4); assert.equal(w[0].gust_ms, 8); assert.equal(compass(w[0].dir_deg), 'SV');
  assert.equal(compass(350), 'N');
  assert.deepEqual(windowsOf({ name: 'X', hours: [], windows: [] }), []);
});

test('e-posten har stedene, klokkeslettene og at det ikke er et klarsignal', () => {
  const m = mailOf([{ name: 'Heia', windows: windowsOf(site('Heia', 'heia')) }], '2026-12-30', 'https://wx.example.invalid/');
  assert.equal(m.subject, 'Flyvær i morgen: Heia kan passe kl. 10–13');
  assert.match(m.text, /onsdag 30\. desember/);
  assert.match(m.text, /- Heia: kl\. 10–13, vind 4 m\/s fra SV, kast opptil 8 m\/s/);
  assert.match(m.text, /ikke et klarsignal/);
  assert.match(m.text, /https:\/\/wx\.example\.invalid\/flyvaer\.html/);
  assert.equal(mailOf([{ name: 'A', windows: [] }, { name: 'B', windows: [] }], '2026-12-30').subject, 'Flyvær i morgen: 2 av favorittene kan passe');
  assert.match(mailOf([{ name: 'A', windows: [] }], '2026-12-30').text, /^- A$/m, 'uten lagret varsel bare navnet');
});

test('sender én e-post med stedene som kan passe, for i morgen, og bare én gang per kveld', async () => {
  const e = await env();
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { sent: 1, places: 1, checked: 2, missing: 0 });
  assert.deepEqual(e.asked, [{ ids: ['a', 'b'], date: '2026-12-30' }]);
  assert.equal(e.sent.length, 1);
  assert.equal(e.sent[0].to, 'eier@example.invalid');
  assert.equal((await e.WX_DB.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first()).v, '2026-12-29');
  assert.deepEqual(await fitAlertJob(e, { now: NOW + 3600e3 }), { skipped: 'sjekket' });
  assert.equal(e.sent.length, 1);
  await fitAlertJob(e, { now: NOW + 864e5 });
  assert.equal(e.asked.at(-1).date, '2026-12-31', 'neste kveld sjekkes på nytt');
});

test('venter når varselmodulen ikke har lagret alle favorittene, men sender ved siste forsøk', async () => {
  const e = await env({ fit: { checked: 2, missing: 1, sites: [site('Heia', 'heia')] } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { skipped: 'venter', missing: 1 });
  assert.equal(await e.WX_DB.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first(), null);
  assert.equal((await fitAlertJob(e, { now: NOW + 2 * 3600e3 })).sent, 1, 'kl. 20');
});

test('ingen e-post når ingenting kan passe, når den er av, utenfor tiden eller uten oppsett', async () => {
  let e = await env({ fit: { checked: 2, missing: 0, sites: [] } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { sent: 0, places: 0, checked: 2, missing: 0 });
  assert.equal(e.sent.length, 0);
  e = await env({ prefs: { favorites: { v: ['a'] } } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { skipped: 'av' }, 'av som standard');
  e = await env({ prefs: { favorites: { v: ['a'] }, fitAlert: { v: { on: false } } } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { skipped: 'av' });
  e = await env({ prefs: { fitAlert: { v: { on: true } } } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { skipped: 'ingen favoritter' });
  e = await env();
  assert.deepEqual(await fitAlertJob(e, { now: Date.UTC(2026, 11, 29, 14, 37) }), { skipped: 'ikke nå' }, 'kl. 15 norsk tid');
  assert.deepEqual(await fitAlertJob(e, { now: Date.UTC(2026, 11, 29, 20, 37) }), { skipped: 'ikke nå' }, 'kl. 21 norsk tid');
  assert.deepEqual(await fitAlertJob({ ...e, ALERT_TO: undefined }, { now: NOW }), { skipped: 'ikke satt opp' });
  assert.deepEqual(await fitAlertJob({ ...e, ACCOUNT: {} }, { now: NOW }), { skipped: 'mangler binding' });
  assert.equal(e.sent.length, 0);
});

test('svarer ikke Konto eller varselmodulen, prøves det igjen neste time', async () => {
  let e = await env({ ok: false });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { error: 'konto' });
  e = await env({ fit: () => { throw new Error('nede'); } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { error: 'varsel' });
  assert.equal(await e.WX_DB.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first(), null);
});

test('favorittene: gyldige id-er uten like, høyst 20, og valget i nettleseren er bare på eller av', () => {
  assert.deepEqual(favoritesOf({ favorites: { v: ['a', 'a', 'b c', 7, 'hf-1'] } }), ['a', 'hf-1']);
  assert.equal(favoritesOf({ favorites: { v: Array.from({ length: 30 }, (_, i) => `s${i}`) } }).length, 20);
  assert.deepEqual(favoritesOf({}), []);
  assert.deepEqual(clean('fitAlert', { on: true, x: 1 }), { on: true });
  assert.equal(clean('fitAlert', { on: 'ja' }), null);
});

test('favoritesFit: svaret kvelden før fra loggen, ett per startsted, og ingen henting', async () => {
  const db = await memoryD1(); await fcSchema(db);
  const sec = JSON.stringify([{ from: 200, to: 280, quality: 'good' }]);
  const add = (id, takeoff, name, tname, sectors = sec) => db.prepare(`INSERT INTO fc_points (id, name, lat, lon, elevation_m, kind, active, done_to, back_to, added_at, site, sectors, takeoff, takeoff_name)
    VALUES (?1, ?2, 61, 10, 500, 'mountain', 1, '2026-12-29', '2026-12-29', 0, 'mountain', ?3, ?4, ?5)`).bind(id, name, sectors, takeoff, tname).run();
  await add('st-a', 'provestart', 'Måler A', 'Prøvestart');
  await add('st-b', 'provestart', 'Måler B', 'Prøvestart');
  await add('st-c', 'andrestart', 'Måler C', 'Andrestart');
  await add('st-d', null, 'Fjell uten start', null);
  await add('st-e', 'tredjestart', 'Måler E', 'Tredjestart');
  await add('st-f', 'uten-sektor', 'Måler F', 'Uten', null);
  const log = (t, state) => db.prepare(`INSERT INTO fc_fit_log (takeoff, date, lead, state, reason, yes_h, hours, at) VALUES (?1, '2026-12-30', 1, ?2, NULL, 4, 6, 0)`).bind(t, state).run();
  await log('provestart', 'yes'); await log('andrestart', 'maybe');
  const env = { FC_DB: db };
  const r = await favoritesFit(env, ['st-a', 'st-b', 'st-c', 'st-d', 'st-e', 'st-f', '../x'], '2026-12-30', { now: NOW, fetcher: async () => { throw new Error('skal ikke hentes'); } });
  assert.equal(r.checked, 3, 'provestart, andrestart og tredjestart');
  assert.equal(r.missing, 1, 'tredjestart har ingen rad ennå');
  assert.deepEqual(r.sites.map((s) => [s.takeoff, s.name]), [['provestart', 'Prøvestart']]);
  assert.deepEqual(r.sites[0].windows, [], 'uten lagret varsel ingen tidsrom');
  assert.deepEqual(await favoritesFit(env, [], '2026-12-30'), { checked: 0, missing: 0, sites: [] });
  await assert.rejects(() => favoritesFit(env, ['a'], '30.12.2026'), RangeError);
});

test('navnet på stedet blir én linje i emnefeltet og teksten', () => {
  assert.equal(plainName('Fjell\r\nBcc: x@example.invalid'), 'Fjell Bcc: x@example.invalid');
  assert.equal(plainName(''), 'Ukjent sted');
  const m = mailOf([{ name: 'A\nB', windows: [] }], '2026-12-30');
  assert.ok(!/[\r\n]/.test(m.subject));
  assert.ok(m.text.includes('- A B'));
});
