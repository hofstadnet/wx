// Heldekkende varselkart (fargeflater for vind, kast, temperatur, sky, nedbør og torden) fra en åpen karttjeneste (WMS)
// hos et værinstitutt. Hvilken tjeneste og modell det er, står bare i databasen (app_kv 'fields'), ikke i repoet.
//
// Oppsettet i app_kv 'fields' (JSON):
//   { name, url, model, model_id, wms, hours, minZoom, maxZoom,
//     layers: [{ id, label, layer, style, range: [fra, til], bands, unit, legend: [{ color, label }], scale: [fra, til], clear_below }] }
//   arrows: { layer, style, range: [0, 360], bands } (valgfritt): retningen vinden kommer fra som gråtone, så siden kan
//   lese verdiene av en liten flis (lag-id «retning», 64 eller 128 punkter) og tegne piler selv (public/map.js).
// - model_id: modellen i varselmodulen som kartet tilhører. scale: fargeskalaen i visningsenheten (for kartene fra
//   modellfilene), clear_below: verdier under skalaen vises ikke.
// - wms: adressen til tjenesten (GetMap med EPSG:3857), hours: hvor mange timer framover (standard 54).
// - Flisene hentes gjennom Workeren, så siden bare laster fra egen opprinnelse (CSP), og brukerens IP aldri sendes dit.
//   Hver flis hentes én gang per time og utsnitt hos dem (Cloudflare-hurtiglageret). Ingenting lagres.

const TILE_S = 30 * 60, CONF_MS = 5 * 60e3;
let conf = { at: 0, v: null };
const https = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\//i.test(u);
const ID = /^[a-z0-9-]{1,20}$/;

