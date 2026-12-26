// Webkameraene ved stasjonene. Hvilke kameraer det er, adressene og krediteringen står bare i databasen (tabellen
// cameras, src/schema.js), aldri i repoet. Nye kameraer legges inn der.
//
// - Et kamera hører til én stasjon (station) eller alle målerne på samme sted (place). Det vises bare for den som ser
//   en av stasjonene, så kameraet ved en privat stasjon er like privat som stasjonen.
// - mode 'link' (standard): siden viser bare en lenke til kildens side (page_url). Workeren henter aldri bildet. Brukes
//   når eieren av kameraet ikke har sagt ja til at bildet vises hos oss.
// - mode 'image': siden viser siste bilde når det åpnes, hentet gjennom Workeren (GET /api/v1/cameras/<id>/image), så
//   siden bare laster fra egen opprinnelse og brukerens IP aldri sendes til kilden. Bildet lagres ikke: det ligger bare
//   i Cloudflare-hurtiglageret noen minutter, og med no_cache = 1 ikke der heller. Krediteringen (credit) vises når den
//   er satt; kilder som krever det, skal ha den.
// - Tidslinja (archive_h > 0, av som standard): cameraArchiveJob tar vare på bildene i R2 (RAW, cam/<id>/<ms>) i så
//   mange timer, høyst 72, og sletter dem etterpå. Slås bare på der vilkårene eller eieren tillater lagring. Bildene
//   hentes bak innloggingen med samme synlighet som kameraet (cameraShots, cameraShot).
// - Adressen til bildet (image_url) går aldri ut av Workeren.
// - Kameraer med posisjon (lat, lon) vises ved stasjonene som står innenfor near_m meter (standard 1500). Det gjelder
//   kameraene fra en kameraliste (app_kv 'camera_sources', cameraJob), og kameraer med stasjon eller sted når near_m er
//   satt. Slike kameraer er åpne for alle som er logget inn, også når stasjonen eller stedet er privat.

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const WEB = (u) => typeof u === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/|$)/i.test(u);
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = /^image\/(jpeg|png|webp)\b/;
export const MODES = ['link', 'image'];

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** En rad fra cameras til et kamera i datakontrakten (schema/v1/station.json, cameras). */
export function toCamera(c) {
  const image = c.mode === 'image' && WEB(c.image_url) ? `/api/v1/cameras/${c.id}/image` : null;
  const refresh = Number.isInteger(c.refresh_s) && c.refresh_s > 0 ? c.refresh_s : null;
  const keep = archiveHours(c);
  return {
    // Bare når tidslinja er på: bildene de siste timene (GET /api/v1/cameras/<id>/shots)
    ...(image && keep ? { shots: `/api/v1/cameras/${c.id}/shots`, archive_h: keep } : {}),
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
      'SELECT id, station, place, name, mode, page_url, image_url, credit, credit_url, refresh_s, lat, lon, near_m, archive_h FROM cameras WHERE enabled = 1 ORDER BY sort, name').all());
  } catch { return new Map(); }
  const out = new Map();
  if (!list.length) return out;
  const cams = list.filter((c) => ID.test(String(c.id))).map((c) => ({ ...c, out: toCamera(c) }))
    .filter((c) => c.out.image || c.out.page_url);
  const fixed = cams.filter((c) => c.station || c.place);
  const add = (id, c) => { const l = out.get(id) || []; if (l.length < 12 && !l.includes(c.out)) l.push(c.out); out.set(id, l); };
  for (const r of rows) for (const c of fixed) if (c.station === r.id || (c.place && c.place === r.place)) add(r.id, c);
  // Kameraer med posisjon: stasjonene i et rutenett (ca. 2 km), så hvert kamera bare ser på stasjonene rundt seg
  const geo = cams.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && ((!c.station && !c.place) || c.near_m != null));
  if (geo.length) {
    const cell = (lat, lon) => `${Math.floor(lat * 50)}:${Math.floor(lon * 20)}`;
    const grid = new Map();
    for (const r of rows) {
      if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
      const k = cell(r.lat, r.lon);
      (grid.get(k) || grid.set(k, []).get(k)).push(r);
    }
    // Rutene er ca. 2,2 × 2,3 km, så near_m over 2 km trenger flere ruter rundt
    const hits = new Map();
    for (const c of geo) {
      const near = Math.min(5000, Math.max(50, c.near_m || NEAR_M));
      const la = Math.floor(c.lat * 50), lo = Math.floor(c.lon * 20), n = Math.ceil(near / 2000);
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
        for (const r of grid.get(`${la + i}:${lo + j}`) || []) {
          const d = meters(c, r);
          if (d <= near) (hits.get(r.id) || hits.set(r.id, []).get(r.id)).push([d, c]);
        }
      }
    }
    // Nærmeste først ved hver stasjon
    for (const [id, l] of hits) for (const [, c] of l.sort((a, b) => a[0] - b[0])) add(id, c);
  }
  return out;
}

