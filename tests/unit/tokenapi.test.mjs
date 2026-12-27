// API-et og MCP med token: lage, bruke, trekke tilbake, utløp, tilgang, grenser og at private stasjoner aldri er med.
// Oppdiktede stasjoner og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createToken, listTokens, deleteToken, allTokens, tokenRoutes, cleanTokens, DAILY, MAX_TOKENS, TOOLS } from '../../src/tokenapi.js';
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

async function setup({ access = new Set([PILOT]), limit = () => true } = {}) {
  const db = await memoryD1();
  await putStation(db, 'privat-1', { name: 'Privatfjellet', kind: 'private', lat: 60, lon: 10, masl: 900 });
  await putStation(db, 'apen-1', { name: 'Åpendalen', kind: 'official', lat: 60.01, lon: 10, masl: 200, credit: 'Kilde A', credit_url: 'https://example.invalid/kilde-a' });
  for (const s of ['privat-1', 'apen-1']) await storeObs(db, s, [{ time: S - 600, wind_ms: 3, temp_c: 5 }, { time: S - 60, wind_ms: 4, temp_c: 5 }]);
  const env = {
    WX_DB: db, OWNER_EMAIL: OWNER,
    FLIGHTS: { hasWeatherAccess: async (e) => access.has(e) },
    API_LIMIT: { limit: async ({ delta }) => ({ success: limit(delta) }) },
  };
  return { db, env };
}

