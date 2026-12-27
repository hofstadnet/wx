// Flyværet for et område (GET /api/v1/outlook?area=…): bare startstedene brukeren ser, i det valgte området, så siden
// ikke henter hele Norden når en bor ett sted. Områdene (region, fylke, kommune) står på stasjonene i D1, de samme som
// stedsvalgene på stasjonslista. «Nær meg» sendes som near=lat,lon&km=… og brukes bare til å velge ut; posisjonen
// lagres ikke og logges ikke.
//
// area:
// - «county:<navn>», «region:<navn>» eller «municipality:<navn>»: startstedene der
// - «all»: alle startstedene brukeren ser
// - «none» (eller ikke satt uten near): ingen startsteder, bare områdene, så siden kan be om et valg
// - «auto» med fav=id1,id2 (høyst 20): fylket der flest av favorittene står, ellers «none». Siden bruker det når
//   brukeren ikke har valgt selv. Området til klubben fra Flylogg (FLIGHTS.clubArea) går foran: fylket til den
//   synlige stasjonen nærmest hovedstarten til klubben.
// near=lat,lon&km=10–300: startstedene innenfor km, nærmest først
//
// areas i svaret: områdene med startsteder (navn og antall), regnet fra alle startstedene brukeren ser.

import { VISIBLE, viewerOf, visArgs } from './viewer.js';
import { distanceKm } from './api.js';
import { dateAllowed, osloDate } from './levels.js';

const KINDS = ['county', 'region', 'municipality'];
export const NEAR_KM = { min: 10, max: 300, default: 50 };
/** Hvor langt fra hovedstarten til klubben den nærmeste stasjonen kan stå for å gi fylket. */
const CLUB_KM = 30;
const CLUB_TIMEOUT_MS = 1500;

/** Område fra spørringen: { kind, name } | { kind: 'all' } | { kind: 'none' } | { kind: 'near', lat, lon, km }, eller null når den er ugyldig. */
export function parseArea(q) {
  const near = q.get('near');
  if (near != null) {
    const m = /^(-?\d{1,2}(?:\.\d{1,6})?),(-?\d{1,3}(?:\.\d{1,6})?)$/.exec(near);
    if (!m) return null;
    const lat = Number(m[1]), lon = Number(m[2]);
    const km = q.get('km') == null ? NEAR_KM.default : Number(q.get('km'));
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || !Number.isFinite(km) || km < NEAR_KM.min || km > NEAR_KM.max) return null;
    return { kind: 'near', lat, lon, km };
  }
  const a = q.get('area');
  if (a == null || a === 'none') return { kind: 'none' };
  if (a === 'all') return { kind: 'all' };
  if (a === 'auto') {
    const favs = (q.get('fav') || '').split(',').map((x) => x.trim()).filter((x) => /^[\w.:-]{1,64}$/.test(x)).slice(0, 20);
    return { kind: 'auto', favs };
  }
  const m = /^(county|region|municipality):(.{1,80})$/u.exec(a);
  return m ? { kind: m[1], name: m[2] } : null;
}

const facet = (rows, key) => {
  const n = new Map();
  for (const r of rows) if (r[key]) n.set(r[key], (n.get(r[key]) || 0) + 1);
  return [...n].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'nb'));
};

/**
 * Flyværet filtrert etter område og hva brukeren ser. meta: Map station → { county, region, municipality }, bare de
 * synlige. lim: grensene fra nivået (dager utenfor tas bort). club: { lat, lon } for hovedstarten til klubben, eller null.
 */
export function outlookForArea(outlook, meta, area, { lim, now = Date.now(), club = null } = {}) {
  const sites = (Array.isArray(outlook?.sites) ? outlook.sites : []).filter((s) => meta.has(s.station));
  const known = sites.map((s) => ({ ...meta.get(s.station) }));
  const areas = Object.fromEntries(KINDS.map((k) => [k === 'county' ? 'counties' : k === 'region' ? 'regions' : 'municipalities', facet(known, k)]));
  if (area.kind === 'auto' && Number.isFinite(club?.lat) && Number.isFinite(club?.lon)) {
    let best = null;
    for (const m of meta.values()) {
      if (!m.county || !Number.isFinite(m.lat) || !Number.isFinite(m.lon)) continue;
      const d = distanceKm(club, m);
      if (d <= CLUB_KM && (!best || d < best.d)) best = { d, county: m.county };
    }
    if (best && known.some((k) => k.county === best.county)) area = { kind: 'county', name: best.county, auto: true, from: 'club' };
  }
  if (area.kind === 'auto') {
    const n = new Map();
    for (const id of area.favs) { const c = meta.get(id)?.county; if (c) n.set(c, (n.get(c) || 0) + 1); }
    const top = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'nb'))[0];
    area = top && known.some((k) => k.county === top[0]) ? { kind: 'county', name: top[0], auto: true, from: 'favorites' } : { kind: 'none', auto: true };
  }
  let chosen;
  if (area.kind === 'none') chosen = [];
  else if (area.kind === 'all') chosen = sites;
  else if (area.kind === 'near') {
    chosen = sites.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
      .map((s) => ({ s, d: distanceKm(area, s) })).filter((x) => x.d <= area.km).sort((a, b) => a.d - b.d)
      .map(({ s, d }) => ({ ...s, distance_km: Math.round(d) }));
  } else chosen = sites.filter((s) => meta.get(s.station)[area.kind] === area.name);
  const today = osloDate(now);
  const trim = (s) => (lim ? { ...s, days: (s.days || []).filter((d) => d.date < today || dateAllowed(lim, d.date, now)) } : s);
  const echo = area.kind === 'near' ? { kind: 'near', km: area.km } : area;
  return { ...outlook, sites: chosen.map(trim), area: echo, areas };
}

/** Områdene for de synlige stasjonene: Map station → { county, region, municipality }. */
export async function visibleMeta(db, user) {
  const { results } = await db.prepare(`SELECT s.id, s.region, s.county, s.municipality, s.lat, s.lon FROM stations s WHERE s.duplicate_of IS NULL AND ${VISIBLE}`)
    .bind(...visArgs(viewerOf(user))).all();
  return new Map(results.map((r) => [r.id, { region: r.region || null, county: r.county || null, municipality: r.municipality || null, lat: r.lat, lon: r.lon }]));
}

/** Hovedstarten til klubben fra Flylogg ({ lat, lon }), eller null uten binding, klubb, svar eller innen 1,5 s. Brukes bare til å velge område. */
export async function clubOf(env, user) {
  if (!env.FLIGHTS?.clubArea || !user?.email) return null;
  let t;
  try {
    const r = await Promise.race([env.FLIGHTS.clubArea(user.email), new Promise((res) => { t = setTimeout(() => res(null), CLUB_TIMEOUT_MS); })]);
    return r && Number.isFinite(r.lat) && Number.isFinite(r.lon) ? { lat: r.lat, lon: r.lon } : null;
  } catch { return null; } finally { clearTimeout(t); }
}
