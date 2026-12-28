// Driftsstatus (src/status.js): faste navn på delene av API-et, tellingen, jobbene, mål og den åpne helsesjekken.
// Oppdiktede stasjoner og adresser, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  areaOf, record, flush, recordHarvest, freshness, sampleFreshness, measure, saveJob, jobState, cleanError, slo, burning,
  health, status, dayOf, JOBS, SLOW_MS,
} from '../../src/status.js';
import { ensureSchema } from '../../src/schema.js';
import { putStation, putFeed } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { memoryD1 } from './helpers.mjs';

const at = Date.UTC(2026, 6, 15, 12, 0, 0) / 1000;

async function setup() {
  const db = await memoryD1();
  await ensureSchema(db);
  await putStation(db, 'st-a', { name: 'Testfjellet', lat: 60, lon: 10, kind: 'private' });
  await putStation(db, 'st-b', { name: 'Testdalen', lat: 60.1, lon: 10, kind: 'official' });
  await putFeed(db, 'f-a', { station: 'st-a', format: 'fields-now', url: 'https://stasjon.example.invalid/hemmelig.txt', enabled: true }, FORMATS);
  await putFeed(db, 'f-b', { station: 'st-b', format: 'fields-now', url: 'https://annen.example.invalid/b.txt', enabled: true }, FORMATS);
  return db;
}

test('delene av API-et er faste navn uten id-er', () => {
  assert.equal(areaOf('/api/v1/stations'), 'v1/stations');
  assert.equal(areaOf('/api/v1/stations/privat-hemmelig-1/observations'), 'v1/observations');
  assert.equal(areaOf('/api/v1/stations/x/hours'), 'v1/hours');
  assert.equal(areaOf('/api/token/v1/stations/x/hours'), 'token/v1/hours');
  assert.equal(areaOf('/api/mcp'), 'mcp');
  assert.equal(areaOf('/api/admin/feeds/privat-kilde/enabled'), 'admin/feeds');
  assert.equal(areaOf('/api/admin/feeds/privat-kilde/test'), 'admin/feed-test');
  assert.equal(areaOf('/api/me/tokens/abc'), 'me/tokens');
  assert.equal(areaOf('/api/ADMIN'), null);
  assert.equal(areaOf('/api/admin/<script>'), null);
  assert.equal(areaOf('/stasjoner.html'), null);
});

test('svartider og feil telles per dag og del, og avviste kall telles ikke', async () => {
  const db = await setup();
  const ms = at * 1000;
  record({ WX_DB: db }, null, '/api/v1/stations', 200, 40, ms);
  record({ WX_DB: db }, null, '/api/v1/stations', 500, SLOW_MS + 10, ms);
  record({ WX_DB: db }, null, '/api/v1/stations', 403, 5, ms);
  record({ WX_DB: db }, null, '/api/finnes-ikke', 404, 5, ms);
  record({ WX_DB: db }, null, '/api/login', 302, 5, ms);
  await flush(db);
  const { results } = await db.prepare('SELECT * FROM metrics_api').all();
  assert.equal(results.length, 1);
  assert.deepEqual({ ...results[0] }, { day: dayOf(at), area: 'v1/stations', n: 2, errors: 1, slow: 1, ms: 40 + SLOW_MS + 10, max_ms: SLOW_MS + 10, last_error: at });
});

test('innsamlingen telles per format, aldri per adresse', async () => {
  const db = await setup();
  const fmt = new Map([['f-a', 'fields-now'], ['f-b', 'fields-now']]);
  await recordHarvest(db, [{ feed: 'f-a', kind: 'new', rows: 3 }, { feed: 'f-b', kind: 'error' }, { feed: 'ukjent', kind: 'new' }], fmt, at);
  await recordHarvest(db, [{ feed: 'f-a', kind: 'same' }], fmt, at + 60);
  const r = await db.prepare('SELECT * FROM metrics_feed').first();
  assert.deepEqual({ ...r }, { day: dayOf(at), format: 'fields-now', n: 3, new: 1, same: 1, errors: 1, rows: 3 });
});

