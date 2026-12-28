// Tidsvurderingen for NOTAM (public/notamtime.js): gyldighet og tidsplan. Oppdiktede NOTAM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, notamState, notamInWindow, nextStart, intervals } from '../../public/notamtime.js';

const H = 3600e3, T0 = Date.UTC(2026, 11, 28, 0);
const iso = (t) => new Date(t).toISOString();
const n = (o = {}) => ({ starts: iso(T0 - 24 * H), ends: iso(T0 + 3 * 24 * H), schedule: null, ...o });

test('tidsplanen leses bare når den er sikker', () => {
  assert.deepEqual(parseSchedule(null), { always: true });
  assert.deepEqual(parseSchedule('H24'), { always: true });
  assert.deepEqual(parseSchedule('1200-1600'), { daily: [[720, 960]] });
  assert.deepEqual(parseSchedule('DAILY 0600-1000 1400-1800'), { daily: [[360, 600], [840, 1080]] });
  assert.deepEqual(parseSchedule('DEC 28-29 0800-1500'), { dates: [{ m: 11, d: 28, ranges: [[480, 900]] }, { m: 11, d: 29, ranges: [[480, 900]] }] });
  assert.equal(parseSchedule('JAN 02 05 0900-1200').dates.length, 2);
  for (const s of ['MON-FRI 0800-1600', 'SR-SS', 'DAILY EXC SUN 0800-1600', 'DEC 0800-1500', '0800']) assert.equal(parseSchedule(s), null, s);
});

test('aktiv, kommende, utløpt og ukjent, også med pause i tidsplanen', () => {
  assert.equal(notamState(n(), T0), 'active');
  assert.equal(notamState(n({ starts: iso(T0 + 30 * H) }), T0), 'upcoming', 'aktivering i morgen er ikke aktiv nå');
  assert.equal(notamState(n({ ends: iso(T0 - H) }), T0), 'expired');
  // Aktivitet 12–16 UTC: ikke aktiv kl. 10, aktiv kl. 13, og neste start er kl. 12
  const sch = n({ schedule: '1200-1600' });
  assert.equal(notamState(sch, T0 + 10 * H), 'upcoming');
  assert.equal(notamState(sch, T0 + 13 * H), 'active');
  assert.equal(nextStart(sch, T0 + 10 * H), T0 + 12 * H);
  // Over midnatt
  assert.equal(notamState(n({ schedule: '2200-0200' }), T0 + 25 * H), 'active');
  // Siste periode er over, men gyldigheten er ikke det
  assert.equal(notamState(n({ schedule: 'DEC 28 0800-1000' }), T0 + 20 * H), 'expired');
  assert.equal(notamState(n({ schedule: 'MON-FRI 0800-1600' }), T0), 'unknown');
});

test('tidsrommet følger tidsplanen, og ukjent tidsplan regnes som hele gyldigheten', () => {
  const sch = n({ schedule: '1200-1600' });
  assert.equal(notamInWindow(sch, [T0 + 10 * H, T0 + 10 * H]), false, '«nå» kl. 10');
  assert.equal(notamInWindow(sch, [T0 + 10 * H, T0 + 58 * H]), true, 'neste 48 timer');
  assert.equal(notamInWindow(n({ starts: iso(T0 + 30 * H) }), [T0, T0]), false);
  assert.equal(notamInWindow(n({ schedule: 'MON-FRI 0800-1600' }), [T0, T0]), true);
  assert.equal(notamInWindow(n({ ends: null }), null), true);
  assert.equal(intervals(n({ ends: null, schedule: '0800-0900' }), T0, T0 + 10 * 24 * H).length, 10, 'permanent med daglig tid');
});
