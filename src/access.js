// Innlogging med Cloudflare Access.
//
// Access står foran /api/ (infra/, beslutning 0009), i samme team og med samme Google-innlogging som Flylogg, så den som
// er logget inn der, slipper å logge inn igjen. Workeren stoler ikke bare på at Access står foran: hver forespørsel
// til API-et må ha en gyldig JWT i hodet Cf-Access-Jwt-Assertion, med riktig utsteder, mottaker (aud) og utløp.
//
// Hvem som har tilgang:
// - OWNER_EMAIL: eieren, som også kan legge inn stasjoner og kilder. Eieren slipper alltid inn.
// - Den felles kontoen (hofstadnet/account) avgjør for alle andre, over service binding (ACCOUNT.access(email,
//   'vaeret')). Det finnes ingen annen tilgangsliste. Mangler bindingen, eller svarer ikke Konto, slipper bare eieren inn.
// Alle verdiene er hemmeligheter (wrangler secret). Ingen adresser står i repoet.
//
// Nøklene til Access hentes med tidsavbrudd (CERT_TIMEOUT_MS) og huskes i en time. En JWT med ukjent nøkkel (kid) gir
// høyst én ny henting i minuttet (CERT_RETRY_MS), så påfunne nøkler ikke gir et kall til Access for hver forespørsel.

const CERT_TTL_MS = 60 * 60 * 1000;
export const CERT_TIMEOUT_MS = 5000;
export const CERT_RETRY_MS = 60 * 1000;
// at: når nøklene sist ble hentet. tried: når de sist ble forsøkt hentet, også uten hell.
let certCache = { at: 0, tried: 0, team: '', keys: new Map() };
/** Bare for testene. */
export const clearCertCache = () => { certCache = { at: 0, tried: 0, team: '', keys: new Map() }; };

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const decodeJson = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