test('ferske kilder følger grensen i kontrollen, og timesmålingen summeres per dag', async () => {
  const db = await setup();
  await db.prepare(`UPDATE feeds SET last_obs = ?, period_s = 600 WHERE id = 'f-a'`).bind(at - 300).run();
  await db.prepare(`UPDATE feeds SET last_obs = ?, period_s = 600 WHERE id = 'f-b'`).bind(at - 5 * 3600).run();
  assert.deepEqual(await freshness(db, at), [{ format: 'fields-now', total: 2, fresh: 1 }]);
  await sampleFreshness(db, at);
  await sampleFreshness(db, at + 3600);
  const r = await db.prepare('SELECT * FROM metrics_fresh').first();
  assert.deepEqual({ ...r }, { day: dayOf(at), format: 'fields-now', samples: 2, total: 4, fresh: 2 });
});

test('jobbene: utfallet lagres, en feil beholder siste gang den gikk bra, og adresser tas bort', async () => {
  const db = await setup();
  await saveJob(db, 'backup', { at, ms: 1200, info: { parts: 3, date: '2026-07-15', secret: { x: 1 }, text: 'https://example.invalid/a' } });
  let row = JSON.parse((await db.prepare("SELECT v FROM app_kv WHERE k = 'job:backup'").first()).v);
  assert.deepEqual(row.info, { parts: 3, date: '2026-07-15' });
  assert.equal(jobState('backup', row, at + 60), 'ok');
  assert.equal(jobState('backup', row, at + 2 * 3600), 'late');
  const error = cleanError(new TypeError('fetch failed for https://stasjon.example.invalid/hemmelig.txt?key=1'));
  assert.ok(!error.includes('example.invalid') && !error.includes('key'));
  assert.ok(error.startsWith('TypeError: '));
  await saveJob(db, 'backup', { at: at + 600, ms: 10, error });
  row = JSON.parse((await db.prepare("SELECT v FROM app_kv WHERE k = 'job:backup'").first()).v);
  assert.equal(row.ok, at);
  assert.equal(row.fails, 1);
  assert.equal(jobState('backup', row, at + 700), 'failed');
  assert.equal(jobState('backup', null), 'never');
  assert.ok(Object.keys(JOBS).includes('harvest'));
});

test('målene og feilbudsjettet', () => {
  const day = dayOf(at);
  const [a, l, f] = slo([{ day, n: 1000, errors: 2, slow: 20 }], [{ day, total: 100, fresh: 97 }], at);
  assert.equal(a.value, 0.998);
  assert.ok(Math.abs(a.budget - 0.6) < 1e-9);
  assert.ok(l.budget < 0); // 2 % trege mot et krav på 1 %
  assert.ok(Math.abs(f.value - 0.97) < 1e-9);
  assert.equal(burning([{ day, n: 100, errors: 10, last_error: at - 60 }], at), 'burning');
  assert.equal(burning([{ day, n: 100, errors: 10, last_error: at - 20 * 60 }], at), 'burning');
  // Går over en halvtime etter siste feil, ikke etter seks timer (des. 2026)
  assert.equal(burning([{ day, n: 100, errors: 10, last_error: at - 31 * 60 }], at), 'ok');
  assert.equal(burning([{ day, n: 10000, errors: 10, last_error: at - 1800 }], at), 'ok');
  // Kort utfall: fire feil det siste kvarteret gir «burning», og det går over et kvarter etter siste feil
  assert.equal(burning([{ day, n: 10000, errors: 4, last_error: at - 60 }], at), 'burning');
  assert.equal(burning([{ day, n: 10000, errors: 4, last_error: at - 16 * 60 }], at), 'ok');
  assert.equal(burning([{ day, n: 10000, errors: 2, last_error: at - 60 }], at), 'ok');
});

