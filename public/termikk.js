// Termikk og sounding for en stasjon (GET /api/v1/stations/{id}/thermal, regnet ut i varselmodulen, fc/src/thermal.js).
// Et anslag fra værmodellene, som i vanlige termikkvarsler: termikktopp, skybase, W* og vind i laget, og soundingen tegnet som et
// emagram (temperatur mot høyde). Modell, ikke måling: grunnlag for egen vurdering, ikke et klarsignal.
// Adressen: /termikk.html#<stasjon>, valgfritt ?modell=<id>&dato=2025-06-01, eller et fritt punkt med
// /termikk.html?lat=68.80&lon=16.40 (GET /api/v1/sounding, rundet til ca. 5 km, bare de neste døgnene).

import { $, el, get, num, svgEl, HttpError, loginNote, retryNote } from './lib.js';
import { compass } from './wind.js';
import { loadModels, modelLabel, modelInfo } from './models.js';
import { setCanLearn } from './learn.js';

const TZ = 'Europe/Oslo';
const LOCAL = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
const DRY = 9.8;

/** Norsk dato og time (timen slutter da) for en UTC-tid. */
export function local(iso) {
  const p = Object.fromEntries(LOCAL.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}

const m0 = (v) => (v == null ? '–' : `${num(v, 0)} m`);
const pad = (h) => String(h).padStart(2, '0');
const dayName = (date, today) => {
  if (date === today) return 'I dag';
  const d = new Date(`${date}T12:00:00Z`), t = new Date(`${today}T12:00:00Z`);
  if ((d - t) / 864e5 === 1) return 'I morgen';
  return d.toLocaleDateString('nb-NO', { weekday: 'short', day: 'numeric', month: 'short' });
};

/** Timen nærmest kl. 14 norsk tid den dagen, ellers den første. */
export function pickHour(hours, date) {
  const day = hours.filter((h) => local(h.valid).date === date);
  if (!day.length) return null;
  return day.reduce((a, b) => (Math.abs(local(b.valid).hour - 14) < Math.abs(local(a.valid).hour - 14) ? b : a));
}

// Fysikken for diagrammet (samme konstanter som fc/src/thermal.js der de overlapper)
const G = 9.81, CP = 1004, RD = 287, LV = 2.5e6, EPS = 0.622;
/** Metningstrykket over vann i hPa (Magnus). */
const es = (t) => 6.112 * Math.exp((17.67 * t) / (t + 243.5));
/** Duggpunktet for damptrykket e (hPa). */
const tdOf = (e) => { const l = Math.log(e / 6.112); return (243.5 * l) / (17.67 - l); };

/** Profilen som punkter fra bakken og opp: { z, t, td, ws, wd, p }. */
export function profile(h) {
  const lv = (h.levels || []).filter((x) => x.z_m != null && x.temp_c != null).map((x) => ({ z: x.z_m, t: x.temp_c, td: x.dewpoint_c, ws: x.wind_ms, wd: x.dir_deg, p: x.p }));
  const g = h.elevation_m;
  const pts = g != null && h.temp_c != null ? [{ z: g, t: h.temp_c, td: h.dewpoint_c, ws: null, wd: null, p: null }, ...lv.filter((x) => x.z > g)] : lv;
  return pts.sort((a, b) => a.z - b.z);
}

/** Trykket (hPa) i høyden z, logaritmisk mellom flatene, ellers fra standardatmosfæren. */
export function pressureAt(h, z) {
  const lv = (h.levels || []).filter((x) => x.z_m != null && x.p != null).sort((a, b) => a.z_m - b.z_m);
  if (lv.length >= 2) {
    let i = lv.findIndex((x) => x.z_m >= z);
    if (i <= 0) i = i === 0 ? 1 : lv.length - 1;
    const a = lv[i - 1], b = lv[i];
    return Math.exp(Math.log(a.p) + ((z - a.z_m) * (Math.log(b.p) - Math.log(a.p))) / (b.z_m - a.z_m));
  }
  return 1013.25 * (1 - 2.25577e-5 * z) ** 5.2559;
}

/** Fuktadiabatisk temperaturfall (°C per km) ved temperaturen t og trykket p. */
export function moistLapse(t, p) {
  const T = t + 273.15, r = (EPS * es(t)) / Math.max(1, p - es(t));
  return ((G * (1 + (LV * r) / (RD * T))) / (CP + (LV * LV * r * EPS) / (RD * T * T))) * 1000;
}

/** Lufta rundt i høyden z (lineært mellom punktene), eller null utenfor. */
function envAt(pts, z, key = 't') {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (z >= a.z && z <= b.z && a[key] != null && b[key] != null) return a[key] + ((z - a.z) * (b[key] - a[key])) / (b.z - a.z || 1);
  }
  return null;
}

