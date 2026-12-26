// Termikk og sounding i varselmodulen (fc/src/thermal.js, fc/src/sounding.js). Oppdiktede steder og svar, ingen nettverk.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { analyse, profileAt, parseSounding, soundingUrl, soundingWeight, thermalHours, thermalDay, hourlyVars, LEVELS } from '../../fc/src/thermal.js';
import { sounding, checkThermal, thermalVerify, thermalRows } from '../../fc/src/sounding.js';
import { addThermal } from '../../fc/src/outlook.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const load = (n) => JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url)));
const soundingSchema = ajv.compile(load('sounding'));

// Profil: 850 hPa i 1500 m (6 °C), 800 hPa i 2000 m (3 °C), 700 hPa i 3000 m (−4 °C), 1000 hPa under bakken
const PROF = [{ p: 850, z: 1500, t: 6, td: 0, ws: 4, wd: 270 }, { p: 800, z: 2000, t: 3, td: -5, ws: 6, wd: 270 }, { p: 700, z: 3000, t: -4, td: -15, ws: 10, wd: 280 }];

test('blå termikk: toppen der boblen møter lufta, under skybasen', () => {
  const r = analyse({ t: 15, td: 5, ws: 2, wd: 260, sw: 600, snow: 0 }, PROF, 600);
  // Boblen er 6,18 °C i 1500 m (0,18 over lufta) og 1,28 i 2000 m (1,72 under): toppen ca. 1547 m
  assert.equal(r.top_m, 1547);
  assert.equal(r.base_m, 1850);
  assert.equal(r.cu, false);
  assert.equal(r.ceiling_m, 1547);
  assert.equal(r.wstar_ms, 1.6);
  assert.equal(r.lapse_c_km, 7.9);
  assert.equal(r.dir_deg, 267);
  assert.equal(r.top_wind_ms, 4);
  assert.equal(r.capped, false);
});

test('cumulus: skybasen under toppen blir taket', () => {
  const r = analyse({ t: 15, td: 12, ws: 2, wd: 260, sw: 600 }, PROF, 600);
  assert.equal(r.base_m, 975);
  assert.equal(r.cu, true);
  assert.equal(r.ceiling_m, 975);
});

test('snø demper W*, stabil luft gir topp nær bakken, og ustabil helt opp settes til øverste flate', () => {
  const dry = analyse({ t: 15, td: 5, sw: 600, snow: 0 }, PROF, 600), snow = analyse({ t: 15, td: 5, sw: 600, snow: 0.5 }, PROF, 600);
  assert.ok(snow.wstar_ms < dry.wstar_ms);
  const inv = analyse({ t: 2, td: 0, sw: 100 }, PROF, 600);
  assert.ok(inv.top_m < 700, `inversjon: ${inv.top_m}`);
  const hot = analyse({ t: 40, td: 0, sw: 900 }, PROF, 600);
  assert.equal(hot.capped, true);
  assert.equal(hot.top_m, 3000);
  assert.equal(analyse({ t: null }, PROF, 600).top_m, null);
  assert.equal(analyse({ t: 10 }, PROF, null).top_m, null);
});

/** Svar fra leverandøren for tre døgn fra start (UTC-timer). */
function response(start, { t = 15, td = 5 } = {}) {
  const time = [];
  for (let h = 0; h < 72; h++) time.push(new Date(start + h * 3600e3).toISOString().slice(0, 16));
  const hourly = { time };
  const surf = { temperature_2m: t, dew_point_2m: td, wind_speed_10m: 2, wind_direction_10m: 260, shortwave_radiation: 600, cape: 50, boundary_layer_height: 900, snow_depth: 0, cloud_cover: 20 };
  for (const [k, v] of Object.entries(surf)) hourly[k] = time.map(() => v);
  const lv = { 1000: [80, 16], 850: [1500, 6], 800: [2000, 3], 700: [3000, -4], 600: [4200, -12], 500: [5600, -22] };
  for (const p of LEVELS) {
    const [z, tt] = lv[p] || [null, null];
    hourly[`temperature_${p}hPa`] = time.map(() => tt);
    hourly[`dew_point_${p}hPa`] = time.map(() => (tt == null ? null : tt - 6));
    hourly[`wind_speed_${p}hPa`] = time.map(() => 5);
    hourly[`wind_direction_${p}hPa`] = time.map(() => 270);
    hourly[`geopotential_height_${p}hPa`] = time.map(() => z);
  }
  return { hourly };
}