test('den åpne helsesjekken gir bare tilstander, og oversikten viser ikke adressene', async () => {
  const db = await setup();
  await db.prepare(`UPDATE feeds SET last_obs = ?, period_s = 600`).bind(at - 5 * 3600).run();
  await saveJob(db, 'harvest', { at: at - 60, ms: 900, info: { n: 2 } });
  const h = await health(db, at);
  assert.deepEqual(h, { ok: false, state: 'degraded' }); // for få ferske kilder; ingen jobbnavn, tall eller tider

  await measure(db, at);
  const s = await status(db, at);
  const text = JSON.stringify(s);
  assert.ok(!text.includes('example.invalid'));
  assert.ok(!text.includes('hemmelig'));
  assert.deepEqual(s.sources.stopped.map((x) => x.feed).sort(), ['f-a', 'f-b']);
  assert.equal(s.days.at(-1).stations, 2);
  assert.equal(s.days.at(-1).feedsOn, 2);
  assert.equal(s.jobs.find((j) => j.id === 'harvest').state, 'ok');
});

test('sammendraget følger hofstadnet-status/1, uten navn eller adresser, og sendes bare med binding', async () => {
  const { readFileSync } = await import('node:fs');
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const { default: addFormats } = await import('ajv-formats');
  const { snapshot, sendStatus } = await import('../../src/status.js');
  const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true });
  addFormats(ajv);
  const valid = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/status/v1.json', import.meta.url))));

  const db = await setup();
  await db.prepare(`UPDATE feeds SET last_obs = ?, period_s = 600`).bind(at - 300).run();
  for (const id of Object.keys(JOBS)) await saveJob(db, id, { at: at - 60, ms: 10 });
  await saveJob(db, 'report', { at: at - 30, ms: 10, error: 'tidsavbrudd' });
  record({ WX_DB: db }, null, '/api/v1/stations', 200, 100, at * 1000);
  record({ WX_DB: db }, null, '/api/v1/stations', 500, 100, (at - 120) * 1000);
  await measure(db, at);
  const snap = await snapshot(db, { version: 1, at, owner: 'Eier@example.invalid' });
  assert.ok(valid(snap), JSON.stringify(valid.errors));
  assert.equal(snap.detail.events.filter((e) => e.action === 'token.create').length, 0, 'tokenene lages i Konto');
  assert.equal(snap.state, 'ok'); // sendingen som feiler, gjør ikke wx usunn
  assert.deepEqual(snap.sources, { total: 2, fresh: 2 });
  assert.equal(snap.api_24h.requests, 2);
  assert.ok(JSON.stringify(snap).length < 48 * 1024);
  // Detaljene til Avansert: dagens kall, jobbene og hendelsene, men aldri e-post eller tokennavn
  assert.equal(snap.detail.api_days.at(-1).requests, 2);
  assert.ok(snap.detail.jobs.some((j) => j.id === 'report' && j.state === 'failed' && j.error));
  assert.ok(snap.detail.events.some((e) => e.action === 'job.report' && e.kind === 'error'));
  // Feil i API-et kommer i loggen med riktig tid (last_error er lagret i sekunder)
  const apiErr = snap.detail.events.find((e) => e.action === 'api.v1/stations');
  assert.equal(apiErr?.at, new Date((at - 120) * 1000).toISOString());
  assert.equal(snap.detail.areas_7d.find((a) => a.area === 'v1/stations').last_error_at, apiErr.at);
  const text = JSON.stringify(snap);
  for (const bad of ['example.invalid', 'hemmelig', 'st-a', 'f-a', 'Testfjellet', 'fields-now']) assert.ok(!text.includes(bad), bad);

  assert.deepEqual(await sendStatus({ WX_DB: db }, { at }), { skipped: 'ingen binding' });
  const got = [];
  assert.deepEqual(await sendStatus({ WX_DB: db, STATUS: { report: async (s) => { got.push(s); return { ok: true }; } } }, { at }), { sent: true, state: 'ok' });
  // Bare en positiv kvittering er levert: avslag og tomt svar er feil i jobben
  await assert.rejects(sendStatus({ WX_DB: db, STATUS: { report: async () => ({ ok: false, error: 'kontrakt' }) } }, { at }), /avvist: kontrakt/);
  await assert.rejects(sendStatus({ WX_DB: db, STATUS: { report: async () => undefined } }, { at }), /ingen kvittering/);
  assert.equal(got[0].schema, 'hofstadnet-status/1');
  await assert.rejects(sendStatus({ WX_DB: db, STATUS: { report: () => new Promise(() => {}) } }, { at, timeoutMs: 20 }), /tidsavbrudd/);
});

