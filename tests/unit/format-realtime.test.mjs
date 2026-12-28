// Formatet «realtime»: siste måling for én stasjon, med omregning av enheter. Oppdiktede målinger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRealtime } from '../../src/formats/realtime.js';
import { FORMATS } from '../../src/formats/index.js';

const at = 1784116800;
const doc = (data, code = 0) => JSON.stringify({ code, msg: 'success', time: String(at), data });
const v = (value, unit, t = at - 60) => ({ time: String(t), unit, value: String(value) });

test('svaret: metriske enheter brukes som de er, og °F, mph og inHg regnes om', () => {
  const [m] = parseRealtime(doc({ outdoor: { temperature: v(-3.4, '℃'), dew_point: v(-6.0, '℃'), humidity: v(81, '%') },
    wind: { wind_speed: v(4.2, 'm/s'), wind_gust: v(7.9, 'm/s'), wind_direction: v(225, 'º') }, pressure: { relative: v(1012.3, 'hPa') } }));
  assert.deepEqual(m, { time: at - 60, temp_c: -3.4, dewpoint_c: -6, rh_pct: 81, wind_ms: 4.2, gust_ms: 7.9, dir_deg: 225, pressure_hpa: 1012.3 });
  const [i] = parseRealtime(doc({ outdoor: { temperature: v(32, 'ºF') }, wind: { wind_speed: v(10, 'mph') }, pressure: { relative: v(29.92, 'inHg') } }));
  assert.deepEqual([i.temp_c, i.wind_ms, i.pressure_hpa], [0, 4.5, 1013.2]);
  assert.throws(() => parseRealtime(doc({}, 40010)), /feil fra kilden/);
  assert.deepEqual(parseRealtime(doc([])), []);
  assert.equal(FORMATS.realtime.multi, false);
});

test('ny temperatur gjør ikke gammel vind fersk: gruppene får hver sin tid', () => {
  const rows = parseRealtime(doc({ outdoor: { temperature: v(2.1, '℃', at - 60), humidity: v(70, '%', at - 60) },
    wind: { wind_speed: v(4, 'm/s', at - 3 * 3600), wind_gust: v(6, 'm/s', at - 3 * 3600), wind_direction: v(225, 'º', at - 3 * 3600) } }));
  assert.deepEqual(rows, [
    { time: at - 3 * 3600, wind_ms: 4, gust_ms: 6, dir_deg: 225 },
    { time: at - 60, temp_c: 2.1, rh_pct: 70 },
  ]);
  // Små forskjeller (innen ti minutter) er samme måling, med vindens tid
  const [one, ...rest] = parseRealtime(doc({ outdoor: { temperature: v(2.1, '℃', at - 60) }, wind: { wind_speed: v(4, 'm/s', at - 300) } }));
  assert.deepEqual([one.time, one.temp_c, one.wind_ms, rest.length], [at - 300, 2.1, 4, 0]);
});

test('nedbøren den siste timen lagres for seg og ikke som nedbør siden forrige måling', () => {
  const [m] = parseRealtime(doc({ outdoor: { temperature: v(1, '℃') }, rainfall: { hourly: v(1.2, 'mm') } }));
  assert.equal(m.precip_mm, undefined);
  assert.equal(m.precip_1h_mm, 1.2);
});

test('ny vindretning gjør ikke gammel vindstyrke og gamle kast ferske, i alle enheter', () => {
  for (const unit of ['m/s', 'km/h', 'knots']) {
    const rows = parseRealtime(doc({ wind: { wind_speed: v(3, unit, at - 7200), wind_gust: v(4, unit, at - 7200), wind_direction: v(120, 'º', at) } }));
    assert.equal(rows.length, 2, unit);
    assert.deepEqual(Object.keys(rows[1]).sort(), ['dir_deg', 'time'], 'den ferske målingen har bare retningen');
    assert.equal(rows[1].time, at);
    assert.equal(rows[0].time, at - 7200);
    assert.ok(rows[0].wind_ms > 0 && rows[0].gust_ms > 0);
  }
});
