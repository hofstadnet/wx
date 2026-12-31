// Treffsikkerheten for «Kan det passe nå?» over tid (fc/src/fitlog.js): svaret lagres kvelden før og samme morgen,
// målt vind legges til etterpå, og summene sier hvor ofte svaret traff. Oppdiktede steder.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { logTarget, logFit, checkFit, dayObs, importFitDays, fitTrack, dayOf } from '../../fc/src/fitlog.js';
import { siteFit } from '../../fc/src/sitefit.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/sitefit.json', import.meta.url))));
const SECTORS = [{ from: 200, to: 280, quality: 'good' }];
const EVENING = Date.UTC(2026, 5, 30, 16, 30); // 18:30 norsk tid 30. juni
const MORNING = Date.UTC(2026, 6, 1, 5, 23); // 07:23 norsk tid 1. juli

async function setup(now, { wind = 3 } = {}) {
  const db = await memoryD1(); await ensureSchema(db);
  const add = (id, kind, takeoff) => db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, active, done_to, back_to, added_at, site, sectors, takeoff)
    VALUES (?1, 61, 10, 500, ?2, 1, '2026-07-01', '2026-07-01', 0, 'takeoff', ?3, ?4)`).bind(id, kind, JSON.stringify(SECTORS), takeoff).run();
  await add('st-1', 'station', 'provestart');
  await add('to-nabostart', 'takeoff', 'nabostart');
  for (const id of ['st-1', 'to-nabostart']) {
    const time = [], w = [], g = [], d = [], t = [], td = [], c = [], p = [];
    for (let i = -24; i < 72; i++) {
      time.push(new Date(now - (now % 3600e3) + i * 3600e3).toISOString().slice(0, 16));
      w.push(typeof wind === 'function' ? wind(i) : wind); g.push(6); d.push(230); t.push(14); td.push(5); c.push(20); p.push(0);
    }
    await db.prepare('INSERT INTO fc_ahead (point, at, data) VALUES (?1, ?2, ?3)').bind(id, Math.floor(now / 1000) - 3 * 3600,
      JSON.stringify({ time, models: { modell_a: { w, g, d, t, td, c, p } } })).run();
  }
  return db;
}

test('svaret lagres kvelden før for i morgen og samme morgen for i dag, ellers ikke', () => {
  assert.deepEqual(logTarget(EVENING), { date: '2026-07-01', lead: 1 });
  assert.deepEqual(logTarget(MORNING), { date: '2026-07-01', lead: 0 });
  assert.equal(logTarget(Date.UTC(2026, 6, 1, 10)), null, 'midt på dagen');
  assert.equal(logTarget(Date.UTC(2026, 6, 1, 2)), null, 'om natta');
});

test('logFit bruker lagret varsel uten å hente, og lagrer hvert sted én gang per dag og ledetid', async () => {
  const db = await setup(EVENING);
  const env = { FC_DB: db };
  const fetcher = async () => { throw new Error('skal ikke hentes'); };
  const r = await logFit(env, { now: EVENING, fetcher });
  assert.equal(r.logged, 2);
  const rows = (await db.prepare('SELECT * FROM fc_fit_log ORDER BY takeoff').all()).results;
  assert.deepEqual(rows.map((x) => [x.takeoff, x.date, x.lead, x.state]), [['nabostart', '2026-07-01', 1, 'yes'], ['provestart', '2026-07-01', 1, 'yes']]);
  assert.equal(rows[0].hours, 9);
  assert.equal((await logFit(env, { now: EVENING + 3600e3, fetcher })).logged, 0, 'alt lagret');
  assert.deepEqual(await logFit(env, { now: Date.UTC(2026, 6, 1, 10) }), { skipped: 'ikke tid' });
});

test('sterk vind gir «passer trolig ikke» med grunnen', async () => {
  const db = await setup(EVENING, { wind: 12 });
  await logFit({ FC_DB: db }, { now: EVENING, fetcher: async () => new Response(null, { status: 503 }) });
  const r = await db.prepare("SELECT state, reason, yes_h FROM fc_fit_log WHERE takeoff = 'provestart'").first();
  assert.deepEqual({ ...r }, { state: 'no', reason: 'wind', yes_h: 0 });
});

// Codex F18: lagringen skulle bruke det lagrede varselet, men reserverte kvoten før det var klart at den ikke hentet
test('logFit henter aldri og bruker ikke av kvoten for varslene, også når det lagrede varselet er over en time gammelt', async () => {
  const db = await setup(EVENING);
  const r = await logFit({ FC_DB: db }, { now: EVENING });
  assert.equal(r.logged, 2);
  assert.equal(await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-ahead'").first(), null);
});

test('dayOf: ingen timer den dagen gir null, så stedet prøves igjen', () => {
  assert.equal(dayOf({ hours: [], verdict: { windows: [] } }, '2026-07-01'), null);
  assert.equal(dayOf(null, '2026-07-01'), null);
});

test('dayObs tar høyeste timesnitt og kast i de samme timene som varselet (som slutter kl. 10–18 norsk tid)', () => {
  const h = (utcHour, wind, gust) => ({ time: new Date(Date.UTC(2026, 6, 1, utcHour)).toISOString(), wind_ms: wind, gust_ms: gust });
  // 06 UTC = 08–09 norsk tid (utenfor), 08 UTC = 10–11, 15 UTC = 17–18, 16 UTC = 18–19 (utenfor)
  assert.deepEqual(dayObs([h(6, 20, 25), h(8, 4, 7), h(15, 6.04, 9), h(16, 15, 20)]), { '2026-07-01': { wind: 6, gust: 9 } });
  assert.deepEqual(dayObs([h(6, 20, 25)]), {});
  // Codex F17: varseltimen med valid kl. 10 er 09–10, og målingen 09–10 (07 UTC) er med
  assert.deepEqual(dayObs([h(7, 5, 8)]), { '2026-07-01': { wind: 5, gust: 8 } });
});

// Codex F17: en feil i oppslaget ble lagret som «ingen måling» og ble aldri sjekket igjen
test('checkFit: feiler oppslaget, blir dagene stående og prøves igjen; først etter to uker gis de opp', async () => {
  const db = await setup(EVENING);
  await logFit({ FC_DB: db }, { now: EVENING, fetcher: async () => new Response(null, { status: 503 }) });
  const down = { async hours() { throw new Error('nede'); } };
  const ok = { async hours() { return { 'st-1': [{ time: '2026-07-01T10:00:00Z', wind_ms: 9.5, gust_ms: 13 }] }; } };
  const now = Date.UTC(2026, 6, 3, 12);
  assert.deepEqual(await checkFit({ FC_DB: db, WX: down }, { now }), { days: 2, measured: 0, retry: 1 });
  const row = () => db.prepare(`SELECT checked, obs_wind FROM fc_fit_log WHERE takeoff = 'provestart'`).first();
  assert.equal((await row()).checked, 0, 'venter');
  assert.deepEqual(await checkFit({ FC_DB: db, WX: ok }, { now: now + 3600e3 }), { days: 1, measured: 1 });
  assert.deepEqual({ ...(await row()) }, { checked: 1, obs_wind: 9.5 });
  // Gitt opp etter GIVE_UP_D døgn: checked 3, og dagen telles ikke i treffsikkerheten
  const db2 = await setup(EVENING);
  await logFit({ FC_DB: db2 }, { now: EVENING, fetcher: async () => new Response(null, { status: 503 }) });
  await checkFit({ FC_DB: db2, WX: down }, { now: now + 15 * 864e5 });
  assert.equal((await db2.prepare(`SELECT checked FROM fc_fit_log WHERE takeoff = 'provestart'`).first()).checked, 3);
  assert.equal((await fitTrack(db2)).leads['1'].yes.days, 1, 'bare nabostarten (ingen stasjon) er med');
});

test('checkFit legger til målt vind på stasjonen, og steder uten stasjon får ingen måling', async () => {
  const db = await setup(EVENING);
  await logFit({ FC_DB: db }, { now: EVENING, fetcher: async () => new Response(null, { status: 503 }) });
  const calls = [];
  const WX = { async hours(ids, from, to) {
    calls.push(ids);
    return { 'st-1': [{ time: '2026-07-01T10:00:00Z', wind_ms: 9.5, gust_ms: 13 }] };
  } };
  assert.deepEqual(await checkFit({ FC_DB: db, WX }, { now: Date.UTC(2026, 6, 2, 12) }), { days: 0, measured: 0 }, 'for tidlig');
  assert.deepEqual(await checkFit({ FC_DB: db, WX }, { now: Date.UTC(2026, 6, 3, 12) }), { days: 2, measured: 1 });
  assert.deepEqual(calls, [['st-1']]);
  const rows = (await db.prepare('SELECT takeoff, checked, obs_wind, obs_gust FROM fc_fit_log ORDER BY takeoff').all()).results.map((x) => ({ ...x }));
  assert.deepEqual(rows, [{ takeoff: 'nabostart', checked: 2, obs_wind: null, obs_gust: null }, { takeoff: 'provestart', checked: 1, obs_wind: 9.5, obs_gust: 13 }]);

  // Fløyet fra Flylogg, og summene
  const now = Date.UTC(2026, 6, 3, 12);
  assert.deepEqual(await importFitDays(db, [{ takeoff: 'provestart', days: [{ date: '2026-07-01', pilots: 3 }, { date: 'x', pilots: 1 }, { date: '2026-07-02', pilots: 0 }] },
    { takeoff: '../x', days: [] }], now), { sites: 1, days: 1 });
  await assert.rejects(() => importFitDays(db, 'x', now), RangeError);
  const t = await fitTrack(db);
  assert.deepEqual(t.leads['1'].yes, { days: 2, measured: 1, windy: 1, flown: 1 });
  assert.deepEqual(t.leads['0'].yes, { days: 0, measured: 0, windy: 0, flown: 0 });
  assert.equal((await fitTrack(db, { takeoff: 'nabostart' })).leads['1'].yes.days, 1);

  // siteFit med track følger kontrakten
  const fit = await siteFit({ FC_DB: db }, 'provestart', { now: EVENING, fetcher: async () => new Response(null, { status: 503 }) });
  assert.ok(schema({ ...fit, track: t }), JSON.stringify(schema.errors));
});
