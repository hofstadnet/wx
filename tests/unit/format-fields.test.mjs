import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFieldsNow as parseCurrent, parseFieldsHour as parseHour } from '../../src/formats/fields.js';
import { FORMATS } from '../../src/formats/index.js';
import { currentFile, hourFile } from './helpers.mjs';

test('formatene i registeret: bare timefilen trenger Last-Modified', () => {
  assert.equal(FORMATS['fields-now'].needsLastModified, false);
  assert.equal(FORMATS['fields-hour'].needsLastModified, true);
  assert.equal(FORMATS['fields-now'].multi, false);
});

test('nå-filen: enheter og lokal tid til UTC', () => {
  const [o] = parseCurrent(currentFile({ kn: 10, gustKn: 20, cbFt: 1000, h: 14, mi: 30, s: 5 }));
  assert.equal(o.time, Date.UTC(2026, 6, 15, 12, 30, 5) / 1000); // sommertid, UTC+2
  assert.equal(o.wind_ms, 5.1);
  assert.equal(o.gust_ms, 10.3);
  assert.equal(o.dir_deg, 200);
  assert.equal(o.temp_c, 4.2);
  assert.equal(o.cloudbase_m, 305);
});

test('nå-filen: vintertid og manglende verdier', () => {
  const [o] = parseCurrent(currentFile({ mo: 12, d: 25, h: 0, mi: 5, s: 0, t: -100, cbFt: 0 }));
  assert.equal(o.time, Date.UTC(2026, 11, 24, 23, 5, 0) / 1000);
  assert.equal(o.temp_c, null);
  assert.equal(o.cloudbase_m, null);
});

test('nå-filen: feil format avvises', () => {
  assert.throws(() => parseCurrent('<html>ikke funnet</html>'), /ukjent filformat/);
  assert.throws(() => parseCurrent('12345 1 2 3 !!X1!!'), /for få felt/);
  assert.throws(() => parseCurrent(currentFile().split(' ').slice(0, 150).join(' ')), /ufullstendig/); // avbrutt nedlasting
});

test('verdier utenfor rimelige grenser blir null, og en fil uten gyldige verdier er en feil', async () => {
  const { withinLimits } = await import('../../src/limits.js');
  assert.deepEqual(withinLimits({ time: 1, wind_ms: 120, temp_c: 4, rh_pct: 140 }), { time: 1, wind_ms: null, temp_c: 4, rh_pct: null });
  assert.equal(withinLimits({ time: 1, wind_ms: -3, temp_c: 99 }), null);
});

test('timefilen: 60 minutter, siste på lastMinute', () => {
  const end = Date.UTC(2026, 0, 2, 10, 0, 42) / 1000;
  const rows = parseHour(hourFile(), { lastMinute: end });
  assert.equal(rows.length, 60);
  assert.equal(rows.at(-1).time, Date.UTC(2026, 0, 2, 10, 0, 0) / 1000);
  assert.equal(rows[0].time, rows.at(-1).time - 59 * 60);
  assert.equal(rows[9].wind_ms, 4.6); // 9 knop
  assert.equal(rows[0].dir_deg, 180);
});

test('nå-filen: kast under snittet blir snittet, og felt 113 (lengre periode) brukes ikke', async () => {
  const low = parseCurrent(currentFile({ kn: 10, gustKn: 8 }))[0];
  assert.equal(low.gust_ms, low.wind_ms);
  const f = currentFile({ kn: 10, gustKn: 12 }).split(' '); f[113] = '30';
  assert.equal(parseCurrent(f.join(' '))[0].gust_ms, parseCurrent(currentFile({ kn: 10, gustKn: 12 }))[0].gust_ms);
});

test('feil hos kilden: nedre grense og Retry-After går foran taket på ventetiden', async () => {
  const { plan } = await import('../../src/schedule.js');
  const day = 86400;
  assert.ok(plan({ min_s: day, max_s: 2 * day }, { kind: 'error' }, 0).next_at >= day);
  assert.equal(plan({ min_s: 60 }, { kind: 'error', retryAfter: 3 * day }, 0).next_at, 3 * day);
});
