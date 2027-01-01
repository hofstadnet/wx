// Kontrollen av kilder og stasjoner, og sikkerhetskopi med gjenoppretting. Oppdiktede stasjoner, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { healthJob, ALERTS } from '../../src/health.js';
import { backupJob, dailyJob, restore, pruneBackups, listBackups, CHUNK, PLAN, DAILY } from '../../src/backup.js';
import { ensureSchema } from '../../src/schema.js';
import { putStation, putFeed, stations } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { rollupHours } from '../../src/history.js';
import { FORMATS } from '../../src/formats/index.js';
import { memoryD1 } from './helpers.mjs';

const at = Date.UTC(2026, 6, 15, 18) / 1000;

/** R2 i minnet, nok til testene. */
function memoryR2() {
  const m = new Map();
  return {
    m,
    put: async (k, v) => { m.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v)); },
    get: async (k) => (m.has(k) ? { text: async () => new TextDecoder().decode(m.get(k)), arrayBuffer: async () => m.get(k).buffer.slice(0) } : null),
    list: async ({ prefix }) => ({ objects: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })), truncated: false }),
    head: async (k) => (m.has(k) ? { key: k } : null),
    delete: async (keys) => { for (const k of [].concat(keys)) m.delete(k); },
  };
}

const series = (from, n, step, f) => Array.from({ length: n }, (_, i) => ({ time: from + i * step, ...f(i) }));

test('kontrollen: stoppet kilde, fastlåst måler, ising mellom sensorer og lavt batteri', async () => {
  const db = await memoryD1();
  for (const [id, extra] of [['st-stopp', {}], ['st-fast', { lat: 68, lon: 16 }], ['st-vind', { lat: 68.1, lon: 16 }],
    ['st-sonic', { lat: 68.5, lon: 15, place: 'sted-1', sensor: 'ultrasonic' }], ['st-cup', { lat: 68.5, lon: 15, place: 'sted-1', sensor: 'cup' }],
    ['st-batt', {}], ['st-ok', {}]]) {
    await putStation(db, id, { name: id, kind: 'official', ...extra });
  }
  await putFeed(db, 'f-stopp', { station: 'st-stopp', format: 'fields-now', url: 'https://example.invalid/a', enabled: true }, FORMATS);
  await db.prepare(`UPDATE feeds SET last_obs = ?, period_s = 600 WHERE id = 'f-stopp'`).bind(at - 5 * 3600).run();
  const from = at - 7 * 3600;
  await storeObs(db, 'st-fast', series(from, 42, 600, () => ({ wind_ms: 0, gust_ms: 0, temp_c: -2 })));
  await storeObs(db, 'st-vind', series(from, 42, 600, (i) => ({ wind_ms: 5 + (i % 3), temp_c: -2 })));
  await storeObs(db, 'st-sonic', series(from, 42, 600, (i) => ({ wind_ms: 9 + (i % 2), temp_c: -3 })));
  await storeObs(db, 'st-cup', series(from, 42, 600, (i) => ({ wind_ms: 2 + (i % 2), temp_c: -3 })));
  await storeObs(db, 'st-batt', series(at - 10 * 86400, 48, 3600 * 5, (i) => ({ battery_v: i < 47 ? 4.0 : 3.3 })));
  await storeObs(db, 'st-ok', series(from, 42, 600, (i) => ({ wind_ms: i % 4, temp_c: 5, battery_v: 4.0 })));
  const r = await healthJob(db, at);
  assert.deepEqual(r.stopped.map((s) => s.feed), ['f-stopp']);
  assert.deepEqual(r.alerts, { 'st-stopp': 'stopped', 'st-fast': 'stuck', 'st-cup': 'icing', 'st-batt': 'battery' });
  const list = await stations(db);
  assert.equal(list.find((s) => s.id === 'st-cup').alert, ALERTS.icing);
  assert.equal(list.find((s) => s.id === 'st-ok').alert, null);
  // Null vind alene er ikke en feil når ingen i nærheten har vind
  await db.prepare(`DELETE FROM obs WHERE station = 'st-vind'`).run();
  assert.equal((await healthJob(db, at)).alerts['st-fast'], undefined);
});

