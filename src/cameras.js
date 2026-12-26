// Webkameraene ved stasjonene. Hvilke kameraer det er, adressene og krediteringen står bare i databasen (tabellen
// cameras, src/schema.js), aldri i repoet. Nye kameraer legges inn der.
//
// - Et kamera hører til én stasjon (station) eller alle målerne på samme sted (place). Det vises bare for den som ser
//   en av stasjonene, så kameraet ved en privat stasjon er like privat som stasjonen.
// - mode 'link' (standard): siden viser bare en lenke til kildens side (page_url). Workeren henter aldri bildet. Brukes
//   når eieren av kameraet ikke har sagt ja til at bildet vises hos oss.
// - mode 'image': siden viser siste bilde når det åpnes, hentet gjennom Workeren (GET /api/v1/cameras/<id>/image), så
//   siden bare laster fra egen opprinnelse og brukerens IP aldri sendes til kilden. Bildet lagres ikke: det ligger bare
//   i Cloudflare-hurtiglageret noen minutter. Krever kreditering (credit), ellers vises bare lenken.
// - Adressen til bildet (image_url) går aldri ut av Workeren.

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const WEB = (u) => typeof u === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/|$)/i.test(u);
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = /^image\/(jpeg|png|webp)\b/;
export const MODES = ['link', 'image'];

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** En rad fra cameras til et kamera i datakontrakten (schema/v1/station.json, cameras). */
export function toCamera(c) {
  const image = c.mode === 'image' && WEB(c.image_url) && text(c.credit, 120) ? `/api/v1/cameras/${c.id}/image` : null;
  const refresh = Number.isInteger(c.refresh_s) && c.refresh_s > 0 ? c.refresh_s : null;
  return {
    id: c.id,
    name: text(c.name, 60) || 'Webkamera',
    mode: image ? 'image' : 'link',
    image,
    page_url: WEB(c.page_url) ? c.page_url : null,
    credit: text(c.credit, 120),
    credit_url: WEB(c.credit_url) ? c.credit_url : null,
    refresh_s: refresh,
  };
}

/**
 * Kameraene som er slått på, per stasjon: Map(stasjons-id → [kamera]). rows er stasjonene (med id og place) som
 * brukeren ser. Et kamera uten side og uten bilde hoppes over, fordi det ikke er noe å vise.
 */
export async function camerasFor(db, rows) {
  let list;
  try {
    ({ results: list } = await db.prepare(
      'SELECT id, station, place, name, mode, page_url, image_url, credit, credit_url, refresh_s FROM cameras WHERE enabled = 1 ORDER BY sort, name').all());
  } catch { return new Map(); }
  const out = new Map();
  if (!list.length) return out;
  const cams = list.filter((c) => ID.test(String(c.id))).map((c) => ({ ...c, out: toCamera(c) }))
    .filter((c) => c.out.image || c.out.page_url);
  for (const r of rows) {
    const mine = cams.filter((c) => c.station === r.id || (c.place && c.place === r.place));
    if (mine.length) out.set(r.id, mine.map((c) => c.out));
  }
  return out;
}

/**
 * Siste bilde fra ett kamera, hentet gjennom Workeren. null når kameraet ikke finnes, ikke viser bilder hos oss, eller
 * brukeren ikke ser noen av stasjonene det hører til (samme svar, så det ikke røper noe). 502 når kilden ikke svarer
 * med et bilde.
 */
export async function cameraImage(env, id, { owner = false, fetcher = fetch } = {}) {
  if (!ID.test(String(id))) return null;
  const c = await env.WX_DB.prepare(
    `SELECT c.id, c.mode, c.image_url, c.credit, c.refresh_s FROM cameras c
      WHERE c.id = ?2 AND c.enabled = 1 AND c.mode = 'image'
        AND EXISTS (SELECT 1 FROM stations s WHERE (s.id = c.station OR (c.place IS NOT NULL AND s.place = c.place))
                    AND s.duplicate_of IS NULL AND (?1 = 1 OR s.visibility = 'all'))`).bind(owner ? 1 : 0, String(id)).first();
  if (!c || toCamera(c).mode !== 'image') return null;
  // Kilden spørres høyst én gang per halve oppdateringstakt (mellom 1 og 10 minutter), uansett hvor mange som ser
  const ttl = Math.min(600, Math.max(60, Math.round((c.refresh_s || 600) / 2)));
  const headers = { Accept: 'image/jpeg,image/png,image/webp' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  let r;
  try {
    r = await fetcher(c.image_url, { headers, redirect: 'manual', cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(10e3) });
  } catch { return new Response(null, { status: 502 }); }
  const type = r.headers.get('Content-Type') || '';
  const len = Number(r.headers.get('Content-Length'));
  if (!r.ok || !TYPES.test(type) || len > MAX_BYTES) { await r.body?.cancel(); return new Response(null, { status: 502 }); }
  const body = await r.arrayBuffer();
  if (body.byteLength > MAX_BYTES || !body.byteLength) return new Response(null, { status: 502 });
  const out = { 'Content-Type': type.split(';')[0], 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox" };
  // Når bildet er tatt, slik kilden oppgir det, så siden kan vise alderen
  const lm = Date.parse(r.headers.get('Last-Modified') || '');
  if (Number.isFinite(lm)) out['Last-Modified'] = new Date(lm).toUTCString();
  return new Response(body, { headers: out });
}

// Kamerakartet: en lenke til en side med webkameraer rundt et punkt, for alle stasjoner (app_kv 'camera_map', JSON
// { url, label, credit, credit_url }). url er en https-adresse med {lat} og {lon}. Bare en lenke: Workeren henter
// ingenting derfra. Uten gyldig oppsett er det av.
const MAP_MS = 5 * 60e3;
let mapConf = { at: 0, db: null, v: null };
const HTTPS = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?\//i.test(u);

/** { enabled, url, label, credit, credit_url } for siden. url har {lat} og {lon}. */
export async function cameraMap(db, now = Date.now()) {
  if (mapConf.v && mapConf.db === db && now - mapConf.at < MAP_MS) return mapConf.v;
  let v = { enabled: false };
  try {
    const r = await db.prepare("SELECT v FROM app_kv WHERE k = 'camera_map'").first();
    const c = r ? JSON.parse(r.v) : null;
    if (c && HTTPS(c.url) && c.url.includes('{lat}') && c.url.includes('{lon}')) {
      v = { enabled: true, url: c.url, label: text(c.label, 60) || 'Webkameraer i nærheten', credit: text(c.credit, 80), credit_url: HTTPS(c.credit_url) ? c.credit_url : null };
    }
  } catch { v = { enabled: false }; }
  mapConf = { at: now, db, v };
  return v;
}
export const resetCameraMap = () => { mapConf = { at: 0, db: null, v: null }; };