async function keysFor(team, kid) {
  const now = Date.now();
  const fresh = certCache.team === team && now - certCache.at <= CERT_TTL_MS;
  // Ukjent nøkkel med ferske nøkler: hent igjen bare når det er gått et minutt siden forrige forsøk
  if (fresh && (!kid || certCache.keys.has(kid) || now - certCache.tried < CERT_RETRY_MS)) return certCache.keys;
  certCache.tried = now;
  try {
    const r = await fetch(`https://${team}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(CERT_TIMEOUT_MS) });
    if (!r.ok) throw new Error('Fikk ikke hentet nøklene til Access');
    const { keys } = await r.json();
    const map = new Map();
    for (const jwk of keys || []) {
      if (jwk.kty !== 'RSA') continue;
      map.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    certCache = { at: now, tried: now, team, keys: map };
  } catch (e) {
    // Har vi ferske nøkler, gjelder de fortsatt (den ukjente nøkkelen avvises). Ellers kan ingen JWT sjekkes.
    if (fresh) return certCache.keys;
    throw e;
  }
  return certCache.keys;
}

/** Sjekker JWT-en fra Access. Gir e-postadressen, eller null. */
export async function accessEmail(req, env) {
  const team = env.ACCESS_TEAM_DOMAIN, aud = env.ACCESS_AUD;
  if (!team || !aud) return null;
  const jwt = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt || jwt.length > 8192) return null;
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = decodeJson(parts[0]); payload = decodeJson(parts[1]); } catch { return null; }
  if (header.alg !== 'RS256' || !header.kid) return null;
  const key = (await keysFor(team, header.kid)).get(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  // ACCESS_AUD kan være flere mottakere skilt med komma, så samme tjeneste godtar innlogging fra flere Access-apper.
  const allowed = String(aud).split(',').map((x) => x.trim()).filter(Boolean);
  if (payload.iss !== `https://${team}` || !auds.some((x) => allowed.includes(x))) return null;
  if (typeof payload.exp !== 'number' || payload.exp < now) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) return null;
  return typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
}

const list = (s) => String(s || '').split(/[;,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/**
 * Gir { email, owner, … } for innlogget bruker med tilgang, ellers null. Svarer ikke Konto, gis { unavailable: true }:
 * da er tilgangen ukjent, ikke avslått. Ingen data gis ut, men siden sier at tilgangen ikke kan sjekkes akkurat nå, i
 * stedet for at brukeren ikke har tilgang. En tidligere avgjørelse huskes ikke.
 */
export async function userFor(req, env) {
  let email = await accessEmail(req, env);
  // Bare lokalt (wrangler dev): testbruker fra .dev.vars
  if (!email && env.DEV_USER && new URL(req.url).hostname === 'localhost') email = String(env.DEV_USER).toLowerCase();
  if (!email) return null;
  try { return await accessFor(email, env, { strict: true }); } catch { return { unavailable: true }; }
}

const KONTO_TTL_MS = 60 * 1000;
const kontoCache = new Map();
const learnCache = new Map();
/** Bare for testene. */
export const clearKontoCache = () => { kontoCache.clear(); learnCache.clear(); };

/**
 * Gir { email, owner, level, rights, deny } når adressen har tilgang nå, ellers null. Eieren alltid, alle andre bare
 * med et ja fra Konto. strict: kast når Konto ikke svarer, i stedet for å gi null, så userFor kan skille «ukjent» fra
 * «nei».
 */
export async function accessFor(email, env, { strict = false } = {}) {
  email = String(email || '').toLowerCase();
  if (!email) return null;
  if (list(env.OWNER_EMAIL).includes(email)) return { email, owner: true };
  // Uten bindingen ACCOUNT (lokalt og i testene) slipper bare eieren inn
  if (!env.ACCOUNT?.access) return null;
  // Et ja huskes høyst 60 s, et nei huskes ikke. Svarer ikke Konto, slipper bare eieren inn (over), aldri flere.
  const hit = kontoCache.get(email);
  if (hit && Date.now() - hit.at < KONTO_TTL_MS) return hit.user;
  let r;
  try { r = await env.ACCOUNT.access(email, 'vaeret'); } catch (e) { if (strict) throw e; return null; }
  if (!r?.ok) { if (strict) throw new Error('Konto svarer ikke'); return null; }
  if (!r.allowed) { kontoCache.delete(email); return null; }
  const user = { email, owner: false, level: r.level?.id || 'basic', rights: Array.isArray(r.rights) ? r.rights : [], deny: Array.isArray(r.deny) ? r.deny : [] };
  if (kontoCache.size > 500) kontoCache.clear();
  kontoCache.set(email, { at: Date.now(), user });
  return user;
}

/**
 * Om personen har tilgang til Kunnskap (kurset i meteorologi på den samlede siden), så Været bare viser lenkene dit for
 * dem som kan åpne dem. Eieren alltid. Svaret huskes 60 s. Feil eller ingen svar fra Konto betyr nei: da vises bare
 * ingen lenker.
 */
export async function canLearn(user, env) {
  if (user?.owner) return true;
  const email = String(user?.email || '').toLowerCase();
  if (!email || !env.ACCOUNT?.access) return false;
  const hit = learnCache.get(email);
  if (hit && Date.now() - hit.at < KONTO_TTL_MS) return hit.ok;
  let ok = false;
  try { const r = await env.ACCOUNT.access(email, 'kunnskap'); ok = !!(r?.ok && r.allowed); } catch { return false; }
  if (learnCache.size > 500) learnCache.clear();
  learnCache.set(email, { at: Date.now(), ok });
  return ok;
}

/** Skriving krever JSON og at nettleseren sier at forespørselen kommer fra samme opprinnelse (eller ikke sier noe).
 * Den samlede siden (APP_ORIGINS i wrangler.jsonc, beslutning 0002 i hofstadnet/app) viser Været under /vaeret/ over
 * service binding, så opphavet der godtas også. Andre nettsider kan ikke sette Origin selv. */
export function sameSiteWrite(req, env = {}) {
  const site = req.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return false;
  const origin = req.headers.get('Origin');
  const apps = String(env.APP_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (origin && origin !== new URL(req.url).origin && !apps.includes(origin)) return false;
  if (req.method === 'DELETE') return true;
  return (req.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json');
}