test('sikkerhetskopien lages i biter over flere kjøringer og kan leses tilbake', async () => {
  const db = await memoryD1();
  const env = { WX_DB: db, RAW: memoryR2() };
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official', source_ref: 'measurements:9001', sectors: '200-280' });
  await putFeed(db, 'f-1', { station: 'st-1', format: 'fields-now', url: 'https://example.invalid/a', enabled: true }, FORMATS);
  const H = Date.UTC(2026, 6, 1) / 1000;
  await storeObs(db, 'st-1', series(H, CHUNK * 2 + 7, 60, (i) => ({ wind_ms: i % 10, temp_c: 4 })));
  await rollupHours(db, H, H + 300 * 3600);
  let r, runs = 0;
  do { r = await backupJob(env, at); runs++; } while (!r.done && runs < 20);
  assert.ok(r.done && runs >= 1);
  const man = JSON.parse(new TextDecoder().decode(env.RAW.m.get(`backup/${r.date}/manifest.json`)));
  assert.equal(man.rows.obs, CHUNK * 2 + 7);
  assert.equal((await backupJob(env, at + 3600)).done, true, 'ingen ny kopi før det har gått en uke');
  // En kopi tatt med en annen liste over tabeller (eldre kode uten tables i tilstanden) gir en ny kopi straks
  const st = JSON.parse((await db.prepare(`SELECT v FROM app_kv WHERE k = 'backup'`).first()).v);
  await db.prepare(`UPDATE app_kv SET v = ? WHERE k = 'backup'`).bind(JSON.stringify({ ...st, tables: undefined })).run();
  const again = await backupJob(env, at + 7200);
  assert.equal(again.parts > 0, true, 'ny kopi startet fordi tabellene er endret');
  let r2 = again, n2 = 0;
  while (!r2.done && n2++ < 20) r2 = await backupJob(env, at + 7200);
  assert.equal((await backupJob(env, at + 9000)).done, true, 'og så ingen ny før det har gått en uke');
  assert.deepEqual((await listBackups(env)).map((b) => b.date), [r.date]);
  assert.deepEqual(await listBackups({ BACKUP: memoryR2() }), [], 'egen bøtte for kopier brukes når den finnes');
  // Gjenoppretting til en tom database
  const db2 = await memoryD1();
  const out = {};
  let step = { after: null }, n = 0;
  do {
    step = await restore({ WX_DB: db2, RAW: env.RAW }, r.date, { after: step.after, maxParts: 2 });
    for (const [t, v] of Object.entries(step.rows)) out[t] = (out[t] || 0) + v;
    n++;
  } while (!step.done && n < 50);
  assert.ok(n > 1, 'gjenopprettingen går i flere kall');
  assert.equal(out.obs, CHUNK * 2 + 7);
  assert.equal(step.restored, true, 'tom database, alt satt inn');
  assert.equal(step.total.inserted, step.total.read);
  assert.equal(step.total.conflicts, 0);
  // En database med data fra før avvises uten merge, så en fullført innlesing ikke ser ut som en riktig gjenoppretting
  await assert.rejects(restore({ WX_DB: db2, RAW: env.RAW }, r.date, { maxParts: 100 }), /ikke tom \(stations\)/);
  // Med merge: rader som finnes, skrives ikke over av eldre data fra kopien, og konflikten står i svaret
  await db2.prepare(`UPDATE stations SET name = 'Nyere navn' WHERE id = 'st-1'`).run();
  const merged = await restore({ WX_DB: db2, RAW: env.RAW }, r.date, { maxParts: 100, merge: true });
  assert.equal((await db2.prepare(`SELECT name FROM stations WHERE id = 'st-1'`).first()).name, 'Nyere navn');
  assert.equal(merged.done, true);
  assert.equal(merged.restored, false, 'ferdig lest, men ikke gjenopprettet');
  assert.equal(merged.conflicts.stations, 1);
  assert.deepEqual(merged.conflict_examples, [{ table: 'stations', key: ['st-1'] }]);
  assert.equal(merged.total.inserted, 0);
  assert.equal(merged.total.identical, merged.total.read - 1, 'resten finnes med samme innhold');
  // Summen følger med over flere kall
  let m = { after: null };
  do { m = await restore({ WX_DB: db2, RAW: env.RAW }, r.date, { after: m.after, maxParts: 2, merge: true }); } while (!m.done);
  assert.equal(m.total.conflicts, 1);
  assert.equal(m.total.read, step.total.read);
  await assert.rejects(restore({ WX_DB: db2, RAW: env.RAW }, '2020-01-01', { after: m.after }), /fant ikke/);
  assert.deepEqual((await stations(db2, { owner: true })).map((s) => [s.id, s.sectors]), [['st-1', [{ from: 200, to: 280, quality: 'good' }]]]);
  for (const t of ['obs', 'obs_hour', 'feeds']) {
    const a = (await db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n, b = (await db2.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first()).n;
    assert.equal(b, a, t);
  }
  // Gamle kopier ryddes, nye blir
  await env.RAW.put('backup/2026-01-01/manifest.json', '{}');
  assert.equal(await pruneBackups(env.RAW, at), 1);
  assert.ok(env.RAW.m.has(`backup/${r.date}/manifest.json`));
  await assert.rejects(restore(env, '2020-01-01'), /fant ikke/);
  // En kopi som pågår, fortsetter når nye tabeller bare er lagt til sist, og tar dem med
  const done = JSON.parse((await db.prepare(`SELECT v FROM app_kv WHERE k = 'backup'`).first()).v);
  const mid = { ...done, done: false, table: 1, after: null, part: 0, tables: done.tables.slice(0, -1) };
  await db.prepare(`UPDATE app_kv SET v = ? WHERE k = 'backup'`).bind(JSON.stringify(mid)).run();
  await backupJob(env, at + 9600);
  const cont = JSON.parse((await db.prepare(`SELECT v FROM app_kv WHERE k = 'backup'`).first()).v);
  assert.equal(cont.started, mid.started, 'samme kopi fortsetter');
  assert.deepEqual(cont.tables, done.tables);
  assert.ok(cont.parts.length > mid.parts.length, 'og skriver videre');
});

test('skriving til API-et stoppes fra andre nettsteder og uten JSON', async () => {
  const { sameSiteWrite } = await import('../../src/access.js');
  const req = (method, h) => new Request('https://wx.example.invalid/api/admin/stations/x', { method, headers: h, body: method === 'PUT' ? '{}' : undefined });
  assert.equal(sameSiteWrite(req('PUT', { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: 'https://wx.example.invalid' })), true);
  assert.equal(sameSiteWrite(req('PUT', { 'Content-Type': 'application/json' })), true, 'verktøy uten nettleserhoder');
  assert.equal(sameSiteWrite(req('PUT', { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' })), false);
  assert.equal(sameSiteWrite(req('PUT', { 'Content-Type': 'application/json', Origin: 'https://annen.example.invalid' })), false);
  assert.equal(sameSiteWrite(req('PUT', { 'Content-Type': 'text/plain' })), false, 'skjema fra en annen side');
  assert.equal(sameSiteWrite(req('DELETE', { 'Sec-Fetch-Site': 'same-site' })), false);
  assert.equal(sameSiteWrite(req('DELETE', {})), true);
  const env = { APP_ORIGINS: 'https://app.example.invalid' };
  const app = { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: 'https://app.example.invalid' };
  assert.equal(sameSiteWrite(req('PUT', app), env), true, 'den samlede siden');
  assert.equal(sameSiteWrite(req('PUT', app)), false, 'uten APP_ORIGINS');
  assert.equal(sameSiteWrite(req('PUT', { ...app, Origin: 'https://app.example.invalid:8443' }), env), false);
});

test('kvote brukt opp: ventetiden følger Retry-After, og målinger fra framtida forkastes', async () => {
  const { plan } = await import('../../src/schedule.js');
  const { harvestOne } = await import('../../src/harvest.js');
  const feed = { id: 'f', station: 'st-1', format: 'fields-now', url: 'https://example.invalid/a', min_s: 60, max_s: 3600, fails: 0 };
  const r429 = await harvestOne({}, feed, async () => new Response('nei', { status: 429, headers: { 'Retry-After': '7200' } }), at);
  assert.deepEqual([r429.kind, r429.status, r429.retryAfter], ['error', 429, 7200]);
  assert.equal(plan(feed, r429, at).next_at, at + 7200);
  const rDate = await harvestOne({}, feed, async () => new Response('', { status: 503, headers: { 'Retry-After': new Date((at + 900) * 1000).toUTCString() } }), at);
  assert.equal(rDate.retryAfter, 900);
  assert.equal(plan(feed, { kind: 'error', status: 500 }, at).next_at, at + 60, 'uten Retry-After: vanlig ventetid');
});

test('feil klokke og vintertid: lokal tid regnes om riktig, og en fil fra framtida blir avvist', async () => {
  const { harvestOne } = await import('../../src/harvest.js');
  const { currentFile } = await import('./helpers.mjs');
  const [w] = FORMATS['fields-now'].parse(currentFile({ mo: 1, d: 15, h: 14, mi: 0, s: 0 }), { tz: 'Europe/Oslo' });
  assert.equal(w.time, Date.UTC(2026, 0, 15, 13) / 1000, 'vintertid, UTC+1');
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Test', kind: 'official' });
  const feed = { id: 'f', station: 'st-1', format: 'fields-now', url: 'https://example.invalid/a' };
  const local = new Date(at * 1000 + 2 * 3600e3 + 3 * 3600e3); // stasjonsklokka tre timer foran
  const file = currentFile({ mo: local.getUTCMonth() + 1, d: local.getUTCDate(), h: local.getUTCHours(), mi: 0 });
  await assert.rejects(harvestOne({ WX_DB: db }, feed, async () => new Response(file), at), /ingen gyldige verdier/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 0);
});

test('samme måling to ganger gir én rad, og timeverdiene blir de samme ved ny utregning', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Test', kind: 'official' });
  const H = Date.UTC(2026, 6, 1, 10) / 1000;
  const rows = series(H, 6, 600, (i) => ({ wind_ms: 3 + i, temp_c: 4 }));
  await storeObs(db, 'st-1', rows);
  await storeObs(db, 'st-1', rows);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 6);
  await rollupHours(db, H, H + 3600);
  const a = await db.prepare('SELECT * FROM obs_hour').all();
  await rollupHours(db, H, H + 3600);
  assert.deepEqual((await db.prepare('SELECT * FROM obs_hour').all()).results, a.results);
  assert.equal(a.results[0].n, 6);
});

test('svar med mange stasjoner: stasjoner som oppdateres senere enn den raskeste, mister ingen målinger', async () => {
  const { harvestOne, requestUrl } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await putStation(db, 'st-a', { name: 'A', kind: 'official', source_ref: 'elements:ST90001' });
  await putStation(db, 'st-b', { name: 'B', kind: 'official', source_ref: 'elements:ST90002' });
  const feed = { id: 'f', station: '*', format: 'elements', url: 'https://kilde-a.example.invalid/observations/v0.jsonld?sources=ST90001,ST90002&referencetime=latest&maxage=PT6H' };
  const u = new URL(requestUrl(feed, at));
  assert.equal(u.searchParams.get('referencetime'), `${new Date((at - 2400) * 1000).toISOString().slice(0, 19)}Z/${new Date((at + 60) * 1000).toISOString().slice(0, 19)}Z`);
  assert.equal(u.searchParams.get('maxage'), null);
  const o = (sn, t, v) => ({ sourceId: `${sn}:0`, referenceTime: new Date(t * 1000).toISOString(), observations: [{ elementId: 'wind_speed', value: v, timeOffset: 'PT0H', timeResolution: 'PT10M' }] });
  const T = at - (at % 600);
  const r1 = await harvestOne({ WX_DB: db }, feed, async () => Response.json({ data: [o('ST90001', T, 3)] }), at);
  assert.equal(r1.kind, 'new');
  // Neste svar: A har ikke noe nytt, men B kommer sent med en måling som er eldre enn A sin nyeste
  const r2 = await harvestOne({ WX_DB: db }, { ...feed, last_obs: T }, async () => Response.json({ data: [o('ST90001', T, 3), o('ST90002', T - 600, 5)] }), at + 60);
  assert.equal(r2.kind, 'same');
  assert.equal((await db.prepare(`SELECT wind_ms FROM obs WHERE station = 'st-b'`).first()).wind_ms, 5);
});

test('svaret i formatet elements for en full kilde holder seg under grensen for størrelse', async () => {
  const { MAX_BYTES_MULTI: MAX_BYTES } = await import('../../src/harvest.js');
  const { BATCH, ELEMENTS } = await import('../../src/discover.js');
  // Slik ser én observasjon ut i svaret (med nivå og kvalitet), og 40 minutter gir høyst fem tidspunkt
  const one = { elementId: 'max(wind_speed_of_gust PT10M)', value: -12.3, unit: 'm/s', level: { levelType: 'height_above_ground', unit: 'm', value: 10 },
    timeOffset: 'PT0H', timeResolution: 'PT10M', timeSeriesId: 0, performanceCategory: 'C', exposureCategory: '2', qualityCode: 0 };
  const data = [];
  for (let s = 0; s < BATCH; s++) for (let t = 0; t < 5; t++) {
    data.push({ sourceId: `ST9${String(s).padStart(4, '0')}:0`, referenceTime: '2026-12-25T04:50:00.000Z', observations: ELEMENTS.split(',').map(() => one) });
  }
  const body = JSON.stringify({ '@context': 'https://kilde-a.example.invalid/schema', '@type': 'ObservationResponse', apiVersion: 'v0', data });
  assert.ok(body.length * 2 < MAX_BYTES, `${body.length} byte er for nær grensen ${MAX_BYTES}`);
});

test('etter et opphold spør kilder i formatet elements fra siste måling, høyst fire timer, og svaret holder seg under grensen', async () => {
  const { requestUrl, CATCH_UP_S, MAX_BYTES_MULTI: MAX_BYTES } = await import('../../src/harvest.js');
  const { BATCH, ELEMENTS } = await import('../../src/discover.js');
  const feed = { id: 'f', station: '*', format: 'elements', min_s: 600, url: 'https://kilde-a.example.invalid/observations/v0.jsonld?sources=ST90001&referencetime=latest&maxage=PT6H' };
  const from = (f) => (Date.parse(new URL(requestUrl(f, at)).searchParams.get('referencetime').split('/')[0]) / 1000);
  // Vanlig drift: 40 minutter, også for en kilde uten målinger ennå
  assert.equal(from({ ...feed, last_obs: at - 600 }), at - 2400);
  assert.equal(from({ ...feed, last_obs: null }), at - 2400);
  // Nede i tre timer: fra ti minutter før siste måling
  assert.equal(from({ ...feed, last_obs: at - 3 * 3600 }), at - 3 * 3600 - 600);
  // Nede i sju timer: høyst fire timer bakover
  assert.equal(from({ ...feed, last_obs: at - 7 * 3600 }), at - CATCH_UP_S);
  // Ble svaret for stort sist, brukes det vanlige vinduet igjen
  assert.equal(from({ ...feed, last_obs: at - 7 * 3600, last_error: 'for stor' }), at - 2400);
  // Timeverdier: minst to timer som før
  assert.equal(from({ ...feed, min_s: 3600, last_obs: at - 3600 }), at - 7200);
  // Fire timer med 10-minuttersverdier for en full kilde får plass i svaret
  const one = { elementId: 'max(wind_speed_of_gust PT10M)', value: -12.3, unit: 'm/s', level: { levelType: 'height_above_ground', unit: 'm', value: 10 },
    timeOffset: 'PT0H', timeResolution: 'PT10M', timeSeriesId: 0, performanceCategory: 'C', exposureCategory: '2', qualityCode: 0 };
  const data = [];
  for (let s = 0; s < BATCH; s++) for (let t = 0; t <= CATCH_UP_S / 600; t++) {
    data.push({ sourceId: `ST9${String(s).padStart(4, '0')}:0`, referenceTime: '2026-12-25T04:50:00.000Z', observations: ELEMENTS.split(',').map(() => one) });
  }
  const body = JSON.stringify({ '@context': 'https://kilde-a.example.invalid/schema', '@type': 'ObservationResponse', apiVersion: 'v0', data });
  assert.ok(body.length < MAX_BYTES, `${body.length} byte er over grensen ${MAX_BYTES}`);
});

test('kopien går videre når en fil alt finnes i den låste bøtta (kjøringen ble avbrutt før fremdriften ble lagret)', async () => {
  const db = await memoryD1();
  const bucket = memoryR2();
  const put = bucket.put;
  bucket.put = async (k, v) => { if (bucket.m.has(k)) throw new Error('låst'); return put(k, v); };
  const env = { WX_DB: db, BACKUP: bucket };
  await putStation(db, 'st-1', { name: 'Test', kind: 'official' });
  const day = new Date(at * 1000).toISOString().slice(0, 10);
  await put(`backup/${day}/stations/00000.ndjson.gz`, new Uint8Array([1]));
  let r, n = 0;
  do { r = await backupJob(env, at); n++; } while (!r.done && n < 10);
  assert.equal(r.done, true);
  assert.ok(bucket.m.has(`backup/${day}/manifest.json`));
  // Den gamle, ugyldige filen brukes ikke: delen ble skrevet under et nytt navn, og kopien kan leses tilbake
  assert.ok(bucket.m.has(`backup/${day}/stations/00000.ndjson.gz.1`));
  const db2 = await memoryD1();
  const back = await restore({ WX_DB: db2, BACKUP: bucket }, day, { maxParts: 100 });
  assert.deepEqual([back.done, back.verified], [true, true]);
  assert.equal((await db2.prepare('SELECT COUNT(*) AS n FROM stations').first()).n, 1);
  bucket.put = async () => { throw new Error('nede'); };
  bucket.head = async () => null;
  await putStation(db, 'st-2', { name: 'X', kind: 'official' });
  await assert.rejects(backupJob(env, at + 8 * 86400), /nede/);
});

test('gjenopprettingen stopper når en del mangler eller er endret, og sier ikke at den er ferdig', async () => {
  const db = await memoryD1();
  const bucket = memoryR2();
  await putStation(db, 'st-1', { name: 'Test', kind: 'official' });
  await storeObs(db, 'st-1', [{ time: at, wind_ms: 3 }, { time: at + 60, wind_ms: 4 }]);
  let r, n = 0;
  do { r = await backupJob({ WX_DB: db, BACKUP: bucket }, at); n++; } while (!r.done && n < 10);
  const obsKey = [...bucket.m.keys()].find((k) => k.includes('/obs/'));
  const saved = bucket.m.get(obsKey);
  bucket.m.delete(obsKey);
  await assert.rejects(restore({ WX_DB: await memoryD1(), BACKUP: bucket }, r.date), /mangler en del/);
  bucket.m.set(obsKey, new Uint8Array([...saved, 0]));
  await assert.rejects(restore({ WX_DB: await memoryD1(), BACKUP: bucket }, r.date, { maxParts: 100 }), /endret/);
  bucket.m.set(obsKey, saved);
  const db2 = await memoryD1();
  const ok = await restore({ WX_DB: db2, BACKUP: bucket }, r.date, { maxParts: 100 });
  assert.equal(ok.done, true);
  assert.equal((await db2.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 2);
  await assert.rejects(restore({ WX_DB: db2, BACKUP: bucket }, r.date, { after: 'backup/x' }), /ukjent fremdrift/);
});

test('kontrollen: kilden melder tomt batteri og stasjonen er stille, så kildens tekst blir varselet', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-tom', { name: 'st-tom', kind: 'official' });
  await putStation(db, 'st-tom-men-tall', { name: 'st-tom-men-tall', kind: 'official' });
  await db.prepare(`UPDATE stations SET source_status = 'Lavt batteri: stasjonen sender ikke'`).run();
  await storeObs(db, 'st-tom-men-tall', series(at - 1800, 3, 600, () => ({ wind_ms: 3 })));
  const r = await healthJob(db, at);
  assert.equal(r.alerts['st-tom'], 'Lavt batteri: stasjonen sender ikke');
  assert.equal(r.alerts['st-tom-men-tall'], undefined);
  assert.equal((await stations(db)).find((s) => s.id === 'st-tom').alert, 'Lavt batteri: stasjonen sender ikke');
});

test('batteriet: siste spenning lagres på stasjonen også når den er stille, med nivå, endring og varsel før dvale', async () => {
  const db = await memoryD1();
  for (const id of ['st-sover', 'st-faller', 'st-fin']) await putStation(db, id, { name: id, kind: 'official' });
  // Timeverdier fra arkivet: sover har siste verdi 3,49 V for tre uker siden; faller går fra 3,95 til 3,75 V på en uke
  const hourRow = (st, t, v) => db.prepare(`INSERT INTO obs_hour (station, hour, battery_v, n, src) VALUES (?, ?, ?, 1, 'test')`).bind(st, t, v).run();
  const last = at - 21 * 86400;
  for (let i = 0; i < 10; i++) await hourRow('st-sover', last - i * 86400, 3.49 + i * 0.03);
  for (let i = 0; i < 10; i++) await hourRow('st-faller', at - 3600 - i * 86400, 3.75 + i * (0.2 / 7));
  await storeObs(db, 'st-fin', series(at - 7200, 3, 600, () => ({ battery_v: 4.05, wind_ms: 2 })));
  await db.prepare(`UPDATE stations SET battery_at = 0 WHERE id IN ('st-sover', 'st-faller')`).run();
  const r = await healthJob(db, at);
  const list = await stations(db);
  const b = (id) => list.find((s) => s.id === id).battery;
  assert.equal(b('st-sover').voltage_v, 3.49);
  assert.equal(b('st-sover').level, 'low');
  assert.equal(b('st-sover').time, new Date(last * 1000).toISOString());
  assert.equal(r.alerts['st-sover'], 'Lavt batteri: 3,49 V');
  assert.ok(b('st-faller').trend_v_per_day < -0.02);
  assert.equal(r.alerts['st-faller'], 'battery_falling');
  assert.equal(list.find((s) => s.id === 'st-faller').alert, ALERTS.battery_falling);
  assert.equal(b('st-fin').level, 'ok');
  assert.equal(r.alerts['st-fin'], undefined);
  assert.equal(list.find((s) => s.id === 'st-ok'), undefined);
});

test('hver tabell i skjemaet har et valg for gjenoppretting', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const { results } = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all();
  const missing = results.map((r) => r.name).filter((t) => !PLAN[t]);
  assert.deepEqual(missing, [], 'ny tabell: velg copy, rebuild eller discard i PLAN i src/backup.js');
  for (const v of Object.values(PLAN)) assert.ok(['copy', 'rebuild', 'discard'].includes(v));
});

test('tabellen i docs/drift.md har de samme valgene som PLAN', async () => {
  const { readFile } = await import('node:fs/promises');
  const md = await readFile(new URL('../../docs/drift.md', import.meta.url), 'utf8');
  const row = (label) => {
    const line = md.split('\n').find((l) => l.startsWith(`| ${label} |`));
    assert.ok(line, `raden «${label}» i docs/drift.md`);
    return line.split('|')[2];
  };
  const doc = { copy: row('Kopieres'), rebuild: row('Lages på nytt'), discard: row('Kopieres ikke') };
  for (const [t, v] of Object.entries(PLAN)) {
    const pat = t.startsWith('metrics_') ? '`metrics_*`' : `\`${t}\``;
    assert.ok(doc[v].includes(pat), `${t} (${v}) mangler i tabellen i docs/drift.md`);
    for (const [w, cell] of Object.entries(doc)) if (w !== v) assert.ok(!cell.includes(`\`${t}\``), `${t} står under feil valg i docs/drift.md`);
  }
});

test('fra en tom database gir kopien en tjeneste med kilder, kreditering, kart og kameraer', async () => {
  const db = await memoryD1();
  const env = { WX_DB: db, RAW: memoryR2() };
  await ensureSchema(db);
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official' });
  await db.prepare(`INSERT INTO sources (id, label, credit, credit_url) VALUES ('kilde-a', 'Kilde A', 'Kilde A, CC BY 4.0', 'https://kilde-a.example.invalid/')`).run();
  await db.prepare(`INSERT INTO auth_keys (name, host, mode) VALUES ('KILDE_A_ID', 'kilde-a.example.invalid', 'basic-user')`).run();
  await db.prepare(`INSERT INTO cameras (id, station, name, mode, image_url) VALUES ('kam-1', 'st-1', 'Mot sør', 'image', 'https://bilde.example.invalid/k.jpg')`).run();
  const kv = (k, v) => db.prepare('INSERT OR REPLACE INTO app_kv (k, v) VALUES (?, ?)').bind(k, v).run();
  await kv('basemap', JSON.stringify({ layers: [{ tile: 'https://fliser.example.invalid/{z}/{x}/{y}.png' }] }));
  await kv('job:harvest', JSON.stringify({ at: 1, ok: 1 }));
  await kv('backfill:archive', '9999999999');
  await kv('notify:test', '1');
  await db.prepare(`INSERT INTO konto_token_calls (id, day, calls) VALUES ('tok-1', '2026-07-15', 5)`).run();
  let r, runs = 0;
  do { r = await backupJob(env, at); runs++; } while (!r.done && runs < 20);
  assert.ok(r.done);
  const db2 = await memoryD1();
  let step = { after: null }, n = 0;
  do { step = await restore({ WX_DB: db2, RAW: env.RAW }, r.date, { after: step.after }); n++; } while (!step.done && n < 50);
  assert.ok(step.verified);
  const one = (sql) => db2.prepare(sql).first();
  assert.equal((await one(`SELECT credit FROM sources WHERE id = 'kilde-a'`)).credit, 'Kilde A, CC BY 4.0', 'krediteringen');
  assert.equal((await one(`SELECT host FROM auth_keys WHERE name = 'KILDE_A_ID'`)).host, 'kilde-a.example.invalid', 'hvilken vert nøkkelen sendes til');
  assert.equal((await one(`SELECT station FROM cameras WHERE id = 'kam-1'`)).station, 'st-1', 'kameraet');
  assert.ok(await one(`SELECT v FROM app_kv WHERE k = 'basemap'`), 'kartoppsettet');
  for (const k of ['job:harvest', 'backfill:archive', 'notify:test']) assert.equal(await one(`SELECT v FROM app_kv WHERE k = '${k}'`), null, `${k} hører til den gamle databasen`);
  assert.equal((await one(`SELECT COUNT(*) AS n FROM konto_token_calls`)).n, 0, 'dagskvoten kommer ikke tilbake');
});

test('dagens måling tas igjen senere samme dag når kjøringen 03:51 ikke ble lagret', async () => {
  const { measure, measureDue } = await import('../../src/status.js');
  const db = await memoryD1(); await ensureSchema(db);
  const at = (h) => Date.parse(`2027-01-05T${String(h).padStart(2, '0')}:51:00Z`) / 1000;
  assert.equal(await measureDue(db, at(2)), false);
  assert.equal(await measureDue(db, at(3)), true);
  assert.equal(await measureDue(db, at(9)), true);
  await measure(db, at(9));
  assert.equal(await measureDue(db, at(10)), false);
  assert.equal(await measureDue(db, at(3) + 86400), true);
});

test('størrelsesmålingen teller de store tabellene i biter og får samme tall som en hel telling', async () => {
  const { measure, rangeBounds } = await import('../../src/status.js');
  const db = await memoryD1(); await ensureSchema(db);
  for (let i = 0; i < 250; i++) await db.prepare("INSERT INTO stations (id, name, kind, lat, lon) VALUES (?, 'Test', 'official', 60, 10)").bind(`st-${String(i).padStart(3, '0')}`).run();
  for (let i = 0; i < 250; i += 7) {
    for (let h = 0; h < 3; h++) {
      await db.prepare('INSERT INTO obs (station, time) VALUES (?, ?)').bind(`st-${String(i).padStart(3, '0')}`, 1000 + h).run();
      await db.prepare('INSERT INTO obs_hour (station, hour) VALUES (?, ?)').bind(`st-${String(i).padStart(3, '0')}`, 3600 * h).run();
    }
  }
  // Rader for en stasjon som er slettet, telles også
  await db.prepare("INSERT INTO obs_hour (station, hour) VALUES ('zz-borte', 0)").run();
  const b = await rangeBounds(db);
  assert.equal(b.length, 3); assert.equal(b[0][0], ''); assert.equal(b[2][1], null);
  const d = await measure(db, Date.parse('2027-01-05T03:51:00Z') / 1000, { wait: async () => {} });
  assert.equal(d.obs, (await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n);
  assert.equal(d.obsHour, (await db.prepare('SELECT COUNT(*) AS n FROM obs_hour').first()).n);
  assert.equal(d.obsHour, 36 * 3 + 1);
});

test('målingen venter og prøver igjen når databasen er opptatt, og gir opp på andre feil', async () => {
  const { whenFree } = await import('../../src/status.js');
  const waits = [];
  let n = 0;
  const busyTwice = async () => { if (++n <= 2) throw new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.'); return 'ok'; };
  assert.equal(await whenFree(busyTwice, { wait: async (ms) => { waits.push(ms); } }), 'ok');
  assert.deepEqual(waits, [2000, 4000]);
  await assert.rejects(whenFree(async () => { throw new Error('D1_ERROR: no such table'); }, { wait: async () => {} }), /no such table/);
  let m = 0;
  await assert.rejects(whenFree(async () => { m++; throw new Error('overloaded'); }, { tries: 3, wait: async () => {} }), /overloaded/);
  assert.equal(m, 3);
});

test('dagskopien av oppsettet: hver natt fra kl. 02 UTC, med sjekksum per del, og kan leses inn i en tom database', async () => {
  const db = await memoryD1();
  const env = { WX_DB: db, BACKUP: memoryR2() };
  await putStation(db, 'st-1', { name: 'Testfjellet', kind: 'official', sectors: '200-280' });
  await putFeed(db, 'f-1', { station: 'st-1', format: 'fields-now', url: 'https://example.invalid/a', enabled: true }, FORMATS);
  await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('map', '{"x":1}'), ('job:harvest', '{}')`).run();
  await storeObs(db, 'st-1', series(at - 3600, 5, 600, () => ({ wind_ms: 3 })));
  const night = Date.UTC(2026, 6, 16, 1) / 1000, day = Date.UTC(2026, 6, 16, 2, 23) / 1000;
  assert.equal((await dailyJob(env, night)).skipped, 'for tidlig');
  assert.equal((await dailyJob(env, day)).done, true);
  assert.equal((await dailyJob(env, day + 3600)).skipped, 'tatt i dag');
  const man = JSON.parse(await (await env.BACKUP.get('daily/2026-07-16/manifest.json')).text());
  assert.deepEqual(man.tables, DAILY);
  assert.ok(!man.tables.includes('obs'), 'målingene er bare i ukekopien');
  assert.equal(man.rows.stations, 1);
  assert.equal(man.rows.feeds, 1);
  for (const p of man.parts) assert.ok(Number.isInteger(p.bytes) && /^[0-9a-f]{64}$/.test(p.sha256));
  // Tilstanden til jobbene er ikke med
  assert.equal(man.rows.app_kv, 1);
  // Inn i en tom database
  const db2 = await memoryD1();
  const env2 = { WX_DB: db2, BACKUP: env.BACKUP };
  let r = await restore(env2, '2026-07-16', { daily: true });
  while (!r.done) r = await restore(env2, '2026-07-16', { daily: true, after: r.after });
  assert.equal(r.restored, true);
  assert.equal((await stations(db2)).find((s) => s.id === 'st-1').name, 'Testfjellet');
  // Gamle dagskopier ryddes etter 35 dager
  await dailyJob(env, day + 40 * 86400);
  assert.ok(!env.BACKUP.m.has('daily/2026-07-16/manifest.json'));
  assert.ok(env.BACKUP.m.has('daily/2026-08-25/manifest.json'));
});

test('et opphold lenger enn fire timer blir et hull som hentes etterpå, bit for bit, og fjernes når det er fylt', async () => {
  const { collectFeed, fillGaps, CATCH_UP_S } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await putStation(db, 'st-a', { name: 'A', kind: 'official', source_ref: 'elements:ST90001' });
  await putFeed(db, 'f', { station: '*', format: 'elements', url: 'https://kilde-a.example.invalid/observations/v0.jsonld?sources=ST90001&referencetime=latest', enabled: 1, min_s: 600, keep_raw: 0 }, FORMATS);
  const down = at - 9 * 3600;
  await db.prepare('UPDATE feeds SET last_obs = ?, next_at = ?, fails = 7, last_error = ? WHERE id = ?').bind(down, at, 'svar 503', 'f').run();
  const asked = [];
  const fetcher = async (url) => {
    const [a, b] = new URL(url).searchParams.get('referencetime').split('/').map((x) => Date.parse(x) / 1000);
    asked.push([a, b]);
    const data = [];
    for (let t = Math.ceil(a / 600) * 600; t <= Math.min(b, at); t += 600) {
      data.push({ sourceId: 'ST90001:0', referenceTime: new Date(t * 1000).toISOString(), observations: [{ elementId: 'wind_speed', value: 4, timeOffset: 'PT0H', timeResolution: 'PT10M' }] });
    }
    return data.length ? Response.json({ data }) : new Response('ingen', { status: 404 });
  };
  const feed = await db.prepare('SELECT * FROM feeds WHERE id = ?').bind('f').first();
  const r = await collectFeed({ WX_DB: db }, feed, { fetcher, at });
  assert.equal(r.kind, 'new');
  assert.equal(asked[0][0], at - CATCH_UP_S);
  const gap = JSON.parse((await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first()).v);
  assert.deepEqual([gap.from, gap.to], [down, at - CATCH_UP_S + 600]);
  // Vel fem timer igjen: én bit à fire timer per hull i hver kjøring, så resten i neste, så er hullet borte
  const g1 = await fillGaps({ WX_DB: db }, { fetcher, at });
  assert.equal(g1.length, 1);
  assert.ok((await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first()));
  const g2 = await fillGaps({ WX_DB: db }, { fetcher, at });
  assert.equal(g2.length, 1);
  assert.equal(await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first(), null);
  // Hver tiende minutt fra oppholdet til nå er lagret, og timeverdiene for oppholdet er regnet ut
  const n = (await db.prepare("SELECT COUNT(*) AS n FROM obs WHERE station = 'st-a' AND time >= ?").bind(down).first()).n;
  assert.equal(n, (Math.floor(at / 600) * 600 - Math.ceil(down / 600) * 600) / 600 + 1);
  const h = (await db.prepare("SELECT COUNT(*) AS n FROM obs_hour WHERE station = 'st-a' AND hour >= ? AND hour < ?").bind(down, at - CATCH_UP_S).first()).n;
  assert.ok(h >= 4, `${h} timer`);
  // Vanlig drift lager ikke noe hull
  const f2 = await db.prepare('SELECT * FROM feeds WHERE id = ?').bind('f').first();
  await collectFeed({ WX_DB: db }, { ...f2, next_at: f2.next_at }, { fetcher, at: f2.next_at });
  assert.equal(await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first(), null);
});

test('et hull der kilden fortsatt feiler, prøves igjen senere og gis opp etter mange feil', async () => {
  const { fillGaps } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await putFeed(db, 'f', { station: '*', format: 'elements', url: 'https://kilde-a.example.invalid/observations/v0.jsonld?sources=ST90001&referencetime=latest', enabled: 1, min_s: 600, keep_raw: 0 }, FORMATS);
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('gap:f', ?)").bind(JSON.stringify({ from: at - 9 * 3600, to: at - 4 * 3600, errors: 0 })).run();
  const fail = async () => new Response('nede', { status: 503 });
  const r = await fillGaps({ WX_DB: db }, { fetcher: fail, at });
  assert.equal(r.length, 1);
  assert.equal(JSON.parse((await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first()).v).errors, 1);
  for (let i = 0; i < 25; i++) await fillGaps({ WX_DB: db }, { fetcher: fail, at });
  assert.equal(await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:f'").first(), null);
  // Et hull for en kilde som ikke finnes lenger, fjernes uten kall
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('gap:borte', ?)").bind(JSON.stringify({ from: at - 9 * 3600, to: at - 4 * 3600 })).run();
  assert.deepEqual(await fillGaps({ WX_DB: db }, { fetcher: () => { throw new Error('ingen kall'); }, at }), []);
  assert.equal(await db.prepare("SELECT v FROM app_kv WHERE k = 'gap:borte'").first(), null);
});

test('når kilden svarer igjen, prøves de andre hentingene fra samme kilde med en gang', async () => {
  const { collectFeed } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare("INSERT INTO sources (id, label) VALUES ('k', 'Kilde')").run();
  await putStation(db, 'st-a', { name: 'A', kind: 'official', source_ref: 'elements:ST90001' });
  for (const id of ['f1', 'f2', 'f3', 'f4']) {
    await putFeed(db, id, { station: '*', format: 'elements', source: 'k', url: `https://kilde-a.example.invalid/observations/v0.jsonld?sources=ST90001&referencetime=latest&x=${id}`, enabled: 1, min_s: 600, keep_raw: 0 }, FORMATS);
  }
  const later = at + 5 * 3600;
  await db.prepare("UPDATE feeds SET fails = 6, last_status = 503, next_at = ?, last_obs = ?").bind(later, at - 1200).run();
  await db.prepare("UPDATE feeds SET last_status = 429 WHERE id = 'f3'").run();
  await db.prepare("UPDATE feeds SET last_status = 401 WHERE id = 'f4'").run();
  await db.prepare("UPDATE feeds SET next_at = ? WHERE id = 'f1'").bind(at).run();
  const fetcher = async () => Response.json({ data: [{ sourceId: 'ST90001:0', referenceTime: new Date((at - 600) * 1000).toISOString(), observations: [{ elementId: 'wind_speed', value: 4, timeOffset: 'PT0H', timeResolution: 'PT10M' }] }] });
  const f1 = await db.prepare("SELECT * FROM feeds WHERE id = 'f1'").first();
  assert.equal((await collectFeed({ WX_DB: db }, f1, { fetcher, at })).kind, 'new');
  const next = Object.fromEntries((await db.prepare('SELECT id, next_at FROM feeds').all()).results.map((f) => [f.id, f.next_at]));
  // f2 (503) med en gang, f3 (429, kilden ba oss vente) og f4 (annen feil) som før
  assert.deepEqual([next.f2, next.f3, next.f4], [at, later, later]);
});
