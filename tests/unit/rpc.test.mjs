// Kontraktene for kallene mellom Workerne (service binding med entrypoint): schema/rpc/<Entrypoint>.json.
//  - RPC-ene wx eier (owner hofstadnet/wx), skal ha nøyaktig metodene i kontrakten.
//  - Hver binding med entrypoint i wrangler.jsonc og fc/wrangler.jsonc skal ha en kontrakt, og koden kaller bare
//    metoder som står der. Kontraktene som eies av andre repoer, er kopier og holdes like av hofstadnet/operations.
// Slik stopper en test her et kall til en metode som ikke finnes, i stedet for at det feiler i drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { register } from 'node:module';

// Workeren importerer cloudflare:workers, som ikke finnes i Node. En tom WorkerEntrypoint holder for testene.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));

const REPO = 'hofstadnet/wx';
const root = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const contracts = Object.fromEntries(readdirSync(new URL('schema/rpc/', root)).filter((f) => f.endsWith('.json'))
  .map((f) => [f.slice(0, -5), JSON.parse(read('schema/rpc/' + f))]));
// Workerne i repoet: konfigurasjonen, mappa med koden og fila med entrypointene
const WORKERS = [
  { config: 'wrangler.jsonc', src: 'src/', main: 'src/index.js' },
  { config: 'fc/wrangler.jsonc', src: 'fc/src/', main: 'fc/src/index.js' },
];
const bindingsOf = (config) => [...read(config).matchAll(/\{\s*"binding":\s*"(\w+)",\s*"service":\s*"([\w-]+)",\s*"entrypoint":\s*"(\w+)"\s*\}/g)]
  .map(([, binding, service, entrypoint]) => ({ binding, service, entrypoint }));
const methodsOf = (cls) => Object.getOwnPropertyNames(cls.prototype).filter((m) => m !== 'constructor').sort();
/** Metodene koden kaller på en binding: env.X.m, env.X?.m og this.env.X.m. */
function callsOf(dir, binding) {
  const out = new Map();
  for (const f of readdirSync(new URL(dir, root), { recursive: true }).filter((f) => f.endsWith('.js'))) {
    for (const [, m] of read(dir + f).matchAll(new RegExp(`\\benv\\.${binding}\\??\\.(\\w+)`, 'g'))) out.set(m, dir + f);
  }
  return out;
}

test('kontraktene har feltene som trengs', () => {
  for (const [name, c] of Object.entries(contracts)) {
    assert.equal(c.entrypoint, name, name);
    assert.match(c.owner, /^hofstadnet\/[\w-]+$/, name);
    assert.equal(c.contract, `rpc/${name}/1`, name);
    for (const [m, d] of Object.entries(c.methods)) assert.ok(Array.isArray(d.args) && typeof d.returns === 'string', `${name}.${m}`);
  }
});

test('RPC-ene wx eier, har nøyaktig metodene i kontrakten', async () => {
  let n = 0;
  for (const w of WORKERS) {
    const mod = await import(new URL(w.main, root));
    for (const [name, c] of Object.entries(contracts).filter(([, c]) => c.owner === REPO)) {
      if (!mod[name]) continue;
      assert.deepEqual(methodsOf(mod[name]), Object.keys(c.methods).sort(), `${name} i ${w.main}`);
      n++;
    }
  }
  assert.equal(n, Object.values(contracts).filter((c) => c.owner === REPO).length, 'hver kontrakt wx eier, har en klasse');
});

test('hver binding har en kontrakt, og koden kaller bare metoder i den', () => {
  for (const w of WORKERS) {
    for (const b of bindingsOf(w.config)) {
      const c = contracts[b.entrypoint];
      assert.ok(c, `${w.config}: ${b.binding} → ${b.entrypoint} mangler schema/rpc/${b.entrypoint}.json`);
      assert.equal(c.service, b.service, `${w.config}: ${b.binding}`);
      for (const [m, file] of callsOf(w.src, b.binding)) assert.ok(c.methods[m], `${file} kaller ${b.binding}.${m}, som ikke står i ${b.entrypoint}`);
    }
  }
});
