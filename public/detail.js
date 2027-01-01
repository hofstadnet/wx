// Stasjonssiden: kortet øverst, og en graf per måletype kilden har i tidsrommet, med tabell under.

import { el, svgEl, num, clock, get, HttpError, mergeRows, sinceLast, takeoffHref } from './lib.js';
export { takeoffHref };
import { compass, parseSectors } from './wind.js';
import { loadModels, modelLabel, modelClass, creditNode, BLEND } from './models.js';
import { learnLink } from './learn.js';
import { accuracySection } from './accuracy.js';

const DAY = 86400e3;

/** Tidsaksen: merker med passe avstand for bredden. */
function timeTicks(t0, t1, W) {
  const span = t1 - t0, max = Math.max(3, Math.floor(W / 80));
  const steps = [3600e3, 2 * 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3, DAY, 2 * DAY, 7 * DAY];
  const step = steps.find((s) => span / s <= max) || 7 * DAY;
  const out = [];
  // Hele timer i lokal tid
  const start = new Date(t0); start.setMinutes(0, 0, 0);
  if (step >= DAY) start.setHours(0);
  for (let t = start.getTime(); t <= t1; t += step) if (t >= t0) out.push(t);
  return { ticks: out, daily: step >= DAY, long: span > DAY };
}

/**
 * Linjegraf. series: [{ key, cls, label }]. kind «bars» gir søyler (nedbør). dir: retning 0–360 som punkter,
 * med sektorene som bånd.
 */
