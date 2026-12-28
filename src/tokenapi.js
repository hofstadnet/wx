// API og MCP med token (beslutning 0010): REST under /api/token/v1/ og MCP på /api/mcp.
//
// - Tokenene lages i den felles kontoen (hofstadnet/account, Konto › Tokener) og begynner med hn_. Været lager ingen
//   tokener selv lenger. Konto sjekker hvert token (ACCOUNT.checkToken) for siden «vaeret», med «api» for REST og «mcp»
//   for MCP, og gir nivået. Da gjelder nivået som på siden: VIP ser VIP-stasjonene, Basic-grensene i tid gjelder, og
//   unntakene per person gjelder (src/viewer.js, src/levels.js). Svarer ikke Konto, gis 503, aldri ja.
// - Tokenene kan bare lese: stasjoner som bare er for eieren (private stasjoner), er aldri med. Administrasjonen
//   (/api/admin/) kan aldri nås med et token.
// - Disse adressene godtar bare «Authorization: Bearer hn_…», aldri innloggingen fra Access. Da kan ikke andre
//   nettsider bruke innloggingen i nettleseren, og CORS kan være åpen. Access slipper dem forbi (infra/main.tf), så
//   Workeren avviser selv alt uten gyldig token.
// - Grenser per token (og per adressen kallet kommer fra): PER_MINUTE enheter i minuttet (bindingen API_LIMIT, per
//   Cloudflare-sted) og DAILY i døgnet (UTC, telt i konto_token_calls med tokenets id hos Konto). Et kall er én enhet,
//   og hvert kall i en MCP-batch er én. Over grensen: 429 med Retry-After.
// - Loggene får aldri tokenet, e-postadressen, spørrestrengen eller innhold fra forespørselen.
// - Svarene følger datakontrakten (docs/kontrakt.md). Hver stasjon har credit og credit_url, som skal vises ved tallene.

import { viewerOf } from './viewer.js';
import { limitsOf, clampFrom } from './levels.js';
import { stations, observations, hours, stationsNear } from './api.js';
import { lapseNear, toSeconds } from './lapse.js';
import { ensureSchema } from './schema.js';
import { VERSION } from './contract.js';

// Tokenene fra den felles kontoen
export const KONTO_PREFIX = 'hn_';
// Samme tall som «simple.limit» for API_LIMIT i wrangler.jsonc
export const PER_MINUTE = 60;
export const DAILY = 2000;
// Samme tall som «simple.limit» for IP_LIMIT i wrangler.jsonc: alle tokener og påfunne tokener fra samme adresse
export const PER_MINUTE_IP = 300;
const MAX_BATCH = 20;
const MCP_VERSION = '2025-06-18';
// MCP-svarene holdes små: målinger høyst to døgn, timeverdier høyst 31 døgn og fem stasjoner
const MCP_OBS_S = 2 * 86400, MCP_HOURS_S = 31 * 86400, MCP_HOURS_STATIONS = 5;
export const CREDIT_NOTE = 'Tallene kommer fra kildene som står i credit og credit_url på hver stasjon. Vis krediteringen ved tallene, og del ikke dataene videre.';

const cors = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600',
};
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
});

const utcDay = (t) => new Date(t).toISOString().slice(0, 10);
const toMidnight = (t) => Math.max(1, Math.ceil((864e5 - (t % 864e5)) / 1000));
export async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- Sjekken på hvert kall ----------

export function bearer(req) {
  const a = req.headers.get('Authorization') || '';
  const t = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  return t.startsWith(KONTO_PREFIX) && t.length >= 40 && t.length <= 80 && /^[A-Za-z0-9_-]+$/.test(t) ? t : null;
}

