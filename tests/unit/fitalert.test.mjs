// E-posten kvelden før om favorittene (src/fitalert.js og fc/src/favfit.js): bare eieren, bare «kan passe», svaret fra
// raden kvelden før i treffsikkerheten, og én gang per kveld.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { ownerMailJob as fitAlertJob, fitAlertJob as wholeJob, pushJob, latestNotice, noticeOf, windowsOf, mailOf, plainName, limitsOf, withinLimits, limitsText, sitesFor, oslo, nextDate, favoritesOf, compass, KV } from '../../src/fitalert.js';
import { cleanEndpoint, saveSub, deleteSub, pushTo, vapidKeys, vapidAuth, MAX_SUBS } from '../../src/webpush.js';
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

// Varsler i nettleseren (src/webpush.js og pushJob)
const EP = (n) => `https://fcm.googleapis.com/fcm/send/enhet-${n}`;
async function pushEnv({ people, fit = { checked: 1, missing: 0, sites: [site('Heia', 'heia')] }, ok = true } = {}) {
  const e = await env({ fit });
  const calls = [];
  e.ACCOUNT.prefsWith = async (s, key) => { calls.push([s, key]); return ok ? { ok: true, people } : { ok: false, people: [] }; };
  e.pushed = [];
  e.fetcher = async (url, init) => { e.pushed.push({ url, init }); return new Response(null, { status: url.includes('borte') ? 410 : 201 }); };
  e.calls = calls;
  return e;
}
const on = (favs = ['a']) => ({ favorites: { v: favs }, fitAlert: { v: { on: true } } });

test('webpush: bare adresser hos push-tjenestene, høyst ti enheter per person, og sletting bare egne', async () => {
  assert.equal(cleanEndpoint(EP(1)), EP(1));
  assert.ok(cleanEndpoint('https://web.push.apple.com/abc'));
  assert.ok(cleanEndpoint('https://wns2-db5p.notify.windows.com/w/?token=x'));
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.example.invalid/x', 'https://example.invalid/x', `https:/${'/'}u:p@fcm.googleapis.com/x`, 'https://fcm.googleapis.com:8443/x', 7, 'x'.repeat(2000)]) assert.equal(cleanEndpoint(bad), null, String(bad).slice(0, 60));
  const e = await env();
  assert.equal(await saveSub(e.WX_DB, 'p1', 'https://example.invalid/x'), null);
  for (let i = 0; i < MAX_SUBS + 2; i++) await saveSub(e.WX_DB, 'p1', EP(i), Date.UTC(2026, 11, 1) + i * 1000);
  const { results } = await e.WX_DB.prepare('SELECT endpoint FROM push_subs WHERE person = ?1').bind('p1').all();
  assert.equal(results.length, MAX_SUBS);
  assert.ok(!results.some((r) => r.endpoint === EP(0)), 'den eldste går ut');
  assert.equal(await deleteSub(e.WX_DB, 'p2', EP(5)), false, 'andre kan ikke slette');
  assert.equal(await deleteSub(e.WX_DB, 'p1', EP(5)), true);
});

test('webpush: VAPID-nøkkelen lages én gang, og signaturen kan kontrolleres med den offentlige nøkkelen', async () => {
  const e = await env();
  const k = await vapidKeys(e.WX_DB);
  assert.deepEqual(await vapidKeys(e.WX_DB), k);
  const h = await vapidAuth(k, EP(1), 'https://wx.example.invalid/', NOW);
  const m = h.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert.ok(m);
  const dec = (x) => Uint8Array.from(atob(x.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((x.length + 3) % 4)), (c) => c.charCodeAt(0));
  const claims = JSON.parse(new TextDecoder().decode(dec(m[2])));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'https://wx.example.invalid/');
  assert.ok(claims.exp > NOW / 1000);
  const pub = await crypto.subtle.importKey('raw', dec(m[4]), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, dec(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)));
});