/**
 * Boblen fra bakken: tørradiabatisk til kondensasjonen, så fuktadiabatisk til den blir kaldere enn lufta. Gir punktene
 * [{ z, t }] og skytoppen (null uten sky) som et grovt anslag på hvor høyt skyene kan vokse.
 */
export function parcel(h, zMax) {
  const g = h.elevation_m, pts = profile(h);
  if (g == null || h.temp_c == null) return { path: [], cloudTop: null };
  const base = h.base_m ?? Infinity, path = [{ z: g, t: h.temp_c }];
  let z = g, t = h.temp_c, cloudTop = null, wasWarm = false;
  const step = 50;
  while (z < zMax) {
    const lapse = z >= base ? moistLapse(t, pressureAt(h, z)) : DRY;
    z += step; t -= (lapse * step) / 1000;
    const env = envAt(pts, z);
    const warm = env != null && t > env;
    if (z <= base) { path.push({ z, t }); if (h.top_m != null && z >= h.top_m && !h.cu) break; continue; }
    path.push({ z, t });
    if (warm) wasWarm = true;
    if (env != null && !warm && (wasWarm || z - base > 200)) { cloudTop = h.cu ? z : null; break; }
  }
  return { path, cloudTop };
}

/** Lag der temperaturen stiger med høyden eller nesten står stille (under 2 °C per km): inversjoner som demper termikken. */
export function inversions(h, zMax = Infinity) {
  const pts = profile(h).filter((x) => x.z <= zMax), out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], fall = ((a.t - b.t) / (b.z - a.z)) * 1000;
    if (fall >= 2) continue;
    const last = out[out.length - 1];
    if (last && last.top_m === a.z) { last.top_m = b.z; last.dt_c = Math.round((b.t - last.t0) * 10) / 10; } else out.push({ base_m: a.z, top_m: b.z, t0: a.t, dt_c: Math.round((b.t - a.t) * 10) / 10 });
  }
  return out.map(({ t0: _t, ...x }) => ({ ...x, kind: x.dt_c > 0 ? 'inversjon' : 'stabilt lag' }));
}

/** Vindskjær mellom to flater: endringen i vind (som vektor) på minst 5 m/s og minst 6 m/s per km. */
export function shears(h, zMax = Infinity) {
  const pts = profile(h).filter((x) => x.z <= zMax && x.ws != null && x.wd != null), out = [];
  const uv = (x) => [-x.ws * Math.sin((x.wd * Math.PI) / 180), -x.ws * Math.cos((x.wd * Math.PI) / 180)];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], [ua, va] = uv(a), [ub, vb] = uv(b);
    const dv = Math.hypot(ub - ua, vb - va), perKm = (dv / (b.z - a.z)) * 1000;
    if (dv >= 5 && perKm >= 6) out.push({ base_m: a.z, top_m: b.z, dv_ms: Math.round(dv), turn_deg: Math.round(((b.wd - a.wd + 540) % 360) - 180) });
  }
  return out;
}

/**
 * Skalaene: høyde fra litt under bakken til godt over taket (eller skytoppen), og den skrå temperaturaksen
 * (s = T + SKEW · km over z0) fra kaldeste til varmeste punkt i området. Gir { z0, z1, s0, s1 }.
 */
export const SKEW = 7;
export function scales(h) {
  const ground = h.elevation_m ?? 0;
  const pts = profile(h);
  const top = Math.max(h.ceiling_m ?? ground, h.top_m ?? ground);
  const z0 = Math.max(0, Math.floor((ground - 150) / 500) * 500);
  const zMax = pts.length ? pts[pts.length - 1].z : ground + 3000;
  const z1 = Math.min(Math.max(zMax, ground + 2500), Math.max(ground + 2500, Math.ceil((top + 1500) / 500) * 500));
  const sk = (t, z) => t + (SKEW * (z - z0)) / 1000;
  const inside = pts.filter((x) => x.z <= z1 + 300);
  const vals = inside.flatMap((x) => [sk(x.t, x.z), x.td == null ? null : sk(x.td, x.z)]).filter((x) => x != null);
  if (!vals.length) vals.push(0, 20);
  const s0 = Math.floor((Math.min(...vals) - 4) / 5) * 5, s1 = Math.ceil((Math.max(...vals) + 4) / 5) * 5;
  return { z0, z1, s0, s1 };
}

const MIX = [1, 2, 4, 8, 12]; // g/kg

/**
 * Skew-T for timen (høyde i moh. loddrett, isotermene skrå): temperatur og duggpunkt, boblen fra bakken, tørr- og
 * fuktadiabater, linjer for blandingsforhold, termikktopp, skybase, skytopp, inversjoner, vindskjær og vinden per flate.
 */
