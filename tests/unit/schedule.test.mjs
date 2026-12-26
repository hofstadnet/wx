import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, MAX_ERROR_WAIT } from '../../src/schedule.js';

const base = { min_s: 60, max_s: 3600, period_s: null, last_obs: null, misses: 0, fails: 0 };

test('første måling: neste henting etter nedre grense', () => {
  const r = plan(base, { kind: 'new', obsTime: 1000 }, 1010);
  assert.equal(r.last_obs, 1000);
  assert.equal(r.period_s, null);
  assert.ok(r.next_at >= 1070);
});

// Simulerer en stasjon som får ny måling hver P sekunder, og innsamleren som henter når plan sier.
function simulate(P, feed, hours = 12) {
  let f = { ...feed }, now = 0, calls = 0;
  while (now < hours * 3600) {
    const last = Math.floor(now / P) * P;
    const r = last > (f.last_obs ?? -1) ? { kind: 'new', obsTime: last } : { kind: 'same' };
    f = { ...f, ...plan(f, r, now) };
    calls++;
    // Cron går hvert minutt, så hentingen skjer ved neste hele minutt etter next_at, litt ut i minuttet
    now = Math.ceil(f.next_at / 60) * 60 + 12;
  }
  return { f, calls };
}

test('lærer takten fra tidsstemplene, også når stasjonen er raskere enn nedre grense', () => {
  const ten = simulate(600, { ...base, min_s: 60, max_s: 3600 });
  assert.ok(Math.abs(ten.f.period_s - 600) < 30, `period ${ten.f.period_s}`);
  assert.ok(ten.calls < 12 * 6 * 1.7, `kall ${ten.calls}`);
  // Ny måling hvert minutt, nedre grense fem minutter: hentes hvert femte minutt, ikke sjeldnere
  const fast = simulate(60, { ...base, min_s: 300, max_s: 1800 });
  assert.ok(fast.f.period_s <= 330, `period ${fast.f.period_s}`);
  assert.ok(fast.calls >= 12 * 10 * 0.95, `kall ${fast.calls}`);
});

test('hentet for sjelden: gapet deles, takten blir ikke treg', () => {
  const f = { ...base, period_s: 120, last_obs: 1000 };
  const r = plan(f, { kind: 'new', obsTime: 1000 + 600 }, 1700);
  assert.ok(r.period_s <= 125, `period ${r.period_s}`);
});

test('nedre grense går foran takten', () => {
  const f = { ...base, min_s: 300, last_obs: 1000 };
  const r = plan(f, { kind: 'new', obsTime: 1060 }, 1065);
  assert.equal(r.period_s, 300);
  assert.ok(r.next_at - 1065 >= 300);
});

test('ingen ny måling: venter lenger for hver bom, høyst max_s', () => {
  let f = { ...base, period_s: 600, last_obs: 1000 };
  const waits = [];
  for (let i = 0; i < 8; i++) {
    const r = plan(f, { kind: 'same' }, 2000);
    waits.push(r.next_at - 2000);
    f = { ...f, ...r };
  }
  assert.equal(waits[0], 150);
  assert.ok(waits[1] > waits[0]);
  assert.equal(waits.at(-1), 3600);
});

test('feil: dobler ventetiden, høyst seks timer', () => {
  let f = { ...base };
  let r;
  for (let i = 0; i < 20; i++) { r = plan(f, { kind: 'error' }, 0); f = { ...f, ...r }; }
  assert.equal(r.next_at, MAX_ERROR_WAIT);
  assert.equal(r.fails, 20);
});

test('takten læres etter to målinger og følger med når stasjonen endrer takt', () => {
  // Stasjonen legger ut en måling hver «every» sekund. Hentingen ser bare siste måling.
  const feed = { min_s: 60, max_s: 3600, misses: 0, fails: 0 };
  let every = 120, now = 0, fetches = 0;
  const latest = () => Math.floor(now / every) * every;
  const run = (until) => {
    while (now < until) {
      fetches++;
      const t = latest();
      const r = feed.last_obs != null && t <= feed.last_obs ? { kind: 'same' } : { kind: 'new', obsTime: t };
      Object.assign(feed, plan(feed, r, now));
      now = feed.next_at;
    }
  };
  run(300);
  assert.equal(feed.period_s, 120, 'lært etter to målinger');
  every = 600; run(now + 4 * 3600);
  assert.ok(Math.abs(feed.period_s - 600) < 60, `tregere: ${feed.period_s}`);
  every = 120; run(now + 2 * 3600);
  assert.ok(Math.abs(feed.period_s - 120) < 30, `raskere igjen: ${feed.period_s}`);
  fetches = 0; run(now + 3600);
  assert.ok(fetches <= 45, `skånsom: ${fetches} hentinger i timen ved 2 min takt`);
});
