// Nivåene fra den felles kontoen i tid: historikk og varseldager (src/levels.js), håndhevet i API-et.
// Oppdiktede stasjoner, adresser og varsler.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { putStation } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { clearKontoCache } from '../../src/access.js';
import { limitsOf, forecastUntil, trimAhead, dateAllowed, clampFrom, osloDate, limitsOut } from '../../src/levels.js';
import { memoryD1 } from './helpers.mjs';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));
const { default: worker } = await import('../../src/index.js');

const PREMIUM = ['history:all', 'forecast:all', 'thermal', 'api', 'mcp'];

test('grensene etter nivå: eier og kall mellom tjenestene uten grenser', () => {
  assert.deepEqual(limitsOf(true), { historyAll: true, forecastAll: true });
  assert.deepEqual(limitsOf(false), { historyAll: true, forecastAll: true }, 'RPC-en til Flylogg har ingen grense');
  assert.deepEqual(limitsOf({ owner: true }), { historyAll: true, forecastAll: true });
  assert.deepEqual(limitsOf({ owner: false, rights: [] }), { historyAll: false, forecastAll: false });
  assert.deepEqual(limitsOf({ owner: false }), { historyAll: false, forecastAll: false }, 'uten rettigheter: som Basic');
  assert.deepEqual(limitsOf({ owner: false, rights: PREMIUM }), { historyAll: true, forecastAll: true });
});

test('i dag og i morgen i norsk tid, også rundt midnatt og sommertid', () => {
  const basic = limitsOf({ rights: [] });
  // 27.12. kl. 00:30 norsk tid (23:30 UTC dagen før): grensen er midnatt 29.12. norsk tid = 28.12. kl. 23 UTC
  assert.equal(new Date(forecastUntil(basic, Date.parse('2026-12-26T23:30:00Z'))).toISOString(), '2026-12-28T23:00:00.000Z');
  // Om sommeren er norsk tid UTC+2
  assert.equal(new Date(forecastUntil(basic, Date.parse('2026-07-01T10:00:00Z'))).toISOString(), '2026-07-02T22:00:00.000Z');
  assert.equal(forecastUntil(limitsOf({ rights: PREMIUM })), null);
  assert.equal(osloDate(Date.parse('2026-12-26T23:30:00Z')), '2026-12-27');
});

test('timene etter grensen tas bort i alle lister, resten er urørt', () => {
  const until = Date.parse('2026-12-28T23:00:00Z');
  const data = { model: 'm', hours: [{ valid: '2026-12-28T22:00:00Z', v: 1 }, { valid: '2026-12-28T23:00:00Z', v: 2 }],
    points: [{ station: 'a', hours: [{ valid: '2026-12-30T12:00:00Z' }, { valid: '2026-12-27T12:00:00Z' }] }], other: [1, 2] };
  const out = trimAhead(data, until);
  assert.deepEqual(out.hours.map((h) => h.v), [1]);
  assert.deepEqual(out.points[0].hours, [{ valid: '2026-12-27T12:00:00Z' }]);
  assert.deepEqual(out.other, [1, 2]);
  assert.equal(data.hours.length, 2, 'originalen endres ikke');
  assert.equal(trimAhead(data, null), data);
});

test('datoer og fra-tid innenfor nivået', () => {
  const now = Date.parse('2026-12-27T12:00:00Z'), basic = limitsOf({ rights: [] }), all = limitsOf(true);
  assert.equal(dateAllowed(basic, '2026-12-20', now), true);
  assert.equal(dateAllowed(basic, '2026-12-19', now), false, 'mer enn 7 døgn tilbake');
  assert.equal(dateAllowed(basic, '2026-12-28', now), true, 'i morgen');
  assert.equal(dateAllowed(basic, '2026-12-29', now), false, 'i overmorgen');
  assert.equal(dateAllowed(all, '2024-01-01', now), true);
  assert.equal(dateAllowed(all, 'tull', now), false);
  // Natt til vintertid (25. oktober 2026 har 25 timer): kl. 00:30 er i morgen fortsatt 26. oktober
  const autumn = Date.UTC(2026, 9, 24, 22, 30);
  assert.equal(osloDate(autumn), '2026-10-25');
  assert.equal(dateAllowed(basic, '2026-10-26', autumn), true, 'i morgen ved overgangen til vintertid');
  assert.equal(dateAllowed(basic, '2026-10-18', autumn), true, 'sju dager tilbake');
  assert.equal(dateAllowed(basic, '2026-10-17', autumn), false);
  const s = now / 1000;
  assert.equal(clampFrom(basic, s - 30 * 86400, s), s - 7 * 86400);
  assert.equal(clampFrom(all, s - 30 * 86400, s), s - 30 * 86400);
  assert.deepEqual(limitsOut(all), { history_days: null, forecast_until: null });
  assert.equal(limitsOut(basic, now).history_days, 7);
});