test('eksemplene i hofstadnet-status/1 følger skjemaet (statussiden sjekker de samme mot mottaket)', async () => {
  const { readFileSync } = await import('node:fs');
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const { default: addFormats } = await import('ajv-formats');
  const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: true });
  addFormats(ajv);
  const schema = JSON.parse(readFileSync(new URL('../../schema/status/v1.json', import.meta.url)));
  const valid = ajv.compile(schema);
  assert.ok(schema.examples.length >= 3);
  for (const ex of schema.examples) assert.ok(valid(ex), JSON.stringify(valid.errors));
  // Alle tilstandene i skjemaet er med i et eksempel, så mottaket prøves med hver av dem
  const used = new Set(schema.examples.flatMap((e) => [e.state, ...Object.values(e.jobs), e.errors.api, e.backup?.state]));
  for (const s of [...schema.properties.state.enum, ...schema.properties.jobs.additionalProperties.enum, ...schema.properties.errors.properties.api.enum]) assert.ok(used.has(s), s);
});

test('henting bakover: ferdige av alle per del, tempo per døgn og størrelse per periode, uten stasjoner', async () => {
  const { backfillProgress, backfillPace } = await import('../../src/status.js');
  const db = await setup();
  await db.prepare("UPDATE stations SET source_ref = 'elements:T1' WHERE id = 'st-a'").run();
  await db.prepare("UPDATE stations SET source_ref = 'measurements:T2' WHERE id = 'st-b'").run();
  const ins = (st, start, stop, done, tries = 0) => db.prepare('INSERT INTO backfill (station, start, stop, done, tries) VALUES (?, ?, ?, ?, ?)').bind(st, start, stop, done, tries).run();
  await ins('st-a', '2024-01-01', '2024-01-11', 1);
  await ins('st-a', '2024-01-11', '2024-01-21', 0);
  await ins('st-a', '2024-01-21', '2024-01-31', 0, 5); // gitt opp: regnes som ferdig
  await ins('st-b', '2024-01-01', '2024-01-02', 0);
  const first = await backfillProgress(db, { at, bytesPerRow: 50 });
  assert.deepEqual(first.map((p) => [p.id, p.done, p.total, p.rows_per_unit, p.bytes_per_unit, p.per_day]),
    [['series', 2, 3, 240, 12000, null], ['archive', 0, 1, 24, 1200, null]]);
  assert.ok(!JSON.stringify(first).includes('st-a'));
  // Et døgn senere er én periode til ferdig
  await db.prepare("UPDATE backfill SET done = 1 WHERE station = 'st-a' AND start = '2024-01-11'").run();
  const next = await backfillProgress(db, { at: at + 86400 });
  assert.equal(next.find((p) => p.id === 'series').per_day, 1);
  // Uten lagret telling og før 6 timer: intet tempo, eller forrige
  assert.deepEqual(backfillPace(null, { series: 1 }, at).per_day, {});
  assert.equal(backfillPace({ at, done: { series: 1 }, per_day: { series: 3 } }, { series: 9 }, at + 3600).per_day.series, 3);
});