function chart(rows, { title, unit, series, width, height = width < 600 ? 140 : 170, zero = false, kind = 'line', sectors = null, digits = 1, onWide = null, isWide = false, showLast = true, nowAt = null, share = null }) {
  const W = width, H = height, L = 46, R = 10, T = 10, B = 24;
  const box = el('figure', `chart-box${isWide ? ' wide' : ''}`);
  const legend = el('figcaption', 'chart-title', null, el('span', 'chart-name', title));
  // Større/mindre: grafen over hele bredden (bare når grafene står i flere kolonner)
  if (onWide) {
    const b = el('button', 'link-btn chart-wide', isWide ? 'Mindre' : 'Større');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(!!isWide));
    b.addEventListener('click', () => onWide(title));
    legend.append(b);
  }
  for (const s of series) if (series.length > 1) legend.append(el('span', `key ${s.cls}`, s.label));
  box.append(legend);
  let shareBtn = null;
  if (share) {
    shareBtn = el('button', 'link-btn chart-share', 'Del');
    shareBtn.type = 'button';
    shareBtn.setAttribute('aria-expanded', 'false');
    shareBtn.setAttribute('aria-label', `Del grafen ${title} som bilde`);
    legend.append(shareBtn);
  }
  const pts = rows.filter((r) => series.some((s) => r[s.key] != null));
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${title}${unit ? ` (${unit})` : ''}` });
  box.append(svg);
  if (pts.length < 1) return box;
  const t0 = Date.parse(rows[0].time), t1 = Math.max(Date.parse(rows[rows.length - 1].time), t0 + 1);
  const x = (t) => L + ((Date.parse(t) - t0) / (t1 - t0)) * (W - L - R);
  let lo, hi;
  if (kind === 'dir') { lo = 0; hi = 360; } else {
    const vals = pts.flatMap((r) => series.map((s) => r[s.key]).filter((v) => v != null));
    lo = Math.min(...vals); hi = Math.max(...vals);
    if (zero) lo = Math.min(0, lo);
    if (hi - lo < 1) { hi += 0.5; lo -= zero && lo === 0 ? 0 : 0.5; }
    const pad = (hi - lo) * 0.08; hi += pad; if (!zero) lo -= pad;
  }
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  // Rutenett og verdiakse
  const yTicks = kind === 'dir' ? [0, 90, 180, 270, 360] : niceTicks(lo, hi, 4);
  // Like mange desimaler som steget har, så 2,5 og 7,5 ikke blir 3 og 8
  const step = yTicks.length > 1 ? Math.abs(yTicks[1] - yTicks[0]) : 1;
  const dec = Math.min(2, (String(Math.round(step * 1000) / 1000).split('.')[1] || '').length);
  for (const v of yTicks) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }));
    const lab = svgEl('text', { x: L - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' });
    lab.textContent = kind === 'dir' ? ['N', 'Ø', 'S', 'V', 'N'][v / 90] : v.toLocaleString('nb-NO', { useGrouping: false, minimumFractionDigits: dec, maximumFractionDigits: dec });
    svg.append(lab);
  }
  const { ticks, daily, long } = timeTicks(t0, t1, W);
  for (const t of ticks) {
    const iso = new Date(t).toISOString();
    svg.append(svgEl('line', { x1: x(iso), x2: x(iso), y1: T, y2: H - B, class: 'grid v' }));
    const px = x(iso);
    const lab = svgEl('text', { x: px, y: H - 6, class: 'axis', 'text-anchor': px > W - R - 18 ? 'end' : px < L + 18 ? 'start' : 'middle' });
    const d = new Date(t);
    lab.textContent = daily ? d.toLocaleDateString('nb-NO', { weekday: 'short', day: 'numeric' }) : long && d.getHours() === 0 ? d.toLocaleDateString('nb-NO', { weekday: 'short' }) : clock(t);
    svg.append(lab);
  }
  if (kind === 'dir') {
    for (const s of parseSectors(sectors)) {
      const parts = s.from <= s.to ? [[s.from, s.to]] : [[s.from, 360], [0, s.to]];
      for (const [a, b] of parts) svg.append(svgEl('rect', { x: L, width: W - L - R, y: y(b), height: Math.max(1, y(a) - y(b)), class: `band ${s.quality}` }));
    }
    for (const r of pts) if (r.dir_deg != null && !(r.wind_ms === 0 && r.gust_ms === 0)) svg.append(svgEl('circle', { cx: x(r.time), cy: y(r.dir_deg), r: 2.2, class: 'dot' }));
    cursor(box, svg, pts, { x, y, W, L, R, T, H, B, t0, t1, series, unit, digits, kind });
    return box;
  }
  for (const s of series) {
    const rs = rows.filter((r) => r[s.key] != null);
    if (!rs.length) continue;
    if (kind === 'bars') {
      const bw = Math.max(1.5, (W - L - R) / Math.max(rows.length, 1) - 1);
      for (const r of rs) if (r[s.key] > 0) svg.append(svgEl('rect', { x: x(r.time) - bw / 2, width: bw, y: y(r[s.key]), height: y(lo) - y(r[s.key]), class: `bar ${s.cls}` }));
      continue;
    }
    const d = rs.map((r) => `${x(r.time).toFixed(1)},${y(r[s.key]).toFixed(1)}`).join(' ');
    if (s.area) svg.append(svgEl('polygon', { points: `${x(rs[0].time)},${y(lo)} ${d} ${x(rs[rs.length - 1].time)},${y(lo)}`, class: `area ${s.cls}` }));
    svg.append(svgEl('polyline', { points: d, class: s.cls }));
  }
  // Streken for nå, når grafen går forbi (varselet)
  if (nowAt != null && nowAt > t0 && nowAt < t1) {
    const nx = L + ((nowAt - t0) / (t1 - t0)) * (W - L - R);
    svg.append(svgEl('line', { x1: nx, x2: nx, y1: T, y2: H - B, class: 'now' }));
    const lab = svgEl('text', { x: nx + 4, y: T + 10, class: 'axis' });
    lab.textContent = 'nå';
    svg.append(lab);
  }
  // Siste verdi til høyre i tittelen
  const last = rows[rows.length - 1];
  const lastVals = !showLast ? [] : series.map((s) => (last[s.key] != null ? `${num(last[s.key], digits)}` : null)).filter(Boolean);
  if (lastVals.length) legend.append(el('span', 'chart-last', `${lastVals.join(' / ')} ${unit || ''}`));
  cursor(box, svg, pts, { x, y, W, L, R, T, H, B, t0, t1, series, unit, digits, kind });
  if (shareBtn) chartShare(box, svg, shareBtn, { title, unit, series, rows: pts, share });
  return box;
}

// --- Del grafen som bilde (public/snap.js): kopier, del og last ned, med stasjon, tidsrom og kilde i bildet ---
// Stasjoner bare for eieren, og de API-et sier ikke kan deles av denne brukeren (share: false), får ikke knappen. Bildet lages i nettleseren, ingenting går til serveren.
const fixedTime = (ms) => new Date(ms).toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' kl.');
export const canShareStation = (s) => s.share !== false && s.visibility !== 'owner';
let sharing = null; // panelet som er åpent, så oppdateringen hvert minutt ikke lukker det
function chartShare(box, svg, btn, { title, unit, series, rows, share }) {
  const panel = el('div', 'snap-inline chart-share-panel', null, el('p', 'snap-status'), el('div', 'snap-acts'),
    el('p', 'quiet', 'Kopier legger bildet på utklippstavlen uten å lagre det, så du kan lime det inn i en chat.'));
  panel.hidden = true;
  panel.querySelector('.snap-status').setAttribute('role', 'status');
  box.append(panel);
  btn.addEventListener('click', async () => {
    const show = panel.hidden;
    panel.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    sharing = show ? panel : null;
    if (!show) { share.closed?.(); return; }
    const snap = await import('./snap.js');
    snap.sharePanel(panel, {
      what: `graf-${share.id}`, title: `${share.name} · ${title}`,
      make: async () => {
        const fonts = await snap.fontFaces();
        const img = await snap.svgImage(svg, { fonts, scale: 2 });
        const cv = document.createElement('canvas');
        cv.width = img.width; cv.height = img.height;
        cv.getContext('2d').drawImage(img, 0, 0);
        const legend = series.filter((x) => x.label).map((x) => {
          const n = svg.querySelector(`.${String(x.cls || '').trim().split(/\s+/).join('.')}`);
          const c = n ? getComputedStyle(n) : null;
          return { label: x.label, color: (c && (c.stroke !== 'none' ? c.stroke : c.fill)) || '#888' };
        });
        const t0 = Date.parse(rows[0].time), t1 = Date.parse(rows[rows.length - 1].time);
        return snap.pngBlob(snap.framed(cv, {
          title: `${share.name} · ${title}${unit ? ` (${unit})` : ''}`, sub: `${fixedTime(t0)} – ${fixedTime(t1)}`,
          legend: legend.length > 1 ? legend : [], note: share.note || '', credit: share.credit ? `Målinger: ${share.credit}` : '', scale: 2,
        }));
      },
    }).run('png');
  });
}
/** Er et delepanel åpent i grafene? Da venter oppdateringen til det lukkes. */
export const chartSharing = () => !!sharing?.isConnected && !sharing.hidden;

/**
 * Pek, trykk eller dra i grafen: en strek ved nærmeste måling, og tid og verdi i linjen under tittelen. Virker med mus,
 * fingeren og tastaturet (piltaster når grafen har fokus). Rulling opp og ned virker som før på mobil.
 */
function cursor(box, svg, pts, { x, y, W, L, R, T, H, B, t0, t1, series, unit, digits, kind }) {
  if (!pts.length) return;
  const read = el('p', 'chart-read', ' ');
  read.setAttribute('aria-live', 'polite');
  box.insertBefore(read, svg);
  const line = svgEl('line', { y1: T, y2: H - B, class: 'cursor', visibility: 'hidden' });
  const dots = series.map((s) => svgEl('circle', { r: 3.5, class: `cursor-dot ${s.cls || ''}`, visibility: 'hidden' }));
  svg.append(line, ...dots);
  svg.setAttribute('tabindex', '0');
  let at = -1;
  const show = (i) => {
    at = Math.max(0, Math.min(pts.length - 1, i));
    const r = pts[at];
    const px = x(r.time);
    line.setAttribute('x1', px); line.setAttribute('x2', px); line.setAttribute('visibility', 'visible');
    series.forEach((s, j) => {
      const v = r[s.key];
      if (v == null) { dots[j].setAttribute('visibility', 'hidden'); return; }
      dots[j].setAttribute('cx', px); dots[j].setAttribute('cy', y(v)); dots[j].setAttribute('visibility', 'visible');
    });
    const d = new Date(r.time);
    const when = t1 - t0 > 86400e3 ? d.toLocaleString('nb-NO', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : clock(d);
    const vals = kind === 'dir'
      ? (r.dir_deg != null ? `fra ${Math.round(r.dir_deg)}°` : '–')
      : series.map((s) => (r[s.key] != null ? `${series.length > 1 ? `${s.label} ` : ''}${num(r[s.key], digits)}` : null)).filter(Boolean).join(' · ') + (unit ? ` ${unit}` : '');
    read.textContent = `${when} · ${vals}`;
  };
  const hide = () => { at = -1; line.setAttribute('visibility', 'hidden'); for (const c of dots) c.setAttribute('visibility', 'hidden'); read.textContent = ' '; };
  const nearest = (ev) => {
    const b = svg.getBoundingClientRect();
    const sx = ((ev.clientX - b.left) / b.width) * W;
    const t = t0 + ((sx - L) / (W - L - R)) * (t1 - t0);
    let best = 0, dist = Infinity;
    for (let i = 0; i < pts.length; i++) { const dd = Math.abs(Date.parse(pts[i].time) - t); if (dd < dist) { dist = dd; best = i; } }
    return best;
  };
  svg.addEventListener('pointermove', (ev) => show(nearest(ev)));
  svg.addEventListener('pointerdown', (ev) => { svg.classList.add('by-pointer'); show(nearest(ev)); });
  svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hide(); });
  svg.addEventListener('keydown', (ev) => {
    svg.classList.remove('by-pointer');
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); show((at < 0 ? pts.length : at) + (ev.key === 'ArrowLeft' ? -1 : 1)); }
    else if (ev.key === 'Escape') hide();
  });
  svg.addEventListener('blur', hide);
}

function niceTicks(lo, hi, n) {
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1000) / 1000);
  return out;
}

const COLS = [
  ['wind_ms', 'Vind', (v) => num(v)], ['gust_ms', 'Kast', (v) => num(v)], ['wind_min_ms', 'Lav', (v) => num(v)],
  ['dir_deg', 'Retning', (v) => `${compass(v)} ${Math.round(v)}°`], ['temp_c', 'Temp', (v) => `${num(v)}°`],
  ['dewpoint_c', 'Dugg', (v) => `${num(v)}°`], ['rh_pct', 'Fukt', (v) => `${num(v, 0)} %`],
  ['pressure_hpa', 'Trykk', (v) => num(v, 1)], ['cloudbase_m', 'Skybase', (v) => `${Math.round(v)} m`],
  ['precip_mm', 'Nedbør', (v) => num(v, 1)], ['precip_1h_mm', 'Nedbør siste time', (v) => num(v, 1)], ['snow_cm', 'Snø', (v) => `${Math.round(v)} cm`],
  ['radiation_wm2', 'Stråling', (v) => `${Math.round(v)} W/m²`], ['battery_v', 'Batteri', (v) => `${num(v, 2)} V`],
];

/** Tegner grafene og tabellen for målingene. */
export function renderMeasurements(root, s, rows, { from, to }) {
  lastDraw = { root, s, rows, from, to, w: root.querySelector('#charts').clientWidth };
  const has = (k) => rows.some((r) => r[k] != null);
  // Grafene står i flere kolonner på bred skjerm (#charts: minst 520 px per kolonne). Bredden måles per kolonne, så
  // teksten i grafen får samme størrelse som på mobil.
  const specs = [];
  const opts = canShareStation(s) ? { share: { id: s.id, name: s.placeName || s.name, credit: s.credit, closed: () => { if (pending) { const p = pending; pending = null; renderMeasurements(p.root, p.s, p.rows, p); } } } } : {};
  if (has('wind_ms') || has('gust_ms')) {
    specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Vind og kast', unit: 'm/s', zero: true, height: width < 600 ? 200 : 240,
      series: [{ key: 'gust_ms', cls: 'gust', label: 'Kast' }, { key: 'wind_ms', cls: 'wind', label: 'Vind', area: true },
        ...(has('wind_min_ms') ? [{ key: 'wind_min_ms', cls: 'minw', label: 'Laveste' }] : [])] }));
  }
  if (has('dir_deg')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Retning (vinden kommer fra)', kind: 'dir', series: [{ key: 'dir_deg' }], sectors: s.sectors, height: 170 }));
  if (has('temp_c')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Temperatur', unit: '°C',
    series: [{ key: 'temp_c', cls: 'temp', label: 'Temp' }, ...(has('dewpoint_c') ? [{ key: 'dewpoint_c', cls: 'dew', label: 'Duggpunkt' }] : [])] }));
  if (has('cloudbase_m')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Skybase (beregnet)', unit: 'moh', digits: 0, series: [{ key: 'cloudbase_m', cls: 'base' }] }));
  if (has('pressure_hpa')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Lufttrykk', unit: 'hPa', series: [{ key: 'pressure_hpa', cls: 'press' }] }));
  if (has('rh_pct')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Luftfuktighet', unit: '%', digits: 0, series: [{ key: 'rh_pct', cls: 'rh' }] }));
  if (has('radiation_wm2')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Solinnstråling', unit: 'W/m²', digits: 0, zero: true, series: [{ key: 'radiation_wm2', cls: 'sun', area: true }] }));
  if (has('precip_mm')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Nedbør', unit: 'mm', zero: true, kind: 'bars', series: [{ key: 'precip_mm', cls: 'rain' }] }));
  // Nedbøren den siste timen (glidende) er en linje, ikke søyler: verdiene overlapper og skal ikke leses som en sum
  if (has('precip_1h_mm') && !has('precip_mm')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Nedbør siste time', unit: 'mm', zero: true, series: [{ key: 'precip_1h_mm', cls: 'rain' }] }));
  if (has('snow_cm')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Snødybde', unit: 'cm', digits: 0, zero: true, series: [{ key: 'snow_cm', cls: 'snow' }] }));
  if (has('battery_v')) specs.push((width, extra = {}) => chart(rows, { ...opts, ...extra, width, title: 'Batteri på stasjonen', unit: 'V', digits: 2, series: [{ key: 'battery_v', cls: 'press' }] }));
  const total = root.querySelector('#charts').clientWidth || 600;
  const perRow = Math.max(1, Math.min(specs.length, Math.floor((total + 12) / (520 + 12))));
  const width = Math.max(300, Math.round((total - 12 * (perRow - 1)) / perRow));
  // Graf over hele bredden: tegnes med hele bredden, så teksten har samme størrelse
  const multi = perRow > 1;
  const charts = specs.map((make) => {
    const probe = make(width);
    const title = probe.querySelector('.chart-name')?.textContent;
    if (!multi) return probe;
    const isWide = wide.has(title);
    return make(isWide ? total : width, { onWide: toggleWide, isWide });
  });
  root.querySelector('#charts').replaceChildren(...charts);

  // Tabellen: én rad per 10 min til 3 t, per halvtime til 12 t, per time til 3 døgn, ellers per 3 t. Nyeste først.
  const hours = (to - from) / 3600;
  const gap = hours <= 3 ? 600 : hours <= 12 ? 1800 : hours <= 72 ? 3600 : 3 * 3600;
  const cols = COLS.filter(([k]) => has(k));
  root.querySelector('.table-box thead').replaceChildren(el('tr', null, null, el('th', null, 'Tid'), ...cols.map(([, h]) => el('th', 'num', h))));
  let last = Infinity;
  const trs = [];
  for (const o of [...rows].reverse()) {
    const t = Date.parse(o.time) / 1000;
    if (last - t < gap) continue;
    last = t;
    const when = new Date(o.time);
    trs.push(el('tr', (o.quality || []).length ? 'flag' : null, null,
      el('td', null, hours > 24 ? when.toLocaleString('nb-NO', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : clock(when)),
      ...cols.map(([k, , f]) => el('td', 'num', o[k] == null ? '–' : f(o[k])))));
  }
  root.querySelector('.table-box tbody').replaceChildren(...trs);
  // Overskriften sier hva tabellen viser: et utvalg med fast avstand, ikke alle målingene
  const cap = root.querySelector('#table-caption');
  if (cap) cap.textContent = `${trs.length} av ${rows.length} målinger, én per ${gap < 3600 ? `${gap / 60}. min` : gap === 3600 ? 'time' : `${gap / 3600}. time`}. Grafene viser alle.`;
}

/** Henter målingene i tidsrommet (UTC-sekunder) og tegner dem. */
// Det som er hentet for stasjonssiden, så en oppdatering bare ber om målingene etter den siste
let have = { key: '', rows: [] };
let busy = ''; // henting som pågår, så to kall rett etter hverandre ikke henter det samme to ganger
// Målingene hentet på forhånd, mens stasjonslista fortsatt hentes (stasjonssiden åpnet fra en lenke uten lagret liste).
// Brukes én gang, og bare for samme stasjon og lengde innen et minutt.
let pre = null;
/** Starter hentingen av målingene for stasjonen i adressen før lista er kommet, så de to kallene går samtidig. */
export function prefetchMeasurements(id, hours) {
  const to = Math.floor(Date.now() / 1000), from = to - hours * 3600;
  const p = get(`api/v1/stations/${encodeURIComponent(id)}/observations?from=${from}&to=${to}`);
  p.catch(() => {}); // brukes den ikke, skal en feil ikke vises som uhåndtert
  pre = { key: `${id}|${hours}`, from, to, p };
}

/**
 * Henter målingene for grafene. Med live (tidsrom som slutter nå) og samme stasjon og lengde som sist, hentes bare
 * det som er nytt, og «Henter …» vises ikke, så grafene oppdateres stille hvert minutt.
 */
export async function loadMeasurements(root, s, from, to, isCurrent, { live = false, hours = 0 } = {}) {
  const status = root.querySelector('#detail-status');
  const key = live ? `${s.id}|${hours}` : '';
  const more = key && have.key === key && have.rows.length;
  if (key && busy === key) return;
  busy = key;
  if (!more) {
    // Ny stasjon eller nytt tidsrom: tøm grafene og tabellen straks, så det aldri står tall fra en annen visning
    status.textContent = 'Henter …';
    root.querySelector('#charts').replaceChildren();
    root.querySelector('.table-box thead').replaceChildren();
    root.querySelector('.table-box tbody').replaceChildren();
    const cap = root.querySelector('#table-caption'); if (cap) cap.textContent = '';
    have = { key: '', rows: [] };
  }
  const early = !more && key && pre?.key === key && Date.now() / 1000 - pre.to < 60 ? pre : null;
  pre = null;
  if (early) ({ from, to } = early);
  try {
    const since = more ? sinceLast(have.rows, from) : from;
    const got = await (early ? early.p : get(`api/v1/stations/${encodeURIComponent(s.id)}/observations?from=${since}&to=${to}`));
    if (!isCurrent()) return;
    const rows = more ? mergeRows(have.rows, got, from) : got;
    have = { key, rows };
    // Står et delepanel åpent, tegnes grafene først når det lukkes, så knappene ikke forsvinner under fingeren
    if (more && chartSharing()) pending = { root, s, rows, from, to };
    else renderMeasurements(root, s, rows, { from, to });
    status.textContent = rows.length ? `${rows.length} målinger fra ${s.credit || 'kilden'}.` : 'Ingen målinger i tidsrommet.';
  } catch (e) {
    if (!isCurrent()) return;
    // Feil fra serveren er ikke dekningen: si det som det er
    status.textContent = e instanceof HttpError
      ? `Målingene kunne ikke hentes nå (${e.message || `feil ${e.status}`}). Prøver igjen ved neste oppdatering.`
      : 'Ingen forbindelse. Grafene kommer når dekningen er tilbake.';
  } finally {
    if (busy === key) busy = '';
  }
}

// Tegn grafene på nytt når bredden endres (snu mobilen, endre vindusstørrelse), så teksten ikke blir for liten
let lastDraw = null;
let pending = null;
let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const d = lastDraw;
    if (!d || !d.root.isConnected || d.root.hidden || chartSharing() || d.root.querySelector('#charts').clientWidth === d.w) return;
    renderMeasurements(d.root, d.s, d.rows, d);
  }, 250);
});

// Grafer som er gjort større (over hele bredden), etter tittel. Gjelder til siden lastes på nytt.
const wide = new Set();
function toggleWide(title) {
  if (wide.has(title)) wide.delete(title); else wide.add(title);
  const d = lastDraw;
  if (d) renderMeasurements(d.root, d.s, d.rows, d);
  [...(d?.root.querySelectorAll('.chart-name') || [])].find((n) => n.textContent === title)?.closest('figure')?.querySelector('.chart-wide')?.focus();
}

// ---------- Varselet (varselmodulen, beslutning 0011) ----------
// Varslet vind fra flere modeller oppå målt vind siste 12 timer, spredningen mellom modellene de neste 24 timene, og
// hvor godt hver modell har truffet her. Varselet er modell, ikke måling: stiplet og i egne farger, og et grunnlag for
// egen vurdering, ikke et klarsignal.
// Navnene og fargene til modellene kommer fra API-et (public/models.js)
const fcName = (m) => modelLabel(m);
const FC_TTL = 10 * 60e3;
let fcHave = { id: '', at: 0, fc: [], hours: [] };
let accHave = { id: '', node: null };

/** Rader for grafen: én per time med målt vind (wind_ms) og varslet vind per modell (fc_<modell>). */
export function forecastRows(fc, hours, now = Date.now()) {
  const from = now - 12 * 3600e3, to = now + 48 * 3600e3, by = new Map();
  const row = (t) => { if (!by.has(t)) by.set(t, { time: new Date(t).toISOString() }); return by.get(t); };
  // Timeverdien starter ved hour og varer en time: vises ved slutten av timen, som varselet
  for (const h of hours) { const t = Date.parse(h.time) + 3600e3; if (t >= from && t <= now && h.wind_ms != null) row(t).wind_ms = h.wind_ms; }
  for (const h of fc) { const t = Date.parse(h.valid); if (t >= from && t <= to && h.wind_ms != null) row(t)[`fc_${h.model}`] = h.wind_ms; }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}

/** Spredningen mellom modellene hver tredje time de neste 24 timene: [{ time, wind: [lo, hi], gust, dirs, n }]. */
export function spread(fc, now = Date.now()) {
  const out = new Map();
  for (const h of fc) {
    const t = Date.parse(h.valid);
    // Den samlede modellen er regnet av de andre, og er ikke med i spredningen
    if (h.model === BLEND || t <= now || t > now + 24 * 3600e3 || new Date(t).getUTCHours() % 3) continue;
    const s = out.get(t) || { time: h.valid, w: [], g: [], d: [] };
    if (h.wind_ms != null) s.w.push(h.wind_ms);
    if (h.gust_ms != null) s.g.push(h.gust_ms);
    if (h.dir_deg != null) s.d.push(h.dir_deg);
    out.set(t, s);
  }
  const range = (l) => (l.length ? [Math.min(...l), Math.max(...l)] : null);
  return [...out.values()].sort((a, b) => a.time.localeCompare(b.time)).map((s) => ({
    time: s.time, wind: range(s.w), gust: range(s.g), dirs: [...new Set(s.d.map(compass))], n: s.w.length,
  }));
}

const rng = (r, d = 0) => { if (!r) return '–'; const a = num(r[0], d), b = num(r[1], d); return a === b ? a : `${a}–${b}`; };

// Om nivået har termikk (thermal fra /api/me). Uten den vises ikke lenken til termikken, som bare ville gitt et nei.
let canThermal = true;
export const setCanThermal = (v) => { canThermal = v !== false; };

export function renderForecast(box, s, { fc, hours }, now = Date.now()) {
  const parts = [el('h2', null, 'Varsel fra værmodellene')];
  const models = [...new Set(fc.map((h) => h.model))];
  if (models.length && canThermal) {
    const t = el('a', 'fc-thermal', 'Termikk og sounding ›');
    t.href = `termikk.html#${encodeURIComponent(s.id)}`;
    parts.push(el('p', null, null, t));
  }
  // Til Kunnskap, bare for dem som har den (public/learn.js)
  const learn = [learnLink('varsel', 'Slik leser du varslene'), learnLink('vind', 'Hva vind er, og hvordan du leser den')].filter(Boolean);
  if (learn.length) { const p = el('p', 'learn-row'); for (const a of learn) p.append(a, ' '); parts.push(p); }
  if (!models.length) {
    box.replaceChildren(...parts, el('p', 'quiet', 'Ingen varsler for denne stasjonen ennå.'));
    return;
  }
  const rows = forecastRows(fc, hours, now);
  const width = Math.max(300, Math.min(box.clientWidth || 600, 1100));
  const share = canShareStation(s) ? { id: `${s.id}-varsel`, name: s.placeName || s.name, note: 'Modell, ikke måling: bruk det som grunnlag for egen vurdering.' } : null;
  parts.push(chart(rows, { width, title: 'Vind: målt og varslet', unit: 'm/s', zero: true, height: width < 600 ? 200 : 240, showLast: false, nowAt: now, share,
    series: [{ key: 'wind_ms', cls: 'wind', label: 'Målt' }, ...models.map((m) => ({ key: `fc_${m}`, cls: `fc ${modelClass(m)}`, label: fcName(m) }))] }));
  if (models.includes(BLEND)) {
    parts.push(el('p', 'quiet fc-blend', 'Samlet er vår egen modell: de andre modellene satt sammen, vektet etter hvor godt hver har truffet målingene her, og rettet for det de pleier å bomme med. Har den for lite å lære av, er den et vanlig snitt.'));
  }
  const sp = spread(fc, now);
  if (sp.length) {
    parts.push(el('h3', null, 'Neste døgn: fra laveste til høyeste modell'),
      el('div', 'table-wrap', null, el('table', 'fc-spread', null,
        el('thead', null, null, el('tr', null, null, el('th', null, 'Tid'), el('th', 'num', 'Vind'), el('th', 'num', 'Kast'), el('th', null, 'Retning'))),
        el('tbody', null, null, ...sp.map((r) => el('tr', null, null,
          el('td', null, new Date(r.time).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' })),
          el('td', 'num', rng(r.wind)), el('td', 'num', rng(r.gust)), el('td', null, r.dirs.join(' / ') || '–')))))),
      el('p', 'quiet', 'Stor avstand mellom laveste og høyeste betyr at modellene er uenige, og at varselet er usikkert.'));
  }
  // Treffsikkerheten med egne valg (public/accuracy.js). Avsnittet beholdes for stasjonen, så valgene står når varselet
  // tegnes på nytt
  if (accHave.id !== s.id) accHave = { id: s.id, node: accuracySection(`api/v1/stations/${encodeURIComponent(s.id)}/verify-site`) };
  parts.push(accHave.node);
  parts.push(creditNode(el, 'quiet fc-credit', 'Varsel: værmodeller via ', '. Modell, ikke måling: bruk det som grunnlag for egen vurdering.'));
  box.replaceChildren(...parts);
}