const NEAR_M = 1500;
const rad = (d) => (d * Math.PI) / 180;
function meters(a, b) {
  const x = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371e3 * 2 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/**
 * Siste bilde fra ett kamera, hentet gjennom Workeren. null når kameraet ikke finnes, ikke viser bilder hos oss, eller
 * brukeren ikke ser noen av stasjonene det hører til (samme svar, så det ikke røper noe). 502 når kilden ikke svarer
 * med et bilde.
 */
export async function cameraImage(env, id, { owner = false, fetcher = fetch } = {}) {
  const c = await visibleCamera(env.WX_DB, id, owner);
  if (!c || toCamera(c).mode !== 'image') return null;
  const got = await fetchImage(env, c, fetcher);
  if (!got) return new Response(null, { status: 502 });
  const out = imageHeaders(got.type, c.no_cache ? 'no-store' : 'private, max-age=60');
  // Når bildet er tatt, slik kilden oppgir det, så siden kan vise alderen
  if (got.lm != null) out['Last-Modified'] = new Date(got.lm).toUTCString();
  return new Response(got.body, { headers: out });
}

const imageHeaders = (type, cache) => ({ 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox" });

/** Kameraet når brukeren ser det (samme regler som i camerasFor), ellers null. Samme svar for ukjent og skjult. */
async function visibleCamera(db, id, owner) {
  if (!ID.test(String(id))) return null;
  return db.prepare(
    `SELECT c.id, c.mode, c.image_url, c.credit, c.refresh_s, c.no_cache, c.archive_h FROM cameras c
      WHERE c.id = ?2 AND c.enabled = 1
        AND ((c.lat IS NOT NULL AND c.lon IS NOT NULL AND ((c.station IS NULL AND c.place IS NULL) OR c.near_m IS NOT NULL))
          OR EXISTS (SELECT 1 FROM stations s WHERE (s.id = c.station OR (c.place IS NOT NULL AND s.place = c.place))
                    AND s.duplicate_of IS NULL AND (?1 = 1 OR s.visibility = 'all')))`).bind(owner ? 1 : 0, String(id)).first();
}

/** Henter bildet fra kilden: { body, type, lm } eller null når kilden ikke svarer med et bilde. */
async function fetchImage(env, c, fetcher) {
  // Kilden spørres høyst én gang per halve oppdateringstakt (mellom 1 og 10 minutter), uansett hvor mange som ser
  const ttl = Math.min(600, Math.max(60, Math.round((c.refresh_s || 600) / 2)));
  const headers = { Accept: 'image/jpeg,image/png,image/webp' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  let r;
  try {
    // no_cache: rett gjennom, uten hurtiglager hos Cloudflare eller i nettleseren
    const how = c.no_cache ? { cache: 'no-store' } : { cf: { cacheTtl: ttl, cacheEverything: true } };
    r = await fetcher(c.image_url, { headers, redirect: 'manual', ...how, signal: AbortSignal.timeout(10e3) });
  } catch { return null; }
  const type = r.headers.get('Content-Type') || '';
  const len = Number(r.headers.get('Content-Length'));
  if (!r.ok || !TYPES.test(type) || len > MAX_BYTES) { await r.body?.cancel(); return null; }
  const body = await r.arrayBuffer();
  if (body.byteLength > MAX_BYTES || !body.byteLength) return null;
  const lm = Date.parse(r.headers.get('Last-Modified') || '');
  return { body, type: type.split(';')[0], lm: Number.isFinite(lm) ? lm : null };
}

// Tidslinja. Bildene ligger i R2 under cam/<kamera>/<tidspunkt i ms>, med tidspunktet fra kilden (Last-Modified) eller
// når det ble hentet. Ingen kopi i D1: lista over bildene er lista i R2.
const MAX_KEEP_H = 72;
const SHOTS = 'cam/';
const archiveHours = (c) => (Number.isInteger(c.archive_h) && c.archive_h > 0 ? Math.min(MAX_KEEP_H, c.archive_h) : 0);
const shotKey = (id, at) => `${SHOTS}${id}/${String(at).padStart(13, '0')}`;

async function listShots(bucket, prefix) {
  const out = [];
  let cursor;
  do {
    const l = await bucket.list({ prefix, cursor, limit: 1000, include: ['customMetadata'] });
    out.push(...l.objects);
    cursor = l.truncated ? l.cursor : null;
  } while (cursor && out.length < 20000);
  return out;
}

/**
 * Tar vare på bildene fra kameraene med tidslinje (archive_h > 0), og sletter bilder som er eldre enn archive_h timer
 * eller fra kameraer der tidslinja er slått av. Kjøres hvert femte minutt; et nytt bilde hentes når forrige er minst
 * én oppdateringstakt gammelt, og lagres bare når det er nytt.
 */
export async function cameraArchiveJob(env, { fetcher = fetch, now = Date.now() } = {}) {
  if (!env.RAW) return { saved: 0, removed: 0 };
  const { results } = await env.WX_DB.prepare(
    "SELECT id, mode, image_url, refresh_s, no_cache, archive_h FROM cameras WHERE enabled = 1 AND archive_h > 0").all();
  const cams = new Map(results.filter((c) => ID.test(String(c.id)) && toCamera(c).mode === 'image').map((c) => [c.id, c]));
  const all = await listShots(env.RAW, SHOTS);
  const last = new Map();
  const old = [];
  for (const o of all) {
    const [, id, ms] = o.key.split('/');
    const at = Number(ms);
    const c = cams.get(id);
    if (!c || !Number.isFinite(at) || at < now - archiveHours(c) * 3600e3) { old.push(o.key); continue; }
    if (!last.has(id) || at > last.get(id).at) last.set(id, { at, sha: o.customMetadata?.sha || null, got: Number(o.customMetadata?.got) || at });
  }
  for (let i = 0; i < old.length; i += 1000) await env.RAW.delete(old.slice(i, i + 1000));
  let saved = 0;
  for (const c of [...cams.values()].slice(0, 30)) {
    const prev = last.get(c.id);
    const step = Math.max(300, c.refresh_s || 600) * 1000;
    // Hentes igjen når forrige bilde er en takt gammelt, men ikke oftere enn hvert femte minutt
    if (prev && (now - prev.at < step - 60e3 || now - prev.got < 290e3)) continue;
    const got = await fetchImage(env, c, fetcher);
    if (!got) continue;
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', got.body))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
    const at = got.lm != null && got.lm <= now + 60e3 ? got.lm : now;
    if (prev && (sha === prev.sha || at <= prev.at)) continue;
    await env.RAW.put(shotKey(c.id, at), got.body, { httpMetadata: { contentType: got.type }, customMetadata: { sha, got: String(now) } });
    saved++;
  }
  return { saved, removed: old.length };
}

/** Bildene i tidslinja til et kamera: { camera, archive_h, shots: [{ at, image }] }, eldste først. null som cameraImage. */
export async function cameraShots(env, id, { owner = false, now = Date.now() } = {}) {
  const c = await visibleCamera(env.WX_DB, id, owner);
  const keep = c && toCamera(c).mode === 'image' ? archiveHours(c) : 0;
  if (!keep || !env.RAW) return null;
  const from = now - keep * 3600e3;
  const shots = (await listShots(env.RAW, `${SHOTS}${c.id}/`))
    .map((o) => Number(o.key.split('/')[2])).filter((at) => Number.isFinite(at) && at >= from).sort((a, b) => a - b)
    .map((at) => ({ at: new Date(at).toISOString(), image: `/api/v1/cameras/${c.id}/shots/${at}` }));
  return { camera: c.id, archive_h: keep, shots };
}

/** Ett bilde fra tidslinja. Uforanderlig, så nettleseren kan ta vare på det mens siden er åpen. */
export async function cameraShot(env, id, at, { owner = false, now = Date.now() } = {}) {
  const c = await visibleCamera(env.WX_DB, id, owner);
  const keep = c && toCamera(c).mode === 'image' ? archiveHours(c) : 0;
  const ms = Number(at);
  if (!keep || !env.RAW || !/^\d{1,13}$/.test(String(at)) || ms < now - keep * 3600e3) return null;
  const o = await env.RAW.get(shotKey(c.id, ms));
  if (!o) return null;
  const out = imageHeaders(o.httpMetadata?.contentType || 'image/jpeg', 'private, max-age=3600, immutable');
  out['Last-Modified'] = new Date(ms).toUTCString();
  return new Response(o.body, { headers: out });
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

// Kameralister (app_kv 'camera_sources', JSON-liste). Hver kilde er en GeoJSON-liste med punkter, og feltnavnene står i
// oppsettet, så koden ikke kjenner kilden:
//   { id, url, fields: { id, name, direction, image, page, ok, ok_value }, credit, credit_url, mode, refresh_s,
//     near_m, every_h }
// - id: kort navn på kilden (a-z, 0-9, -), brukes foran id-en til kameraene.
// - url og fields.image må være https. Bare punktene i lista blir kameraer; de som forsvinner, slås av.
// - ok/ok_value: feltet og verdien som betyr at kameraet virker (ellers slås det av til det virker igjen).
// Lista hentes én gang per every_h timer (standard 24).

const MAX_LIST = 20 * 1024 * 1024;
const SRC = /^[a-z0-9][a-z0-9-]{0,11}$/;

function camId(src, ref) {
  const r = String(ref).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const id = `${src}-${r}`.slice(0, 40).replace(/-+$/, '');
  return ID.test(id) && r ? id : null;
}

/** Kameraene fra én liste (GeoJSON), som rader til cameras. Ugyldige punkter hoppes over. */
export function parseCameraList(conf, data) {
  const f = conf.fields || {};
  const out = [];
  for (const ft of Array.isArray(data?.features) ? data.features : []) {
    const p = ft?.properties || {};
    const [lon, lat] = ft?.geometry?.type === 'Point' ? ft.geometry.coordinates : [];
    const id = camId(conf.id, p[f.id]);
    const image = p[f.image];
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (typeof image !== 'string' || !HTTPS(image)) continue;
    const base = text(p[f.name], 40), dir = text(p[f.direction], 30);
    const page = f.page ? p[f.page] : null;
    out.push({
      id, ext_ref: String(p[f.id]).slice(0, 60), lat, lon, image_url: image,
      name: [base, dir ? `mot ${dir}` : null].filter(Boolean).join(' ').slice(0, 60) || 'Webkamera',
      page_url: typeof page === 'string' && HTTPS(page) ? page : null,
      enabled: f.ok ? (p[f.ok] === f.ok_value ? 1 : 0) : 1,
    });
  }
  return out;
}

/** Henter kameralistene som er gamle nok, og oppdaterer cameras. Gir antall per kilde, aldri adresser. */
export async function cameraJob(env, { fetcher = fetch, now = Date.now() } = {}) {
  const db = env.WX_DB;
  const row = await db.prepare("SELECT v FROM app_kv WHERE k = 'camera_sources'").first();
  let list = [];
  try { list = row ? JSON.parse(row.v) : []; } catch { list = []; }
  const done = {};
  for (const conf of Array.isArray(list) ? list.slice(0, 8) : []) {
    if (!conf || !SRC.test(String(conf.id)) || !HTTPS(conf.url) || !conf.fields?.id || !conf.fields?.image) continue;
    const key = `camera_sources_at:${conf.id}`;
    const last = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(key).first();
    if (last && now - Number(last.v) < (Number(conf.every_h) || 24) * 3600e3) continue;
    const headers = { Accept: 'application/json' };
    if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
    let cams;
    try {
      const r = await fetcher(conf.url, { headers, redirect: 'manual', signal: AbortSignal.timeout(60e3) });
      if (!r.ok) { await r.body?.cancel(); done[conf.id] = { error: r.status }; continue; }
      const t = await r.text();
      if (t.length > MAX_LIST) { done[conf.id] = { error: 'stor' }; continue; }
      cams = parseCameraList(conf, JSON.parse(t));
    } catch { done[conf.id] = { error: 'feil' }; continue; }
    if (!cams.length) { done[conf.id] = { n: 0 }; continue; }
    const at = Math.floor(now / 1000);
    const mode = conf.mode === 'image' ? 'image' : 'link';
    const credit = text(conf.credit, 120), creditUrl = WEB(conf.credit_url) ? conf.credit_url : null;
    const refresh = Number.isInteger(conf.refresh_s) && conf.refresh_s > 0 ? conf.refresh_s : null;
    const near = Number.isInteger(conf.near_m) ? conf.near_m : null;
    const stmt = db.prepare(`INSERT INTO cameras (id, name, mode, page_url, image_url, credit, credit_url, refresh_s, enabled, sort, lat, lon, source, ext_ref, near_m, seen_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?11, ?12, ?13, ?14, ?15)
      ON CONFLICT (id) DO UPDATE SET name = ?2, mode = ?3, page_url = ?4, image_url = ?5, credit = ?6, credit_url = ?7, refresh_s = ?8,
        enabled = ?9, lat = ?10, lon = ?11, source = ?12, ext_ref = ?13, near_m = ?14, seen_at = ?15`);
    for (let i = 0; i < cams.length; i += 50) {
      await db.batch(cams.slice(i, i + 50).map((c) => stmt.bind(c.id, c.name, mode, c.page_url, c.image_url, credit, creditUrl, refresh,
        c.enabled, c.lat, c.lon, conf.id, c.ext_ref, near, at)));
    }
    // Kameraer som ikke lenger står i lista, slås av
    await db.prepare('UPDATE cameras SET enabled = 0 WHERE source = ? AND (seen_at IS NULL OR seen_at < ?)').bind(conf.id, at).run();
    await db.prepare('INSERT OR REPLACE INTO app_kv (k, v) VALUES (?, ?)').bind(key, String(now)).run();
    done[conf.id] = { n: cams.length, on: cams.filter((c) => c.enabled).length };
  }
  return done;
}