const get = (path, token) => new Request(`https://wx.example.invalid${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
const rpc = (token, body) => new Request('https://wx.example.invalid/api/mcp', {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('tokenet vises én gang, og bare hashen lagres', async () => {
  const { db } = await setup();
  const t = await createToken(db, PILOT, { name: 'Telefonen', days: 30 }, NOW);
  assert.match(t.token, /^wxt_[A-Za-z0-9_-]{43}$/);
  assert.equal(t.expires_at, NOW + 30 * 864e5);
  const row = await db.prepare('SELECT * FROM api_tokens').first();
  assert.notEqual(row.hash, t.token);
  assert.ok(!JSON.stringify(row).includes(t.token), 'tokenet står ikke i databasen');
  const l = await listTokens(db, PILOT, NOW);
  assert.equal(l.tokens.length, 1);
  assert.equal(l.tokens[0].hash, undefined);
  assert.equal((await listTokens(db, OWNER, NOW)).tokens.length, 0, 'andre ser ikke tokenet');
});

test('ukjent levetid blir 90 dager, og det er et tak på antallet', async () => {
  const { db } = await setup();
  assert.equal((await createToken(db, PILOT, { days: 0 }, NOW)).expires_at, NOW + 90 * 864e5, 'aldri uten utløp');
  for (let i = 1; i < MAX_TOKENS; i++) await createToken(db, PILOT, {}, NOW);
  await assert.rejects(createToken(db, PILOT, {}, NOW), RangeError);
});

test('uten token, med feil token og med utløpt token: 401', async () => {
  const { db, env } = await setup();
  const t = await createToken(db, PILOT, { days: 7 }, NOW);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations'), env, NOW)).status, 401);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', 'wxt_' + 'a'.repeat(43)), env, NOW)).status, 401);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW + 8 * 864e5)).status, 401, 'utløpt');
  const r = await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW);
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

test('tokenet slutter å virke når brukeren mister tilgangen, eller når det trekkes tilbake', async () => {
  const access = new Set([PILOT]);
  const { db, env } = await setup({ access });
  const t = await createToken(db, PILOT, {}, NOW);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 200);
  access.delete(PILOT);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 401);
  access.add(PILOT);
  const [{ id }] = (await listTokens(db, PILOT, NOW)).tokens;
  assert.equal((await deleteToken(db, id, OWNER)).ok, false, 'andre kan ikke trekke det tilbake');
  assert.equal((await deleteToken(db, id, PILOT)).ok, true);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 401);
});

test('eieren ser alle tokenene og kan trekke dem tilbake', async () => {
  const { db, env } = await setup();
  const t = await createToken(db, PILOT, {}, NOW);
  const all = await allTokens(db, NOW);
  assert.deepEqual(all.tokens.map((x) => x.email), [PILOT]);
  assert.equal(all.tokens[0].hash, undefined);
  assert.equal((await deleteToken(db, all.tokens[0].id, null)).ok, true);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 401);
});

test('private stasjoner er aldri med, heller ikke med eierens token', async () => {
  const { db, env } = await setup();
  const t = await createToken(db, OWNER, {}, NOW);
  const list = await (await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).json();
  assert.deepEqual(list.map((s) => s.id), ['apen-1']);
  assert.equal(list[0].credit, 'Kilde A');
  assert.equal((await tokenRoutes(get(`/api/token/v1/stations/privat-1/observations?from=${S - 3600}&to=${S}`, t.token), env, NOW)).status, 404);
  const ok = await tokenRoutes(get(`/api/token/v1/stations/apen-1/observations?from=${S - 3600}&to=${S}`, t.token), env, NOW);
  assert.equal((await ok.json()).length, 2);
  const near = await (await tokenRoutes(get('/api/token/v1/near?lat=60&lon=10&km=10', t.token), env, NOW)).json();
  assert.deepEqual(near.map((s) => s.id), ['apen-1']);
  const mcp = await (await tokenRoutes(rpc(t.token, [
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
  const { db, env } = await setup();
  const t = await createToken(db, OWNER, {}, NOW);
  for (const p of ['/api/admin/feeds', '/api/admin/tokens', '/api/v1/stations', '/api/me/tokens']) {
    const r = await worker.fetch(get(p, t.token), env);
    assert.equal(r.status, 403, p);
  }
  const put = new Request('https://wx.example.invalid/api/token/v1/stations', { method: 'POST', headers: { Authorization: `Bearer ${t.token}` }, body: '{}' });
  assert.equal((await tokenRoutes(put, env, NOW)).status, 405);
});

test('MCP: initialize, verktøyene og kreditering', async () => {
  const { db, env } = await setup();
  const t = await createToken(db, PILOT, {}, NOW);
  const r = await (await tokenRoutes(rpc(t.token, [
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
  const t = await createToken(db, PILOT, {}, NOW);
  allow = false;
  const r = await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('Retry-After'), '60');
  allow = true;
  await db.prepare('UPDATE api_tokens SET calls_day = ?, calls = ?').bind('2026-07-15', DAILY).run();
  const q = await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW);
  assert.equal(q.status, 429);
  assert.equal(q.headers.get('Retry-After'), String(12 * 3600));
  await db.prepare('UPDATE api_tokens SET calls = ?').bind(DAILY - 1).run();
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 200, 'siste kallet i dag');
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 429);
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW + 864e5)).status, 200, 'ny dag');
  const [row] = (await listTokens(db, PILOT, NOW + 864e5)).tokens;
  assert.equal(row.calls_today, 1);
});

test('en MCP-batch teller hvert kall', async () => {
  const deltas = [];
  const { db, env } = await setup({ limit: (d) => { deltas.push(d); return true; } });
  const t = await createToken(db, PILOT, {}, NOW);
  const batch = Array.from({ length: 30 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' }));
  const r = await (await tokenRoutes(rpc(t.token, batch), env, NOW)).json();
  assert.equal(r.length, 20, 'høyst 20 per forespørsel');
  assert.deepEqual(deltas, [20]);
});

test('fartsgrensen gjelder også per adresse, så påfunne tokener stoppes før databasen', async () => {
  const keys = [];
  const { env } = await setup();
  env.IP_LIMIT = { limit: async (o) => { keys.push(o.key); return { success: keys.length < 2 }; } };
  const req = (n) => new Request('https://wx.example.invalid/api/token/v1/stations', { headers: { Authorization: `Bearer wxt_${String(n).repeat(43).slice(0, 43)}`, 'CF-Connecting-IP': '192.0.2.1' } });
  assert.equal((await tokenRoutes(req(1), env, NOW)).status, 401);
  assert.equal((await tokenRoutes(req(2), env, NOW)).status, 429);
  assert.ok(keys[1].startsWith('ip:') && !keys[1].includes('192.0.2.1'), 'adressen brukes bare som hash');
  assert.equal(keys.length, 2, 'egen binding med høyere grense');
});

test('innlogget bruker lager, ser og trekker tilbake tokenet fra siden, bare fra egen opprinnelse', async () => {
  const { env } = await setup();
  const dev = { ...env, DEV_USER: PILOT };
  const post = (origin) => new Request('http://localhost/api/me/tokens', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ name: 'Klient', days: 7 }),
  });
  assert.equal((await worker.fetch(post('https://annen.example.invalid'), dev)).status, 403, 'annen side');
  assert.equal((await worker.fetch(post(null), dev)).status, 403, 'uten Origin');
  const made = await (await worker.fetch(post('http://localhost'), dev)).json();
  assert.match(made.token, /^wxt_/);
  const list = await (await worker.fetch(new Request('http://localhost/api/me/tokens'), dev)).json();
  assert.deepEqual(list.tokens.map((t) => t.name), ['Klient']);
  assert.equal(list.limits.daily, DAILY);
  assert.equal((await worker.fetch(get('/api/token/v1/stations', made.token), env)).status, 200);
  const del = await worker.fetch(new Request(`http://localhost/api/me/tokens/${made.id}`, { method: 'DELETE', headers: { Origin: 'http://localhost' } }), dev);
  assert.equal((await del.json()).ok, true);
  assert.equal((await worker.fetch(get('/api/token/v1/stations', made.token), env)).status, 401);
  assert.equal((await worker.fetch(new Request('http://localhost/api/admin/tokens'), dev)).status, 404, 'bare eieren ser alle');
});

