// Formatet «measurements»: vindmålinger for én eller mange stasjoner i tre former. Oppdiktede stasjoner og id-er.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMeasurements } from '../../src/formats/measurements.js';
import { FORMATS } from '../../src/formats/index.js';

const measurementsOpen = JSON.stringify({ units: { wind: { speed: 'km/h' } }, data: [
  { stationId: 9001, dateTime: '2026-07-15T12:15:00+00:00', wind: { speed: 18, gust: 36, speedMin: 0, direction: 270 }, temperature: 12.5, humidity: 60 },
  { stationId: 9002, error: 'Battery empty!', errorCode: 'low_batt' },
  { stationId: 9003, dateTime: '2026-07-15T12:15:00+00:00', wind: { speed: 5, gust: 7, direction: 90 }, temperature: 3 },
] });

test('lista med siste verdi: km/t blir m/s, og feil per stasjon blir status', () => {
  assert.equal(FORMATS.measurements.multi, true);
  const rows = parseMeasurements(measurementsOpen);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { ref: '9001', time: Date.UTC(2026, 6, 15, 12, 15) / 1000, wind_ms: 5, gust_ms: 10, wind_min_ms: 0, dir_deg: 270, temp_c: 12.5, rh_pct: 60, pressure_hpa: null, precip_mm: null, radiation_wm2: null, battery_v: null });
  assert.deepEqual(rows.statuses, [['9002', 'low_batt']]);
  assert.throws(() => parseMeasurements('<html>'), /ikke JSON/);
});

test('siste måling og mange målinger for én stasjon: m/s og tid i UTC uten sone', () => {
  const live = parseMeasurements(JSON.stringify({ stationId: 9001, dateTime: '2026-07-15 12:19:00', wind: { speed: 4.2, gust: 6.1, min: 2, unit: 'm/s', direction: 265 }, temperature: 12 }));
  assert.deepEqual([live[0].time, live[0].wind_ms], [Date.UTC(2026, 6, 15, 12, 19) / 1000, 4.2]);
  const arch = parseMeasurements(JSON.stringify({ stationId: 9001, speedUnit: 'm/s', measurements: [
    { dateTime: '2026-07-15 12:18:00', wind: { speed: 4, gust: 6, direction: 260 } }, { dateTime: '2026-07-15 12:17:00', wind: { speed: 3.5, gust: 5, direction: 255 } }] }));
  assert.deepEqual(arch.map((r) => [r.ref, r.wind_ms]), [['9001', 4], ['9001', 3.5]]);
});

test('uten stasjons-id i svaret brukes id-en vi spurte om, og flate felt leses', () => {
  const rows = FORMATS.measurements.parse(JSON.stringify({ measurements: [{ dateTime: '2026-07-15 10:00:00', speed: 3, gust: 5, min: 1, direction: 200 }] }), { ref: '9001' });
  assert.deepEqual(rows.map((r) => [r.ref, r.wind_ms, r.gust_ms, r.wind_min_ms, r.dir_deg]), [['9001', 0.8, 1.4, 0.3, 200]]);
});

test('batterispenning og stråling', () => {
  const [o] = parseMeasurements(JSON.stringify({ stationId: 9001, dateTime: '2026-07-15 12:19:00', battery: 3.71, solarRadiation: 420,
    wind: { speed: 4, gust: 6, unit: 'm/s', direction: 200 } }));
  assert.deepEqual([o.battery_v, o.radiation_wm2], [3.71, 420]);
});