async function setup(rights) {
  clearKontoCache();
  const db = await memoryD1();
  await putStation(db, 'apen-1', { name: 'Åpendalen', kind: 'official', lat: 60, lon: 10 });
  const S = Math.floor(Date.now() / 1000);
  await storeObs(db, 'apen-1', [{ time: S - 20 * 86400, wind_ms: 1 }, { time: S - 3 * 86400, wind_ms: 2 }, { time: S - 60, wind_ms: 3 }]);
  const now = Date.now(), H = 3600e3;
  const ahead = [0, 30, 60, 90].map((h) => ({ station: 'apen-1', valid: new Date(Math.floor(now / H) * H + h * H).toISOString(), wind_ms: h }));
  const env = {
    WX_DB: db, OWNER_EMAIL: 'eier@example.invalid', DEV_USER: 'pilot@example.invalid',
    ACCOUNT: { access: async () => ({ ok: true, allowed: true, level: { id: rights.length ? 'premium' : 'basic' }, rights, deny: [] }) },
    FC: { ahead: async () => ahead },
  };
  return { env, S, now };
}
const get = (path) => new Request(`http://localhost${path}`);

test('Basic: målinger bare 7 døgn bakover og varsel bare i dag og i morgen', async () => {
  const { env, S, now } = await setup([]);
  const obs = await (await worker.fetch(get(`/api/v1/stations/apen-1/observations?from=${S - 30 * 86400}&to=${S}`), env)).json();
  assert.deepEqual(obs.map((o) => o.wind_ms), [2, 3]);
  const fc = await (await worker.fetch(get('/api/v1/stations/apen-1/forecast'), env)).json();
  const until = forecastUntil(limitsOf({ rights: [] }), now);
  assert.ok(fc.length >= 1 && fc.every((h) => Date.parse(h.valid) < until));
  assert.ok(!fc.some((h) => h.wind_ms === 90), '90 timer fram er etter i morgen');
  const me = await (await worker.fetch(get('/api/me'), env)).json();
  assert.equal(me.limits.history_days, 7);
  assert.ok(me.limits.forecast_until);
  // Termikk er ikke med i Basic (rettigheten «thermal»), verken for en stasjon eller et punkt på kartet
  for (const path of ['/api/v1/stations/apen-1/thermal', '/api/v1/stations/apen-1/thermal-verify', '/api/v1/sounding?lat=61&lon=9']) {
    const r = await worker.fetch(get(path), env);
    assert.equal(r.status, 403, path);
    assert.equal((await r.json()).code, 'level');
  }
});

test('lenkene til Kunnskap: bare med eget kryss for Kunnskap i Konto, og nei når Konto ikke svarer', async () => {
  const { env } = await setup([]);
  const me = async (access) => { clearKontoCache(); return (await (await worker.fetch(get('/api/me'), { ...env, ACCOUNT: { access } })).json()); };
  const yes = { ok: true, allowed: true, level: { id: 'basic' }, rights: [], deny: [] };
  assert.equal((await me(async () => yes)).learn, true);
  assert.equal((await me(async (e, site) => (site === 'kunnskap' ? { ok: true, allowed: false } : yes))).learn, false);
  assert.equal((await me(async (e, site) => { if (site === 'kunnskap') throw new Error('nede'); return yes; })).learn, false);
  assert.equal((await (await worker.fetch(get('/api/me'), { ...env, DEV_USER: 'eier@example.invalid' })).json()).learn, true);
});

test('med termikk i nivået: en dag utenfor nivået finnes ikke', async () => {
  const { env } = await setup(['thermal']);
  const r = await worker.fetch(get('/api/v1/stations/apen-1/thermal?date=2020-01-01'), env);
  assert.equal(r.status, 404);
});

test('Premium: all historikk og alle varseldager', async () => {
  const { env, S } = await setup(PREMIUM);
  const obs = await (await worker.fetch(get(`/api/v1/stations/apen-1/observations?from=${S - 30 * 86400}&to=${S}`), env)).json();
  assert.deepEqual(obs.map((o) => o.wind_ms), [1, 2, 3]);
  const fc = await (await worker.fetch(get('/api/v1/stations/apen-1/forecast'), env)).json();
  assert.equal(fc.length, 4);
  const me = await (await worker.fetch(get('/api/me'), env)).json();
  assert.deepEqual(me.limits, { history_days: null, forecast_until: null });
});
