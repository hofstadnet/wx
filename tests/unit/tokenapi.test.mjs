// API-et og MCP med token fra Konto (hn_…): tilgang, grenser, og at private stasjoner aldri er med.
// Oppdiktede stasjoner og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { tokenRoutes, DAILY, TOOLS } from '../../src/tokenapi.js';
import { putStation } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { memoryD1 } from './helpers.mjs';

// Workeren importerer cloudflare:workers, som ikke finnes i Node. En tom WorkerEntrypoint holder for testene.
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
  return next(s, c);
}`));
const { default: worker } = await import('../../src/index.js');

const OWNER = 'eier@example.invalid', PILOT = 'pilot@example.invalid';
const NOW = Date.UTC(2026, 6, 15, 12, 0, 0), S = NOW / 1000;

// Konto sier ja til tokenet HN med nivået Premium (api og mcp), med tokenets id hos Konto i token
const HN = 'hn_' + 'k'.repeat(43);
const PREMIUM = { allowed: true, token: 'tok-1', level: { id: 'premium' }, rights: ['history:all', 'forecast:all', 'thermal', 'api', 'mcp'], deny: [] };
function konto(answer) {
  const calls = [];
  return { calls, checkToken: async (t, site, kind) => { calls.push([t, site, kind]); if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer(t, site, kind) : answer; } };
}

async function setup({ answer = PREMIUM, limit = () => true } = {}) {
  const db = await memoryD1();
  await putStation(db, 'privat-1', { name: 'Privatfjellet', kind: 'private', lat: 60, lon: 10, masl: 900 });
  await putStation(db, 'apen-1', { name: 'Åpendalen', kind: 'official', lat: 60.01, lon: 10, masl: 200, credit: 'Kilde A', credit_url: 'https://example.invalid/kilde-a' });
  for (const s of ['privat-1', 'apen-1']) await storeObs(db, s, [{ time: S - 600, wind_ms: 3, temp_c: 5 }, { time: S - 60, wind_ms: 4, temp_c: 5 }]);
  const env = {
    WX_DB: db, OWNER_EMAIL: OWNER,
    ACCOUNT: konto(answer),
    API_LIMIT: { limit: async ({ delta }) => ({ success: limit(delta) }) },
  };
  return { db, env };
}

const get = (path, token) => new Request(`https://wx.example.invalid${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
const rpc = (token, body) => new Request('https://wx.example.invalid/api/mcp', {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('uten token, med feil token og med egne tokener (wxt_…): 401', async () => {
  const { env } = await setup({ answer: (t) => (t === HN ? PREMIUM : { allowed: false }) });
  assert.equal((await tokenRoutes(get('/api/token/v1/stations'), env, NOW)).status, 401);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', 'hn_' + 'a'.repeat(43)), env, NOW)).status, 401);
  // Været lager ikke egne tokener lenger, og de godtas ikke, heller ikke av Konto
  const old = await tokenRoutes(get('/api/token/v1/stations', 'wxt_' + 'a'.repeat(43)), env, NOW);
  assert.equal(old.status, 401);
  assert.match((await old.json()).error, /hn_/);
  assert.equal(env.ACCOUNT.calls.filter(([t]) => t.startsWith('wxt_')).length, 0, 'wxt_ sendes ikke til Konto');
  const r = await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*');
});

test('innloggingen fra Access gjelder ikke på token-adressene', async () => {
  const { env } = await setup();
  const req = new Request('https://localhost/api/token/v1/stations', { headers: { 'Cf-Access-Jwt-Assertion': 'x.y.z', Cookie: 'CF_Authorization=x' } });
  const r = await worker.fetch(req, { ...env, DEV_USER: OWNER });
  assert.equal(r.status, 401);
  const m = await worker.fetch(new Request('https://localhost/api/mcp', { method: 'POST', body: '{}' }), { ...env, DEV_USER: OWNER });
  assert.equal(m.status, 401);
});

test('Været lager ikke tokener selv: /api/me/tokens og /api/admin/tokens finnes ikke', async () => {
  const { env } = await setup();
  // Innlogget med API og MCP i nivået
  env.ACCOUNT.access = async () => ({ ok: true, allowed: true, level: { id: 'premium' }, rights: PREMIUM.rights, deny: [] });
  const post = new Request('http://localhost/api/me/tokens', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' }, body: JSON.stringify({ name: 'Klient', days: 7 }),
  });
  for (const user of [PILOT, OWNER]) {
    const dev = { ...env, DEV_USER: user };
    assert.equal((await worker.fetch(post.clone(), dev)).status, 404, `POST som ${user}`);
    assert.equal((await worker.fetch(new Request('http://localhost/api/me/tokens'), dev)).status, 404);
    assert.equal((await worker.fetch(new Request('http://localhost/api/admin/tokens'), dev)).status, 404);
  }
});

test('private stasjoner er aldri med, heller ikke med alle rettighetene', async () => {
  const { env } = await setup({ answer: { ...PREMIUM, level: { id: 'admin' }, rights: [...PREMIUM.rights, 'private'] } });
  const list = await (await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).json();
  assert.deepEqual(list.map((s) => s.id), ['apen-1']);
  assert.equal(list[0].credit, 'Kilde A');
  assert.equal((await tokenRoutes(get(`/api/token/v1/stations/privat-1/observations?from=${S - 3600}&to=${S}`, HN), env, NOW)).status, 404);
  const ok = await tokenRoutes(get(`/api/token/v1/stations/apen-1/observations?from=${S - 3600}&to=${S}`, HN), env, NOW);
  assert.equal((await ok.json()).length, 2);
  const near = await (await tokenRoutes(get('/api/token/v1/near?lat=60&lon=10&km=10', HN), env, NOW)).json();
  assert.deepEqual(near.map((s) => s.id), ['apen-1']);
  const mcp = await (await tokenRoutes(rpc(HN, [
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_stations', arguments: {} } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_observations', arguments: { station: 'privat-1' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stations_near', arguments: { lat: 60, lon: 10, km: 10 } } },
  ]), env, NOW)).json();
  assert.deepEqual(mcp[0].result.structuredContent.stations.map((s) => s.id), ['apen-1']);
  assert.equal(mcp[1].result.isError, true);
  assert.deepEqual(mcp[2].result.structuredContent.stations.map((s) => s.id), ['apen-1']);
  assert.ok(!JSON.stringify(mcp).includes('Privatfjellet'));
});

test('administrasjonen og skriving kan ikke nås med token', async () => {
  const { env } = await setup();
  for (const p of ['/api/admin/feeds', '/api/admin/tokens', '/api/v1/stations', '/api/me/tokens']) {
    const r = await worker.fetch(get(p, HN), env);
    assert.equal(r.status, 403, p);
  }
  const put = new Request('https://wx.example.invalid/api/token/v1/stations', { method: 'POST', headers: { Authorization: `Bearer ${HN}` }, body: '{}' });
  assert.equal((await tokenRoutes(put, env, NOW)).status, 405);
});

test('MCP: initialize, verktøyene og kreditering', async () => {
  const { env } = await setup();
  const r = await (await tokenRoutes(rpc(HN, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_observations', arguments: { station: 'apen-1' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_observations', arguments: { station: 'apen-1', from: '2026-07-01T00:00:00Z' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'finnes_ikke' } },
  ]), env, NOW)).json();
  assert.equal(r.length, 5, 'varselet får ikke svar');
  assert.match(r[0].result.instructions, /kreditering/i);
  assert.deepEqual(r[1].result.tools.map((x) => x.name), TOOLS.map((x) => x.name));
  const obs = r[2].result.structuredContent;
  assert.equal(obs.observations.length, 2);
  assert.equal(obs.station.credit_url, 'https://example.invalid/kilde-a');
  assert.ok(r[3].error, 'mer enn to døgn avvises');
  assert.equal(r[4].error.code, -32602);
});