/** Henter varselet og timeverdiene for stasjonen (høyst hvert 10. minutt) og tegner dem. Treffsikkerheten henter selv. */
let fcBusy = null;
export async function loadForecast(root, s, isCurrent) {
  const box = root.querySelector('#fc-box');
  if (!box) return;
  if (fcHave.id !== s.id) { box.replaceChildren(); box.hidden = true; }
  const now = Date.now();
  // Et åpent delepanel lukkes ikke av oppdateringen
  if (fcHave.id === s.id && chartSharing()) return;
  if (fcHave.id === s.id && now - fcHave.at < FC_TTL) { if (!box.hidden) renderForecast(box, s, fcHave); return; }
  const from = Math.floor(now / 1000) - 13 * 3600;
  try {
    // To tegninger rett etter hverandre (lista kommer, favorittene fra Konto) deler kallet som går (fcBusy), i stedet for
    // å hente varsel og timer to ganger: hvert kall teller mot fartsgrensen i sonen
    if (fcBusy?.id !== s.id) {
      const id = encodeURIComponent(s.id);
      fcBusy = { id: s.id, p: Promise.all([get(`api/v1/stations/${id}/forecast`), get(`api/v1/stations/${id}/hours?from=${from}`).catch(() => []), loadModels()]) };
      fcBusy.p.finally(() => { fcBusy = null; }).catch(() => {});
    }
    const [fc, hours] = await fcBusy.p;
    if (!isCurrent()) return;
    fcHave = { id: s.id, at: now, fc, hours };
    box.hidden = false;
    renderForecast(box, s, fcHave);
  } catch {
    // Varslene er et tillegg: uten dem vises bare målingene
    if (isCurrent() && fcHave.id !== s.id) box.hidden = true;
  }
}

