// Termikk og sounding fra værmodellene (beslutning 0013): et anslag som i vanlige termikkvarsler, regnet ut her fra
// temperatur, duggpunkt, vind og høyde på trykkflatene 1000–500 hPa hos leverandøren av modellene (src/models.js).
//
// En egen modellkjøring er for tung, så vi bruker de vanlige modellene og regner som en pilot leser en sounding:
//
// - Termikktoppen (top_m) er der en boble med bakketemperaturen, som stiger tørradiabatisk (9,8 °C per km), blir like
//   kald som lufta rundt. Lufta mellom trykkflatene interpoleres lineært i høyde.
// - Skybasen (base_m) er kondensasjonsnivået fra temperatur og duggpunkt ved bakken (125 m per grad).
// - Når skybasen er under toppen, blir det cumulus (cu), og taket (ceiling_m) er skybasen. Ellers er det blå termikk.
// - W* (wstar_ms) er Deardorffs konvektive hastighet fra et anslag på varmefluksen (en firedel av innstrålingen, mindre
//   på snø) og dybden fra bakken til taket. Det er et grovt anslag, som i vanlige termikkvarsler: stigningen er omtrent W* minus synket
//   til vingen.
// - Temperaturfallet (lapse_c_km) er fra bakken til 700 hPa, vinden (wind_ms, dir_deg) snittet fra bakken til taket.
//
// Bakkeverdiene hentes for høyden til stedet (leverandøren retter temperaturen for høyden), trykkflatene er meter over
// havet. Bare koordinatene og høyden sendes.

import { modelApi, thermalModels } from './models.js';

export const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500];
export const LEVEL_VARS = [['temperature', 't', 1], ['dew_point', 'td', 1], ['wind_speed', 'ws', 1], ['wind_direction', 'wd', 0], ['geopotential_height', 'z', 0]];
export const SURFACE = [
  ['temperature_2m', 't', 1], ['dew_point_2m', 'td', 1], ['wind_speed_10m', 'ws', 1], ['wind_direction_10m', 'wd', 0],
  ['shortwave_radiation', 'sw', 0], ['cape', 'cape', 0], ['boundary_layer_height', 'bl', 0], ['snow_depth', 'snow', 2],
  ['cloud_cover', 'cc', 0],
];
// Modellene med trykkflater og standardmodellen står i fc_kv (src/models.js: thermal og thermal_default). Varselet
// framover hentes fra forecast_url, og én dag bakover fra past_url (arkivet over tidligere varsler, de første timene
// av hver kjøring satt sammen), til å sammenligne med turene.
export const PAST_FROM = '2022-01-01';
export const DAYS = 3;
export const H0 = 4, NH = 17; // UTC 04–20, som resten av modulen

const DRY = 9.8; // °C per km
const BASE_M_PER_C = 125;
const G = 9.81, CP = 1005;
export const FLUX_SHARE = 0.25; // varmefluksen som del av innstrålingen
export const SNOW_FLUX = 0.3; // på snø går lite av innstrålingen til å varme lufta
export const SNOW_M = 0.05;

const round = (x, d = 0) => (x == null || !Number.isFinite(+x) ? null : Math.round(+x * 10 ** d) / 10 ** d);
const fin = (x) => x != null && Number.isFinite(x);

/** Alle feltene i ett kall: bakken og trykkflatene. */
export function hourlyVars() {
  return [...SURFACE.map(([v]) => v), ...LEVELS.flatMap((p) => LEVEL_VARS.map(([v]) => `${v}_${p}hPa`))];
}

/**
 * Adressen for ett sted og én modell (kortnavnet). Med date (YYYY-MM-DD, UTC) den dagen fra arkivet, ellers tre døgn
 * framover. null uten oppsett.
 */
export function soundingUrl(p, model, { date = null } = {}) {
  const base = date ? modelApi().past_url : modelApi().forecast_url;
  if (!base) return null;
  const q = new URLSearchParams({
    latitude: (+p.lat).toFixed(4), longitude: (+p.lon).toFixed(4), hourly: hourlyVars().join(','),
    models: thermalModels()[model] || model, timezone: 'GMT', wind_speed_unit: 'ms',
  });
  if (date) { q.set('start_date', date); q.set('end_date', date); } else q.set('forecast_days', String(DAYS));
  if (Number.isFinite(p.elevation_m)) q.set('elevation', String(Math.round(p.elevation_m)));
  return `${base}?${q}`;
}