export function skewT(h, { width = 640, height = 460 } = {}) {
  const narrow = width < 500;
  const P = { l: 46, r: narrow ? 66 : 92, t: 26, b: 30 };
  const { z0, z1, s0, s1 } = scales(h);
  const W = width - P.l - P.r, H = height - P.t - P.b;
  const X = (t, z) => P.l + ((t + (SKEW * (z - z0)) / 1000 - s0) / (s1 - s0)) * W;
  const Y = (z) => height - P.b - ((z - z0) / (z1 - z0)) * H;
  const pt = (t, z) => `${X(t, z).toFixed(1)},${Y(z).toFixed(1)}`;
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: 'snd', role: 'img',
    'aria-label': `Sounding kl. ${pad(local(h.valid).hour)}: tak ${m0(h.ceiling_m)}, skybase ${m0(h.base_m)}` });
  const clip = svgEl('clipPath', { id: 'snd-clip' });
  clip.append(svgEl('rect', { x: P.l, y: P.t, width: W, height: H }));
  svg.append(clip);
  const plot = svgEl('g', { 'clip-path': 'url(#snd-clip)' });
  const text = (x, y, t, cls, anchor = 'start', parent = svg) => { const e = svgEl('text', { x, y, class: cls, 'text-anchor': anchor }); e.textContent = t; parent.append(e); return e; };
  const curve = (f, cls) => { // f(z) → t, tegnet hver 100. m
    const p = [];
    for (let z = z0; z <= z1; z += 100) { const t = f(z); if (t != null) p.push(pt(t, z)); }
    if (p.length > 1) plot.append(svgEl('polyline', { points: p.join(' '), class: cls }));
  };
  // Høyden hver 500 m
  for (let z = z0; z <= z1; z += 500) {
    svg.append(svgEl('line', { x1: P.l, x2: P.l + W, y1: Y(z), y2: Y(z), class: 'snd-grid' }));
    text(P.l - 6, Y(z) + 4, num(z, 0), 'snd-lab', 'end');
  }
  text(P.l - 6, P.t - 12, 'moh.', 'snd-lab', 'end');
  // Skrå isotermer hver 10. grad (0 °C tydeligere), merket langs bunnen
  const tMin = s0 - (SKEW * (z1 - z0)) / 1000 - 10;
  for (let t = Math.floor(tMin / 10) * 10; t <= s1; t += 10) {
    plot.append(svgEl('line', { x1: X(t, z0), y1: Y(z0), x2: X(t, z1), y2: Y(z1), class: t === 0 ? 'snd-iso snd-zero' : 'snd-iso' }));
    const x = X(t, z0);
    if (x >= P.l && x <= P.l + W) text(x, height - P.b + 16, `${num(t, 0)}°`, 'snd-lab', 'middle');
  }
  // Tørradiabater og fuktadiabater hver 10. grad fra bunnen, og blandingsforhold
  for (let t = Math.floor(tMin / 10) * 10; t <= s1 + 40; t += 10) curve((z) => t - (DRY * (z - z0)) / 1000, 'snd-dry');
  for (let t = Math.floor(tMin / 5) * 5; t <= s1 + 10; t += 5) {
    if (t < -15) continue;
    let tt = t, last = z0;
    curve((z) => { tt -= (moistLapse(tt, pressureAt(h, z)) * (z - last)) / 1000; last = z; return tt; }, 'snd-moist');
  }
  for (const w of MIX) curve((z) => { const p = pressureAt(h, z), e = (w / 1000) * p / (EPS + w / 1000); return tdOf(e); }, 'snd-mix');
  const ground = h.elevation_m;
  if (ground != null) plot.append(svgEl('rect', { x: P.l, y: Y(ground), width: W, height: Math.max(0, Y(z0) - Y(ground)), class: 'snd-ground' }));
  // Inversjoner og stabile lag som bånd bak kurvene
  const inv = inversions(h, z1);
  for (const x of inv) {
    plot.append(svgEl('rect', { x: P.l, y: Y(x.top_m), width: W, height: Math.max(2, Y(x.base_m) - Y(x.top_m)), class: x.dt_c > 0 ? 'snd-inv' : 'snd-inv snd-stable' }));
  }
  // Profilen
  const pts = profile(h);
  const line = (key, cls) => {
    const p = pts.filter((x) => x[key] != null).map((x) => pt(x[key], x.z));
    if (p.length > 1) plot.append(svgEl('polyline', { points: p.join(' '), class: cls }));
  };
  line('td', 'snd-td');
  line('t', 'snd-t');
  // Boblen: tørr til skybasen, fuktig over
  const par = parcel(h, z1);
  const dry = par.path.filter((x) => x.z <= (h.base_m ?? Infinity));
  const wet = h.base_m != null ? par.path.filter((x) => x.z >= h.base_m - 50) : [];
  if (dry.length > 1) plot.append(svgEl('polyline', { points: dry.map((x) => pt(x.t, x.z)).join(' '), class: 'snd-parcel' }));
  if (h.cu && wet.length > 1) plot.append(svgEl('polyline', { points: wet.map((x) => pt(x.t, x.z)).join(' '), class: 'snd-parcel snd-wet' }));
  const mark = (z, cls, label, tcls = `${cls}-t`) => {
    if (z == null || z < z0 || z > z1) return;
    plot.append(svgEl('line', { x1: P.l, x2: P.l + W, y1: Y(z), y2: Y(z), class: cls }));
    text(P.l + 6, Y(z) - 4, label, `snd-mark ${tcls}`, 'start', plot);
  };
  if (h.cu) mark(h.base_m, 'snd-base', `Skybase ${m0(h.base_m)}`);
  mark(h.top_m, 'snd-top', `${h.cu ? 'Termikktopp (i sky)' : 'Termikktopp'} ${m0(h.top_m)}`);
  if (!h.cu && h.base_m != null && h.base_m <= z1) mark(h.base_m, 'snd-base snd-dim', narrow ? `Kondensasjon ${m0(h.base_m)}` : `Kondensasjon ${m0(h.base_m)} (over toppen: blått)`, 'snd-base-t snd-dim');
  if (h.cu && par.cloudTop != null && par.cloudTop - (h.base_m ?? 0) > 300) mark(par.cloudTop, 'snd-ctop', `Skytopp ca. ${m0(Math.round(par.cloudTop / 50) * 50)}`);
  svg.append(plot);
  // Inversjonene merket i venstre kant
  for (const x of inv) {
    if (x.dt_c <= 0) continue;
    const y = (Y(x.base_m) + Y(x.top_m)) / 2;
    text(P.l + W - 4, y + 4, `inversjon +${num(x.dt_c)}°`, 'snd-mark snd-inv-t', 'end');
  }
  // Vinden per flate til høyre: pil dit vinden går, farge etter styrke, og vindskjær som klamme
  const wx = P.l + W + 18;
  for (const x of pts) {
    if (x.z < z0 || x.z > z1 || x.ws == null) continue;
    const g = svgEl('g', { transform: `translate(${wx} ${Y(x.z).toFixed(1)})`, class: `snd-w ${x.ws >= 10 ? 'w-hi' : x.ws >= 6 ? 'w-mid' : 'w-lo'}` });
    if (x.wd != null) g.append(svgEl('path', { d: 'M0 -8 L0 8 M-4 3 L0 8 L4 3', class: 'snd-arrow', transform: `rotate(${(x.wd + 180) % 360 - 180})` }));
    const t = svgEl('text', { x: 12, y: 4, class: 'snd-wv' });
    t.textContent = num(x.ws, 0);
    g.append(t);
    if (!narrow && x.p != null) { const p = svgEl('text', { x: 34, y: 4, class: 'snd-lab' }); p.textContent = `${x.p}`; g.append(p); }
    svg.append(g);
  }
  text(wx + 12, P.t - 12, narrow ? 'm/s' : 'm/s  hPa', 'snd-lab');
  for (const x of shears(h, z1)) {
    const ya = Y(x.base_m), yb = Y(x.top_m), bx = wx - 12;
    svg.append(svgEl('path', { d: `M${bx + 4} ${ya} H${bx} V${yb} H${bx + 4}`, class: 'snd-shear' }));
  }
  return svg;
}
/** Gammelt navn, beholdt for lenker og tester. */
export const emagram = skewT;

