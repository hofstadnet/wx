// Termikk og sounding for en stasjon (GET /api/v1/stations/{id}/thermal, regnet ut i varselmodulen, fc/src/thermal.js).
// Et anslag fra værmodellene, som i vanlige termikkvarsler: termikktopp, skybase, W* og vind i laget, og soundingen tegnet som et
// emagram (temperatur mot høyde). Modell, ikke måling: grunnlag for egen vurdering, ikke et klarsignal.
// Adressen: /termikk.html#<stasjon>, valgfritt ?modell=<id>&dato=2025-06-01.

import { $, el, get, num, svgEl, HttpError } from './lib.js';
import { compass } from './wind.js';
import { loadModels, modelLabel, modelInfo } from './models.js';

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

/**
 * Skalaene for emagrammet: høyde fra litt under bakken til godt over taket, temperatur fra kaldeste duggpunkt til
 * varmeste temperatur i det området. Gir { z0, z1, t0, t1 }.
 */
export function scales(h) {
  const ground = h.elevation_m ?? 0;
  const lv = h.levels || [];
  const top = Math.max(h.ceiling_m ?? ground, h.top_m ?? ground);
  const z0 = Math.max(0, Math.floor((ground - 150) / 500) * 500);
  const zMax = lv.length ? lv[lv.length - 1].z_m : ground + 3000;
  const z1 = Math.min(zMax, Math.max(ground + 2500, Math.ceil((top + 1200) / 500) * 500));
  const inside = lv.filter((x) => x.z_m <= z1 + 300);
  const temps = [h.temp_c, h.dewpoint_c, ...inside.flatMap((x) => [x.temp_c, x.dewpoint_c])].filter((x) => x != null);
  const t0 = Math.floor((Math.min(...temps) - 3) / 5) * 5, t1 = Math.ceil((Math.max(...temps) + 3) / 5) * 5;
  return { z0, z1, t0, t1 };
}

