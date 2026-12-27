// Luftrommet til kartet, fra den felles luftromstjenesten (hofstadnet/airspace) over service binding AIRSPACE (RPC
// AirspaceApi, kopien av kontrakten i schema/rpc/AirspaceApi.json). Været henter ikke luftrom selv.
//   GET /api/v1/airspace?bbox=vest,sør,øst,nord  (schema/v1/airspace.json)
// Svarer ikke tjenesten, gis det siste svaret for samme område (Cache API, høyst 14 dager) med stale: true, så siden kan
// si hvor gammelt det er. Finnes ikke noe, er missing: true, og siden sier at luftrommet mangler.
// Bare området sendes videre, aldri hvem som spør.
// Tjenesten svarer for høyst 8 grader hver vei, så et større utsnitt (stor skjerm, eller det siden henter i forkant)
// deles i biter her, høyst MAX_SPAN grader, og svarene slås sammen. Siden gjør da bare ett kall per utsnitt, som holder
// seg under fartsgrensen i sonen.

const KEEP = 14 * 864e5;
const CACHE_HOST = 'https://airspace-cache.example.invalid'; // bare nøkkel i Cache API, aldri hentet
const MAX_LO = 6000; // soner som starter over dette, angår ikke oss
const FIELDS = ['id', 'name', 'type', 'typeLabel', 'cls', 'lower', 'upper', 'lo', 'hi', 'loGnd', 'hiGnd', 'byNotam', 'onRequest', 'activity', 'poly'];
// Soner som bare finnes i kontrollkilden (unconfirmed), og krediteringen for den (control_credit), vises merket «Sjekk AIP».

export const MAX_SPAN = [48, 24]; // grader vest–øst og sør–nord
const PIECE = 8;
/** Deler et område i like biter på høyst 8 grader hver vei. */
export function pieces(b) {
  const nx = Math.max(1, Math.ceil((b[2] - b[0]) / PIECE - 1e-9)), ny = Math.max(1, Math.ceil((b[3] - b[1]) / PIECE - 1e-9));
  const r2 = (x) => Math.round(x * 100) / 100, out = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    out.push([r2(b[0] + ((b[2] - b[0]) * i) / nx), r2(b[1] + ((b[3] - b[1]) * j) / ny), r2(b[0] + ((b[2] - b[0]) * (i + 1)) / nx), r2(b[1] + ((b[3] - b[1]) * (j + 1)) / ny)]);
  }
  return out;
}
export const tooBig = (b) => b[2] - b[0] > MAX_SPAN[0] + 0.5 || b[3] - b[1] > MAX_SPAN[1] + 0.5;

export function bboxOf(v) {
  const b = String(v || '').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x)) || b[2] < b[0] || b[3] < b[1]) return null;
  return b.map((x) => Math.round(x * 100) / 100);
}

/** En sone fra tjenesten til kontrakten: bare feltene i schema/v1/airspace.json. */
export function toZone(z) {
  const o = {};
  for (const k of FIELDS) o[k] = z[k] ?? null;
  o.unconfirmed = z.unconfirmed === true;
  o.check = z.check ? { about: z.check.about, other: z.check.other ?? null, was: Number.isFinite(z.check.was) ? z.check.was : null } : null;
  o.aip = z.aip && typeof z.aip.edition === 'string' ? { edition: z.aip.edition.slice(0, 200), changed: (Array.isArray(z.aip.changed) ? z.aip.changed : []).filter((c) => typeof c === 'string').slice(0, 10).map((c) => c.slice(0, 40)) } : null;
  return o;
}
const credit = (c) => (c ? { label: c.label ?? null, href: c.href ?? null, license: c.license ?? null, license_url: c.licenseHref ?? null } : null);

// Én bit: svaret fra tjenesten, eller siste kopi (stale), eller null. { error } er et svar om feil område.
async function piece(env, b, cache, now) {
  const req = new Request(`${CACHE_HOST}/wx/${b.join(',')}`);
  let r = null;
  try { r = env.AIRSPACE ? await env.AIRSPACE.zones({ bbox: b, maxLo: MAX_LO }) : null; } catch { r = null; }
  if (r?.ok) {
    try { await cache?.put(req, new Response(JSON.stringify({ saved: now, r }), { headers: { 'Cache-Control': `max-age=${KEEP / 1000}` } })); } catch { /* ingen kopi */ }
    return { r, stale: false };
  }
  if (r && r.ok === false && r.error && !/tjenesten/.test(r.error)) return { error: String(r.error).slice(0, 120) };
  try {
    const hit = await cache?.match(req);
    if (hit) { const j = await hit.json(); if (j?.r?.ok && now - j.saved < KEEP) return { r: j.r, stale: true }; }
  } catch { /* ingen kopi */ }
  return null;
}

const COVER = ['full', 'partial', 'unknown', 'none'];

/** Svaret til GET /api/v1/airspace: { body, status } */
export async function airspace(env, bboxParam, { caches: cs = globalThis.caches, now = Date.now() } = {}) {
  const b = bboxOf(bboxParam);
  if (!b) return { status: 400, body: { error: 'Mangler område (bbox=vest,sør,øst,nord)' } };
  if (tooBig(b)) return { status: 400, body: { error: 'Området er for stort' } };
  const cache = cs?.default;
  const got = await Promise.all(pieces(b).map((x) => piece(env, x, cache, now)));
  const bad = got.find((g) => g?.error);
  if (bad) return { status: 400, body: { error: bad.error } };
  const ok = got.filter(Boolean);
  if (!ok.length) return { status: 200, body: { at: null, stale: false, missing: true, coverage: 'unknown', truncated: false, old: false, credit: null, control_credit: null, notice: null, zones: [] } };
  // Samme sone i flere biter tas med én gang. Dekningen er den svakeste, og en bit som mangler gir ufullstendig dekning.
  const seen = new Set(), zones = [];
  for (const g of ok) for (const z of g.r.zones || []) { const k = z.id ?? JSON.stringify([z.name, z.lo, z.poly?.[0]]); if (!seen.has(k)) { seen.add(k); zones.push(z); } }
  const cov = (r) => (COVER.includes(r.coverage) ? r.coverage : 'unknown'); // en eldre tjeneste uten feltet gir ukjent dekning
  let coverage = COVER[Math.max(...ok.map((g) => COVER.indexOf(cov(g.r))))];
  if (ok.length < got.length && coverage === 'full') coverage = 'partial';
  const ats = ok.map((g) => g.r.at).filter((t) => t != null).map((t) => new Date(t).getTime()).filter(Number.isFinite).sort((a, z) => a - z);
  const at = ats.length ? new Date(ats[0]).toISOString().replace('.000Z', 'Z') : null;
  const first = ok[0].r, cc = ok.find((g) => g.r.controlCredit)?.r.controlCredit;
  return { status: 200, body: { at, stale: ok.some((g) => g.stale), missing: false, coverage, truncated: ok.some((g) => g.r.truncated), old: ok.some((g) => g.r.old), credit: credit(first.credit), control_credit: credit(cc), notice: first.notice ?? null, zones: zones.map(toZone) } };
}