/** Oppsettet fra databasen, eller null når det mangler eller er ugyldig. */
export async function fieldsConf(db, now = Date.now()) {
  if (now - conf.at < CONF_MS) return conf.v;
  let v = null;
  try {
    const r = await db.prepare("SELECT v FROM app_kv WHERE k = 'fields'").first();
    const c = r ? JSON.parse(r.v) : null;
    if (c && typeof c.name === 'string' && https(c.url) && https(c.wms) && Array.isArray(c.layers)) {
      const layers = c.layers.filter((l) => l && ID.test(l.id) && typeof l.label === 'string' && typeof l.layer === 'string' && /^[\w-]{1,60}$/.test(l.layer)
        && Array.isArray(l.range) && l.range.length === 2 && l.range.every(Number.isFinite)).slice(0, 10).map((l) => ({
        id: l.id, label: l.label.slice(0, 30), layer: l.layer, style: /^[\w/-]{1,60}$/.test(l.style || '') ? l.style : 'raster/default',
        range: l.range, bands: Math.min(50, Math.max(2, +l.bands || 10)), unit: typeof l.unit === 'string' ? l.unit.slice(0, 10) : '',
        // Fargeskalaen i visningsenheten, så kartene fra modellfilene (src/gridmaps.js) får de samme fargene
        scale: Array.isArray(l.scale) && l.scale.length === 2 && l.scale.every(Number.isFinite) ? { min: l.scale[0], max: l.scale[1], clear_below: !!l.clear_below } : null,
        legend: Array.isArray(l.legend) ? l.legend.filter((x) => x && /^#[0-9a-f]{6}$/i.test(x.color) && typeof x.label === 'string').slice(0, 12)
          .map((x) => ({ color: x.color.toLowerCase(), label: x.label.slice(0, 20) })) : [],
      }));
      const a = c.arrows;
      const arrows = a && typeof a.layer === 'string' && /^[\w-]{1,60}$/.test(a.layer) && /^[\w/-]{1,60}$/.test(a.style || '')
        && Array.isArray(a.range) && a.range.length === 2 && a.range.every(Number.isFinite)
        ? { id: 'retning', layer: a.layer, style: a.style, range: a.range, bands: Math.min(250, Math.max(2, +a.bands || 250)) } : null;
      if (layers.length) {
        v = { arrows, name: c.name.slice(0, 80), url: c.url, model: typeof c.model === 'string' ? c.model.slice(0, 40) : null, model_id: /^[a-z0-9-]{1,30}$/.test(c.model_id || '') ? c.model_id : null, wms: c.wms,
          hours: Math.min(120, Math.max(6, +c.hours || 54)), minZoom: +c.minZoom || 3, maxZoom: +c.maxZoom || 12, layers };
      }
    }
  } catch { v = null; }
  conf = { at: now, v };
  return v;
}
export const resetFieldsConf = () => { conf = { at: 0, v: null }; };

const hourIso = (ms) => new Date(Math.floor(ms / 3600e3) * 3600e3).toISOString().slice(0, 13);

/** Det siden trenger: { enabled, name, url, model, arrows, minZoom, maxZoom, from, to, layers: [{ id, label, unit, legend }] }. */
// until (ms): siste time etter nivået (src/levels.js), null uten grense.
export async function fieldsInfo(env, { now = Date.now(), until = null } = {}) {
  const c = await fieldsConf(env.WX_DB, now);
  if (!c) return { enabled: false, layers: [] };
  return { enabled: true, name: c.name, url: c.url, model: c.model, model_id: c.model_id, minZoom: c.minZoom, maxZoom: c.maxZoom,
    from: `${hourIso(now)}:00:00Z`, to: `${hourIso(Math.min(now + c.hours * 3600e3, until == null ? Infinity : until - 3600e3))}:00:00Z`,
    arrows: !!c.arrows, layers: c.layers.map(({ id, label, unit, legend, scale }) => ({ id, label, unit, legend, scale })) };
}

/** Utsnittet for en flis i EPSG:3857. */
export function tileBbox(z, x, y) {
  const R = 20037508.342789244, s = (2 * R) / 2 ** z;
  return [-R + x * s, R - (y + 1) * s, -R + (x + 1) * s, R - y * s].map((v) => Math.round(v * 100) / 100);
}

/**
 * Én flis som png, null når adressen er ugyldig, eller 404 når laget er av eller kilden ikke har flisen.
 * size: 256 (standard) eller 512 punkter. Siden ber om 512: karttjenesten bruker like lang tid på en stor flis som på
 * en liten (målt 29.12.2026), så kartet trenger bare en firedel så mange kall.
 */
export async function fieldTile(env, { id, z, x, y, t, size = 256 }, { fetcher = fetch, now = Date.now(), until = null } = {}) {
  const c = await fieldsConf(env.WX_DB, now);
  if (!c) return new Response(null, { status: 404 });
  // Retningen til pilene hentes som små fliser (64 eller 128 punkter) med verdiene som gråtone
  const arrows = id === 'retning' && c.arrows;
  const l = arrows ? c.arrows : c.layers.find((v) => v.id === id);
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(String(t)) ? Date.parse(`${t}:00:00Z`) : NaN;
  const ok = l && Number.isInteger(z) && z >= c.minZoom && z <= c.maxZoom && Number.isInteger(x) && Number.isInteger(y)
    && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z && Number.isFinite(at) && at >= now - 3 * 3600e3 && at <= now + c.hours * 3600e3 && (until == null || at < until)
    && (arrows ? size === 64 || size === 128 : size === 256 || size === 512);
  if (!ok) return null;
  const q = new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetMap', layers: l.layer, styles: l.style, crs: 'EPSG:3857',
    bbox: tileBbox(z, x, y).join(','), width: String(size), height: String(size), format: 'image/png', transparent: 'true',
    time: `${t}:00:00Z`, colorscalerange: l.range.join(','), numcolorbands: String(l.bands),
  });
  const headers = { Accept: 'image/png' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const r = await fetcher(`${c.wms}?${q}`, { headers, cf: { cacheTtl: TILE_S, cacheEverything: true }, signal: AbortSignal.timeout(15e3) });
  if (!r.ok || !(r.headers.get('Content-Type') || '').startsWith('image/png')) return new Response(null, { status: 404 });
  return new Response(r.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=1800', 'X-Content-Type-Options': 'nosniff' } });
}