/** Emagrammet som SVG: temperatur og duggpunkt, boblen fra bakken, taket, skybasen, bakken og vinden per flate. */
export function emagram(h, { width = 640, height = 440 } = {}) {
  const P = { l: 52, r: 78, t: 12, b: 30 };
  const { z0, z1, t0, t1 } = scales(h);
  const X = (t) => P.l + ((t - t0) / (t1 - t0)) * (width - P.l - P.r);
  const Y = (z) => height - P.b - ((z - z0) / (z1 - z0)) * (height - P.t - P.b);
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, class: 'snd', role: 'img',
    'aria-label': `Sounding kl. ${pad(local(h.valid).hour)}: tak ${m0(h.ceiling_m)}, skybase ${m0(h.base_m)}` });
  const clip = svgEl('clipPath', { id: 'snd-clip' });
  clip.append(svgEl('rect', { x: P.l, y: P.t, width: width - P.l - P.r, height: height - P.t - P.b }));
  svg.append(clip);
  const plot = svgEl('g', { 'clip-path': 'url(#snd-clip)' });
  // Rutenett: høyde hver 500 m, temperatur hver 10. grad, og tørradiabater
  for (let z = z0; z <= z1; z += 500) {
    svg.append(svgEl('line', { x1: P.l, x2: width - P.r, y1: Y(z), y2: Y(z), class: 'snd-grid' }));
    const lab = svgEl('text', { x: P.l - 6, y: Y(z) + 4, class: 'snd-lab', 'text-anchor': 'end' });
    lab.textContent = num(z, 0);
    svg.append(lab);
  }
  for (let t = Math.ceil(t0 / 10) * 10; t <= t1; t += 10) {
    plot.append(svgEl('line', { x1: X(t), x2: X(t), y1: P.t, y2: height - P.b, class: t === 0 ? 'snd-grid snd-zero' : 'snd-grid' }));
    const lab = svgEl('text', { x: X(t), y: height - P.b + 16, class: 'snd-lab', 'text-anchor': 'middle' });
    lab.textContent = `${num(t, 0)}°`;
    svg.append(lab);
  }
  for (let t = t0 - 40; t <= t1 + 10; t += 10) {
    plot.append(svgEl('line', { x1: X(t), y1: Y(z0), x2: X(t - (DRY * (z1 - z0)) / 1000), y2: Y(z1), class: 'snd-dry' }));
  }
  const ground = h.elevation_m;
  if (ground != null) plot.append(svgEl('rect', { x: P.l, y: Y(ground), width: width - P.l - P.r, height: Math.max(0, Y(z0) - Y(ground)), class: 'snd-ground' }));
  // Profilen: bakken og flatene over
  const pts = [...(ground != null && h.temp_c != null ? [{ z_m: ground, temp_c: h.temp_c, dewpoint_c: h.dewpoint_c }] : []), ...(h.levels || [])];
  const line = (key, cls) => {
    const p = pts.filter((x) => x[key] != null).map((x) => `${X(x[key]).toFixed(1)},${Y(x.z_m).toFixed(1)}`);
    if (p.length > 1) plot.append(svgEl('polyline', { points: p.join(' '), class: cls }));
  };
  line('dewpoint_c', 'snd-td');
  line('temp_c', 'snd-t');
  // Boblen tørradiabatisk fra bakken til toppen
  if (ground != null && h.temp_c != null && h.top_m != null) {
    plot.append(svgEl('line', { x1: X(h.temp_c), y1: Y(ground), x2: X(h.temp_c - (DRY * (h.top_m - ground)) / 1000), y2: Y(h.top_m), class: 'snd-parcel' }));
  }
  const mark = (z, cls, text, tcls = `${cls}-t`) => {
    if (z == null || z < z0 || z > z1) return;
    plot.append(svgEl('line', { x1: P.l, x2: width - P.r, y1: Y(z), y2: Y(z), class: cls }));
    const t = svgEl('text', { x: P.l + 6, y: Y(z) - 4, class: `snd-mark ${tcls}` });
    t.textContent = text;
    plot.append(t);
  };
  if (h.cu) mark(h.base_m, 'snd-base', `Skybase ${m0(h.base_m)}`);
  mark(h.top_m, 'snd-top', `${h.cu ? 'Termikktopp (i sky)' : 'Termikktopp'} ${m0(h.top_m)}`);
  if (!h.cu && h.base_m != null && h.base_m <= z1) mark(h.base_m, 'snd-base snd-dim', `Kondensasjon ${m0(h.base_m)} (over toppen: blått)`, 'snd-base-t snd-dim');
  svg.append(plot);
  // Vinden per flate til høyre: pil dit vinden går, og styrken
  const wx = width - P.r + 22;
  for (const x of h.levels || []) {
    if (x.z_m < z0 || x.z_m > z1 || x.wind_ms == null) continue;
    const g = svgEl('g', { transform: `translate(${wx} ${Y(x.z_m).toFixed(1)})` });
    if (x.dir_deg != null) {
      const a = svgEl('path', { d: 'M0 -8 L0 8 M-4 3 L0 8 L4 3', class: 'snd-arrow', transform: `rotate(${(x.dir_deg + 180) % 360 - 180})` });
      g.append(a);
    }
    const t = svgEl('text', { x: 12, y: 4, class: 'snd-lab' });
    t.textContent = num(x.wind_ms, 0);
    g.append(t);
    svg.append(g);
  }
  const u = svgEl('text', { x: wx + 12, y: P.t + 4, class: 'snd-lab' });
  u.textContent = 'm/s';
  svg.append(u);
  return svg;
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
let state = { id: null, model: null, date: null, data: null, day: null, hour: null, verify: null };