/** Kort tekst om lagene i diagrammet: inversjoner og vindskjær. */
export function layersText(h) {
  const lim = scales(h).z1, out = [];
  const inv = inversions(h, lim).filter((x) => x.dt_c > 0);
  if (inv.length) out.push(`Inversjon ${inv.map((x) => `${num(x.base_m, 0)}–${num(x.top_m, 0)} m (+${num(x.dt_c)}°)`).join(', ')}`);
  const sh = shears(h, lim);
  if (sh.length) out.push(`vindskjær ${sh.map((x) => `${num(x.base_m, 0)}–${num(x.top_m, 0)} m (${num(x.dv_ms, 0)} m/s)`).join(', ')}`);
  return out.length ? `${out.join(' · ')}.` : '';
}

/** Tabellen for dagen: én kolonne per time, trykk velger timen. */
export function dayTable(hours, chosen, onPick) {
  const head = el('tr', null, null, el('th', null, 'Kl.'));
  const rows = {
    ceil: el('tr', null, null, el('th', null, 'Tak, moh.')), above: el('tr', null, null, el('th', null, 'Over stedet')),
    base: el('tr', null, null, el('th', null, 'Skybase')), w: el('tr', null, null, el('th', null, 'W*, m/s')),
    wind: el('tr', null, null, el('th', null, 'Vind i laget')), cape: el('tr', null, null, el('th', null, 'CAPE')),
  };
  for (const h of hours) {
    const b = el('button', 'snd-hour', pad(local(h.valid).hour));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(h === chosen));
    b.addEventListener('click', () => onPick(h));
    head.append(el('th', h === chosen ? 'num on' : 'num', null, b));
    const td = (t, cls = '') => el('td', `num ${h === chosen ? 'on' : ''} ${cls}`.trim(), t);
    rows.ceil.append(td(h.ceiling_m == null ? '–' : num(h.ceiling_m, 0), h.cu ? 'cu' : ''));
    rows.above.append(td(h.ceiling_m == null || h.elevation_m == null ? '–' : num(h.ceiling_m - h.elevation_m, 0)));
    rows.base.append(td(h.cu ? num(h.base_m, 0) : 'blått'));
    rows.w.append(td(num(h.wstar_ms)));
    rows.wind.append(td(h.wind_ms == null ? '–' : `${num(h.wind_ms, 0)} ${h.dir_deg == null ? '' : compass(h.dir_deg)}`.trim()));
    rows.cape.append(td(h.cape_jkg == null ? '–' : num(h.cape_jkg, 0), h.cape_jkg >= 300 ? 'warn' : ''));
  }
  return el('div', 'table-wrap', null, el('table', 'snd-table', null, el('thead', null, null, head), el('tbody', null, null, ...Object.values(rows))));
}