test('webpush: tomt varsel til alle enhetene, og et abonnement som er borte, slettes', async () => {
  const e = await pushEnv({ people: [] });
  await saveSub(e.WX_DB, 'p1', EP(1)); await saveSub(e.WX_DB, 'p1', 'https://fcm.googleapis.com/fcm/send/borte');
  const r = await pushTo(e, 'p1', { now: NOW, fetcher: e.fetcher });
  assert.deepEqual(r, { sent: 1, gone: 1, failed: 0 });
  assert.equal(e.pushed[0].init.headers['Content-Length'], '0');
  assert.equal(e.pushed[0].init.body, undefined, 'ikke noe innhold');
  assert.equal((await e.WX_DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first()).n, 1);
});

test('pushJob: varsler dem som har valget på og en enhet, én gang per kveld, med teksten til service workeren', async () => {
  const e = await pushEnv({ people: [{ id: 'p1', prefs: on() }, { id: 'p2', prefs: on() }, { id: 'p3', prefs: { favorites: { v: ['a'] }, fitAlert: { v: { on: false } } } }] });
  await saveSub(e.WX_DB, 'p1', EP(1)); await saveSub(e.WX_DB, 'p3', EP(3)); // p2 har ingen enhet
  let r = await pushJob(e, { now: NOW, fetcher: e.fetcher });
  assert.deepEqual(r, { people: 1, sent: 1, devices: 1, failed: 0, waiting: 0 });
  assert.deepEqual(e.calls, [['vaeret', 'fitAlert']]);
  assert.equal(e.pushed.length, 1);
  assert.ok(e.pushed[0].url.endsWith('enhet-1'));
  // p3 slo varselet av et annet sted (Konto › Varsler): enheten slettes, som når det slås av på enheten
  assert.equal((await e.WX_DB.prepare("SELECT COUNT(*) AS n FROM push_subs WHERE person = 'p3'").first()).n, 0);
  assert.equal((await e.WX_DB.prepare("SELECT COUNT(*) AS n FROM push_subs WHERE person = 'p1'").first()).n, 1);
  const m = await latestNotice(e.WX_DB, 'p1', NOW);
  assert.match(m.title, /^Heia kan passe i morgen, \S+ \d+\. \S+$/);
  assert.match(m.body, /Heia kl\. 10–13\. Etter værmodellene, ikke et klarsignal\./);
  assert.equal(m.url, 'flyvaer.html');
  assert.equal((await latestNotice(e.WX_DB, 'p2', NOW)).title, 'Flyvær', 'andre får ikke teksten til p1');
  r = await pushJob(e, { now: NOW + 3600e3, fetcher: e.fetcher });
  assert.equal(r.people, 0, 'bare én gang per kveld');
  assert.equal(e.pushed.length, 1);
});

test('pushJob: ingenting som kan passe gir ingen push, venter på loggen, og står over uten enheter eller Konto', async () => {
  let e = await pushEnv({ people: [{ id: 'p1', prefs: on() }], fit: { checked: 1, missing: 0, sites: [] } });
  await saveSub(e.WX_DB, 'p1', EP(1));
  assert.deepEqual(await pushJob(e, { now: NOW, fetcher: e.fetcher }), { people: 1, sent: 0, devices: 0, failed: 0, waiting: 0 });
  assert.equal(e.pushed.length, 0);
  e = await pushEnv({ people: [{ id: 'p1', prefs: on() }], fit: { checked: 1, missing: 1, sites: [] } });
  await saveSub(e.WX_DB, 'p1', EP(1));
  assert.equal((await pushJob(e, { now: NOW, fetcher: e.fetcher })).waiting, 1);
  assert.equal((await pushJob(e, { now: NOW + 2 * 3600e3, fetcher: e.fetcher })).people, 1, 'kl. 20 tas det som finnes');
  e = await pushEnv({ people: [{ id: 'p1', prefs: on() }] });
  assert.deepEqual(await pushJob(e, { now: NOW, fetcher: e.fetcher }), { skipped: 'ingen enheter' });
  await saveSub(e.WX_DB, 'p1', EP(1));
  assert.deepEqual(await pushJob(e, { now: Date.UTC(2026, 11, 29, 12) }), { skipped: 'ikke nå' });
  e = await pushEnv({ people: [], ok: false });
  await saveSub(e.WX_DB, 'p1', EP(1));
  assert.deepEqual(await pushJob(e, { now: NOW }), { error: 'konto' });
});

