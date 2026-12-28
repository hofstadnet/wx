// Nøkler som innsamleren kan sende med til en kilde. feeds.auth peker på et navn i tabellen auth_keys, og nøkkelen
// sendes bare til verten som står ved navnet der, så en kilde i databasen aldri kan få en nøkkel som hører til en annen
// tjeneste. auth_keys skrives aldri fra API-et. Verdiene ligger i hemmelighetene til Workeren, aldri i databasen eller
// repoet.
//
// Måtene (auth_keys.mode):
// - basic-user: nøkkelen som brukernavn i Basic, med tomt passord
// - query: nøkkelen som parameteren param på adressen
// - query-pair: verdien er «<a>:<b>», og de to delene blir parameterne param og param2
// - body: nøkkelen legges i kroppen av formatet selv (formatets request), aldri i adressen
// - header: nøkkelen i hodet param (bildevurderingen, src/vision.js)
// extra (JSON, valgfritt): { "header": "<navn>", "secret": "<hemmelighet>" } sender en hemmelighet til i et hode.

const CACHE_MS = 5 * 60e3;
const MODES = new Set(['basic-user', 'query', 'query-pair', 'body', 'header']);
let cache = { at: 0, db: null, map: null };

function specOf(r) {
  if (!r || !MODES.has(r.mode) || !/^[a-z0-9.-]+$/i.test(r.host || '')) return undefined;
  if (r.mode === 'header' && !/^[a-z][a-z0-9-]{1,40}$/i.test(r.param || '')) return undefined;
  if ((r.mode === 'query' && !r.param) || (r.mode === 'query-pair' && !(r.param && r.param2))) return undefined;
  let extra = null;
  try { extra = r.extra ? JSON.parse(r.extra) : null; } catch { return undefined; }
  if (extra && !(typeof extra.header === 'string' && typeof extra.secret === 'string')) return undefined;
  return { host: r.host.toLowerCase(), mode: r.mode, param: r.param || null, param2: r.param2 || null, extra };
}

/** Oppsettet for alle nøklene fra databasen: Map navn → spec. Bufret en kort stund per isolat. */
export async function authSpecs(db, now = Date.now()) {
  if (cache.map && cache.db === db && now - cache.at < CACHE_MS) return cache.map;
  const map = new Map();
  try {
    const { results } = await db.prepare('SELECT name, host, mode, param, param2, extra FROM auth_keys').all();
    for (const r of results) { const s = specOf(r); if (s) map.set(r.name, s); }
  } catch { /* uten tabellen: ingen nøkler */ }
  cache = { at: now, db, map };
  return map;
}
export const resetAuthSpecs = () => { cache = { at: 0, db: null, map: null }; };

/** Oppsettet for et nøkkelnavn, eller undefined når navnet er ukjent. */
export const authSpec = (specs, name) => (name && specs?.get(name)) || undefined;

function spec(specs, feed) {
  const s = authSpec(specs, feed.auth);
  if (!s) throw new Error('ukjent nøkkel');
  return s;
}

function check(env, feed, s) {
  const u = new URL(feed.url);
  if (u.hostname !== s.host) throw new Error('nøkkelen hører til en annen vert');
  if (u.protocol !== 'https:') throw new Error('nøkkelen krever https');
  if (!env[feed.auth]) throw new Error('mangler nøkkel');
}

/** Adressen kallet gjøres mot: for nøkler som sendes som parameter, med nøkkelen lagt på. */
export function authUrl(env, feed, specs) {
  if (!feed.auth) return feed.url;
  const s = spec(specs, feed);
  if (s.mode !== 'query' && s.mode !== 'query-pair') return feed.url;
  check(env, feed, s);
  const u = new URL(feed.url);
  if (s.mode === 'query-pair') {
    const v = String(env[feed.auth]);
    const i = v.indexOf(':');
    if (i < 1 || i === v.length - 1) throw new Error('ugyldig nøkkel');
    u.searchParams.set(s.param, v.slice(0, i));
    u.searchParams.set(s.param2, v.slice(i + 1));
  } else u.searchParams.set(s.param, env[feed.auth]);
  return u.href;
}

/** Ekstra hoder en nøkkel trenger (en hemmelighet ved siden av nøkkelen), eller {}. */
export function authExtraHeaders(env, feed, specs) {
  if (!feed.auth) return {};
  const s = spec(specs, feed);
  if (!s.extra) return {};
  check(env, feed, s);
  if (!env[s.extra.secret]) throw new Error('mangler nøkkel');
  return { [s.extra.header]: env[s.extra.secret] };
}

/** Nøkkelen til en kilde som sender den i kroppen, sjekket mot verten. */
export function authBody(env, feed, specs) {
  const s = feed.auth && authSpec(specs, feed.auth);
  if (!s || s.mode !== 'body') throw new Error('kilden mangler nøkkel');
  check(env, feed, s);
  return env[feed.auth];
}

/** Authorization-hodet for en kilde, eller null. Kaster hvis kilden ber om en nøkkel den ikke får. */
export function authHeader(env, feed, specs) {
  if (!feed.auth) return null;
  const s = spec(specs, feed);
  check(env, feed, s);
  return s.mode === 'basic-user' ? `Basic ${btoa(`${env[feed.auth]}:`)}` : null;
}