/** Lenke til det eksterne termikkartet ved stedet (GET /api/v1/overlay gir malen med {lat} og {lon}). */
export const extUrl = (tpl, lat, lon) => tpl.replace('{lat}', String(Math.round(lat * 10) / 10)).replace('{lon}', String(Math.round(lon * 10) / 10));

/** Kort tekst for timen: hva en pilot vil vite først. */
export function summary(h) {
  if (h.ceiling_m == null) return 'Ingen termikk å regne ut for denne timen.';
  const above = h.elevation_m == null ? null : h.ceiling_m - h.elevation_m;
  const parts = [`Termikk til ca. ${m0(h.ceiling_m)}${above != null ? ` (${num(Math.max(0, above), 0)} m over stedet)` : ''}`];
  parts.push(h.cu ? `cumulus med skybase ${m0(h.base_m)}` : 'blå termikk (ingen sky)');
  if (h.wstar_ms != null) parts.push(`W* ${num(h.wstar_ms)} m/s`);
  if (h.wind_ms != null) parts.push(`vind i laget ${num(h.wind_ms, 0)} m/s${h.dir_deg != null ? ` fra ${compass(h.dir_deg)}` : ''}`);
  if (h.top_wind_ms != null) parts.push(`${num(h.top_wind_ms, 0)} m/s ved taket`);
  let s = parts.join(' · ') + '.';
  if (h.lapse_c_km != null) s += ` Temperaturfallet opp til 700 hPa er ${num(h.lapse_c_km)} °C per km${h.lapse_c_km >= 8.5 ? ' (ustabilt)' : h.lapse_c_km < 6 ? ' (stabilt)' : ''}.`;
  if (h.cape_jkg >= 300) s += ` CAPE ${num(h.cape_jkg, 0)} J/kg: fare for byger og overutvikling.`;
  if (h.capped) s += ' Lufta er ustabil helt opp til 500 hPa: toppen er satt dit.';
  if (h.snow_m >= 0.05) s += ' Snø på bakken demper termikken.';
  return s;
}

let overlay = null;
// model null = standardmodellen fra varselmodulen
let state = { id: null, point: null, model: null, date: null, data: null, day: null, hour: null, verify: null };

function readUrl() {
  const q = new URLSearchParams(location.search);
  state.id = decodeURIComponent(location.hash.slice(1)) || q.get('stasjon');
  const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
  state.point = !state.id && q.get('lat') && q.get('lon') && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
  const m = q.get('modell');
  state.model = /^[a-z0-9-]{2,20}$/.test(m || '') ? m : null;
  const d = q.get('dato');
  state.date = /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null;
}

function writeUrl() {
  const q = new URLSearchParams();
  if (state.model && state.model !== modelInfo().thermal_default) q.set('modell', state.model);
  if (state.point) {
    const p = new URLSearchParams({ lat: state.point.lat.toFixed(3), lon: state.point.lon.toFixed(3) });
    if (q.has('modell')) p.set('modell', q.get('modell'));
    history.replaceState(null, '', `${location.pathname}?${p}`);
    return;
  }
  if (state.date) q.set('dato', state.date);
  history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}#${encodeURIComponent(state.id)}`);
}