test('grensene: fartsgrense først, så dagskvoten', async () => {
  let allow = true;
  const { db, env } = await setup({ limit: () => allow });
  allow = false;
  const r = await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('Retry-After'), '60');
  assert.equal(env.ACCOUNT.calls.length, 0, 'fartsgrensen før Konto og databasen');
  allow = true;
  await db.prepare('INSERT OR REPLACE INTO konto_token_calls (id, day, calls) VALUES (?1, ?2, ?3)').bind('tok-1', '2026-07-15', DAILY).run();
  const q = await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW);
  assert.equal(q.status, 429);
  assert.equal(q.headers.get('Retry-After'), String(12 * 3600));
  await db.prepare('UPDATE konto_token_calls SET calls = ?').bind(DAILY - 1).run();
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).status, 200, 'siste kallet i dag');
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).status, 429);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW + 864e5)).status, 200, 'ny dag');
  assert.equal((await db.prepare('SELECT calls FROM konto_token_calls WHERE id = ?').bind('tok-1').first()).calls, 1);
});

test('en MCP-batch teller hvert kall', async () => {
  const deltas = [];
  const { env } = await setup({ limit: (d) => { deltas.push(d); return true; } });
  const batch = Array.from({ length: 30 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' }));
  const r = await (await tokenRoutes(rpc(HN, batch), env, NOW)).json();
  assert.equal(r.length, 20, 'høyst 20 per forespørsel');
  assert.deepEqual(deltas, [20]);
});

test('fartsgrensen gjelder også per adresse, så påfunne tokener stoppes før databasen', async () => {
  const keys = [];
  const { env } = await setup({ answer: { allowed: false } });
  env.IP_LIMIT = { limit: async (o) => { keys.push(o.key); return { success: keys.length < 2 }; } };
  const req = (n) => new Request('https://wx.example.invalid/api/token/v1/stations', { headers: { Authorization: `Bearer hn_${String(n).repeat(43).slice(0, 43)}`, 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal((await tokenRoutes(req(1), env, NOW)).status, 401);
  assert.equal((await tokenRoutes(req(2), env, NOW)).status, 429);
  assert.ok(keys[1].startsWith('ip:') && !keys[1].includes('192.0.2.1'), 'adressen brukes bare som hash');
  assert.equal(keys.length, 2, 'egen binding med høyere grense');
});

// ---------- Tokener fra den felles kontoen (hn_…) ----------

test('tokenet fra Konto: Konto avgjør, med «api» for REST og «mcp» for MCP', async () => {
  const { env } = await setup();
  env.ACCOUNT = konto({ allowed: true, token: 'tok-1', level: { id: 'premium' }, rights: ['history:all', 'forecast:all', 'api', 'mcp'], deny: [] });
  const r = await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).map((s) => s.id), ['apen-1'], 'Premium ser ikke private stasjoner');
  const m = await tokenRoutes(rpc(HN, { jsonrpc: '2.0', id: 1, method: 'tools/list' }), env, NOW);
  assert.equal(m.status, 200);
  assert.deepEqual(env.ACCOUNT.calls.map((c) => c.slice(1)), [['vaeret', 'api'], ['vaeret', 'mcp']]);
});

test('tokenet fra Konto: nei, feil og manglende binding slipper aldri inn', async () => {
  const { env } = await setup();
  env.ACCOUNT = konto({ allowed: false });
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).status, 401);
  env.ACCOUNT = konto(new Error('nede'));
  const down = await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW);
  assert.equal(down.status, 503, 'Konto svarer ikke: 503, ikke ja');
  delete env.ACCOUNT;
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).status, 401);
});