/** Gir { user } eller { status, error, retry } (401, 429 eller 503). cost: enheter for kallet. kind: «api» eller «mcp». */
export async function tokenUser(req, env, cost = 1, now = Date.now(), kind = 'api') {
  const t = bearer(req);
  if (!t) return { status: 401 };
  const hash = await sha256(t);
  // Fartsgrensen før databasen, så et token som sender for mye, ikke belaster D1. Nøkkelen er SHA-256 av tokenet, og
  // i tillegg av adressen kallet kommer fra, så mange påfunne tokener fra samme sted heller ikke slipper gjennom.
  // Adressen brukes bare som nøkkel her, og lagres eller logges aldri.
  // Grensen per adresse (IP_LIMIT) er høyere, så flere brukere bak samme adresse (mobilnett) ikke stopper hverandre.
  const ip = req.headers.get('CF-Connecting-IP');
  const checks = [
    [env.API_LIMIT, hash, `høyst ${PER_MINUTE} i minuttet per token`],
    [env.IP_LIMIT, ip ? 'ip:' + (await sha256(ip)) : null, `høyst ${PER_MINUTE_IP} i minuttet fra samme adresse`],
  ];
  for (const [binding, key, what] of checks) {
    if (binding && key && !(await binding.limit({ key, delta: cost })).success) {
      return { status: 429, retry: 60, error: `For mange kall: ${what}. Vent litt og prøv igjen.` };
    }
  }
  await ensureSchema(env.WX_DB);
  return kontoTokenUser(t, env, cost, now, kind);
}

/** Et token fra den felles kontoen: Konto avgjør, og nivået gjelder. */
async function kontoTokenUser(t, env, cost, now, kind) {
  if (!env.ACCOUNT?.checkToken) return { status: 401 };
  let r;
  try { r = await env.ACCOUNT.checkToken(t, 'vaeret', kind); } catch { return { status: 503, error: 'Kontoen svarer ikke nå. Prøv igjen litt senere.' }; }
  if (!r?.allowed || typeof r.token !== 'string') return { status: 401 };
  const day = utcDay(now);
  const q = await env.WX_DB.prepare(`INSERT INTO konto_token_calls (id, day, calls) VALUES (?1, ?2, ?3)
      ON CONFLICT (id) DO UPDATE SET calls = CASE WHEN day = ?2 THEN calls + ?3 ELSE ?3 END, day = ?2
      WHERE (CASE WHEN konto_token_calls.day = ?2 THEN konto_token_calls.calls ELSE 0 END) + ?3 <= ?4`).bind(r.token, day, cost, DAILY).run();
  if (!(q.meta?.changes > 0)) return { status: 429, retry: toMidnight(now), error: `Dagskvoten er brukt opp: høyst ${DAILY} kall i døgnet per token (UTC).` };
  return { user: { owner: false, level: r.level?.id || null, rights: Array.isArray(r.rights) ? r.rights : [], deny: Array.isArray(r.deny) ? r.deny : [] } };
}

// ---------- REST, samme kontrakt som /api/v1/ ----------

function toUnix(v) {
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v) / 1000;
  if (!Number.isFinite(n)) throw new RangeError('ugyldig tid');
  return Math.floor(n);
}

async function rest(path, url, db, now, user = false) {
  const p = url.searchParams, nowS = Math.floor(now / 1000);
  const opt = { owner: viewerOf(user) }, lim = limitsOf(user);
  let m;
  if (path === '/stations') return json(await stations(db, opt));
  if ((m = path.match(/^\/stations\/([^/]+)\/observations$/))) {
    const to = p.has('to') ? toUnix(p.get('to')) : nowS;
    const from = clampFrom(lim, p.has('from') ? toUnix(p.get('from')) : to - 86400, nowS);
    const obs = await observations(db, m[1], from, to, opt);
    return obs ? json(obs) : json({ error: 'Ikke funnet' }, 404);
  }
  if ((m = path.match(/^\/stations\/([^/]+)\/hours$/))) {
    const to = p.has('to') ? toUnix(p.get('to')) : nowS;
    const from = clampFrom(lim, p.has('from') ? toUnix(p.get('from')) : to - 7 * 86400, nowS);
    const h = (await hours(db, [m[1]], from, to, opt))[m[1]];
    return h ? json(h) : json({ error: 'Ikke funnet' }, 404);
  }
  if (path === '/near') return json(await stationsNear(db, p.get('lat'), p.get('lon'), p.get('km') || 30, opt));
  if (path === '/lapse') {
    const at = p.get('time') ? toUnix(p.get('time')) : nowS;
    return json(await lapseNear(db, p.get('lat'), p.get('lon'), { at, owner: viewerOf(user) }));
  }
  return json({ error: 'Ikke funnet' }, 404);
}

// ---------- MCP (JSON-RPC over HTTP, uten økter) ----------