function render() {
  // Timeknappene vises først når det finnes noe å bla i
  $('.snd-step').hidden = false;
  const d = state.data;
  const back = $('#snd-station');
  if (d.station == null) {
    $('#snd-title').textContent = `Termikk ved ${placeName(d)}`;
    $('#snd-img').hidden = false;
    back.href = `./#/kart`;
    back.textContent = 'Til kartet';
    $('#snd-point').hidden = false;
    $('#snd-point-text').textContent = `Et fritt punkt, rundet til en rute på ca. 5 km. Bakken er satt til ${m0(d.elevation_m)}, som er terrenget i ruta slik modellen ser det, ikke nødvendigvis høyden der du starter.`;
    $('#snd-past-box').hidden = true;
  } else {
    // Stasjoner som ikke skal deles (share: false fra API-et), får ikke knappen for bilde eller GIF
    $('#snd-img').hidden = d.share === false;
    if (d.share === false) openSnap(false);
    $('#snd-title').textContent = d.name ? `Termikk ved ${d.name}` : 'Termikk';
    back.href = `./#/stasjon/${encodeURIComponent(d.station)}`;
    back.textContent = d.name ? `Målingene ved ${d.name}` : 'Målingene ved stasjonen';
    $('#snd-point').hidden = true;
    $('#snd-past-box').hidden = false;
  }
  $('#snd-models').replaceChildren(...(d.models || []).map((m) => {
    const b = el('button', null, modelLabel(m));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(m === d.model));
    b.addEventListener('click', () => { if (m !== d.model) { state.model = m; writeUrl(); load(); } });
    return b;
  }));
  const hours = d.hours || [];
  const today = local(new Date().toISOString()).date;
  const days = [...new Set(hours.map((h) => local(h.valid).date))].sort();
  if (!days.includes(state.day)) state.day = days[0] || null;
  $('#snd-days').replaceChildren(...days.map((x) => {
    const b = el('button', null, d.past ? new Date(`${x}T12:00:00Z`).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' }) : dayName(x, today));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(x === state.day));
    b.addEventListener('click', () => { state.day = x; state.hour = null; render(); });
    return b;
  }));
  const dayHours = hours.filter((h) => local(h.valid).date === state.day);
  if (!dayHours.includes(state.hour)) state.hour = pickHour(hours, state.day);
  const h = state.hour;
  if (!h) {
    if (d.fresh === false) retryNote($('#snd-status'), 'Varselet kunne ikke hentes nå.', load);
    else $('#snd-status').textContent = 'Ingen timer å vise for denne stasjonen.';
    $('#snd-chart').replaceChildren(); $('#snd-day').replaceChildren(); $('#snd-sum').textContent = '';
    return;
  }
  $('#snd-status').textContent = d.fresh === false ? 'Viser et eldre varsel: et nytt kunne ikke hentes nå.' : '';
  $('#snd-sum').textContent = `Kl. ${pad(local(h.valid).hour - 1 < 0 ? 23 : local(h.valid).hour - 1)}–${pad(local(h.valid).hour)}: ${summary(h)}`;
  $('#snd-layers').textContent = layersText(h);
  const i = hours.indexOf(h);
  $('#snd-prev').disabled = i <= 0;
  $('#snd-next').disabled = i < 0 || i >= hours.length - 1;
  $('#snd-when').textContent = `${dayName(local(h.valid).date, today)} kl. ${pad(local(h.valid).hour)}`;
  const width = Math.max(300, Math.min($('#snd-chart').clientWidth || 640, 900));
  $('#snd-chart').replaceChildren(skewT(h, { width, height: width < 500 ? Math.round(width * 1.35) : 500 }));
  $('#snd-day').replaceChildren(dayTable(dayHours, h, (x) => { state.hour = x; render(); }));
  // Den valgte timen synlig i tabellen også på smal skjerm
  const wrap = $('#snd-day .table-wrap'), on = $('#snd-day th.on');
  if (wrap && on) wrap.scrollLeft = Math.max(0, on.offsetLeft - wrap.clientWidth / 2 + on.clientWidth / 2);
  if (d.station == null) $('#snd-verify').replaceChildren(); else renderVerify();
  const ext = $('#snd-ext');
  if (ext && overlay?.link && Number.isFinite(d.lat) && Number.isFinite(d.lon)) {
    ext.href = extUrl(overlay.link, d.lat, d.lon);
    ext.textContent = overlay.name;
    ext.parentElement.hidden = false;
  }
  const when = d.issued ? new Date(d.issued).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  $('#snd-foot').textContent = `${d.past ? 'Fra arkivet over tidligere varsler (de første timene av hver kjøring).' : `Hentet ${when}.`} Modell: ${modelLabel(d.model)}${modelInfo().credit ? ` via ${modelInfo().credit}` : ''}.`;
}

