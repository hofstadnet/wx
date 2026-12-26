import { test } from 'node:test';
import assert from 'node:assert/strict';
import { traceFrom, shortId } from '../../src/trace.js';
import { traceparent, errorCode } from '../../public/trace.js';

test('traceFrom bruker gyldig traceparent og lager ny ellers', () => {
  const tp = traceparent();
  assert.match(tp, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const t = traceFrom(tp);
  assert.equal(t.trace_id, tp.slice(3, 35));
  assert.equal(t.parent_span_id, tp.slice(36, 52));
  for (const bad of [null, '', 'x', `00-${'0'.repeat(32)}-${'1'.repeat(16)}-01`, `ff-${'a'.repeat(32)}-${'b'.repeat(16)}`]) {
    const n = traceFrom(bad);
    assert.match(n.trace_id, /^[0-9a-f]{32}$/);
    assert.notEqual(n.trace_id, '0'.repeat(32));
  }
  assert.equal(shortId('0123456789abcdef'), '01234567');
});

test('errorCode tar koden fra svaret, ellers fra traceparent', () => {
  assert.equal(errorCode({ code: 'abcdef12' }, null), 'abcdef12');
  assert.equal(errorCode({ code: '<script>' }, '00-1234abcd' + 'f'.repeat(24) + '-' + 'a'.repeat(16) + '-01'), '1234abcd');
  assert.equal(errorCode(null, null), null);
});

test('intern feil i API-et gir feilkode fra traceparent og logger trace_id', async () => {
  const { register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(s, c);
  }`));
  const { default: worker } = await import('../../src/index.js');
  const broken = { prepare() { throw new Error('opptatt'); }, batch() { throw new Error('opptatt'); }, exec() { throw new Error('opptatt'); } };
  const env = { WX_DB: broken, OWNER_EMAIL: 'eier@example.invalid', DEV_USER: 'eier@example.invalid' };
  const tp = traceparent();
  const logged = [];
  const orig = console.error;
  console.error = (x) => logged.push(x);
  let res;
  try { res = await worker.fetch(new Request('http://localhost/api/v1/stations', { headers: { traceparent: tp } }), env, { waitUntil() {} }); }
  finally { console.error = orig; }
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.code, tp.slice(3, 11));
  assert.equal(errorCode(body, tp), tp.slice(3, 11));
  const line = logged.find((x) => x && x['event.name'] === 'hofstadnet.api.failed');
  assert.ok(line, 'feilen logges');
  assert.equal(line.trace_id, tp.slice(3, 35));
  assert.ok(!JSON.stringify(line).includes('example.invalid'));
});

test('Flylogg svarer ikke: 503 med egen kode, ikke 403, og ingen data', async () => {
  const { register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(s, c);
  }`));
  const { default: worker } = await import('../../src/index.js');
  const db = { prepare() { throw new Error('skal ikke leses'); }, batch() { throw new Error('skal ikke leses'); }, exec() { throw new Error('skal ikke leses'); } };
  const down = { hasWeatherAccess: async () => { throw new Error('nede'); } };
  const env = { WX_DB: db, OWNER_EMAIL: 'eier@example.invalid', DEV_USER: 'pilot@example.invalid', FLIGHTS: down };
  const logged = [];
  const orig = console.log;
  console.log = (x) => logged.push(String(x));
  let res;
  try { res = await worker.fetch(new Request('http://localhost/api/v1/stations'), env, { waitUntil() {} }); }
  finally { console.log = orig; }
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.code, 'access_unavailable');
  assert.ok(!('stations' in body));
  assert.ok(logged.some((l) => l.includes('flights_unavailable')), 'telles i loggen');
  assert.ok(!logged.some((l) => l.includes('example.invalid')), 'uten adresse');
});