test('tokenet fra Konto: VIP ser VIP-stasjoner, unntak gjelder, og dagskvoten telles', async () => {
  const { db, env } = await setup();
  await putStation(db, 'vip-1', { name: 'Vipdalen', kind: 'private', lat: 60.02, lon: 10, visibility: 'vip' });
  env.ACCOUNT = konto({ allowed: true, token: 'tok-2', level: { id: 'vip' }, rights: ['history:all', 'forecast:all', 'api', 'mcp', 'private'], deny: [] });
  const ids = (await (await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).json()).map((s) => s.id).sort();
  assert.deepEqual(ids, ['apen-1', 'vip-1']);
  // Uten all historikk: målingene bare 7 døgn bakover
  await storeObs(db, 'apen-1', [{ time: S - 20 * 86400, wind_ms: 9 }]);
  env.ACCOUNT = konto({ allowed: true, token: 'tok-3', rights: ['api'], deny: [] });
  const obs = await (await tokenRoutes(get(`/api/token/v1/stations/apen-1/observations?from=${S - 30 * 86400}&to=${S}`, HN), env, NOW)).json();
  assert.ok(!obs.some((o) => o.wind_ms === 9));
  // Dagskvoten
  await db.prepare('INSERT OR REPLACE INTO konto_token_calls (id, day, calls) VALUES (?1, ?2, ?3)').bind('tok-3', new Date(NOW).toISOString().slice(0, 10), DAILY).run();
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW)).status, 429);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', HN), env, NOW + 864e5)).status, 200, 'ny dag');
});

test('tabellen for de egne tokenene (med e-postadressen) tas bort', async () => {
  const { ensureSchema } = await import('../../src/schema.js');
  const db = await memoryD1();
  await db.prepare('CREATE TABLE api_tokens (id TEXT PRIMARY KEY, email TEXT NOT NULL, hash TEXT NOT NULL)').run();
  await db.prepare(`INSERT INTO api_tokens (id, email, hash) VALUES ('t1', 'pilot@example.invalid', 'h')`).run();
  await ensureSchema(db);
  assert.equal(await db.prepare(`SELECT name FROM sqlite_master WHERE name = 'api_tokens'`).first(), null);
  assert.ok(await db.prepare(`SELECT name FROM sqlite_master WHERE name = 'konto_token_calls'`).first());
});