const num = { type: 'number' };
const time = { type: 'string', description: 'ISO 8601, for eksempel 2026-12-24T12:00:00Z. Standard: nå.' };
export const TOOLS = [
  { name: 'list_stations', description: 'Værstasjonene med siste måling: vind (m/s), kast, retning (grader, der vinden kommer fra), temperatur, posisjon, høyde, type (official, road, private) og kreditering. Valgfritt filter på navn, område eller type.',
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Del av navnet eller området' }, kind: { type: 'string', enum: ['official', 'road', 'private'] }, limit: { type: 'number', description: 'Høyst så mange (standard 50, maks 300)' } } } },
  { name: 'stations_near', description: 'Stasjonene nær et punkt, nærmest først, med avstand i km og siste måling.',
    inputSchema: { type: 'object', properties: { lat: num, lon: num, km: { type: 'number', description: 'Radius i km, standard 30, maks 200' } }, required: ['lat', 'lon'] } },
  { name: 'get_observations', description: 'Målingene fra én stasjon i et tidsrom på høyst to døgn (standard siste seks timer).',
    inputSchema: { type: 'object', properties: { station: { type: 'string' }, from: time, to: time }, required: ['station'] } },
  { name: 'get_hours', description: 'Timeverdier (snitt, kast, min, nedbør) for opptil fem stasjoner i høyst 31 døgn (standard siste døgn).',
    inputSchema: { type: 'object', properties: { stations: { type: 'array', items: { type: 'string' }, maxItems: MCP_HOURS_STATIONS }, from: time, to: time }, required: ['stations'] } },
  { name: 'get_lapse', description: 'Målt temperaturfall (°C per 1000 m) og anslått skybase nær et punkt, ut fra stasjoner i ulik høyde.',
    inputSchema: { type: 'object', properties: { lat: num, lon: num, time }, required: ['lat', 'lon'] } },
];

const tool = (n) => Object.assign(new Error(n), { rpc: -32602 });
const timeArg = (v, dflt) => (v == null || v === '' ? dflt : toSeconds(v));
const brief = (s) => ({ id: s.id, name: s.name, kind: s.kind, area: s.area, lat: s.lat, lon: s.lon, elevation_m: s.elevation_m, source: s.source,
  credit: s.credit, credit_url: s.credit_url, status: s.status, distance_km: s.distance_km, latest: s.latest });

export async function callTool(name, a, db, now = Date.now(), user = false) {
  a = a && typeof a === 'object' ? a : {};
  const nowS = Math.floor(now / 1000), opt = { owner: viewerOf(user) }, lim = limitsOf(user);
  if (name === 'list_stations') {
    let l = await stations(db, opt);
    if (a.q) { const q = String(a.q).toLowerCase(); l = l.filter((s) => `${s.name} ${s.area || ''}`.toLowerCase().includes(q)); }
    if (a.kind) l = l.filter((s) => s.kind === a.kind);
    const lim = Math.min(300, Math.max(1, Math.floor(Number(a.limit)) || 50));
    return { total: l.length, stations: l.slice(0, lim).map(brief), note: CREDIT_NOTE };
  }
  if (name === 'stations_near') {
    const l = await stationsNear(db, a.lat, a.lon, a.km ?? 30, opt);
    return { total: l.length, stations: l.slice(0, 50).map(brief), note: CREDIT_NOTE };
  }
  if (name === 'get_observations') {
    const to = timeArg(a.to, nowS), from = clampFrom(lim, timeArg(a.from, to - 6 * 3600), nowS);
    if (to - from > MCP_OBS_S) throw tool('høyst to døgn per kall');
    const obs = await observations(db, String(a.station ?? ''), from, to, opt);
    if (!obs) return { error: 'Fant ikke stasjonen' };
    const s = (await stations(db, opt)).find((x) => x.id === a.station);
    return { station: s ? brief({ ...s, latest: null }) : null, observations: obs, note: CREDIT_NOTE };
  }
  if (name === 'get_hours') {
    const ids = Array.isArray(a.stations) ? a.stations.map(String) : [];
    if (!ids.length || ids.length > MCP_HOURS_STATIONS) throw tool(`én til ${MCP_HOURS_STATIONS} stasjoner`);
    const to = timeArg(a.to, nowS), from = clampFrom(lim, timeArg(a.from, to - 86400), nowS);
    if (to - from > MCP_HOURS_S) throw tool('høyst 31 døgn per kall');
    const h = await hours(db, ids, from, to, opt);
    const st = (await stations(db, opt)).filter((x) => h[x.id]).map((x) => brief({ ...x, latest: null }));
    return { stations: st, hours: h, note: CREDIT_NOTE };
  }
  if (name === 'get_lapse') return { ...(await lapseNear(db, a.lat, a.lon, { at: timeArg(a.time, nowS), owner: viewerOf(user) })), note: CREDIT_NOTE };
  throw Object.assign(new Error('Ukjent verktøy'), { rpc: -32602 });
}

async function mcp(body, db, now, user = false) {
  const one = async (msg) => {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Ugyldig forespørsel' } };
    if (msg.id === undefined) return null; // varsler (notifications/initialized) får ikke svar
    const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    try {
      if (msg.method === 'initialize') {
        return ok({ protocolVersion: MCP_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'wx', version: `${VERSION}.0.0` },
          instructions: `Værmålinger fra stasjoner i fjellet, langs veiene og fra offisielle stasjoner, for paragliding og termikk. Bare lesing. Vind i m/s, retning i grader der vinden kommer fra, tid i UTC. ${CREDIT_NOTE}` });
      }
      if (msg.method === 'ping') return ok({});
      if (msg.method === 'tools/list') return ok({ tools: TOOLS });
      if (msg.method === 'tools/call') {
        let res;
        try { res = await callTool(msg.params?.name, msg.params?.arguments, db, now, user); } catch (e) {
          if (e instanceof RangeError) res = { error: e.message }; else throw e;
        }
        return ok({ content: [{ type: 'text', text: JSON.stringify(res) }], structuredContent: res, isError: !!res?.error });
      }
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Ukjent metode' } };
    } catch (e) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: e.rpc || -32603, message: e.rpc ? e.message : 'Noe gikk galt' } };
    }
  };
  let out;
  if (Array.isArray(body)) { out = []; for (const msg of body.slice(0, MAX_BATCH)) { const x = await one(msg); if (x) out.push(x); } } else out = await one(body);
  if (!out || (Array.isArray(out) && !out.length)) return new Response(null, { status: 202, headers: cors });
  return json(out, 200, cors);
}