function renderVerify() {
  const box = $('#snd-verify');
  const v = (state.verify || []).filter((r) => r.n >= 10 && r.lead_d <= 1);
  if (!v.length) {
    box.replaceChildren(el('h3', null, 'Treffsikkerhet'), el('p', 'quiet', 'Skybasen i varselet sammenlignes med den som måles ved stasjonene i nærheten når timen er over. Tallene kommer her etter noen dager med sol.'));
    return;
  }
  box.replaceChildren(el('h3', null, 'Treffsikkerhet for skybasen'), el('div', 'table-wrap', null, el('table', 'fc-verify', null,
    el('thead', null, null, el('tr', null, null, el('th', null, 'Modell'), el('th', 'num', 'Varslet'), el('th', 'num', 'Avvik ±'), el('th', 'num', 'For høy/lav'), el('th', 'num', 'Timer'))),
    el('tbody', null, null, ...v.map((r) => el('tr', null, null, el('td', null, modelLabel(r.model)),
      el('td', 'num', r.lead_d ? 'dagen før' : 'samme dag'), el('td', 'num', m0(r.base_mae_m)),
      el('td', 'num', r.base_bias_m == null ? '–' : `${r.base_bias_m > 0 ? '+' : ''}${num(r.base_bias_m, 0)} m`), el('td', 'num', String(r.n))))))),
  el('p', 'quiet', 'Mot skybasen regnet fra temperatur og duggpunkt ved en lavtliggende stasjon i nærheten, kl. 10–18. Over null betyr at modellen varsler for høy skybase.'));
}

/** Navnet på et fritt punkt: grader med én desimal og høyden. */
// --- Del soundingen som bilde eller GIF gjennom timene (public/snap.js) ---
// Diagrammet tegnes på nytt i fast størrelse utenfor skjermen, så bildet blir likt på mobil og PC.
const SNAP_W = 640, SNAP_H = 500;
async function snapHour(h, scale) {
  const snap = await import('./snap.js');
  const stage = el('div', 'snap-stage');
  document.body.append(stage);
  try {
    const svg = skewT(h, { width: SNAP_W, height: SNAP_H });
    stage.append(svg);
    const css = getComputedStyle(document.documentElement);
    const img = await snap.svgImage(svg, { fonts: await snap.fontFaces(), scale });
    const pad = 8 * scale;
    const cv = document.createElement('canvas');
    cv.width = Math.round(SNAP_W * scale + 2 * pad); cv.height = Math.round(SNAP_H * scale + 2 * pad);
    const g = cv.getContext('2d');
    g.fillStyle = css.getPropertyValue('--surface').trim() || '#14222C';
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, pad, pad, SNAP_W * scale, SNAP_H * scale);
    const d = state.data, today = local(new Date().toISOString()).date, t = local(h.valid);
    const c = (k) => css.getPropertyValue(k).trim() || '#888';
    const legend = [['Temperatur', '--temp'], ['Duggpunkt', '--dew'], ['Boble fra bakken', '--sun'], ['Termikktopp', '--ok'], ['Skybase', '--base'], ['Inversjon og vindskjær', '--warn']]
      .map(([label, k]) => ({ label, color: c(k) }));
    return snap.framed(cv, {
      title: $('#snd-title').textContent,
      sub: `${dayName(t.date, today)} kl. ${pad2(t.hour)} · ${modelLabel(d.model)}`,
      legend,
      note: `Kl. ${pad2(t.hour - 1 < 0 ? 23 : t.hour - 1)}–${pad2(t.hour)}: ${summary(h)} ${layersText(h)} Modell, ikke måling: se på målingene og vurder selv.`,
      credit: $('#snd-foot').textContent,
      scale,
    });
  } finally { stage.remove(); }
}
const pad2 = (n) => String(n).padStart(2, '0');
async function openSnap(open = $('#snd-snap').hidden) {
  $('#snd-snap').hidden = !open;
  $('#snd-img').setAttribute('aria-expanded', String(open));
  if (!open || !state.hour) return;
  const snap = await import('./snap.js');
  const hours = (state.data?.hours || []).filter((h) => local(h.valid).date === state.day);
  snap.sharePanel($('#snd-snap'), {
    what: 'termikk', title: document.title,
    make: async () => snap.pngBlob(await snapHour(state.hour, Math.min(2, devicePixelRatio || 1))),
    makeGif: hours.length > 1 ? async (progress) => {
      const frames = [];
      for (const [i, h] of hours.entries()) { progress(i + 1, hours.length); frames.push(snap.fit(await snapHour(h, 1), 640)); }
      return snap.gifBlob(frames);
    } : null,
  }).run('png');
}

