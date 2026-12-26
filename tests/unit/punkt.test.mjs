// Sounding for et fritt punkt (fc/src/point.js). Oppdiktede svar, ingen nettverk.
import { test, beforeEach } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { cellOf, soundingAt, resetPointCache, FRESH_S } from '../../fc/src/point.js';
import { LEVELS } from '../../fc/src/thermal.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/sounding.json', import.meta.url))));

function response(start) {
  const time = [];
  for (let h = 0; h < 48; h++) time.push(new Date(start + h * 3600e3).toISOString().slice(0, 16));
  const hourly = { time };
  const surf = { temperature_2m: 15, dew_point_2m: 5, wind_speed_10m: 2, wind_direction_10m: 260, shortwave_radiation: 600, cape: 50, boundary_layer_height: 900, snow_depth: 0, cloud_cover: 20 };
  for (const [k, v] of Object.entries(surf)) hourly[k] = time.map(() => v);
  const lv = { 1000: [80, 16], 850: [1500, 6], 800: [2000, 3], 700: [3000, -4], 600: [4200, -12], 500: [5600, -22] };
  for (const p of LEVELS) {
    const [z, t] = lv[p] || [null, null];
    hourly[`temperature_${p}hPa`] = time.map(() => t);
    hourly[`dew_point_${p}hPa`] = time.map(() => (t == null ? null : t - 6));
    hourly[`wind_speed_${p}hPa`] = time.map(() => 5);
    hourly[`wind_direction_${p}hPa`] = time.map(() => 270);
    hourly[`geopotential_height_${p}hPa`] = time.map(() => z);
  }
  return { elevation: 600, hourly };
}

beforeEach(() => resetPointCache());

test('punktet rundes til ruta, og utenfor området gir null', () => {
  assert.deepEqual(cellOf(68.8035, 16.3687), { lat: 68.8, lon: 16.4 });
  assert.deepEqual(cellOf(68.826, 16.34), { lat: 68.85, lon: 16.3 });
  assert.equal(cellOf(40, 10), null);
  assert.equal(cellOf('x', 10), null);
});

test('naboer deler ett kall, høyden kommer fra svaret, og ingenting lagres utenom kvoten', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const urls = [];
  const fetcher = async (u) => { urls.push(new URL(u)); return new Response(JSON.stringify(response(Date.UTC(2026, 6, 1)))); };
  const env = { FC_DB: db }, now = Date.UTC(2026, 6, 1, 6);
  const a = await soundingAt(env, 68.8035, 16.3687, { now, fetcher });
  assert.ok(schema(a), JSON.stringify(schema.errors));
  assert.equal(a.station, null);
  assert.equal(a.elevation_m, 600);
  assert.equal(a.lat, 68.8);
  assert.equal(a.hours[0].ceiling_m, 1547);
  assert.ok(a.hours[0].levels.length >= 4);
  assert.equal(Number(urls[0].searchParams.get('latitude')), 68.8);
  assert.equal(urls[0].searchParams.get('elevation'), null, 'terrenget i ruta, ikke en gitt høyde');
  await soundingAt(env, 68.81, 16.38, { now: now + 60e3, fetcher });
  assert.equal(urls.length, 1);
  await soundingAt(env, 68.81, 16.38, { now: now + (FRESH_S + 1) * 1000, fetcher });
  assert.equal(urls.length, 2);
  const n = (await db.prepare('SELECT COUNT(*) AS n FROM fc_sounding').first()).n;
  assert.equal(n, 0);
  assert.ok((await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-thermal'").first()).v.includes('"used"'));
});

test('brukt kvote gir eldre svar eller ingen timer, og feil fra kilden gir ingen timer', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const env = { FC_DB: db, FC_THERMAL_BUDGET: '1' };
  const fetcher = async () => new Response(JSON.stringify(response(Date.UTC(2026, 6, 1))));
  const r = await soundingAt(env, 68.8, 16.4, { now: Date.UTC(2026, 6, 1, 6), fetcher });
  assert.equal(r.fresh, false);
  assert.equal(r.hours.length, 0);
  assert.ok(schema(r), JSON.stringify(schema.errors));
  const bad = await soundingAt({ FC_DB: db }, 68.8, 16.4, { now: Date.UTC(2026, 6, 1, 6), fetcher: async () => new Response('x', { status: 500 }) });
  assert.equal(bad.hours.length, 0);
  await assert.rejects(() => soundingAt({ FC_DB: db }, 68.8, 16.4, { model: 'finnes-ikke' }), RangeError);
});
