// Visningen av varselet på stasjonssiden (public/detail.js): radene i grafen, spredningen og treffsikkerheten.
import { test } from 'node:test';
import './models-fixture.mjs';
import assert from 'node:assert/strict';

globalThis.window ??= { addEventListener() {} };
const { forecastRows, spread } = await import('../../public/detail.js');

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

test('treffsikkerheten per sted: beste modell, omtrent like, for lite og hvor tallene kommer fra', async () => {
  const { verdictText, basisText, accuracyRows } = await import('../../public/accuracy.js');
  const { setModelInfo } = await import('../../public/models.js');
  setModelInfo({ models: [{ id: 'modell-a', label: 'Modell A' }, { id: 'modell-b', label: 'Modell B' }, { id: 'modell-c', label: 'Modell C' }], credit: null, credit_url: null });
  const m = (model, mae, hours, enough = hours >= 100) => ({ model, hours, enough, wind: { mae, bias: 0.4, rmse: mae + 0.3, hours }, gust: null, dir: { mae: 24, hit_pct: 81, hours: hours - 10 }, temp: null });
  const d = { basis: 'on', stations: [{ id: 'st-1', name: 'Testfjell', distance_km: 0, elevation_m: 800 }], min_hours: 100, best: 'modell-b', close: [], models: [m('modell-b', 1.2, 340), m('modell-a', 1.8, 320), m('modell-c', 0.9, 40)] };
  assert.equal(verdictText(d), 'Best her: Modell B.');
  assert.match(basisText(d), /stasjonen på startstedet \(Testfjell\)/);
  const rows = accuracyRows(d);
  assert.deepEqual(rows[0].cells, ['Modell B', '1,2 m/s', '+0,4', '–', '24°', '340']);
  assert.equal(rows[0].best, true);
  assert.equal(rows[2].few, true, 'under 100 timer er grått');
  assert.match(verdictText({ ...d, best: null, close: ['modell-b', 'modell-a'] }), /^Omtrent like gode her: Modell B, Modell A/);
  assert.match(verdictText({ ...d, best: null, close: [] }), /For lite å sammenligne/);
  assert.equal(verdictText({ ...d, best: null, models: [] }), null);
  const near = { ...d, basis: 'near', stations: [{ id: 'st-2', name: 'Dalen', distance_km: 4.2, elevation_m: 120 }] };
  assert.match(basisText(near), /Ingen stasjon står på startstedet\. Tallene er fra stasjonen i nærheten: Dalen \(4,2 km, 120 moh\)/);
  assert.match(basisText({ ...near, stations: [] }), /ingen i nærheten/);
});
