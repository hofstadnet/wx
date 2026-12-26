// Visningen av varselet på stasjonssiden (public/detail.js): radene i grafen, spredningen og treffsikkerheten.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';

globalThis.window ??= { addEventListener() {} };
const { forecastRows, spread, verifyRows } = await import('../../public/detail.js');

const NOW = Date.UTC(2026, 6, 30, 12);
const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const fc = [];
for (let h = -24; h <= 72; h++) for (const [model, w] of [['modell-b', 4], ['modell-a', 6]]) {
  fc.push({ model, valid: iso(NOW + h * 36e5), wind_ms: w, gust_ms: w + 3, dir_deg: model === 'modell-a' ? 200 : 250 });
}
const hours = [{ time: iso(NOW - 2 * 36e5), wind_ms: 5 }, { time: iso(NOW - 30 * 36e5), wind_ms: 9 }];

test('grafen har målt vind til nå og varselet fra 12 timer før til 48 timer fram', () => {
  const rows = forecastRows(fc, hours, NOW);
  assert.equal(rows[0].time, new Date(NOW - 12 * 36e5).toISOString());
  assert.equal(rows[rows.length - 1].time, new Date(NOW + 48 * 36e5).toISOString());
  const m = rows.find((r) => r.wind_ms != null);
  assert.equal(m.time, new Date(NOW - 36e5).toISOString(), 'timen vises ved slutten');
  assert.equal(m['fc_modell-a'], 6);
});

test('spredningen viser laveste og høyeste modell hver tredje time neste døgn', () => {
  const s = spread(fc, NOW);
  assert.equal(s.length, 8);
  assert.deepEqual(s[0].wind, [4, 6]);
  assert.deepEqual(s[0].gust, [7, 9]);
  assert.deepEqual(s[0].dirs.length, 2);
  // Den samlede modellen er regnet av de andre og teller ikke i spredningen
  const withBlend = [...fc, ...fc.filter((h) => h.model === 'modell-a').map((h) => ({ ...h, model: 'samlet', wind_ms: 20 }))];
  assert.deepEqual(spread(withBlend, NOW)[0].wind, [4, 6]);
  assert.equal(spread(withBlend, NOW)[0].n, s[0].n);
});

test('treffsikkerheten: ledetid 1, best på vind først', () => {
  const v = (model, vr, mae, lead = 1) => ({ model, var: vr, lead_d: lead, mae, bias: 0.2, n: 50, hit_pct: vr === 'dir' ? 70 : null });
  const r = verifyRows([v('modell-c', 'wind', 2.1), v('modell-a', 'wind', 1.2), v('modell-a', 'dir', 30), v('modell-a', 'wind', 0.5, 0), v('modell-e', 'gust', 1)]);
  assert.deepEqual(r.map((x) => x.model), ['modell-a', 'modell-c']);
  assert.equal(r[0].dir.hit_pct, 70);
});