test('adressen, kvoten og tolkningen av svaret', () => {
  const u = new URL(soundingUrl({ lat: 61.12345, lon: 10.5, elevation_m: 612.4 }, 'modell-a'));
  assert.equal(u.hostname, 'forecast.example.invalid');
  assert.equal(u.searchParams.get('models'), 'modell_a');
  assert.equal(u.searchParams.get('elevation'), '612');
  assert.ok(u.searchParams.get('hourly').includes('geopotential_height_850hPa'));
  const past = new URL(soundingUrl({ lat: 61, lon: 10 }, 'modell-c', { date: '2025-06-01' }));
  assert.equal(past.hostname, 'past.example.invalid');
  assert.equal(past.searchParams.get('start_date'), '2025-06-01');
  assert.equal(soundingWeight(), Math.ceil(hourlyVars().length / 10));
  const d = parseSounding(response(Date.UTC(2026, 6, 1)));
  assert.equal(d.time.length, 51, '17 timer per døgn');
  assert.equal(d.time[0], '2026-07-01T04:00:00Z');
  assert.equal(d.l[1000].z[0], 80);
  assert.equal(profileAt(d, 0, 600).map((x) => x.p).join(), '850,800,700,600,500');
  assert.equal(parseSounding({ hourly: { time: [] } }), null);
});

test('timene følger kontrakten og tar bare med timer etter hentingen', () => {
  const at = Date.UTC(2026, 6, 1, 10) / 1000;
  const d = parseSounding(response(Date.UTC(2026, 6, 1)));
  const h = thermalHours({ id: 'test-1', lat: 61, lon: 10, elevation_m: 600 }, 'modell-a', d, at, { levels: true });
  assert.equal(h[0].valid, '2026-07-01T11:00:00Z');
  assert.equal(h[0].lead_d, 0);
  const full = { station: 'test-1', name: 'Test', lat: 61, lon: 10, elevation_m: 600, model: 'modell-a', models: ['modell-a'], issued: '2026-07-01T10:00:00Z', past: false, hours: h };
  assert.ok(soundingSchema(full), JSON.stringify(soundingSchema.errors));
  const day = thermalDay(h.slice(0, 5), 600, (v) => +v.slice(11, 13) + 2);
  assert.equal(day.ceiling_m, 1547);
  assert.equal(day.hours_up, 5);
  assert.equal(day.at, 13);
});

