// «Kan det passe nå?» per startsted (fc/src/sitefit.js): samme regel som Flyvær, timene de neste to døgnene og svaret.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { fitHours, verdictOf, siteFit, stateOf, SPAN_H } from '../../fc/src/sitefit.js';
import { rateSite } from '../../fc/src/outlook.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/sitefit.json', import.meta.url))));

const SITE = { lat: 61, lon: 10, sectors: [{ from: 200, to: 280, quality: 'good' }, { from: 280, to: 320, quality: 'marginal' }], elevation_m: 500 };
const NOW = Date.UTC(2026, 6, 1, 4); // 06 norsk tid, sommer
const val = (x, h, m) => (typeof x === 'function' ? x(h, m) : x);
/** Timer fra now og 60 timer fram for modellene, i kontraktformatet fra ahead. */
function hoursOf(now, { wind = 3, gust = 6, dir = 240, rain = 0, models = ['modell-a', 'modell-b'] } = {}) {
  const out = [];
  for (let i = 0; i < 60; i++) {
    const t = now - (now % 3600e3) + i * 3600e3, h = new Date(t).getUTCHours();
    for (const m of models) out.push({ model: m, valid: new Date(t).toISOString().replace('.000Z', 'Z'), wind_ms: val(wind, h, m), gust_ms: val(gust, h, m),
      dir_deg: val(dir, h, m), precip_mm: val(rain, h, m), cloudbase_m: 1800 });
  }
  return out;
}

test('timene er bare dagslys mellom 10 og 18 norsk tid de neste to døgnene, og kan passe når alt er innenfor', () => {
  const list = fitHours(SITE, hoursOf(NOW), {}, NOW);
  assert.equal(list.length, 18, '9 timer i to dager');
  assert.ok(list.every((h) => h.state === 'yes' && h.share === 1 && h.why === null && h.models === 2));
  assert.ok(Date.parse(list.at(-1).valid) <= NOW + SPAN_H * 3600e3);
  const v = verdictOf(list);
  assert.equal(v.state, 'yes');
  assert.equal(v.from, '2026-07-01T07:00:00Z', 'timen som slutter kl. 10 norsk tid');
  assert.equal(v.windows.length, 2);
});

test('vind utenfor retningene: passer trolig ikke, med grunnen', () => {
  // 4 m/s: over grensen for svak vind fra feil kant (LIMITS.LIGHT_MS)
  const v = verdictOf(fitHours(SITE, hoursOf(NOW, { dir: 90, wind: 4 }), {}, NOW));
  assert.equal(v.state, 'no');
  assert.equal(v.reason, 'dir');
  assert.deepEqual(v.windows, []);
});

test('svak vind fra feil kant: «kan være vanskelig» med retningen som grunn, aldri «kan passe» (beslutning 0024)', () => {
  const v = verdictOf(fitHours(SITE, hoursOf(NOW, { dir: 90, wind: 1.5, gust: 3 }), {}, NOW));
  assert.equal(v.state, 'maybe');
  assert.equal(v.reason, 'dir');
  assert.equal(verdictOf(fitHours(SITE, hoursOf(NOW, { dir: 90, wind: 3.5, gust: 5 }), {}, NOW)).state, 'no');
});

test('gul sektor eller kast mellom 8 og 10 gir «kan være vanskelig», over 10 stopper', () => {
  assert.equal(verdictOf(fitHours(SITE, hoursOf(NOW, { dir: 300 }), {}, NOW)).state, 'maybe');
  const g = verdictOf(fitHours(SITE, hoursOf(NOW, { gust: 9 }), {}, NOW));
  assert.equal(g.state, 'maybe');
  assert.equal(g.reason, 'gust');
  assert.equal(verdictOf(fitHours(SITE, hoursOf(NOW, { gust: 11 }), {}, NOW)).state, 'no');
  // Kast 5,5 over snittet er innenfor, 6,5 stopper
  assert.equal(verdictOf(fitHours(SITE, hoursOf(NOW, { wind: 2, gust: 7.5 }), {}, NOW)).state, 'yes');
  assert.equal(verdictOf(fitHours(SITE, hoursOf(NOW, { wind: 1, gust: 7.5 }), {}, NOW)).state, 'no');
});

test('modellene uenige: halvparten gir «kan være vanskelig»', () => {
  const list = fitHours(SITE, hoursOf(NOW, { wind: (h, m) => (m === 'modell-a' ? 9 : 3) }), {}, NOW);
  assert.ok(list.every((h) => h.share === 0.5 && h.state === 'maybe' && h.why === 'wind'));
  assert.equal(verdictOf(list).state, 'maybe');
});

test('to timer som passer er for lite til «kan passe»', () => {
  const ok = (h) => (h === 11 || h === 12 ? 240 : 90); // 13 og 14 norsk tid
  const v = verdictOf(fitHours(SITE, hoursOf(NOW, { dir: ok, wind: 4 }), {}, NOW));
  assert.equal(v.state, 'maybe');
  assert.equal(v.windows[0].from, '2026-07-01T10:00:00Z');
  assert.equal(v.windows[0].to, '2026-07-01T12:00:00Z');
  assert.equal(v.reason, 'dir');
});

