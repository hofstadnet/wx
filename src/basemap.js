// Bakgrunnskartet på siden. Hvilke kartfliser det er, og krediteringen, står bare i databasen (app_kv 'basemap'), ikke
// i repoet. Flisene hentes gjennom Workeren, så siden bare laster fra egen opprinnelse (CSP img-src 'self'), brukerens
// IP og nettleser sendes aldri dit, og hver flis hentes sjelden hos dem (Cloudflare-hurtiglageret).
//
// Oppsettet i app_kv 'basemap' (JSON): { layers: [{ tile, credit, credit_url, min_zoom, max_zoom }] }
// - tile: adressen til en flis, med {z} {x} {y}. Bare https.
// - Første lag er hovedlaget. Siden legger neste lag under der flisen har hull (gjennomsiktige punkter).
// - Uten gyldig oppsett er det ingen lag, og kartet er tomt bak merkene.
// Siden får bare krediteringen og zoomgrensene (GET /api/v1/basemap), aldri adressene.

const TILE_S = 7 * 86400, CONF_MS = 5 * 60e3, MAX_LAYERS = 4;
let conf = { at: 0, v: null };

const https = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?\//i.test(u);
const zoom = (v, d) => (Number.isInteger(v) && v >= 0 && v <= 22 ? v : d);

/** Lagene fra databasen ([] når oppsettet mangler eller er ugyldig). Ugyldige lag hoppes over. */
export async function basemapConf(db, now = Date.now()) {
  if (now - conf.at < CONF_MS && conf.v) return conf.v;
  let v = [];
  try {
    const r = await db.prepare("SELECT v FROM app_kv WHERE k = 'basemap'").first();
    const c = r ? JSON.parse(r.v) : null;
    if (Array.isArray(c?.layers)) {
      v = c.layers.filter((l) => l && https(l.tile) && /\{z\}/.test(l.tile) && /\{x\}/.test(l.tile) && /\{y\}/.test(l.tile)).slice(0, MAX_LAYERS)
        .map((l) => ({
          tile: l.tile,
          credit: typeof l.credit === 'string' ? l.credit.slice(0, 80) : '',
          credit_url: https(l.credit_url) ? l.credit_url : null,
          min_zoom: zoom(l.min_zoom, 0), max_zoom: zoom(l.max_zoom, 17),
        }));
    }
  } catch { v = []; }
  conf = { at: now, v };
  return v;
}
export const resetBasemapConf = () => { conf = { at: 0, v: null }; };

/** Det siden trenger: { layers: [{ credit, credit_url, min_zoom, max_zoom }] }, i samme rekkefølge som flisene. */
export async function basemapInfo(env, { now = Date.now() } = {}) {
  const layers = await basemapConf(env.WX_DB, now);
  return { layers: layers.map(({ credit, credit_url, min_zoom, max_zoom }) => ({ credit, credit_url, min_zoom, max_zoom })) };
}

/** Én flis, null når adressen er ugyldig, eller 404 når laget mangler eller kilden ikke har flisen. */
export async function basemapTile(env, { layer, z, x, y }, { fetcher = fetch, now = Date.now() } = {}) {
  const ok = Number.isInteger(layer) && Number.isInteger(z) && Number.isInteger(x) && Number.isInteger(y)
    && z >= 0 && z <= 22 && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z;
  if (!ok) return null;
  const l = (await basemapConf(env.WX_DB, now))[layer];
  if (!l || z < l.min_zoom || z > l.max_zoom) return new Response(null, { status: 404 });
  const url = l.tile.replace(/\{([zxy])\}/g, (_, k) => String({ z, x, y }[k]));
  const headers = { Accept: 'image/png,image/*;q=0.8' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  let r;
  try {
    r = await fetcher(url, { headers, redirect: 'manual', cf: { cacheTtl: TILE_S, cacheEverything: true }, signal: AbortSignal.timeout(10e3) });
  } catch { return new Response(null, { status: 502 }); }
  const type = r.headers.get('Content-Type') || '';
  if (!r.ok || !/^image\/(png|jpeg|webp)\b/.test(type)) { await r.body?.cancel(); return new Response(null, { status: 404 }); }
  return new Response(r.body, { headers: { 'Content-Type': type.split(';')[0], 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}