/** Hva ett kall koster i kvoten: hvert tiende felt teller som ett kall. */
export const soundingWeight = () => Math.ceil(hourlyVars().length / 10);

/**
 * Svaret som { time: [ISO], s: { t: [...], ... }, l: { 850: { t: [...], z: [...] }, ... } }, bare timene UTC 04–20.
 * null når svaret mangler temperatur ved bakken.
 */
export function parseSounding(j) {
  const h = j && j.hourly;
  if (!h || !Array.isArray(h.time) || !Array.isArray(h.temperature_2m)) return null;
  const keep = [];
  h.time.forEach((t, i) => { const k = +String(t).slice(11, 13) - H0; if (k >= 0 && k < NH) keep.push(i); });
  if (!keep.length || !keep.some((i) => fin(h.temperature_2m[i]))) return null;
  const col = (name, d) => keep.map((i) => (Array.isArray(h[name]) ? round(h[name][i], d) : null));
  const out = { time: keep.map((i) => `${String(h.time[i]).slice(0, 16)}:00Z`), s: {}, l: {} };
  // Terrenghøyden leverandøren brukte (for et fritt punkt uten høyde)
  if (fin(j.elevation)) out.elev = Math.round(j.elevation);
  for (const [v, k, d] of SURFACE) out.s[k] = col(v, d);
  for (const p of LEVELS) {
    const lv = {};
    for (const [v, k, d] of LEVEL_VARS) lv[k] = col(`${v}_${p}hPa`, d);
    if (lv.t.some(fin)) out.l[p] = lv;
  }
  return out;
}

/** Profilen for én time: trykkflatene over bakken, lavest først: [{ p, z, t, td, ws, wd }]. */
export function profileAt(data, i, elevation) {
  const z0 = fin(elevation) ? elevation : -Infinity;
  return LEVELS.filter((p) => data.l[p]).map((p) => {
    const l = data.l[p];
    return { p, z: l.z[i], t: l.t[i], td: l.td[i], ws: l.ws[i], wd: l.wd[i] };
  }).filter((x) => fin(x.z) && fin(x.t) && x.z > z0 + 30).sort((a, b) => a.z - b.z);
}

function meanWind(list) {
  let x = 0, y = 0, n = 0;
  for (const w of list) {
    if (!fin(w.ws) || !fin(w.wd)) continue;
    const r = (w.wd * Math.PI) / 180;
    x += w.ws * Math.sin(r); y += w.ws * Math.cos(r); n++;
  }
  if (!n) return { ws: null, wd: null };
  const ws = Math.hypot(x, y) / n;
  return { ws: round(ws, 1), wd: ws < 0.3 ? null : Math.round(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360) };
}

/** Vinden ved høyden z, fra nærmeste trykkflate. */
function windAt(prof, z) {
  if (!prof.length) return { ws: null, wd: null };
  const near = prof.reduce((a, b) => (Math.abs(b.z - z) < Math.abs(a.z - z) ? b : a));
  return { ws: fin(near.ws) ? near.ws : null, wd: fin(near.wd) ? near.wd : null };
}

/**
 * Termikken for én time. surf: { t, td, ws, wd, sw, cape, bl, snow, cc } ved stedet, prof fra profileAt, elevation i
 * meter over havet. Gir feltene i kontrakten (schema/v1/thermal.json) uten tid og sted.
 */
