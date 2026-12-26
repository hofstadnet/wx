// infra/tokens.json: tokenene som setup.ps1 lager. Sjekker formen, så en feil stopper før noe lages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const spec = JSON.parse(readFileSync(new URL('../../infra/tokens.json', import.meta.url), 'utf8'));
const ENVS = ['tofu-plan', 'cloudflare', 'production'];

test('tokenene har navn, levetid, rettigheter og hemmeligheter', () => {
  const names = new Set();
  for (const t of spec.tokens) {
    assert.match(t.name, /^wx-[a-z-]+$/);
    assert.ok(!names.has(t.name), `${t.name} finnes to ganger`);
    names.add(t.name);
    assert.ok(Number.isInteger(t.days) && t.days > 0 && t.days <= 366);
    assert.ok(t.policies.length > 0);
    for (const p of t.policies) {
      assert.ok(['account', 'zone', 'bucket'].includes(p.scope), p.scope);
      assert.ok(p.groups.length > 0);
    }
    for (const s of t.secrets) {
      assert.ok(ENVS.includes(s.env), s.env);
      assert.match(s.name, /^[A-Z0-9_]+$/);
      assert.ok(['value', 'id', 'sha256'].includes(s.from), s.from);
    }
  }
});

test('hver hemmelighet i hvert miljø kommer fra ett token', () => {
  const seen = new Set();
  for (const t of spec.tokens) for (const s of t.secrets) {
    const k = `${s.env}/${s.name}`;
    assert.ok(!seen.has(k), `${k} kommer fra to tokens`);
    seen.add(k);
  }
  for (const k of ['tofu-plan/CLOUDFLARE_API_TOKEN_READ', 'production/CLOUDFLARE_API_TOKEN_READ', 'cloudflare/CLOUDFLARE_API_TOKEN',
    'tofu-plan/R2_ACCESS_KEY_ID', 'tofu-plan/R2_SECRET_ACCESS_KEY', 'cloudflare/R2_ACCESS_KEY_ID',
    'cloudflare/R2_SECRET_ACCESS_KEY', 'production/CLOUDFLARE_DEPLOY_TOKEN']) assert.ok(seen.has(k), `${k} mangler`);
});

test('lesetokenet og state-lesingen kan ikke endre', () => {
  for (const name of ['wx-tofu-read', 'wx-tofu-state-read']) {
    const t = spec.tokens.find((x) => x.name === name);
    for (const p of t.policies) for (const g of p.groups) assert.match(g, / Read$/, `${name}: ${g}`);
  }
});