function readUrl() {
  const q = new URLSearchParams(location.search);
  state.id = decodeURIComponent(location.hash.slice(1)) || q.get('stasjon');
  const m = q.get('modell');
  state.model = /^[a-z0-9-]{2,20}$/.test(m || '') ? m : null;
  const d = q.get('dato');
  state.date = /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null;
}

function writeUrl() {
  const q = new URLSearchParams();
  if (state.model && state.model !== modelInfo().thermal_default) q.set('modell', state.model);
  if (state.date) q.set('dato', state.date);
  history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}#${encodeURIComponent(state.id)}`);
}

function render() {
  const d = state.data;
  $('#snd-title').textContent = d.name ? `Termikk ved ${d.name}` : 'Termikk';
  const back = $('#snd-station');
  back.href = `/#/stasjon/${encodeURIComponent(d.station)}`;
  back.textContent = d.name ? `Målingene ved ${d.name}` : 'Målingene ved stasjonen';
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
    $('#snd-status').textContent = d.fresh === false ? 'Varselet kunne ikke hentes nå. Prøv igjen litt senere.' : 'Ingen timer å vise for denne stasjonen.';
    $('#snd-chart').replaceChildren(); $('#snd-day').replaceChildren(); $('#snd-sum').textContent = '';
    return;
  }
  $('#snd-status').textContent = d.fresh === false ? 'Viser et eldre varsel: et nytt kunne ikke hentes nå.' : '';
  $('#snd-sum').textContent = `Kl. ${pad(local(h.valid).hour - 1 < 0 ? 23 : local(h.valid).hour - 1)}–${pad(local(h.valid).hour)}: ${summary(h)}`;
  const width = Math.max(320, Math.min($('#snd-chart').clientWidth || 640, 900));
  $('#snd-chart').replaceChildren(emagram(h, { width, height: width < 500 ? 420 : 460 }));
  $('#snd-day').replaceChildren(dayTable(dayHours, h, (x) => { state.hour = x; render(); }));
  renderVerify();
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

async function load() {
  if (!state.id) { $('#snd-status').textContent = 'Velg en stasjon på værsiden og trykk «Termikk og sounding».'; return; }
  $('#snd-status').textContent = 'Henter …';
  const id = encodeURIComponent(state.id);
  const q = new URLSearchParams();
  if (state.model) q.set('model', state.model);
  if (state.date) q.set('date', state.date);
  try {
    const [data, verify, ov] = await Promise.all([get(`/api/v1/stations/${id}/thermal?${q}`), get(`/api/v1/stations/${id}/thermal-verify`).catch(() => []),
      overlay ? overlay : get('/api/v1/overlay').catch(() => null), loadModels()]);
    overlay = ov && ov.enabled ? ov : null;
    state.data = data; state.verify = verify;
    $('#snd-date').value = state.date || '';
    render();
  } catch (e) {
    $('#snd-status').textContent = e instanceof HttpError && (e.status === 401 || e.status === 403) ? 'Logg inn på forsiden for å se termikken.'
      : e instanceof HttpError && e.status === 404 ? 'Fant ikke stasjonen, eller den har ikke varsel (private stasjoner har det ikke).'
        : e instanceof HttpError ? 'Termikken kunne ikke hentes nå. Prøv igjen litt senere.' : 'Ingen forbindelse.';
  }
}

if (typeof document !== 'undefined' && document.querySelector('#snd-chart')) {
  readUrl();
  const input = $('#snd-date');
  const today = new Date().toISOString().slice(0, 10);
  input.max = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  input.addEventListener('change', () => {
    const v = input.value;
    state.date = v && v < today ? v : null;
    state.day = null; state.hour = null;
    writeUrl(); load();
  });
  $('#snd-ahead').addEventListener('click', () => { state.date = null; state.day = null; state.hour = null; writeUrl(); load(); });
  addEventListener('hashchange', () => { readUrl(); state.day = null; state.hour = null; load(); });
  let rt;
  addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => state.data && render(), 200); });
  load();
}
