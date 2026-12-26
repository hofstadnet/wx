// Formatet «elements»: JSON med observasjoner per stasjon og referansetid. Oppdiktede stasjoner og verdier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseElements } from '../../src/formats/elements.js';
import { FORMATS } from '../../src/formats/index.js';

const elementsDoc = (t = '2026-07-15T12:00:00.000Z') => JSON.stringify({
  data: [{
    sourceId: 'ST00000:0', referenceTime: t,
    observations: [
      { elementId: 'wind_speed', value: 4.26, unit: 'm/s', timeOffset: 'PT0H' },
      { elementId: 'max(wind_speed_of_gust PT1H)', value: 9.9, unit: 'm/s', timeOffset: 'PT0H' },
      { elementId: 'max(wind_speed_of_gust PT10M)', value: 7.1, unit: 'm/s', timeOffset: 'PT0H' },
      { elementId: 'wind_from_direction', value: 225, unit: 'degrees', timeOffset: 'PT0H' },
      { elementId: 'air_temperature', value: 11.04, unit: 'degC', timeOffset: 'PT0H', level: { levelType: 'height_above_ground', value: 2 } },
      { elementId: 'relative_humidity', value: 81, unit: 'percent', timeOffset: 'PT0H' },
      { elementId: 'snow_depth', value: 0, unit: 'cm', timeOffset: 'PT0H' },
    ],
  }],
});

test('formatet har mange stasjoner i ett svar', () => {
  assert.equal(FORMATS.elements.multi, true);
  assert.equal(FORMATS.elements.parse(elementsDoc())[0].ref, 'ST00000');
});

test('én måling per tid i feltene fra kontrakten', () => {
  const [o, ...rest] = parseElements(elementsDoc());
  assert.equal(rest.length, 0);
  assert.equal(o.time, Date.UTC(2026, 6, 15, 12) / 1000);
  assert.equal(o.ref, 'ST00000');
  assert.equal(o.wind_ms, 4.3);
  assert.equal(o.gust_ms, 7.1, 'kast over 10 minutter går foran kast over en time');
  assert.equal(o.dir_deg, 225);
  assert.equal(o.temp_c, 11);
  assert.equal(o.rh_pct, 81);
  assert.equal(o.snow, undefined);
});

test('feil svar gir feil, tomt svar gir ingen målinger', () => {
  assert.throws(() => parseElements('<html>'), /ikke JSON/);
  assert.deepEqual(parseElements('{"data":[]}'), []);
});

test('observasjoner med tidsavvik eller annen oppløsning brukes ikke', () => {
  const rows = parseElements(JSON.stringify({ data: [{ sourceId: 'ST90001:0', referenceTime: '2026-12-25T05:20:00.000Z', observations: [
    { elementId: 'wind_speed', value: 3.1, timeOffset: 'PT0H', timeResolution: 'PT10M' },
    { elementId: 'air_temperature', value: 7, timeOffset: 'PT20M', timeResolution: 'PT10M' },
    { elementId: 'relative_humidity', value: 80, timeOffset: 'PT0H', timeResolution: 'PT30M' },
  ] }] }));
  assert.deepEqual(rows, [{ time: Date.UTC(2026, 11, 25, 5, 20) / 1000, ref: 'ST90001', wind_ms: 3.1 }]);
});
