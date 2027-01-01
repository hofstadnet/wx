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
//   mange timer, høyst 720 (30 dager), og sletter dem etterpå. Slås bare på der vilkårene eller eieren tillater lagring. Bildene
//   hentes bak innloggingen med samme synlighet som kameraet (cameraShots, cameraShot).
// - Adressen til bildet (image_url) går aldri ut av Workeren.
// - Hvem som ser kameraet (audience): 'station' (standard) betyr at det følger stasjonen eller stedet det hører til, så
//   et kamera ved en privat stasjon er like privat som stasjonen. 'all' betyr alle som er logget inn, og settes bare når
//   eieren har sagt ja. Kameraer fra en kameraliste (app_kv 'camera_sources') har ingen stasjon og er åpne.
// - Åpne kameraer med posisjon (lat, lon) vises også ved stasjonene innenfor near_m meter (standard 1500, høyst 10 km).
//   Nærheten avgjør bare hvor kameraet vises, aldri hvem som ser det: et kamera med audience 'station' vises aldri via
//   nærhet. Ved en annen stasjon enn sin egen får kameraet near_m (avstanden), og siden viser det som «I nærheten».
//   Innenfor 500 m regnes det som stasjonens eget.
// - Samme regel gjelder lista, siste bilde og tidslinja (isOpen, visibleCamera).
// - Deling fra siden (kopier, last ned, GIF av tidslinja) bare når canShare: share i D1, ellers bare kameraer fra en liste.

import { VISIBLE, viewerOf, visArgs, shareOk } from './viewer.js';
import { ensureSchema } from './schema.js';
import { CAMERA_READY, paused, plan, retryAfter } from './schedule.js';
import { cleanImage } from './metaclean.js';
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const WEB = (u) => typeof u === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/|$)/i.test(u);
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = /^image\/(jpeg|png|webp)\b/;
const LOOSE = /^(image\/jpg|image\/pjpeg|application\/octet-stream|binary\/octet-stream)\b|^$/;

/** Bildetypen fra de første bytene, eller null når det ikke er JPEG, PNG eller WebP. */
export function sniff(buf) {
  const b = new Uint8Array(buf, 0, Math.min(12, buf.byteLength));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}
export const MODES = ['link', 'image'];

const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/**
 * Om bildet kan deles fra siden: share = 1 (alle), 2 (VIP og høyere) eller 0 i D1 avgjør, ellers bare kameraer fra en kameraliste (source), som
 * har åpne vilkår. Et kamera lagt inn for hånd (en eiers kamera) deles ikke før eieren har sagt ja og share er satt.
 */
export const canShare = (c, v = null) => shareOk(c.share, v, typeof c.source === 'string' && c.source !== '');

/** En rad fra cameras til et kamera i datakontrakten (schema/v1/station.json, cameras). */
export function toCamera(c, v = null) {
  const image = c.mode === 'image' && WEB(c.image_url) ? `/api/v1/cameras/${c.id}/image` : null;
  const refresh = Number.isInteger(c.refresh_s) && c.refresh_s > 0 ? c.refresh_s : null;
  const keep = archiveHours(c);
  return {
    // Bare når tidslinja er på: bildene de siste timene (GET /api/v1/cameras/<id>/shots)
    ...(image && keep ? { shots: `/api/v1/cameras/${c.id}/shots`, archive_h: keep } : {}),
    // Bare når bildet kan deles fra siden (canShare): kopier, del, last ned og GIF av tidslinja
    ...(image && canShare(c, v) ? { share: true } : {}),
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
export async function camerasFor(db, rows, v = null) {
  let list;
  try {
    ({ results: list } = await db.prepare(
      'SELECT id, station, place, name, mode, page_url, image_url, credit, credit_url, refresh_s, lat, lon, near_m, archive_h, audience, share, source FROM cameras WHERE enabled = 1 ORDER BY sort, name').all());
  } catch { return new Map(); }
  const out = new Map();
  if (!list.length) return out;
  const cams = list.filter((c) => ID.test(String(c.id))).map((c) => ({ ...c, out: toCamera(c, v) }))
    .filter((c) => c.out.image || c.out.page_url);
  const fixed = cams.filter((c) => c.station || c.place);
  const add = (id, cam) => { const l = out.get(id) || []; if (l.length < 12 && !l.some((x) => x.id === cam.id)) l.push(cam); out.set(id, l); };
  for (const r of rows) for (const c of fixed) if (c.station === r.id || (c.place && c.place === r.place)) add(r.id, c.out);
  // Kameraer med posisjon: stasjonene i et rutenett (ca. 2 km), så hvert kamera bare ser på stasjonene rundt seg
  const geo = cams.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon) && isOpen(c));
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
      const near = Math.min(10000, Math.max(50, c.near_m || NEAR_M));
      const la = Math.floor(c.lat * 50), lo = Math.floor(c.lon * 20), n = Math.ceil(near / 2000);
      for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
        for (const r of grid.get(`${la + i}:${lo + j}`) || []) {
          const d = meters(c, r);
          if (d <= near && r.id !== c.station && !(c.place && c.place === r.place)) (hits.get(r.id) || hits.set(r.id, []).get(r.id)).push([d, c]);
        }
      }
    }
    // Nærmeste først ved hver stasjon
    for (const [id, l] of hits) for (const [d, c] of l.sort((a, b) => a[0] - b[0])) add(id, d <= OWN_M ? c.out : { ...c.out, near_m: Math.round(d) });
  }
  return out;
}

