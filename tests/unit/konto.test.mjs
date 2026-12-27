import test from 'node:test';
import assert from 'node:assert/strict';
import { konto, isKontoPath } from '../../src/konto.js';

const req = (path, headers = {}) => new Request('https://wx.example.invalid' + path, { headers });

test('bare Konto-stiene går til Konto', () => {
  for (const p of ['/konto', '/konto/', '/konto/konto.js', '/api/konto/me']) assert.equal(isKontoPath(p), true, p);
  for (const p of ['/', '/kontoer', '/api/v1/services', '/api/kontox']) assert.equal(isKontoPath(p), false, p);
});

test('uten binding: feil, aldri tilgang', async () => {
  const r = await konto(req('/api/konto/me'), {});
  assert.equal(r.status, 503);
});

test('filene sendes uten e-post, API-et krever innlogging', async () => {
  const calls = [];
  const env = { ACCOUNT: { handle: async (r, who) => { calls.push(who); return new Response('ok'); } }, ACCESS_TEAM_DOMAIN: 'team.example.invalid', ACCESS_AUD: 'aud' };
  assert.equal((await konto(req('/konto/'), env)).status, 200);
  assert.deepEqual(calls[0], { site: 'vaeret' });
  const r = await konto(req('/api/konto/me', { 'Cf-Access-Jwt-Assertion': 'a.b.c' }), env, async () => { throw new Error('nett'); });
  assert.equal(r.status, 401);
  assert.equal(calls.length, 1);
});

test('feil fra Konto gir 503', async () => {
  const env = { ACCOUNT: { handle: async () => { throw new Error('nede'); } }, DEV_USER: 'eier@example.invalid' };
  const r = await konto(new Request('http://localhost/api/konto/me'), env);
  assert.equal(r.status, 503);
});

test('uten Konto får toppfeltet tomme filer, ikke feil', async () => {
  const r = await konto(req('/konto/shell/chip.js'), {});
  assert.equal(r.status, 200);
  assert.match(r.headers.get('Content-Type'), /javascript/);
  const c = await konto(req('/konto/shell/badges.css'), { ACCOUNT: { handle: async () => { throw new Error('nede'); } } });
  assert.equal(c.status, 200);
  assert.equal(await c.text(), '');
  assert.equal((await konto(req('/konto/'), {})).status, 503);
});
