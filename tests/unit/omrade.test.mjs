// Varselet for stasjonene i et kartutsnitt (fc/src/area.js). Oppdiktede steder og svar, ingen nettverk.
import { test, beforeEach } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { areaAhead, parseBbox, resetAreaCache, MAX_POINTS, FRESH_S } from '../../fc/src/area.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/area.json', import.meta.url))));

async function db(n = 3) {
  const d = await memoryD1(); await ensureSchema(d);
  for (let i = 0; i < n; i++) {
    await d.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, active, done_to, back_to, added_at) VALUES (?1, ?2, ?3, 500, 1, '2026-07-01', '2026-07-01', 0)`)
      .bind(`test-${String(i).padStart(3, '0')}`, 61 + i * 0.01, 10 + i * 0.01).run();
  }
  await d.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, active, done_to, back_to, added_at) VALUES ('langt-unna', 69, 18, 0, 1, '2026-07-01', '2026-07-01', 0)`).run();
  return d;
}
const one = (start) => {
  const time = []; for (let h = 0; h < 72; h++) time.push(new Date(start + h * 3600e3).toISOString().slice(0, 16));
  const v = (x) => time.map(() => x);
  return { hourly: { time, wind_speed_10m: v(4), wind_gusts_10m: v(7), wind_direction_10m: v(250), temperature_2m: v(12), dew_point_2m: v(4), cloud_cover_low: v(10), precipitation: v(0) } };
};

beforeEach(() => resetAreaCache());

test('utsnittet: gyldig og ikke for stort', () => {
  assert.deepEqual(parseBbox('9,60,11,62'), [9, 60, 11, 62]);
  assert.equal(parseBbox('9,60,30,62'), null);
  assert.equal(parseBbox('11,60,9,62'), null);
  assert.equal(parseBbox('x'), null);
});

test('ett kall for stedene i utsnittet, svaret holdes i minnet, og ingenting lagres', async () => {
  const d = await db();
  const urls = [];
  const start = Date.UTC(2026, 6, 1);
  const fetcher = async (u) => { const q = new URL(u).searchParams; urls.push(q); return new Response(JSON.stringify(q.get('latitude').split(',').map(() => one(start)))); };
  const now = start + 6 * 3600e3, env = { FC_DB: d };
  const a = await areaAhead(env, [9, 60, 11, 62], { now, fetcher });
  assert.ok(schema(a), JSON.stringify(schema.errors));
  assert.equal(a.points.length, 3);
  assert.equal(urls[0].get('latitude').split(',').length, 3);
  assert.equal(urls[0].get('models'), 'modell_a');
  assert.equal(a.points[0].hours[0].wind_ms, 4);
  assert.equal(a.points[0].hours[0].cloudbase_m, 1500);
  await areaAhead(env, [9, 60, 11, 62], { now: now + 60e3, fetcher });
  assert.equal(urls.length, 1);
  await areaAhead(env, [9, 60, 11, 62], { now: now + (FRESH_S + 1) * 1000, fetcher });
  assert.equal(urls.length, 2);
  assert.equal((await d.prepare('SELECT COUNT(*) AS n FROM fc_ahead').first()).n, 0);
  assert.match((await d.prepare("SELECT v FROM fc_kv WHERE k = 'quota-ahead'").first()).v, /"used":6/);
});

test('høyst MAX_POINTS steder, kvoten stopper hentingen, og ugyldig modell eller utsnitt avvises', async () => {
  const d = await db(MAX_POINTS + 5);
  const fetcher = async (u) => new Response(JSON.stringify(new URL(u).searchParams.get('latitude').split(',').map(() => one(Date.UTC(2026, 6, 1)))));
  const a = await areaAhead({ FC_DB: d }, [9, 60, 12, 62], { now: Date.UTC(2026, 6, 1, 6), fetcher });
  assert.equal(a.points.length, MAX_POINTS);
  resetAreaCache();
  const b = await areaAhead({ FC_DB: d, FC_AHEAD_BUDGET: '10' }, [9, 60, 12, 62], { now: Date.UTC(2026, 6, 1, 6), fetcher });
  assert.equal(b.points.length, 0);
  assert.ok(schema(b));
  await assert.rejects(() => areaAhead({ FC_DB: d }, [9, 60, 12, 62], { model: 'finnes-ikke' }), RangeError);
  await assert.rejects(() => areaAhead({ FC_DB: d }, [0, 50, 40, 70]), RangeError);
});
