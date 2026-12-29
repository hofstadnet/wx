// Varsler i nettleseren (Web Push, beslutning 0022): abonnementene per enhet og sendingen.
//
// - Varselet har ikke noe innhold. Push-tjenesten til nettleseren (Google, Mozilla, Apple, Microsoft) får bare et tomt
//   varsel, og service workeren (public/sw.js) henter teksten fra /api/push/melding med innloggingen. Da trengs ingen
//   kryptering av innhold, og ingenting om stedene eller personen går gjennom push-tjenesten.
// - Nøkkelparet (VAPID, ES256) lages av Workeren selv første gang og ligger i app_kv 'notify:vapid', som ikke er med i
//   sikkerhetskopien. Lages et nytt par, abonnerer siden på nytt av seg selv (public/flyvaer.js).
// - Abonnementene ligger i push_subs: Konto-id-en til personen og adressen hos push-tjenesten, aldri e-postadresser.
//   Bare adresser hos de kjente push-tjenestene godtas (PUSH_HOSTS), så Workeren aldri sendes til en annen adresse.
//   Høyst MAX_SUBS enheter per person. Svarer push-tjenesten 404 eller 410, er abonnementet borte og slettes.
// Loggene har bare antall og status, aldri adresser.

export const KV = 'notify:vapid';
export const MAX_SUBS = 10;
export const TTL_S = 12 * 3600;
// Vertene til push-tjenestene i nettleserne, som endelser. Uten «https://» med vilje: dette er ikke adresser vi henter fra.
export const PUSH_HOSTS = ['fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

/** Godkjent adresse hos en push-tjeneste, ellers null. */
export function cleanEndpoint(v) {
  if (typeof v !== 'string' || v.length > 1024) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase();
  return PUSH_HOSTS.some((p) => h === p || h.endsWith(`.${p}`)) ? u.toString() : null;
}

/** Id-en til abonnementet: sha-256 av adressen, de første 32 tegnene. */
export async function subId(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** Nøkkelparet: { jwk (privat), pub (offentlig, rå, base64url) }. Lages og lagres første gang. */
export async function vapidKeys(db) {
  const row = await db.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first();
  if (row) return JSON.parse(row.v);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { jwk: await crypto.subtle.exportKey('jwk', kp.privateKey), pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)) };
  // To kjøringer samtidig: den første som skriver, gjelder
  await db.prepare('INSERT INTO app_kv (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO NOTHING').bind(KV, JSON.stringify(v)).run();
  return JSON.parse((await db.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first()).v);
}

/** Authorization-headeren for adressen (VAPID, RFC 8292). subject er adressen til siden vår. */
export async function vapidAuth(keys, endpoint, subject, now = Date.now()) {
  const aud = new URL(endpoint).origin;
  const data = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
  return `vapid t=${data}.${b64u(sig)}, k=${keys.pub}`;
}

/** Lagrer abonnementet for personen. Gir id-en, eller null for en adresse som ikke godtas. */
export async function saveSub(db, person, endpoint, now = Date.now()) {
  const ep = cleanEndpoint(endpoint);
  if (!ep || !person) return null;
  const id = await subId(ep);
  await db.prepare(`INSERT INTO push_subs (id, person, endpoint, created_at, fails) VALUES (?1, ?2, ?3, ?4, 0)
    ON CONFLICT (id) DO UPDATE SET person = excluded.person, endpoint = excluded.endpoint, fails = 0`).bind(id, person, ep, Math.floor(now / 1000)).run();
  // Høyst MAX_SUBS enheter: de eldste går ut
  await db.prepare(`DELETE FROM push_subs WHERE person = ?1 AND id NOT IN (SELECT id FROM push_subs WHERE person = ?1 ORDER BY created_at DESC, id LIMIT ?2)`)
    .bind(person, MAX_SUBS).run();
  return id;
}

/** Sletter abonnementet til personen for adressen. */
export async function deleteSub(db, person, endpoint) {
  const ep = cleanEndpoint(endpoint);
  if (!ep || !person) return false;
  const r = await db.prepare('DELETE FROM push_subs WHERE id = ?1 AND person = ?2').bind(await subId(ep), person).run();
  return (r.meta?.changes ?? 0) > 0;
}

/**
 * Sender et tomt varsel til alle enhetene til personen. Gir { sent, gone, failed }. fetcher kan byttes i testene.
 * Et abonnement som er borte (404, 410), slettes. Andre feil telles, og etter fem på rad slettes det også.
 */
export async function pushTo(env, person, { now = Date.now(), fetcher = (...a) => fetch(...a) } = {}) {
  const db = env.WX_DB;
  const { results } = await db.prepare('SELECT id, endpoint, fails FROM push_subs WHERE person = ?1').bind(person).all();
  if (!results.length) return { sent: 0, gone: 0, failed: 0 };
  const keys = await vapidKeys(db);
  const subject = env.WX_HOSTNAME ? `https://${env.WX_HOSTNAME}/` : 'mailto:varsel@example.invalid';
  let sent = 0, gone = 0, failed = 0;
  const st = [];
  for (const s of results) {
    const ep = cleanEndpoint(s.endpoint);
    if (!ep) { st.push(db.prepare('DELETE FROM push_subs WHERE id = ?1').bind(s.id)); gone++; continue; }
    let status = 0;
    try {
      const r = await fetcher(ep, { method: 'POST', headers: { TTL: String(TTL_S), Urgency: 'normal', Authorization: await vapidAuth(keys, ep, subject, now), 'Content-Length': '0' } });
      status = r.status;
    } catch { status = 0; }
    if (status >= 200 && status < 300) { sent++; st.push(db.prepare('UPDATE push_subs SET fails = 0, last_ok = ?2 WHERE id = ?1').bind(s.id, Math.floor(now / 1000))); }
    else if (status === 404 || status === 410) { gone++; st.push(db.prepare('DELETE FROM push_subs WHERE id = ?1').bind(s.id)); }
    else { failed++; st.push((s.fails || 0) >= 4 ? db.prepare('DELETE FROM push_subs WHERE id = ?1').bind(s.id) : db.prepare('UPDATE push_subs SET fails = fails + 1 WHERE id = ?1').bind(s.id)); }
  }
  if (st.length) await db.batch(st);
  return { sent, gone, failed };
}