const point = async () => {
  const db = await memoryD1(); await ensureSchema(db);
  await db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, active, done_to, back_to, added_at, name, site, sectors)
    VALUES ('test-1', 61, 10, 600, 1, '2026-07-01', '2026-07-01', 0, 'Testfjellet', 'takeoff', '[{"from":200,"to":280}]'),
           ('test-av', 61, 10, 600, 0, '2026-07-01', '2026-07-01', 0, 'Av', null, null)`).run();
  return db;
};

test('soundingen lagres, hentes ikke på nytt mens den er fersk, og gir eldre varsel når kvoten er brukt', async () => {
  const db = await point();
  let calls = 0;
  const fetcher = async () => { calls++; return new Response(JSON.stringify(response(Date.UTC(2026, 6, 1)))); };
  const now = Date.UTC(2026, 6, 1, 6);
  const env = { FC_DB: db };
  const a = await sounding(env, 'test-1', { now, fetcher });
  assert.ok(soundingSchema(a), JSON.stringify(soundingSchema.errors));
  assert.equal(a.name, 'Testfjellet');
  assert.equal(a.fresh, true);
  assert.ok(a.hours[0].levels.length >= 4);
  await sounding(env, 'test-1', { now: now + 3600e3, fetcher });
  assert.equal(calls, 1);
  const rows = await thermalRows(db, 'test-1', '2026-07-01', '2026-07-03');
  assert.ok(rows.length > 40);
  assert.equal(rows[0].ceiling_m, 1547);
  // Ny henting senere skriver ikke om radene med samme ledetid
  await db.prepare("UPDATE fc_thermal SET ceiling_m = 1 WHERE valid = '2026-07-01T12:00:00Z'").run();
  await sounding(env, 'test-1', { now: now + 4 * 3600e3, fetcher });
  assert.equal((await db.prepare("SELECT ceiling_m FROM fc_thermal WHERE valid = '2026-07-01T12:00:00Z'").first()).ceiling_m, 1);
  // Kvoten brukt: forrige varsel, merket som ikke ferskt
  const tight = await sounding({ FC_DB: db, FC_THERMAL_BUDGET: '1' }, 'test-1', { now: now + 8 * 3600e3, fetcher });
  assert.equal(tight.fresh, false);
  assert.ok(tight.hours.length > 0);
  // Ukjente og avslåtte steder, ukjent modell og datoer utenfor arkivet
  assert.equal(await sounding(env, 'test-av', { now, fetcher }), null);
  await assert.rejects(sounding(env, 'test-1', { model: 'ukjent', now, fetcher }), RangeError);
  await assert.rejects(sounding(env, 'test-1', { date: '2026-07-01', now, fetcher }), RangeError);
  await assert.rejects(sounding(env, 'test-1', { date: '2019-01-01', now, fetcher }), RangeError);
});

test('en dag fra arkivet hentes én gang og har ingen utstedelsestid', async () => {
  const db = await point();
  let calls = 0;
  const fetcher = async (u) => { calls++; assert.ok(String(u).startsWith('https://past.example.invalid/')); return new Response(JSON.stringify(response(Date.UTC(2025, 5, 1)))); };
  const env = { FC_DB: db }, now = Date.UTC(2026, 6, 1, 6);
  const a = await sounding(env, 'test-1', { date: '2025-06-01', model: 'modell-c', now, fetcher });
  assert.equal(a.past, true);
  assert.equal(a.hours[0].issued, null);
  await sounding(env, 'test-1', { date: '2025-06-01', model: 'modell-c', now: now + 864e5 * 30, fetcher });
  assert.equal(calls, 1);
});

test('skybasen i varselet sammenlignes med den målte når timen er over, bare i dagslys', async () => {
  const db = await point();
  const env = { FC_DB: db, WX: { lapse: async (lat, lon, at) => ({ time: at, base_m: 1750, lapse_c_per_km: 8.4 }) } };
  await sounding(env, 'test-1', { now: Date.UTC(2026, 6, 1, 3), fetcher: async () => new Response(JSON.stringify(response(Date.UTC(2026, 6, 1)))) });
  const r = await checkThermal(env, { now: Date.UTC(2026, 6, 1, 18) });
  assert.ok(r.asked > 0 && r.found === r.asked);
  const v = await thermalVerify(db, 'test-1', '2026-01-01');
  assert.equal(v[0].model, 'modell-a');
  assert.equal(v[0].base_bias_m, 100, 'varslet 1850, målt 1750');
  assert.equal(v[0].lapse_bias, -0.5);
  // Timer før 10 norsk tid er ikke sjekket mot målinger
  const early = await db.prepare("SELECT checked FROM fc_thermal WHERE valid = '2026-07-01T05:00:00Z'").first();
  assert.equal(early.checked, 3);
  // Uten wx gjøres ingenting
  assert.deepEqual(await checkThermal({ FC_DB: db }), { skipped: 'no-wx' });
});

test('flyværet får termikken for dagen, og null når den ikke kan hentes', async () => {
  const db = await point();
  const now = Date.UTC(2026, 6, 1, 4);
  const days = [{ date: '2026-07-01' }, { date: '2026-07-02' }];
  await addThermal({ FC_DB: db }, { id: 'test-1', lat: 61, lon: 10, elevation_m: 600 }, days,
    { now, fetcher: async () => new Response(JSON.stringify(response(Date.UTC(2026, 6, 1)))) });
  assert.equal(days[0].thermal.ceiling_m, 1547);
  assert.equal(days[0].thermal.model, 'modell-a');
  assert.ok(days[0].thermal.at >= 10 && days[0].thermal.at <= 18);
  const none = [{ date: '2026-07-01' }];
  const db2 = await point();
  await addThermal({ FC_DB: db2 }, { id: 'test-1', lat: 61, lon: 10, elevation_m: 600 }, none, { now, fetcher: async () => new Response('x', { status: 500 }) });
  assert.equal(none[0].thermal, null);
});