// Codex F15: 40 utsendinger som alle feilet, ga sent=40 og devices=0, og «i morgen» ble stående etter midnatt
test('pushJob: et varsel ingen enhet tok imot, telles ikke som sendt og prøves igjen neste time', async () => {
  const e = await pushEnv({ people: [{ id: 'p1', prefs: on() }] });
  await saveSub(e.WX_DB, 'p1', EP(1));
  const down = async () => new Response(null, { status: 503 });
  assert.deepEqual(await pushJob(e, { now: NOW, fetcher: down }), { people: 1, sent: 0, devices: 0, failed: 1, waiting: 0 });
  const r = await pushJob(e, { now: NOW + 3600e3, fetcher: e.fetcher });
  assert.deepEqual([r.sent, r.devices], [1, 1], 'neste time går det');
  const row = await e.WX_DB.prepare('SELECT pushed FROM fit_notices WHERE person = ?1').bind('p1').first();
  assert.equal(row.pushed, 1);
  // Siste forsøk: feiler det, står det, og det prøves ikke igjen
  const f = await pushEnv({ people: [{ id: 'p2', prefs: on() }] });
  await saveSub(f.WX_DB, 'p2', EP(2));
  assert.equal((await pushJob(f, { now: NOW + 2 * 3600e3, fetcher: down })).failed, 1);
  assert.equal((await pushJob(f, { now: NOW + 2 * 3600e3 + 600e3, fetcher: f.fetcher })).people, 0);
});

// Codex F16: Konto ga høyst 500, og Været tok høyst 40 per kjøring uten å si at noen ventet
test('pushJob: henter alle sidene fra Konto, og de som ikke rekkes, står som ventende', async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ id: `p${String(i).padStart(2, '0')}`, prefs: on() }));
  const e = await pushEnv({ people: [] });
  const asked = [];
  e.ACCOUNT.prefsWith = async (s, key, opts) => {
    asked.push(opts?.after || '');
    const from = opts?.after ? many.findIndex((p) => p.id === opts.after) + 1 : 0;
    const page = many.slice(from, from + 20);
    return { ok: true, people: page, next: from + 20 < many.length ? page.at(-1).id : null };
  };
  for (const p of many) await saveSub(e.WX_DB, p.id, `https://fcm.googleapis.com/fcm/send/${p.id}`);
  const r = await pushJob(e, { now: NOW, fetcher: e.fetcher });
  assert.deepEqual(asked, ['', 'p19', 'p39']);
  assert.deepEqual([r.people, r.sent, r.left], [40, 40, 5]);
  const r2 = await pushJob(e, { now: NOW + 3600e3, fetcher: e.fetcher });
  assert.deepEqual([r2.people, r2.left], [5, undefined]);
});

test('varselet sier dagen: «i morgen» kvelden før, «i dag» etter midnatt, med datoen', async () => {
  const e = await pushEnv({ people: [{ id: 'p1', prefs: on() }] });
  await saveSub(e.WX_DB, 'p1', EP(1));
  await pushJob(e, { now: NOW, fetcher: e.fetcher });
  const date = nextDate(oslo(NOW).date);
  const evening = await latestNotice(e.WX_DB, 'p1', NOW);
  const after = await latestNotice(e.WX_DB, 'p1', Date.parse(`${date}T06:00:00Z`));
  assert.match(evening.title, /kan passe i morgen, /);
  assert.match(after.title, /kan passe i dag, /);
  assert.equal(evening.title.replace('i morgen', 'i dag'), after.title, 'samme dato i begge');
});

test('hele jobben: e-posten og varslene hver for seg, en feil i den ene stopper ikke den andre', async () => {
  const e = await pushEnv({ people: [{ id: 'p1', prefs: on() }] });
  await saveSub(e.WX_DB, 'p1', EP(1));
  e.EMAIL.send = async () => { throw new Error('e-post nede'); };
  const r = await wholeJob(e, { now: NOW, fetcher: e.fetcher });
  assert.deepEqual(r.mail, { error: 'feil' });
  assert.equal(r.push.sent, 1);
  assert.deepEqual(noticeOf([]).title, 'Flyvær');
  assert.match(noticeOf(Array.from({ length: 6 }, (_, i) => ({ name: `S${i}`, windows: [] }))).body, /og 2 til/);
});

