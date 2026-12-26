// Målt temperaturfall (grader per km) nær et sted: et lavt og et høyt av stasjonene, innen MAX_KM og minst MIN_DZ fra
// hverandre i høyde. Brukes av Flylogg som kontroll av termikkvarselet (fallet i varselet regnes ut der), og som
// grunnlag for å sammenligne med turene. Flyttet fra Flylogg (beslutning 0024 der), nå med alle stasjonene i wx.
//
// Temperaturen er siste måling innen 90 minutter før tidspunktet, eller den siste hele timen som var over ved
// tidspunktet når de rå målingene er tynnet. Ingen tall målt etter tidspunktet brukes, så et gammelt varsel aldri
// vurderes med noe som ikke fantes da.
//
// Skybasen trenger bare én stasjon, temperaturfallet to.
//
// Skybasen (base_m, meter over havet) regnes fra temperatur og duggpunkt på en lavtliggende stasjon som ikke er en
// veistasjon: høyden + 125 m per grad mellom dem, med middelet over timen før tidspunktet.
import { stationsNear } from './api.js';

export const MAX_KM = 40, MIN_DZ = 400;
const DRY = 9.8;
const WINDOW_S = 90 * 60;
const BASE_M_PER_C = 125;

/** Et lavt og et høyt av stasjonene med temperatur. list: [{ id, name, masl, km, t }]. Gir { low, high } eller null. */
export function pickPair(list) {
  const ok = list.filter((s) => Number.isFinite(s.masl) && Number.isFinite(s.t) && s.km <= MAX_KM);
  if (ok.length < 2) return null;
  // Den nærmeste av de lavest liggende (innen 150 m av den laveste), og den nærmeste av de høyest liggende
  const lo = Math.min(...ok.map((x) => x.masl)), hi = Math.max(...ok.map((x) => x.masl));
  const near = (l) => l.reduce((a, b) => (b.km < a.km ? b : a));
  const low = near(ok.filter((x) => x.masl <= lo + 150)), high = near(ok.filter((x) => x.masl >= hi - 150));
  return high.masl - low.masl >= MIN_DZ ? { low, high } : null;
}
/** Temperaturfallet i grader per km mellom to stasjoner. */
export const lapseOf = (low, high) => Math.round(((low.t - high.t) / ((high.masl - low.masl) / 1000)) * 10) / 10;
/** Kort ord om lufta ut fra fallet. */
export const airOf = (lapse) => (lapse >= DRY - 1 ? 'nesten tørradiabatisk' : lapse >= 6.5 ? 'middels' : 'stabilt');

/**
 * Målt temperaturfall nær punktet ved tidspunktet (UTC-sekunder). Gir { time, low, high, lapse_c_per_km, air } eller
 * { time, none: true } når to stasjoner ikke passer. Stasjoner bare for eieren er bare med når owner er sann.
 */
export async function lapseNear(db, lat, lon, { at = Math.floor(Date.now() / 1000), owner = false } = {}) {
  const near = (await stationsNear(db, lat, lon, MAX_KM, { owner })).filter((s) => Number.isFinite(s.elevation_m));
  const time = new Date(at * 1000).toISOString();
  if (!near.length) return { time, none: true };
  const ids = JSON.stringify(near.map((s) => s.id));
  const { results: raw } = await db.prepare(
    `SELECT station, temp_c, dewpoint_c, time FROM obs WHERE station IN (SELECT value FROM json_each(?)) AND time > ? AND time <= ?
       AND temp_c IS NOT NULL ORDER BY time DESC`).bind(ids, at - WINDOW_S, at).all();
  const t = new Map(), td = new Map(), hourSum = new Map();
  for (const r of raw) {
    if (!t.has(r.station)) { t.set(r.station, r.temp_c); td.set(r.station, r.dewpoint_c); }
    if (r.time > at - 3600 && r.dewpoint_c != null) {
      const h = hourSum.get(r.station) || { t: 0, td: 0, n: 0 };
      h.t += r.temp_c; h.td += r.dewpoint_c; h.n++; hourSum.set(r.station, h);
    }
  }
  if (t.size < 2) {
    // Timen som starter ved hour, varer til hour + 3600: bare timer som var over ved at
    const hour = Math.floor((at - 3600) / 3600) * 3600;
    const { results: hrs } = await db.prepare(
      `SELECT station, temp_c, dewpoint_c FROM obs_hour WHERE station IN (SELECT value FROM json_each(?)) AND hour IN (?, ?)
        AND temp_c IS NOT NULL ORDER BY hour DESC`).bind(ids, hour, hour - 3600).all();
    for (const r of hrs) {
      if (t.has(r.station)) continue;
      t.set(r.station, r.temp_c); td.set(r.station, r.dewpoint_c);
      if (r.dewpoint_c != null) hourSum.set(r.station, { t: r.temp_c, td: r.dewpoint_c, n: 1 });
    }
  }
  const list = near.filter((s) => t.has(s.id)).map((s) => ({ id: s.id, name: s.name, masl: s.elevation_m, km: s.distance_km,
    t: t.get(s.id), dewpoint_c: td.get(s.id) ?? null, road: s.kind === 'road' }));
  const base = baseOf(list, hourSum);
  const pair = pickPair(list);
  const out = { time };
  if (pair) {
    const lapse = lapseOf(pair.low, pair.high);
    Object.assign(out, { low: plain(pair.low), high: plain(pair.high), lapse_c_per_km: lapse, air: airOf(lapse) });
  }
  if (base) Object.assign(out, base);
  if (!pair && !base) out.none = true;
  return out;
}

const plain = ({ road, ...s }) => s;

/**
 * Skybasen fra den nærmeste av de lavest liggende stasjonene (innen 150 m av den laveste) som har duggpunkt og ikke er
 * en veistasjon. Gir { base_m, base_station } eller null.
 */
export function baseOf(list, hourSum = new Map()) {
  const ok = list.filter((s) => !s.road && Number.isFinite(s.masl) && s.km <= MAX_KM && (hourSum.has(s.id) || Number.isFinite(s.dewpoint_c)));
  if (!ok.length) return null;
  const lo = Math.min(...ok.map((x) => x.masl));
  const st = ok.filter((x) => x.masl <= lo + 150).reduce((a, b) => (b.km < a.km ? b : a));
  const h = hourSum.get(st.id);
  const tt = h ? h.t / h.n : st.t, dd = h ? h.td / h.n : st.dewpoint_c;
  const spread = Math.max(0, tt - dd);
  return { base_m: Math.round(st.masl + BASE_M_PER_C * spread), base_station: plain(st) };
}

/** Tid fra RPC: UTC-sekunder, millisekunder eller ISO-tid. Ugyldig tid gir RangeError, ingen tid gir nå. */
export function toSeconds(at) {
  if (at == null || at === '') return undefined;
  const n = typeof at === 'number' ? at : /^\d+(\.\d+)?$/.test(String(at)) ? Number(at) : Date.parse(String(at)) / 1000;
  if (!Number.isFinite(n)) throw new RangeError('ugyldig tid');
  return Math.floor(n > 1e11 ? n / 1000 : n);
}