/** true for adressene som bare godtar token. Workeren sender dem hit før noe annet i API-et. */
export const isTokenPath = (path) => path === '/api/mcp' || path.startsWith('/api/token/');

/** /api/token/v1/* og /api/mcp. */
export async function tokenRoutes(req, env, now = Date.now()) {
  const url = new URL(req.url), path = url.pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const denied = () => json({ error: 'Mangler eller ugyldig token. Send «Authorization: Bearer hn_…». Tokenet lages under Konto › Tokener.' }, 401, { 'WWW-Authenticate': 'Bearer', ...cors });
  if (!bearer(req)) return denied();
  let body;
  if (path === '/api/mcp') {
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST', ...cors } });
    const len = Number(req.headers.get('Content-Length') || 0);
    if (len > 64 * 1024) return json({ error: 'For stor forespørsel' }, 413, cors);
    const text = await req.text();
    if (text.length > 64 * 1024) return json({ error: 'For stor forespørsel' }, 413, cors);
    try { body = JSON.parse(text); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Ugyldig JSON' } }, 400, cors); }
  } else if (req.method !== 'GET') return json({ error: 'API-et kan bare lese' }, 405, { Allow: 'GET', ...cors });
  const cost = Array.isArray(body) ? Math.max(1, Math.min(MAX_BATCH, body.length)) : 1;
  const u = await tokenUser(req, env, cost, now, path === '/api/mcp' ? 'mcp' : 'api');
  if (u.status === 401) return denied();
  if (u.status === 429) return json({ error: u.error }, 429, { 'Retry-After': String(u.retry), ...cors });
  if (u.status === 503) return json({ error: u.error }, 503, { 'Retry-After': '60', ...cors });
  try {
    if (path === '/api/mcp') return await mcp(body, env.WX_DB, now, u.user);
    const m = path.match(/^\/api\/token\/v1(\/.*)$/);
    const r = m ? await rest(m[1], url, env.WX_DB, now, u.user) : json({ error: 'Ikke funnet' }, 404);
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    return r;
  } catch (e) {
    if (e instanceof RangeError) return json({ error: e.message }, 400, cors);
    console.log(JSON.stringify({ job: 'token-api', error: 'intern feil' }));
    return json({ error: 'Intern feil' }, 500, cors);
  }
}