test('ryddingen sletter utløpte tokener etter 30 dager og tokenene til den som har mistet tilgangen', async () => {
  const access = new Set([PILOT, 'annen@example.invalid']);
  const { db, env } = await setup({ access });
  await createToken(db, PILOT, { days: 7 }, NOW);
  await createToken(db, PILOT, { days: 365 }, NOW);
  await createToken(db, 'annen@example.invalid', { days: 365 }, NOW);
  await createToken(db, OWNER, { days: 365 }, NOW);
  const later = NOW + 36 * 864e5;
  assert.deepEqual(await cleanTokens(env, later), { expired: 0, no_access: 0, unknown: 0 }, 'utløpt for under 30 dager siden');
  assert.deepEqual(await cleanTokens(env, NOW + 38 * 864e5), { expired: 1, no_access: 0, unknown: 0 });
  access.delete('annen@example.invalid');
  const r = await cleanTokens(env, NOW + 38 * 864e5);
  assert.equal(r.no_access, 1);
  assert.ok(!JSON.stringify(r).includes('example.invalid'), 'ingen adresser i svaret');
  assert.deepEqual((await allTokens(db, NOW)).tokens.map((t) => t.email).sort(), [OWNER, PILOT]);
});

test('ryddingen sletter ingenting når tilgangssjekken feiler', async () => {
  const { db, env } = await setup();
  await createToken(db, PILOT, { days: 365 }, NOW);
  env.FLIGHTS = { hasWeatherAccess: async () => { throw new Error('nede'); } };
  assert.deepEqual(await cleanTokens(env, NOW), { expired: 0, no_access: 0, unknown: 1 });
  assert.equal((await allTokens(db, NOW)).tokens.length, 1);
});

// ---------- Tokener fra den felles kontoen (hn_…) ----------

const HN = 'hn_' + 'k'.repeat(43);
function konto(answer) {
  const calls = [];
  return { calls, checkToken: async (t, site, kind) => { calls.push([t, site, kind]); if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer(t, site, kind) : answer; } };
}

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

test('egne tokener (wxt_…) med Konto: nivået gjelder, og uten API i nivået virker de ikke', async () => {
  const { db, env } = await setup();
  let rights = ['api', 'mcp'];
  env.ACCOUNT = { access: async () => ({ ok: true, allowed: true, level: { id: 'x' }, rights, deny: [] }) };
  const { clearKontoCache } = await import('../../src/access.js');
  clearKontoCache();
  const t = await createToken(db, PILOT, { name: 'x', days: 7 }, NOW);
  await storeObs(db, 'apen-1', [{ time: S - 20 * 86400, wind_ms: 9 }]);
  const obs = await (await tokenRoutes(get(`/api/token/v1/stations/apen-1/observations?from=${S - 30 * 86400}&to=${S}`, t.token), env, NOW)).json();
  assert.ok(!obs.some((o) => o.wind_ms === 9), 'uten history:all bare 7 døgn');
  rights = [];
  clearKontoCache();
  assert.equal((await tokenRoutes(get('/api/token/v1/stations', t.token), env, NOW)).status, 401, 'uten api i nivået');
});
