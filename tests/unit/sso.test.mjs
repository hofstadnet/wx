// Felles innlogging (sso.js): hintet, ett forsøk per fane og ingen løkke. Samme test i flights, wx og status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../../public/sso.js');
const { create } = globalThis.HnSso;

function storage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
// En nettleser med én informasjonskapsel-krukke for hele domenet
function browser({ host = 'flights.example.invalid', online = true, jar = new Map(), local = storage() } = {}) {
  const writes = [];
  const document = {
    get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(c) {
      writes.push(c);
      const [kv] = c.split(';'); const [k, v] = kv.split('=');
      if (/Max-Age=0\b/.test(c)) jar.delete(k); else jar.set(k, v);
    },
  };
  const location = { hostname: host, protocol: 'https:', assigned: [], assign(u) { this.assigned.push(u); } };
  const env = { document, location, navigator: { onLine: online }, sessionStorage: storage(), localStorage: local };
  return { sso: create(env), env, jar, writes, location };
}

test('signedIn setter hintet på hele domenet, Secure og uten noe om personen', () => {
  const b = browser();
  b.sso.signedIn();
  assert.equal(b.jar.get('hn_innlogget'), '1');
  assert.match(b.writes[0], /^hn_innlogget=1; Path=\/; Max-Age=86400; SameSite=Lax; Secure; Domain=example\.invalid$/);
});

test('lokalt (localhost) uten Domain', () => {
  const b = browser({ host: 'localhost' });
  b.sso.signedIn();
  assert.doesNotMatch(b.writes[0], /Domain=/);
});

test('uten hint: forsiden vises, ingen omdirigering', () => {
  const b = browser();
  assert.equal(b.sso.tryAuto(), false);
  assert.deepEqual(b.location.assigned, []);
});

test('med hint fra en annen side: ett forsøk mot /api/login, så aldri en løkke', () => {
  const jar = new Map([['hn_innlogget', '1']]);
  const b = browser({ host: 'wx.example.invalid', jar });
  let saved = 0;
  assert.equal(b.sso.tryAuto(() => { saved++; }), true);
  assert.deepEqual(b.location.assigned, ['/api/login']);
  assert.equal(saved, 1);
  // Tilbake uten økt (avbrutt hos Google): hintet fjernes og forsiden vises
  assert.equal(b.sso.tryAuto(), false);
  assert.equal(b.jar.has('hn_innlogget'), false);
  assert.equal(b.sso.tryAuto(), false);
  assert.deepEqual(b.location.assigned, ['/api/login']);
});

test('vellykket forsøk nullstiller, så neste utløp også fornyes stille', () => {
  const jar = new Map([['hn_innlogget', '1']]);
  const b = browser({ jar });
  assert.equal(b.sso.tryAuto(), true);
  b.sso.signedIn();
  assert.equal(b.sso.tryAuto(), true);
  assert.equal(b.location.assigned.length, 2);
});

test('uten nett: ingen omdirigering, hintet blir stående', () => {
  const jar = new Map([['hn_innlogget', '1']]);
  const b = browser({ jar, online: false });
  assert.equal(b.sso.tryAuto(), false);
  assert.equal(jar.get('hn_innlogget'), '1');
});

test('uten tilgang på denne siden: ikke prøv her igjen, men hintet blir stående for de andre', () => {
  const jar = new Map([['hn_innlogget', '1']]);
  const b = browser({ jar });
  b.sso.denied();
  assert.equal(b.sso.tryAuto(), false);
  assert.equal(jar.get('hn_innlogget'), '1');
  b.sso.signedIn();
  assert.equal(b.sso.tryAuto(), true);
});

test('clear fjerner hintet (utlogging)', () => {
  const b = browser();
  b.sso.signedIn();
  b.sso.clear();
  assert.equal(b.jar.has('hn_innlogget'), false);
  assert.match(b.writes.at(-1), /Max-Age=0; SameSite=Lax; Secure; Domain=example\.invalid$/);
});

test('sessionStorage som ikke virker: ingen omdirigering', () => {
  const jar = new Map([['hn_innlogget', '1']]);
  const b = browser({ jar });
  b.env.sessionStorage.setItem = () => { throw new Error('av'); };
  assert.equal(b.sso.tryAuto(), false);
  assert.deepEqual(b.location.assigned, []);
});
