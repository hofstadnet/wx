import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periodText, staleText, osloDate, accuracyUrl } from '../../public/flyvaer.js';

test('flyværet viser atskilte tidsrom hver for seg', () => {
  const two = { periods: [{ from: '2026-06-01T07:00:00Z', to: '2026-06-01T10:00:00Z' }, { from: '2026-06-01T12:00:00Z', to: '2026-06-01T16:00:00Z' }], best: [10, 18] };
  assert.equal(periodText(two), 'innenfor grensene kl. 09–12 og 14–18 (timer utenfor grensene mellom)');
  assert.equal(periodText({ periods: [{ from: '2026-01-10T09:00:00Z', to: '2026-01-10T13:00:00Z' }] }), 'innenfor grensene kl. 10–14');
  assert.equal(periodText({ periods: [], best: null }), '');
  assert.equal(periodText({ best: [12, 14] }), 'innenfor grensene kl. 11–14', 'eldre svar uten periods');
});

test('«i dag» regnes ved visning, og en gammel rapport sier fra', () => {
  assert.equal(osloDate(Date.UTC(2026, 5, 1, 22, 30)), '2026-06-02', 'etter midnatt norsk tid');
  const gen = { generated: '2026-06-01T16:00:00Z' };
  assert.match(staleText(gen, '2026-06-01', '2026-06-02', Date.UTC(2026, 5, 1, 22, 30)), /^Dagen har vært\. .*1\. juni.*historikk/);
  assert.equal(staleText(gen, '2026-06-02', '2026-06-02', Date.UTC(2026, 5, 1, 22, 30)), '');
  assert.match(staleText(gen, '2026-06-02', '2026-06-02', Date.UTC(2026, 5, 2, 6)), /kan være utdatert/);
});

test('treffsikkerheten: stasjonen, eller startstedet i Flylogg når ingen stasjon står der', () => {
  assert.equal(accuracyUrl({ station: 'test fjell', takeoff: { id: 'start-a' } }), 'api/v1/stations/test%20fjell/verify-site');
  assert.equal(accuracyUrl({ station: 'to-start-b', kind: 'takeoff', takeoff: { id: 'start-b' } }), 'api/v1/takeoffs/start-b/verify');
});
