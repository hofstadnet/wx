// Formatet «latest-values»: siste verdi per parameter for alle stasjonene i ett kall. Oppdiktede stasjoner og verdier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLatestValues } from '../../src/formats/latestvalues.js';
import { FORMATS } from '../../src/formats/index.js';

const at = 1784116800;
const iso = (s) => new Date(s * 1000).toISOString().replace('.000Z', '+00:00');
const val = (value, unit, t = at - 120) => ({ value, unit, time: iso(t), intervalMinutes: 10 });
const st = (slug, values, extra = {}) => ({ slug, name: `Testfjell ${slug}`, elevation: 1200, latitude: 67.5, longitude: 18.2, values, ...extra });
const doc = (stations) => JSON.stringify({ customer: 'x', formatVersion: 1, stations });

test('formatet i registeret: mange stasjoner', () => {
  assert.equal(FORMATS['latest-values'].multi, true);
});

test('svaret: én måling per stasjon, enhetene sjekket, og vind fra fastfrosset måler utelatt', () => {
  const rows = parseLatestValues(doc([
    st('fjell-a', { temperature: val(-7.44, '°C'), humidity: val(95.6, '%'), wind_speed: val(4.26, 'm/s'), wind_gust: val(7.1, 'm/s'),
      wind_direction: val(359.6, '°'), battery_voltage: val(12.04, 'V'), snow_depth: val(30, 'mm') }),
    st('fjell-b', { temperature: val(-3, '°C'), wind_speed: val(0, 'm/s') }, { windSensorStuck: true }),
    st('fjell-c', { temperature: val(-3, '°C', at - 7200), wind_speed: val(2, 'm/s') }),
    { slug: 'Ugyldig/id', latitude: 1, longitude: 1, values: {} },
  ]));
  assert.equal(rows.stations.length, 3);
  assert.deepEqual(rows.stations[0], { ref: 'fjell-a', name: 'Testfjell fjell-a', lat: 67.5, lon: 18.2, masl: 1200 });
  assert.deepEqual(rows[0], { ref: 'fjell-a', time: at - 120, temp_c: -7.4, rh_pct: 95.6, wind_ms: 4.3, gust_ms: 7.1, dir_deg: 0, battery_v: 12 });
  assert.deepEqual(rows[1], { ref: 'fjell-b', time: at - 120, temp_c: -3 });
  assert.deepEqual(rows[2], { ref: 'fjell-c', time: at - 120, wind_ms: 2 });
  assert.throws(() => parseLatestValues('<html>'), /ikke JSON/);
  assert.throws(() => parseLatestValues('{}'), /ukjent filformat/);
});