// Codex F03: 09–10 og 13–14 usikre, 10–13 kan passe. Før ble hele 09–14 meldt som «kan passe» (e-post og varsel).
test('tidsrommet som kan passe, er bare timene som kan passe; timene rundt står for seg', () => {
  const st = ['maybe', 'yes', 'yes', 'yes', 'maybe'];
  const list = st.map((state, i) => ({ valid: `2026-07-01T${String(10 + i).padStart(2, '0')}:00:00Z`, state, why: state === 'yes' ? null : 'gust' }));
  const v = verdictOf(list);
  assert.deepEqual([v.state, v.from, v.to, v.reason], ['yes', '2026-07-01T10:00:00Z', '2026-07-01T13:00:00Z', 'gust']);
  assert.deepEqual(v.windows, [
    { from: '2026-07-01T09:00:00Z', to: '2026-07-01T10:00:00Z', state: 'maybe' },
    { from: '2026-07-01T10:00:00Z', to: '2026-07-01T13:00:00Z', state: 'yes' },
    { from: '2026-07-01T13:00:00Z', to: '2026-07-01T14:00:00Z', state: 'maybe' },
  ]);
});

test('timer som har vært og mørke timer er ute; ingen timer gir «dark»', () => {
  const late = Date.UTC(2026, 6, 1, 15, 30);
  assert.ok(fitHours(SITE, hoursOf(late - 12 * 3600e3), {}, late).every((h) => Date.parse(h.valid) > late));
  const polar = { ...SITE, lat: 78.2, lon: 15.6 }, dec = Date.UTC(2026, 11, 20, 4);
  const v = verdictOf(fitHours(polar, hoursOf(dec), {}, dec));
  assert.deepEqual([v.state, v.reason], ['no', 'dark']);
});

test('samme timer som Flyvær: dagen kan passe begge steder eller ingen', () => {
  for (const o of [{}, { dir: 90 }, { gust: 11 }, { wind: (h, m) => (m === 'modell-a' ? 9 : 3) }]) {
    const hs = hoursOf(NOW, o);
    const day = rateSite(SITE, hs, {}, NOW)[0];
    const today = fitHours(SITE, hs, {}, NOW).filter((h) => h.valid.startsWith('2026-07-01'));
    assert.equal(day.periods.length > 0, today.some((h) => h.state !== 'no'), JSON.stringify(o));
  }
});

test('rettingen for kjent feil gjør bare vurderingen strengere', () => {
  const hs = hoursOf(NOW, { gust: 7.5 });
  assert.equal(verdictOf(fitHours(SITE, hs, { 'modell-a': { 0: { gust: -1 } }, 'modell-b': { 0: { gust: -1 } } }, NOW)).windows[0].state, 'maybe');
  assert.equal(verdictOf(fitHours(SITE, hs, { 'modell-a': { 0: { gust: 3 } } }, NOW)).state, 'yes');
});

test('stateOf: grensene', () => {
  assert.deepEqual([1, 0.6, 0.59, 0.3, 0.29, 0].map(stateOf), ['yes', 'yes', 'maybe', 'maybe', 'no', 'no']);
});