// Egne grenser for vind og kast
const long = (name, takeoff) => ({ takeoff, name,
  hours: [3, 4, 5, 3, 3, 3].map((w, i) => hour(`2026-12-30T${String(10 + i).padStart(2, '0')}:00:00Z`, w, w + 2, 230)),
  windows: [{ from: '2026-12-30T09:00:00Z', to: '2026-12-30T15:00:00Z', state: 'yes' }] });

test('grensene: bare heltall innenfor det som er strengere enn regelen', () => {
  assert.equal(limitsOf({ fitAlert: { v: { on: true } } }), null);
  assert.deepEqual(limitsOf({ fitAlert: { v: { on: true, wind: 4 } } }), { wind: 4, gust: null });
  assert.deepEqual(limitsOf({ fitAlert: { v: { on: true, wind: 4.5, gust: 7 } } }), { wind: null, gust: 7 });
  assert.equal(limitsOf({ fitAlert: { v: { on: true, wind: 9, gust: 20 } } }), null, 'løsere enn regelen ignoreres');
  assert.equal(limitsText({ wind: 4, gust: 7 }), 'vind høyst 4 m/s og kast høyst 7 m/s');
  assert.deepEqual(clean('fitAlert', { on: true, wind: 4, gust: 99, x: 1 }), { on: true, wind: 4 });
  assert.deepEqual(clean('fitAlert', { on: false, wind: '4' }), { on: false });
});

test('grensene: tidsrommet kuttes til timene innenfor, minst tre på rad, ellers ikke noe sted', () => {
  const s = long('Heia', 'heia');
  assert.equal(withinLimits(s, null), s);
  // Vind 3, 4, 5, 3, 3, 3: med høyst 4 m/s faller kl. 12 ut, og bare de tre siste timene står igjen
  assert.deepEqual(withinLimits(s, { wind: 4, gust: null }).windows, [{ from: '2026-12-30T12:00:00Z', to: '2026-12-30T15:00:00Z', state: 'yes' }]);
  assert.equal(withinLimits(s, { wind: 2, gust: null }), null, 'ingen timer innenfor');
  assert.equal(withinLimits(site('Heia', 'heia'), { wind: null, gust: 7 }), null, 'bare to timer på rad');
  assert.equal(withinLimits({ ...s, hours: [] }, { wind: 5, gust: null }), null, 'uten timer kan grensene ikke sjekkes');
  const out = sitesFor([s, site('Annen', 'annen')], { wind: 4, gust: 6 });
  assert.deepEqual(out.map((x) => [x.name, x.windows[0].gust_ms]), [['Heia', 5]]);
});

test('grensene: e-posten tar bare med stedene innenfor og sier grensene, varselet i nettleseren likeså', async () => {
  const prefs = { favorites: { v: ['a', 'b'] }, fitAlert: { v: { on: true, wind: 4 } } };
  let e = await env({ prefs, fit: { checked: 2, missing: 0, sites: [long('Heia', 'heia'), site('Annen', 'annen')] } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { sent: 1, places: 1, checked: 2, missing: 0 });
  assert.match(e.sent[0].text, /Bare timene med vind høyst 4 m\/s/);
  assert.ok(!e.sent[0].text.includes('Annen'));
  e = await env({ prefs: { ...prefs, fitAlert: { v: { on: true, wind: 2 } } } });
  assert.deepEqual(await fitAlertJob(e, { now: NOW }), { sent: 0, places: 0, checked: 2, missing: 0 }, 'ingenting innenfor gir ingen e-post');
  const p = await pushEnv({ people: [{ id: 'p1', prefs: { favorites: { v: ['a'] }, fitAlert: { v: { on: true, gust: 5 } } } }], fit: { checked: 1, missing: 0, sites: [site('Heia', 'heia')] } });
  await saveSub(p.WX_DB, 'p1', EP(1));
  const r = await pushJob(p, { now: NOW, fetcher: p.fetcher });
  assert.equal(r.sent, 0, 'kastene er over grensen');
  assert.equal(p.pushed.length, 0);
});
