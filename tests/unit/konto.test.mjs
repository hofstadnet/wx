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

test('fellespakken v1 får også tomme filer når Konto svikter, og sidene har reserve for den', async () => {
  const down = { ACCOUNT: { handle: async () => new Response('nede', { status: 503 }) } };
  for (const p of ['/konto/shell/v1/shell.js', '/konto/shell/v1/tokens.css', '/konto/shell/v1/shell.css', '/konto/shell/v1/fonts/fonts.css']) {
    const r = await konto(req(p), down);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), p.endsWith('.js') ? 'export async function mountShell() { return { me: null }; }\n' : '', p);
  }
  assert.equal((await konto(req('/konto/shell/v1/../../x.js'), down)).status, 503);
  assert.equal(await (await konto(req('/konto/shell/chip.js'), down)).text(), 'export {};\n');
  // Hver side laster pakken, men har det gamle toppfeltet og fargene som reserve (public/shell.js, public/style.css)
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../public/style.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../../public/shell.js', import.meta.url), 'utf8');
  assert.match(css, /:where\(:root\) \{/);
  assert.match(js, /typeof mod\.mountShell !== 'function'/);
  assert.match(js, /classList\.contains\('hn-shell'\)/);
  for (const f of ['index', 'flyvaer', 'termikk', 'klaff', 'stasjoner', 'status', 'tokener']) {
    const html = readFileSync(new URL(`../../public/${f}.html`, import.meta.url), 'utf8');
    assert.match(html, /href="konto\/shell\/v1\/tokens\.css"[\s\S]*href="style\.css"/, f);
    assert.match(html, /<body class="hn[ "]/, f);
    assert.match(html, /<header class="top" data-hn-top>[\s\S]*class="brand"[\s\S]*<\/header>\n\s*<nav data-hn-nav><\/nav>/, f);
    assert.match(html, /src="shell\.js"/, f);
  }
});