test('siteFit for et startsted følger kontrakten, og ukjente steder gir null', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const now = Date.UTC(2026, 6, 1, 4);
  await db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, active, done_to, back_to, added_at, site, sectors, takeoff, takeoff_name)
    VALUES ('to-provestart', 61, 10, 500, 'takeoff', 1, '2026-07-01', '2026-07-01', 0, 'takeoff', ?1, 'provestart', 'Prøvestart')`).bind(JSON.stringify(SITE.sectors)).run();
  const time = [], w = [], g = [], d = [], t = [], td = [], c = [], p = [];
  for (let i = -24; i < 72; i++) { time.push(new Date(now + i * 3600e3).toISOString().slice(0, 16)); w.push(3); g.push(6); d.push(230); t.push(14); td.push(5); c.push(20); p.push(0); }
  await db.prepare('INSERT INTO fc_ahead (point, at, data) VALUES (?1, ?2, ?3)').bind('to-provestart', Math.floor(now / 1000) - 60,
    JSON.stringify({ time, models: { modell_a: { w, g, d, t, td, c, p } } })).run();
  const env = { FC_DB: db };
  const r = await siteFit(env, 'provestart', { now, fetcher: async () => { throw new Error('skal ikke hentes'); } });
  assert.ok(schema(r), JSON.stringify(schema.errors));
  assert.equal(r.verdict.state, 'yes');
  assert.equal(r.hours.length, 18);
  assert.equal(await siteFit(env, 'ukjent', { now }), null);
  await assert.rejects(() => siteFit(env, '../x', { now }), RangeError);
  assert.ok(schema({ ...r, hours: [], verdict: verdictOf([]) }), 'tomt svar');
});

test('fitAt: et eget startsted får varselet fra nærmeste punkt og retningene fra stedet', async () => {
  const { fitAt, cleanSectors } = await import('../../fc/src/sitefit.js');
  const db = await memoryD1(); await ensureSchema(db);
  const now = Date.UTC(2026, 6, 1, 4);
  await db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, active, done_to, back_to, added_at)
    VALUES ('st-naer', 61.02, 10, 300, 'station', 1, '2026-07-01', '2026-07-01', 0)`).run();
  const time = [], w = [], g = [], d = [], t = [], td = [], c = [], p = [];
  for (let i = -24; i < 72; i++) { time.push(new Date(now + i * 3600e3).toISOString().slice(0, 16)); w.push(4); g.push(6); d.push(40); t.push(14); td.push(5); c.push(20); p.push(0); }
  await db.prepare('INSERT INTO fc_ahead (point, at, data) VALUES (?1, ?2, ?3)').bind('st-naer', Math.floor(now / 1000) - 60,
    JSON.stringify({ time, models: { modell_a: { w, g, d, t, td, c, p } } })).run();
  const env = { FC_DB: db }, fetcher = async () => { throw new Error('skal ikke hentes'); };
  const ne = await fitAt(env, { lat: 61, lon: 10, elevation_m: 600, sectors: [{ from: 0, to: 90 }] }, { now, fetcher });
  assert.ok(schema(ne), JSON.stringify(schema.errors));
  assert.equal(ne.takeoff, null);
  assert.equal(ne.near_km, 2.2);
  assert.equal(ne.elevation_m, 600);
  assert.equal(ne.verdict.state, 'yes', 'vind fra NØ passer retningen NØ');
  const sw = await fitAt(env, { lat: 61, lon: 10, sectors: [{ from: 180, to: 270 }] }, { now, fetcher });
  assert.equal(sw.verdict.state, 'no');
  assert.equal(sw.verdict.reason, 'dir');
  assert.equal(await fitAt(env, { lat: 62, lon: 10, sectors: [{ from: 0, to: 90 }] }, { now, fetcher }), null, 'ingen punkter innen 10 km');
  await assert.rejects(() => fitAt(env, { lat: 61, lon: 10, sectors: [] }, { now }), RangeError);
  await assert.rejects(() => fitAt(env, { lat: 'x', lon: 10, sectors: [{ from: 0, to: 90 }] }, { now }), RangeError);
  assert.equal(cleanSectors([{ from: 0, to: 400 }]), null);
  assert.deepEqual(cleanSectors([{ from: 10.4, to: 50, quality: 'x' }]), [{ from: 10, to: 50, quality: 'good' }]);
});

test('sitesNow: mange steder fra lagret varsel, uten henting, og timen som kommer', async () => {
  const { sitesNow } = await import('../../fc/src/sitefit.js');
  const nowSchema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/sitesnow.json', import.meta.url))));
  const db = await memoryD1(); await ensureSchema(db);
  const now = Date.UTC(2026, 6, 1, 8);
  for (const id of ['provestart', 'utenvarsel']) {
    await db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, active, done_to, back_to, added_at, site, sectors, takeoff, takeoff_name)
      VALUES (?1, 61, 10, 500, 'takeoff', 1, '2026-07-01', '2026-07-01', 0, 'takeoff', ?2, ?3, 'Prøvestart')`).bind('to-' + id, JSON.stringify(SITE.sectors), id).run();
  }
  const time = [], w = [], g = [], d = [], t = [], td = [], c = [], p = [];
  for (let i = -24; i < 72; i++) { time.push(new Date(now + i * 3600e3).toISOString().slice(0, 16)); w.push(3); g.push(6); d.push(230); t.push(14); td.push(5); c.push(20); p.push(0); }
  // Lagret for tre timer siden: eldre enn en time, men brukes uten å hente på nytt
  await db.prepare('INSERT INTO fc_ahead (point, at, data) VALUES (?1, ?2, ?3)').bind('to-provestart', Math.floor(now / 1000) - 3 * 3600,
    JSON.stringify({ time, models: { modell_a: { w, g, d, t, td, c, p } } })).run();
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('skal ikke hentes'); };
  try {
    const r = await sitesNow({ FC_DB: db }, ['provestart', 'utenvarsel', 'ukjent', '../x'], { now });
    assert.ok(nowSchema(r), JSON.stringify(nowSchema.errors));
    assert.deepEqual(r.sites.map((x) => [x.takeoff, x.now, x.state]), [['provestart', 'yes', 'yes']]);
    // Om natta er timen som kommer ikke en flytime
    const night = await sitesNow({ FC_DB: db }, ['provestart'], { now: Date.UTC(2026, 6, 1, 0) });
    assert.equal(night.sites[0]?.now, 'dark');
  } finally { globalThis.fetch = orig; }
});