const NEAR_M = 1500;
const OWN_M = 500; // nærmere enn dette er kameraet i praksis ved stasjonen
/** Åpent for alle som er logget inn: eieren har sagt ja (audience 'all'), eller kameraet hører ikke til en stasjon. */
export const isOpen = (c) => c.audience === 'all' || (!c.station && !c.place);
const rad = (d) => (d * Math.PI) / 180;
function meters(a, b) {
  const x = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371e3 * 2 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/**
 * Siste bilde fra ett kamera, hentet gjennom Workeren. null når kameraet ikke finnes, ikke viser bilder hos oss, eller
 * brukeren ikke ser noen av stasjonene det hører til (samme svar, så det ikke røper noe). 502 når kilden ikke svarer
 * med et bilde.
 *
 * Kameraer med tidslinje får siste lagrede bilde når det er yngre enn én takt (høyst 5 min eller refresh_s), uten noe kall
 * til kilden: tidslinjejobben er da den eneste som henter. Svarer ikke kilden, gis siste lagrede bilde med
 * `X-Camera-Stale: 1`, så siden kan si at bildet er eldre. Kameraer uten hurtiglager (no_cache) hentes høyst én gang per
 * LIVE_S for alle som ser på (live_at i databasen); de andre får 503 med Retry-After. Andre kameraer går gjennom
 * hurtiglageret i Cloudflare, som tar trykket.
 */
export const LIVE_S = 30;
export async function cameraImage(env, id, { owner = false, fetcher = fetch, now = Date.now() } = {}) {
  const c = await visibleCamera(env.WX_DB, id, owner);
  if (!c || toCamera(c).mode !== 'image') return null;
  const at = Math.floor(now / 1000);
  if (paused(c, at)) return new Response(null, { status: 423, headers: { 'Cache-Control': 'no-store' } });
  const keep = env.RAW ? archiveHours(c) : 0;
  const step = Math.max(300, c.refresh_s || 600);
  const stored = (from, stale) => latestShot(env.RAW, c.id, from).then((o) => o && shotResponse(o, stale));
  if (keep) {
    const fresh = await stored(now - step * 1000, false);
    if (fresh) return fresh;
  }
  if (c.no_cache) {
    const claim = await env.WX_DB.prepare('UPDATE cameras SET live_at = ?1 WHERE id = ?2 AND live_at <= ?1 - ?3')
      .bind(at, c.id, LIVE_S).run();
    if (!claim.meta?.changes) {
      return (keep && await stored(now - keep * 3600e3, true)) ||
        new Response(null, { status: 503, headers: { 'Retry-After': String(LIVE_S), 'Cache-Control': 'no-store' } });
    }
  }
  const got = await fetchImage(env, c, fetcher, at);
  if (!got) return (keep && await stored(now - keep * 3600e3, true)) || new Response(null, { status: 502 });
  const out = imageHeaders(got.type, c.no_cache ? 'no-store' : 'private, max-age=60');
  // Sist endret hos kilden. Dette kan avvike fra opptakstiden.
  if (got.lm != null) out['Last-Modified'] = new Date(got.lm).toUTCString();
  return new Response(got.body, { headers: out });
}

/** Det nyeste bildet i tidslinja fra og med `from` (ms), eller null. */
async function latestShot(bucket, id, from) {
  let best = null;
  for (const o of await listShots(bucket, `${SHOTS}${id}/`, { startAfter: shotKey(id, Math.max(0, Math.floor(from) - 1)) })) {
    const at = Number(o.key.split('/')[2]);
    if (at >= from && (!best || at > best.at)) best = { at, key: o.key };
  }
  if (!best) return null;
  const o = await bucket.get(best.key);
  return o ? { at: best.at, body: o.body, type: o.httpMetadata?.contentType || 'image/jpeg' } : null;
}
function shotResponse(o, stale) {
  const out = imageHeaders(o.type, 'private, max-age=60');
  out['Last-Modified'] = new Date(o.at).toUTCString();
  if (stale) out['X-Camera-Stale'] = '1';
  return new Response(o.body, { headers: out });
}

const imageHeaders = (type, cache) => ({ 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox" });

/** Kameraet når brukeren ser det (samme regler som i camerasFor), ellers null. Samme svar for ukjent og skjult. */
export async function visibleCamera(db, id, owner) {
  if (!ID.test(String(id))) return null;
  await ensureSchema(db);
  return db.prepare(
    `SELECT c.id, c.mode, c.image_url, c.credit, c.refresh_s, c.no_cache, c.archive_h, c.pause_until, c.retry_at,
            c.image_fails, c.archive_at, ${CAMERA_READY} AS manual_at FROM cameras c
      WHERE c.id = ?5 AND c.enabled = 1
        AND ((c.audience = 'all' OR (c.station IS NULL AND c.place IS NULL))
          OR EXISTS (SELECT 1 FROM stations s WHERE (s.id = c.station OR (c.place IS NOT NULL AND s.place = c.place))
                    AND s.duplicate_of IS NULL AND ${VISIBLE}))`).bind(...visArgs(viewerOf(owner)), String(id)).first();
}

/** Visning, RPC og tidslinja deler ventetid. Ved feil får bare én prøve igjen når ventetiden er ute. */
async function fetchImage(env, c, fetcher, at, prev = null) {
  if (paused(c, at) || c.retry_at > at) return null;
  const db = env.WX_DB;
  let claim = c.retry_at;
  if (c.image_fails) {
    claim = at + 60;
    const r = await db.prepare(`UPDATE cameras SET retry_at = ? WHERE id = ? AND retry_at = ? AND enabled = 1
      AND pause_until BETWEEN 0 AND ?`).bind(claim, c.id, c.retry_at, at).run();
    if (!r.meta?.changes) return null;
  }
  const response = await requestImage(env, c, fetcher, prev).catch(() => null);
  const got = response && (response.status === 304 && (prev?.etag || prev?.modified)
    ? { same: true } : await readImage(response).catch(() => null));
  if (!got) {
    const wait = plan({ min_s: Math.max(300, c.refresh_s || 600), fails: c.image_fails },
      { kind: 'error', retryAfter: response ? retryAfter(response, at) : 0 }, at);
    await db.prepare(`UPDATE cameras SET image_fails = ?, retry_at = MAX(retry_at, ?) WHERE id = ? AND image_fails = ?`)
      .bind(wait.fails, wait.next_at, c.id, c.image_fails).run();
  } else if (c.image_fails) {
    await db.prepare('UPDATE cameras SET image_fails = 0, retry_at = 0 WHERE id = ? AND retry_at = ?').bind(c.id, claim).run();
  }
  return got;
}

async function requestImage(env, c, fetcher, prev) {
  const ttl = Math.min(600, Math.max(60, Math.round((c.refresh_s || 600) / 2)));
  const headers = { Accept: 'image/jpeg,image/png,image/webp' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  // Bare tidslinja har et tidligere bilde å bygge et 304-svar på.
  if (prev?.etag) headers['If-None-Match'] = prev.etag;
  if (prev?.modified) headers['If-Modified-Since'] = new Date(prev.modified).toUTCString();
  const how = c.no_cache ? { cache: 'no-store' } : { cf: { cacheTtl: ttl, cacheEverything: true } };
  return fetcher(c.image_url, { headers, redirect: 'follow', ...how, signal: AbortSignal.timeout(10e3) });
}

async function readImage(r) {
  const type = (r.headers.get('Content-Type') || '').toLowerCase();
  const len = Number(r.headers.get('Content-Length'));
  // Noen kameraer sier image/jpg eller application/octet-stream: da avgjør de første bytene
  if (!r.ok || !(TYPES.test(type) || LOOSE.test(type)) || len > MAX_BYTES) { await r.body?.cancel(); return null; }
  const body = await r.arrayBuffer();
  if (body.byteLength > MAX_BYTES || !body.byteLength) return null;
  // Vasket for metadata før bildet lagres, vises eller vurderes: kamera, serienummer, tidspunkt, posisjon og
  // kommentarer fra kameraet følger ikke med (src/metaclean.js)
  const clean = sniff(body) ? cleanImage(body) : null;
  if (!clean) return null;
  const real = clean.type;
  const lm = Date.parse(r.headers.get('Last-Modified') || '');
  const tag = r.headers.get('ETag');
  const etag = tag && /^(?:W\/)?"[!#-~]{0,250}"$/.test(tag) ? tag : null;
  return { body: clean.bytes, type: real, lm: Number.isFinite(lm) ? lm : null, etag };
}

// Tidslinja. Bildene ligger i R2 under cam/<kamera>/<tidspunkt i ms>, med tidspunktet fra kilden (Last-Modified) eller
// når det ble hentet. Ingen kopi i D1: lista over bildene er lista i R2.
// Høyst 30 dager, som personvernsiden lover. R2 sletter også alt under cam/ etter 31 dager (infra/main.tf).
const MAX_KEEP_H = 30 * 24;
const SHOTS = 'cam/';
const archiveHours = (c) => (Number.isInteger(c.archive_h) && c.archive_h > 0 ? Math.min(MAX_KEEP_H, c.archive_h) : 0);
const shotKey = (id, at) => `${SHOTS}${id}/${String(at).padStart(13, '0')}`;

async function listShots(bucket, prefix, { max = 10000, startAfter } = {}) {
  const out = [];
  let cursor;
  do {
    const l = await bucket.list({ prefix, cursor, startAfter: cursor ? undefined : startAfter, limit: 1000, include: ['customMetadata'] });
    out.push(...l.objects);
    cursor = l.truncated ? l.cursor : null;
  } while (cursor && out.length < max);
  return out;
}

const ARCHIVE_PER_RUN = 30;
const SWEEP_PER_RUN = 1000;

/**
 * Tidslinja, hvert femte minutt:
 * 1. Kameraene med tidslinje (archive_h > 0) gås gjennom i tur og orden, høyst 30 per kjøring, de som har ventet lengst
 *    først. For hvert kamera listes bare dets bilder fra det siste døgnet, og et nytt bilde hentes når forrige er minst
 *    én takt gammelt. Det lagres bare når det er nytt.
 * 2. En feiing fortsetter gjennom hele cam/ fra der forrige stoppet (app_kv 'camera_sweep'), 1000 om gangen, og sletter
 *    alt som er eldre enn kameraets archive_h, eller som hører til et kamera uten tidslinje.
 * R2 sletter i tillegg alt under cam/ etter 31 dager (infra/main.tf), så bildene forsvinner også når jobben svikter.
 */
export async function cameraArchiveJob(env, { fetcher = fetch, now = Date.now() } = {}) {
  if (!env.RAW) return { saved: 0, removed: 0 };
  const db = env.WX_DB;
  await ensureSchema(db);
  const sec = Math.floor(now / 1000);
  const { results } = await db.prepare(
    "SELECT id, mode, image_url, refresh_s, no_cache, archive_h, pause_until, retry_at, archive_at FROM cameras WHERE enabled = 1 AND archive_h > 0").all();
  const cams = new Map(results.filter((c) => ID.test(String(c.id)) && toCamera(c).mode === 'image').map((c) => [c.id, c]));
  const keepOf = (id) => { const c = cams.get(id); return c ? archiveHours(c) * 3600e3 : 0; };
  let removed = 0, saved = 0;

  // 2. Feiingen først, så gamle bilder slettes selv om hentingen under feiler
  let mark = null;
  try { mark = (await db.prepare("SELECT v FROM app_kv WHERE k = 'camera_sweep'").first())?.v || null; } catch { mark = null; }
  const page = await env.RAW.list({ prefix: SHOTS, cursor: mark || undefined, limit: SWEEP_PER_RUN });
  const stale = page.objects.map((o) => o.key).filter((k) => {
    const [, id, ms] = k.split('/');
    const at = Number(ms);
    return !Number.isFinite(at) || at < now - keepOf(id);
  });
  if (stale.length) { await env.RAW.delete(stale); removed += stale.length; }
  const next = page.truncated ? page.cursor : '';
  await db.prepare("INSERT INTO app_kv (k, v) VALUES ('camera_sweep', ?1) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(next).run();

  // 1. Kameraene som har ventet lengst, først
  const order = [];
  for (const c of cams.values()) {
    // Behold kameraet i keepOf under pausen, så bildene følger vanlig levetid.
    if (paused(c, sec) || c.retry_at > sec || sec - c.archive_at < Math.max(300, c.refresh_s || 600)) continue;
    const prev = await previousShot(env.RAW, c, now);
    order.push([Math.max(c.archive_at * 1000, prev?.got || 0), c, prev]);
  }
  order.sort((a, b) => a[0] - b[0]);
  for (const [, c, prev] of order.slice(0, ARCHIVE_PER_RUN)) {
    const step = Math.max(300, c.refresh_s || 600) * 1000;
    // Hentes igjen når forrige bilde er en takt gammelt, men ikke oftere enn hvert femte minutt
    if (prev && (now - prev.at < step - 60e3 || now - prev.got < 290e3)) continue;
    if (await collectImage(env, c, prev, fetcher, now) === 'new') saved++;
  }
  return { saved, removed };
}

async function previousShot(bucket, c, now) {
  const from = now - Math.min(archiveHours(c) * 3600e3, 86400e3);
  const objs = await listShots(bucket, `${SHOTS}${c.id}/`, { startAfter: shotKey(c.id, from) });
  let prev = null;
  for (const o of objs) {
    const at = Number(o.key.split('/')[2]);
    if (!(at >= from)) continue;
    const m = o.customMetadata;
    if (!prev || at > prev.at) prev = { at, sha: m?.sha || null, got: Number(m?.got) || at,
      etag: m?.etag, modified: Number(m?.modified) || null };
  }
  return prev;
}

export async function cameraNow(env, id, { fetcher = fetch, now = Date.now() } = {}) {
  const c = await visibleCamera(env.WX_DB, id, true);
  const sec = Math.floor(now / 1000);
  if (!c || toCamera(c).mode !== 'image' || paused(c, sec) || c.manual_at > sec) return null;
  if (archiveHours(c) && !env.RAW) return 'error';
  const prev = archiveHours(c) ? await previousShot(env.RAW, c, now) : null;
  return collectImage(env, c, prev, fetcher, now, true);
}

async function collectImage(env, c, prev, fetcher, now, manual = false) {
  const sec = Math.floor(now / 1000);
  // Begge veier reserverer samme forsøk. Oppsett og pause kan være endret mens vi leste tidslinja.
  const fresh = await env.WX_DB.prepare(`UPDATE cameras AS c SET archive_at = ?1
    WHERE id = ?2 AND enabled = 1 AND mode = 'image' AND archive_h = ?5 AND image_url = ?3 AND archive_at = ?4
    AND pause_until BETWEEN 0 AND ?1 AND ${CAMERA_READY} <= ?1
    RETURNING id, image_url, refresh_s, no_cache, pause_until, retry_at, image_fails`)
    .bind(sec, c.id, c.image_url, c.archive_at, c.archive_h).first();
  if (!fresh) return null;
  if (manual) fresh.no_cache = 1;
  const got = await fetchImage(env, fresh, fetcher, sec, prev);
  if (!got) return 'error';
  if (got.same) return 'same';
  if (!archiveHours(c)) return new Response(got.body, { headers: imageHeaders(got.type, 'no-store') });
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', got.body))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
  const at = got.lm != null && got.lm <= now + 60e3 ? got.lm : now;
  if (at < now - archiveHours(c) * 3600e3) return 'old';
  if (prev && (sha === prev.sha || at <= prev.at)) return 'same';
  const customMetadata = { sha, got: String(now) };
  if (got.etag) customMetadata.etag = got.etag;
  if (got.lm === at) customMetadata.modified = String(at);
  await env.RAW.put(shotKey(c.id, at), got.body, { httpMetadata: { contentType: got.type }, customMetadata });
  return 'new';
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