export function analyse(surf, prof, elevation) {
  const z0 = fin(elevation) ? elevation : null;
  const none = { top_m: null, base_m: null, ceiling_m: null, cu: null, wstar_ms: null, lapse_c_km: null, bl_m: null,
    wind_ms: null, dir_deg: null, top_wind_ms: null, top_dir_deg: null, capped: false };
  if (z0 == null || !fin(surf.t)) return none;
  const pts = [{ z: z0, t: surf.t, ws: surf.ws, wd: surf.wd }, ...prof];
  // Boblen fra bakken tørradiabatisk opp til den møter lufta rundt
  let top = null;
  for (let k = 1; k < pts.length && top == null; k++) {
    const a = pts[k - 1], b = pts[k];
    const ex = (z, t) => surf.t - (DRY * (z - z0)) / 1000 - t; // boblen minus lufta
    const ea = k === 1 ? 0.0001 : ex(a.z, a.t), eb = ex(b.z, b.t);
    if (eb <= 0) top = ea <= 0 ? a.z : a.z + ((b.z - a.z) * ea) / (ea - eb);
  }
  const capped = top == null && pts.length > 1;
  if (capped) top = pts[pts.length - 1].z; // ustabil helt til 500 hPa
  if (top == null) return none;
  const base = fin(surf.td) ? z0 + Math.max(0, surf.t - surf.td) * BASE_M_PER_C : null;
  const cu = base != null ? base < top : null;
  const ceiling = cu ? base : top;
  const p700 = prof.find((x) => x.p === 700);
  const lapse = p700 && p700.z - z0 > 500 ? ((surf.t - p700.t) / (p700.z - z0)) * 1000 : null;
  const layer = pts.filter((x) => x.z <= ceiling);
  const w = meanWind(layer.length ? layer : pts.slice(0, 1)), tw = windAt(prof, ceiling);
  // W* = (g/θ · H/(ρ·cp) · zi)^(1/3), H anslått fra innstrålingen
  let wstar = null;
  if (fin(surf.sw)) {
    const flux = surf.sw * FLUX_SHARE * (fin(surf.snow) && surf.snow >= SNOW_M ? SNOW_FLUX : 1);
    const rho = 1.2 * Math.exp(-z0 / 8500), zi = Math.max(0, ceiling - z0);
    wstar = Math.cbrt((G / (surf.t + 273.15)) * (flux / (rho * CP)) * zi);
  }
  return {
    top_m: Math.round(top), base_m: base == null ? null : Math.round(base), ceiling_m: Math.round(ceiling), cu,
    wstar_ms: round(wstar, 1), lapse_c_km: round(lapse, 1), bl_m: fin(surf.bl) ? Math.round(z0 + surf.bl) : null,
    wind_ms: w.ws, dir_deg: w.wd, top_wind_ms: tw.ws, top_dir_deg: tw.wd, capped,
  };
}

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

/**
 * Timene i kontrakten (schema/v1/thermal.json). at: når varselet ble hentet (s), eller null for arkivet. Med levels
 * følger profilen med, til tegningen. Bare timer etter at varselet ble hentet, så ingenting regnes som varsel i ettertid.
 */
export function thermalHours(p, model, data, at, { levels = false } = {}) {
  const out = [];
  data.time.forEach((valid, i) => {
    const t = Date.parse(valid);
    if (at != null && t <= at * 1000) return;
    const s = Object.fromEntries(Object.keys(data.s).map((k) => [k, data.s[k][i]]));
    const prof = profileAt(data, i, p.elevation_m);
    const h = {
      station: p.id, lat: p.lat, lon: p.lon, elevation_m: fin(p.elevation_m) ? p.elevation_m : null, model,
      issued: at == null ? null : iso(at * 1000), valid,
      lead_d: at == null ? 0 : Math.max(0, Math.floor((t - at * 1000) / 864e5)),
      temp_c: s.t ?? null, dewpoint_c: s.td ?? null, sw_wm2: s.sw ?? null, cape_jkg: s.cape ?? null,
      cloud_pct: s.cc ?? null, snow_m: s.snow ?? null,
      ...analyse(s, prof, p.elevation_m),
    };
    if (levels) h.levels = prof.map((x) => ({ p: x.p, z_m: x.z, temp_c: x.t, dewpoint_c: fin(x.td) ? x.td : null, wind_ms: fin(x.ws) ? x.ws : null, dir_deg: fin(x.wd) ? x.wd : null }));
    out.push(h);
  });
  return out;
}

/**
 * Dagen samlet for timene from–to norsk tid (begge med), bare timer med varme nok til termikk: høyeste tak, når det er,
 * beste W*, timer med tak minst MIN_ABOVE over stedet, timer med cumulus og høyeste CAPE. null uten timer.
 */
export const MIN_ABOVE = 500;
export function thermalDay(hours, elevation, hourOf) {
  const hs = hours.filter((h) => h.ceiling_m != null);
  if (!hs.length) return null;
  const best = hs.reduce((a, b) => (b.ceiling_m > a.ceiling_m ? b : a));
  const w = hs.map((h) => h.wstar_ms).filter(fin), cape = hs.map((h) => h.cape_jkg).filter(fin);
  return {
    ceiling_m: best.ceiling_m, top_m: best.top_m, base_m: best.base_m, at: hourOf(best.valid),
    wstar_ms: w.length ? Math.max(...w) : null,
    hours_up: fin(elevation) ? hs.filter((h) => h.ceiling_m >= elevation + MIN_ABOVE).length : null,
    cu_hours: hs.filter((h) => h.cu).length, cape_max: cape.length ? Math.max(...cape) : null,
    wind_ms: best.wind_ms, dir_deg: best.dir_deg, model: best.model,
  };
}
