import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appRedirect, appBase, KILL_SW } from '../../src/redirect.js';

const env = { APP_REDIRECT: 'vaeret', APP_ORIGINS: 'https://app.example.invalid' };
const req = (path, init = {}) => new Request(`https://wx.example.invalid${path}`, init);

test('sidene sendes videre til samme sti på den samlede siden', () => {
  const r = appRedirect(req('/flyvaer?id=1'), env);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('Location'), 'https://app.example.invalid/vaeret/flyvaer?id=1');
  assert.equal(appRedirect(req('/'), env).headers.get('Location'), 'https://app.example.invalid/vaeret/');
  assert.equal(appRedirect(req('/termikk.html'), env).headers.get('Location'), 'https://app.example.invalid/vaeret/termikk.html');
  assert.equal(appRedirect(req('/konto/'), env).headers.get('Location'), 'https://app.example.invalid/vaeret/konto/');
});

test('API, token-API, MCP, mottak, helsesjekk og innlogging blir på egen adresse', () => {
  for (const p of ['/stasjoner', '/tokener.html', '/status', '/konto/admin', '/konto/tokener', '/app.js', '/style.css', '/vendor/leaflet/leaflet.js', '/icon.svg', '/api/v1/stations', '/api/token/v1/stations', '/api/mcp', '/api/login', '/ingest/abc', '/health', '/cdn-cgi/access/logout']) {
    assert.equal(appRedirect(req(p), env), null, p);
  }
  assert.equal(appRedirect(req('/', { method: 'POST' }), env), null);
});

test('forespørsler fra den samlede siden og uten bryter behandles som før', () => {
  assert.equal(appRedirect(req('/', { headers: { 'X-HN-App': '1' } }), env), null);
  assert.equal(appRedirect(req('/sw.js', { headers: { 'X-HN-App': '1' } }), env), null);
  assert.equal(appRedirect(req('/'), {}), null);
  assert.equal(appRedirect(req('/'), { APP_REDIRECT: 'vaeret' }), null);
  assert.equal(appBase({ APP_REDIRECT: 'vaeret/../x', APP_ORIGINS: 'https://app.example.invalid' }), null);
});

test('den gamle service workeren rydder og avregistrerer seg', async () => {
  const r = appRedirect(req('/sw.js'), env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('Content-Type'), /javascript/);
  assert.equal(await r.text(), KILL_SW);
  assert.match(KILL_SW, /unregister/);
  assert.match(KILL_SW, /startsWith\('wx-'\)/);
});
