// Formatet «sensors»: gjeldende vær fra flere sensorer, med omregning fra °F, mph og inHg. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSensors } from '../../src/formats/sensors.js';
import { FORMATS } from '../../src/formats/index.js';

const at = Date.UTC(2026, 6, 15, 12, 20) / 1000;
const ts = at - 300;
const typeA = JSON.stringify({ station_id: 1, sensors: [
  { data_structure_type: 10, data: [{ ts, temp: 41, hum: 80, dew_point: 35.6, wind_speed_avg_last_10_min: 10, wind_speed_hi_last_10_min: 18, wind_dir_scalar_avg_last_10_min: 200 }] },
  { data_structure_type: 12, data: [{ ts, bar_sea_level: 29.92 }] },
] });
const typeB = JSON.stringify({ sensors: [{ data_structure_type: 2, data: [{ ts, temp_out: 32, hum_out: 90, wind_speed: 5, wind_speed_10_min_avg: 4, wind_gust_10_min: 3, wind_dir: 90, bar: 30.1 }] }] });

test('°F, mph og inHg regnes om, og sensorene slås sammen', () => {
  assert.equal(FORMATS.sensors.multi, false);
  const [o] = parseSensors(typeA);
  assert.deepEqual(o, { time: ts, temp_c: 5, dewpoint_c: 2, rh_pct: 80, wind_ms: 4.5, gust_ms: 8, dir_deg: 200, pressure_hpa: 1013.2 });
});

test('bare utesensoren teller: en nyere innesensor gjør ikke gamle verdier ferske, og innetemperaturen brukes ikke', () => {
  const doc = JSON.stringify({ sensors: [
    { data_structure_type: 12, data: [{ ts: ts + 3000, temp_in: 70, hum_in: 30, bar_sea_level: 29.5 }] },
    { data_structure_type: 21, data: [{ ts: ts + 3000, temp: 68, hum: 35 }] },
    { data_structure_type: 10, data: [{ ts, temp: 41, hum: 80, wind_speed_avg_last_10_min: 10 }] },
  ] });
  const [o] = parseSensors(doc);
  assert.equal(o.time, ts);
  assert.equal(o.temp_c, 5);
  assert.equal(o.rh_pct, 80);
  assert.equal(o.pressure_hpa, undefined, 'barometeret er målt for lenge etter');
  assert.throws(() => parseSensors(JSON.stringify({ sensors: [{ data_structure_type: 21, data: [{ ts, temp: 68 }] }] })), /mangler tid/);
});

test('andre feltnavn, og kast under snittet blir snittet', () => {
  const [o] = parseSensors(typeB);
  assert.equal(o.temp_c, 0);
  assert.equal(o.wind_ms, 1.8);
  assert.equal(o.gust_ms, 1.8);
  assert.equal(o.pressure_hpa, 1019.3);
  assert.throws(() => parseSensors('{"sensors":[{"data_structure_type":10,"data":[{}]}]}'), /mangler tid/);
  assert.throws(() => parseSensors('<html>'), /ikke JSON/);
});