// --- Startstedene ved stasjonen (GET api/v1/stations/{id}/takeoffs, fra Flylogg) ---

const takeoffCache = new Map(), takeoffBusy = new Map();

/**
 * Lenken til stedssiden i Flylogg. På den samlede siden (/vaeret/…) er Flylogg på samme adresse under /flylogg/, på
 * wx.<domene> er den på flights.<domene>, og ellers (lokalt) på flights.hofstad.net.
 */

const kmText = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${String(km).replace('.', ',')} km`);

const takeoffLink = (t, loc) => {
  const a = el('a', 'takeoff', null, el('strong', null, t.name), el('span', 'quiet', [kmText(t.distance_km), t.elevation_m != null ? `${t.elevation_m} moh` : null].filter(Boolean).join(' · ')));
  a.href = takeoffHref(t.id, loc);
  return a;
};

/**
 * Øverst på stasjonssiden, to ting som holdes tydelig adskilt: «Står på startstedet» når stasjonen står på et startsted
 * (innen 500 m og 150 m i høyde, felles regel med stedssiden i Flylogg), og en mindre linje «Startsteder i nærheten»
 * (innen 5 km). Tom og skjult når ingen av delene finnes, eller Flylogg ikke svarer.
 */
export function renderTakeoffs(nav, { on = [], near = [] } = {}, loc = location) {
  nav.replaceChildren();
  nav.hidden = !on.length && !near.length;
  if (on.length) {
    const row = el('div', 'takeoffs-on', null, el('span', 'takeoffs-h', 'Står på startstedet'));
    for (const t of on) row.append(takeoffLink(t, loc));
    nav.append(row);
  }
  if (near.length) {
    const row = el('div', 'takeoffs-near', null, el('span', 'takeoffs-h', on.length ? 'Andre startsteder i nærheten' : 'Startsteder i nærheten'));
    for (const t of near) {
      const a = el('a', 'takeoff-near', `${t.name} (${kmText(t.distance_km)})`);
      a.href = takeoffHref(t.id, loc);
      row.append(a);
    }
    nav.append(row);
  }
}

export async function loadTakeoffs(root, s, isCurrent) {
  const nav = root.querySelector('#takeoffs');
  if (!nav) return;
  if (takeoffCache.has(s.id)) { renderTakeoffs(nav, takeoffCache.get(s.id)); return; }
  nav.hidden = true;
  try {
    // Et kall som går for samme stasjon, deles (takeoffBusy), som varselet
    if (!takeoffBusy.has(s.id)) {
      const p = get(`api/v1/stations/${encodeURIComponent(s.id)}/takeoffs`);
      takeoffBusy.set(s.id, p);
      p.finally(() => takeoffBusy.delete(s.id)).catch(() => {});
    }
    const r = await takeoffBusy.get(s.id);
    const ok = r && r.available;
    const got = { on: ok && Array.isArray(r.takeoffs) ? r.takeoffs : [], near: ok && Array.isArray(r.nearby) ? r.nearby : [] };
    if (ok) takeoffCache.set(s.id, got);
    if (isCurrent()) renderTakeoffs(nav, got);
  } catch { /* uten startsteder vises siden som før */ }
}
