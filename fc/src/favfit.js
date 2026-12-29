// Favorittene som kan passe på en dag, for e-posten kvelden før til eieren (src/fitalert.js, beslutning 0021).
//
// - Svaret er raden kvelden før i treffsikkerheten (fc_fit_log, ledetid 1, src/fitlog.js), så e-posten varsler nøyaktig
//   det som måles, med samme regel og varsel som kortet «Kan det passe nå?».
// - Favorittene er stasjoner. En stasjon på et startsted i Flylogg (fc_points.takeoff) eller punktet for selve stedet
//   (to-<sted>) kan vurderes; andre har ingen rad i loggen.
// - Timene og tidsrommene for stedene som kan passe kommer fra det lagrede varselet (siteFit uten henting), så e-posten
//   aldri bruker av kvoten for sidene. Mangler det, sendes svaret uten klokkeslett.

import { siteFit } from './sitefit.js';
import { osloOf } from './outlook.js';

export const MAX_IDS = 20;
const ID = /^[\w.:-]{1,64}$/, SLUG = /^[a-z0-9-]{1,64}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_FETCH = async () => new Response(null, { status: 503 });

/**
 * { checked, missing, sites: [{ takeoff, name, hours, windows }] } for datoen. checked: favoritter ved et startsted.
 * missing: av dem, startsteder uten rad i loggen ennå. sites: startstedene som kan passe, hvert bare én gang, i samme
 * rekkefølge som favorittene. hours og windows er bare den dagen.
 */
export async function favoritesFit(env, ids, date, { now = Date.now(), fetcher = NO_FETCH } = {}) {
  if (!Array.isArray(ids) || !DATE.test(String(date))) throw new RangeError('ugyldig');
  const list = [...new Set(ids.map(String).filter((x) => ID.test(x)))].slice(0, MAX_IDS);
  if (!list.length) return { checked: 0, missing: 0, sites: [] };
  const db = env.FC_DB, marks = list.map((_, i) => `?${i + 1}`).join(',');
  const { results: pts } = await db.prepare(`SELECT id, name, takeoff, takeoff_name FROM fc_points
    WHERE active = 1 AND sectors IS NOT NULL AND id IN (${marks})`).bind(...list).all();
  const by = new Map(pts.map((p) => [p.id, p]));
  const sites = [];
  for (const id of list) {
    const p = by.get(id);
    const takeoff = p?.takeoff || (p?.id.startsWith('to-') ? p.id.slice(3) : null);
    if (!takeoff || !SLUG.test(takeoff) || sites.some((s) => s.takeoff === takeoff)) continue;
    sites.push({ takeoff, name: p.takeoff_name || p.name || null });
  }
  if (!sites.length) return { checked: 0, missing: 0, sites: [] };
  const tm = sites.map((_, i) => `?${i + 2}`).join(',');
  const { results: rows } = await db.prepare(`SELECT takeoff, state FROM fc_fit_log WHERE date = ?1 AND lead = 1 AND takeoff IN (${tm})`)
    .bind(date, ...sites.map((s) => s.takeoff)).all();
  const state = new Map(rows.map((r) => [r.takeoff, r.state]));
  const on = (iso) => osloOf(Date.parse(iso)).date === date;
  const out = [];
  for (const s of sites) {
    if (state.get(s.takeoff) !== 'yes') continue;
    let fit = null;
    try { fit = await siteFit(env, s.takeoff, { now, fetcher }); } catch { fit = null; }
    out.push({ ...s, hours: (fit?.hours || []).filter((h) => on(h.valid)),
      windows: (fit?.verdict?.windows || []).filter((w) => w.state === 'yes' && w.to && on(w.to)) });
  }
  return { checked: sites.length, missing: sites.filter((s) => !state.has(s.takeoff)).length, sites: out };
}
