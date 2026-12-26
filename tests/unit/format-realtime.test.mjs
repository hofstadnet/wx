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
  assert.deepEqual(m, { time: at - 60, temp_c: -3.4, dewpoint_c: -6, rh_pct: 81, wind_ms: 4.2, gust_ms: 7.9, dir_deg: 225, pressure_hpa: 1012.3, precip_mm: null, radiation_wm2: null });
  const [i] = parseRealtime(doc({ outdoor: { temperature: v(32, 'ºF') }, wind: { wind_speed: v(10, 'mph') }, pressure: { relative: v(29.92, 'inHg') } }));
  assert.deepEqual([i.temp_c, i.wind_ms, i.pressure_hpa], [0, 4.5, 1013.2]);
  assert.throws(() => parseRealtime(doc({}, 40010)), /feil fra kilden/);
  assert.deepEqual(parseRealtime(doc([])), []);
  assert.equal(FORMATS.realtime.multi, false);
});
