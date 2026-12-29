// Et ekstra kartlag med termikkvarsel fra en ekstern kilde (bilder i kartfliser, én kjøring per dag, timer i lokal
// sommertid). Hvilken kilde det er, står bare i databasen (app_kv 'overlay'), ikke i repoet, som for private stasjoner.
//
// Oppsettet i app_kv 'overlay' (JSON): { name, url, info, tile, link, days, hours, minZoom, maxZoom }
// - info: adressen til infofila for en dag, med {day}. Fila har linjer «ID<dag dato>», «IC<utregnet>», «IG<kjøring>»
//   og «H<n><dag dato tid>».
// - tile: adressen til en flis, med {day} {z} {x} {y} {hour} og {g} (kjøringen).
// - link: lenke til kilden ved et sted, med {lat} og {lon}. name og url vises som kilde på laget.
// - title og legend (valgfrie): hva fargene i flisene betyr, [{ color: '#rrggbb', label }], vist som skala under kartet.
// - label (valgfri): kort navn på knappen for laget på kartet (høyst 20 tegn). Uten den heter knappen «Termikk».
//
// - Flisene hentes gjennom Workeren, så siden bare laster fra egen opprinnelse (CSP), brukerens IP og nettleser sendes
//   aldri dit, og hver flis hentes bare én gang per kjøring hos dem (Cloudflare-hurtiglageret, nøkkel med kjøringen).
// - Uten oppsett er laget av. Vi lagrer ingenting fra kilden og leser ingen tall ut av bildene.

const INFO_S = 15 * 60, TILE_S = 6 * 3600, CONF_MS = 5 * 60e3;
let conf = { at: 0, v: null };

const fill = (t, o) => t.replace(/\{(\w+)\}/g, (_, k) => (o[k] == null ? '' : encodeURIComponent(String(o[k]))));
const https = (u) => typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\//i.test(u);

/** Oppsettet fra databasen, eller null når det mangler eller er ugyldig. */
export async function overlayConf(db, now = Date.now()) {
  if (now - conf.at < CONF_MS) return conf.v;
  let v = null;
  try {
    const r = await db.prepare("SELECT v FROM app_kv WHERE k = 'overlay'").first();
    const c = r ? JSON.parse(r.v) : null;
    if (c && typeof c.name === 'string' && https(c.url) && https(c.info) && https(c.tile)) {
      v = {
        name: c.name.slice(0, 80), url: c.url, info: c.info, tile: c.tile, link: https(c.link) ? c.link : null,
        days: Math.min(7, Math.max(1, +c.days || 4)), hours: Array.isArray(c.hours) ? c.hours.filter((h) => Number.isInteger(h) && h >= 0 && h <= 23) : [10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
        minZoom: +c.minZoom || 3, maxZoom: +c.maxZoom || 8,
        label: typeof c.label === 'string' && c.label.trim() ? c.label.trim().slice(0, 20) : null,
        title: typeof c.title === 'string' ? c.title.slice(0, 40) : null,
        legend: Array.isArray(c.legend) ? c.legend.filter((x) => x && /^#[0-9a-f]{6}$/i.test(x.color) && typeof x.label === 'string').slice(0, 10)
          .map((x) => ({ color: x.color.toLowerCase(), label: x.label.slice(0, 20) })) : [],
      };
    }
  } catch { v = null; }
  conf = { at: now, v };
  return v;
}
export const resetOverlayConf = () => { conf = { at: 0, v: null }; };

/** Infofila for en dag: { date, calculated, generated, hours } eller null. */
export function parseInfo(text, hours) {
  if (typeof text !== 'string' || !text.startsWith('ID')) return null;
  const out = { date: null, calculated: null, generated: null, hours: [] };
  for (const row of text.split(/\r?\n/)) {
    const k = row.slice(0, 2), v = row.slice(2).trim();
    if (k === 'ID') out.date = (v.match(/\d{4}-\d{2}-\d{2}/) || [null])[0];
    else if (k === 'IC') out.calculated = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v) ? v : null;
    else if (k === 'IG') out.generated = /^\d{1,12}$/.test(v) ? v : null;
    else if (/^H\d$/.test(k)) { const m = v.match(/ (\d{2})00$/); if (m && hours.includes(+m[1])) out.hours.push(+m[1]); }
  }
  return out.date && out.generated ? out : null;
}

function get(env, url, ttl, fetcher) {
  const headers = { Accept: '*/*' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  return fetcher(url, { headers, cf: { cacheTtl: ttl, cacheEverything: true }, signal: AbortSignal.timeout(10e3) });
}

/** Det siden trenger: { enabled, name, url, link, label, minZoom, maxZoom, title, legend, days: [{ day, date, calculated, generated, hours }] }. */
export async function overlayInfo(env, { fetcher = fetch, now = Date.now() } = {}) {
  const c = await overlayConf(env.WX_DB, now);
  if (!c) return { enabled: false, days: [] };
  const days = [];
  for (let d = 0; d < c.days; d++) {
    try {
      const r = await get(env, fill(c.info, { day: d }), INFO_S, fetcher);
      if (!r.ok) continue;
      const i = parseInfo(await r.text(), c.hours);
      // Kilden kan ha en gammel kjøring liggende for den siste dagen: bare dager etter den forrige tas med
      if (i && i.hours.length && (!days.length || i.date > days[days.length - 1].date)) days.push({ day: d, ...i });
    } catch { /* dagen mangler */ }
  }
  return { enabled: true, name: c.name, url: c.url, link: c.link, label: c.label, minZoom: c.minZoom, maxZoom: c.maxZoom, title: c.title, legend: c.legend, days };
}

/** Én flis som png, null når adressen er ugyldig, eller 404 når laget er av eller kilden ikke har flisen. */
export async function overlayTile(env, { day, z, x, y, hour, g }, { fetcher = fetch, now = Date.now() } = {}) {
  const c = await overlayConf(env.WX_DB, now);
  if (!c) return new Response(null, { status: 404 });
  const ok = Number.isInteger(day) && day >= 0 && day < c.days && Number.isInteger(z) && z >= c.minZoom && z <= c.maxZoom
    && Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z && c.hours.includes(hour) && /^\d{1,12}$/.test(String(g));
  if (!ok) return null;
  const r = await get(env, fill(c.tile, { day, z, x, y, hour: String(hour).padStart(2, '0'), g }), TILE_S, fetcher);
  if (!r.ok || !(r.headers.get('Content-Type') || '').startsWith('image/png')) return new Response(null, { status: 404 });
  return new Response(r.body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
}