export const placeName = (d) => `${num(d.lat, 2)}° N ${num(d.lon, 2)}° Ø`;

/** Én time fram eller tilbake, også over til neste dag. */
function step(n) {
  const hours = state.data?.hours || [], i = hours.indexOf(state.hour), h = hours[i + n];
  if (!h) return;
  state.hour = h; state.day = local(h.valid).date;
  render();
}

async function loadPoint() {
  $('#snd-status').textContent = 'Henter …';
  const q = new URLSearchParams({ lat: String(state.point.lat), lon: String(state.point.lon) });
  if (state.model) q.set('model', state.model);
  try {
    const [data] = await Promise.all([get(`api/v1/sounding?${q}`), loadModels()]);
    state.data = data; state.verify = null;
    render();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) { loginNote($('#snd-status'), 'termikken'); return; }
    if (e instanceof HttpError && (e.status === 403 || e.status === 404)) { $('#snd-status').textContent = e.status === 403 ? e.message : 'Punktet er utenfor området vi regner termikk for (Norden).'; return; }
    retryNote($('#snd-status'), e instanceof HttpError ? 'Termikken kunne ikke hentes nå.' : 'Ingen forbindelse.', loadPoint);
  }
}

async function load() {
  if (state.point) return loadPoint();
  if (!state.id) { $('#snd-status').textContent = 'Velg en stasjon på værsiden og trykk «Termikk og sounding», eller trykk lenge (høyreklikk) et sted på kartet.'; return; }
  $('#snd-status').textContent = 'Henter …';
  const id = encodeURIComponent(state.id);
  const q = new URLSearchParams();
  if (state.model) q.set('model', state.model);
  if (state.date) q.set('date', state.date);
  try {
    const [data, verify, ov] = await Promise.all([get(`api/v1/stations/${id}/thermal?${q}`), get(`api/v1/stations/${id}/thermal-verify`).catch(() => []),
      overlay ? overlay : get('api/v1/overlay').catch(() => null), loadModels()]);
    overlay = ov && ov.enabled ? ov : null;
    state.data = data; state.verify = verify;
    $('#snd-date').value = state.date || '';
    render();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) { loginNote($('#snd-status'), 'termikken'); return; }
    if (e instanceof HttpError && (e.status === 403 || e.status === 404)) { $('#snd-status').textContent = e.status === 403 ? e.message : 'Fant ikke stasjonen, eller den har ikke varsel (private stasjoner har det ikke).'; return; }
    retryNote($('#snd-status'), e instanceof HttpError ? 'Termikken kunne ikke hentes nå.' : 'Ingen forbindelse.', load);
  }
}

if (typeof document !== 'undefined' && document.querySelector('#snd-chart')) {
  readUrl();
  const input = $('#snd-date');
  const today = new Date().toISOString().slice(0, 10);
  input.max = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  // Nivået fra Konto: uten all historikk bare de siste dagene i arkivet (serveren håndhever det også)
  get('api/me').then((m) => {
    setCanLearn(m);
    const d = m?.limits?.history_days; if (d) input.min = new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
    // Uten termikk i nivået: si det med en gang, ikke først når en stasjon er valgt
    if (m?.thermal === false) $('#snd-status').textContent = 'Termikk er med fra nivået Premium. Spør eieren om du vil ha det.';
  }).catch(() => {});
  input.addEventListener('change', () => {
    const v = input.value;
    state.date = v && v < today ? v : null;
    state.day = null; state.hour = null;
    writeUrl(); load();
  });
  $('#snd-img').addEventListener('click', () => { if (state.data?.share !== false) openSnap().catch(() => {}); });
  $('#snd-snap-close').addEventListener('click', () => openSnap(false));
  $('#snd-prev').addEventListener('click', () => step(-1));
  $('#snd-next').addEventListener('click', () => step(1));
  $('#snd-share').addEventListener('click', async () => {
    const url = location.href;
    try {
      if (navigator.share) await navigator.share({ title: document.title, url });
      else { await navigator.clipboard.writeText(url); $('#snd-share').textContent = 'Lenken er kopiert'; }
    } catch { /* avbrutt */ }
  });
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, select, textarea')) return;
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  });
  $('#snd-ahead').addEventListener('click', () => { state.date = null; state.day = null; state.hour = null; writeUrl(); load(); });
  addEventListener('hashchange', () => { readUrl(); state.day = null; state.hour = null; load(); });
  if (state.point) writeUrl();
  let rt;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => state.data && render(), 200); });
  load();
}
