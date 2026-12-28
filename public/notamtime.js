// Én tidsvurdering for NOTAM, felles for lista, sonene på kartet og infoboksene (public/map.js), så de aldri er uenige.
// Ser på gyldigheten (starts, ends) og på tidsplanen (schedule, feltet D i NOTAM-en) når den kan leses sikkert:
// «H24», daglige tider («0800-1600», «DAILY 0600-1400 1700-2000») og datoer med tider («DEC 28-30 0800-1500»,
// «JAN 02 05 0900-1200»). Alle tider i UTC. Alt annet (ukedager, soloppgang, tekst) er «ukjent»: da vises NOTAM-en
// som gjeldende hele perioden, og piloten bes sjekke tidsplanen.
// Ren modul uten DOM, så den kan testes i Node (tests/unit/notamtime.test.mjs).

const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
const DAY = 864e5;
const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const RANGE = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/;

function range(tok) {
  const m = RANGE.exec(tok);
  if (!m) return null;
  const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
  if (+m[1] > 24 || +m[3] > 24 || +m[2] > 59 || +m[4] > 59) return null;
  return [a, b];
}

/**
 * Tidsplanen som { always: true }, { daily: [[fraMin, tilMin], …] } eller { dates: [{ m, d, ranges }] }, eller null
 * når den ikke kan leses sikkert. Uten tidsplan: { always: true }.
 */
export function parseSchedule(text) {
  const s = String(text ?? '').toUpperCase().replace(/[,.]/g, ' ').replace(/\s+AND\s+/g, ' ').trim();
  if (!s || s === 'H24') return { always: true };
  const toks = s.split(/\s+/);
  if (toks[0] === 'DAILY') toks.shift();
  if (toks.length && toks.every((t) => range(t))) return { daily: toks.map(range) };
  // Datoer: «MMM DD[-DD] [DD …] HHMM-HHMM […]», gjentatt. Ny måned kan stå foran nye dager.
  const dates = [];
  let month = null, days = [], ranges = [];
  const flush = () => {
    if (!days.length && !ranges.length) return true;
    if (!days.length || !ranges.length) return false;
    for (const d of days) dates.push({ m: month, d, ranges });
    days = []; ranges = [];
    return true;
  };
  for (const t of toks) {
    if (t in MONTHS) { if (!flush()) return null; month = MONTHS[t]; continue; }
    const r = range(t);
    if (r) { if (!days.length) return null; ranges.push(r); continue; }
    const dm = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(t);
    if (dm && month != null) {
      if (ranges.length && !flush()) return null;
      const a = +dm[1], b = dm[2] ? +dm[2] : a;
      if (a < 1 || b > 31 || b < a) return null;
      for (let d = a; d <= b; d++) days.push(d);
      continue;
    }
    return null;
  }
  if (!flush() || !dates.length) return null;
  return { dates };
}

const validity = (n) => [Number.isFinite(ms(n.starts)) ? ms(n.starts) : -Infinity, n.ends && Number.isFinite(ms(n.ends)) ? ms(n.ends) : Infinity];

/** Tidsrommene [fra, til] (ms) NOTAM-en gjelder i, innenfor [from, to], eller null når tidsplanen er ukjent. */
export function intervals(n, from, to) {
  const [vs, ve] = validity(n);
  const lo = Math.max(from, vs), hi = Math.min(to, ve);
  if (lo > hi) return [];
  const p = parseSchedule(n.schedule);
  if (!p) return null;
  if (p.always) return [[lo, hi]];
  const out = [];
  const add = (s, e) => { const a = Math.max(s, lo), b = Math.min(e, hi); if (a <= b) out.push([a, b]); };
  const day0 = Math.floor(lo / DAY) * DAY - DAY;
  const span = (base, [a, b]) => add(base + a * 60e3, base + (b > a ? b : b + 24 * 60) * 60e3);
  if (p.daily) {
    // Ubegrenset gyldighet og et langt tidsrom: høyst ett år med dager
    const last = Math.min(hi, day0 + 370 * DAY);
    for (let d = day0; d <= last; d += DAY) for (const r of p.daily) span(d, r);
  } else {
    // Året tas fra starten av gyldigheten; en måned før startmåneden er neste år
    const startYear = new Date(Number.isFinite(vs) ? vs : lo).getUTCFullYear(), startMonth = new Date(Number.isFinite(vs) ? vs : lo).getUTCMonth();
    for (const x of p.dates) {
      const y = x.m < startMonth ? startYear + 1 : startYear;
      const base = Date.UTC(y, x.m, x.d);
      for (const r of x.ranges) span(base, r);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Tilstanden nå: «active» (gjelder nå), «upcoming» (starter senere, eller pause i tidsplanen), «expired» (over) eller
 * «unknown» (innenfor gyldigheten, men tidsplanen kan ikke leses sikkert).
 */
export function notamState(n, now = Date.now()) {
  const [vs, ve] = validity(n);
  if (now > ve) return 'expired';
  if (now < vs) return 'upcoming';
  const iv = intervals(n, now, ve === Infinity ? now + 400 * DAY : ve);
  if (iv === null) return 'unknown';
  if (iv.some(([a, b]) => a <= now && now <= b)) return 'active';
  return iv.length ? 'upcoming' : 'expired';
}

/** Neste gang NOTAM-en gjelder (ms) fra og med now, null når den gjelder nå, er over eller tidsplanen er ukjent. */
export function nextStart(n, now = Date.now()) {
  const [, ve] = validity(n);
  const iv = intervals(n, now, ve === Infinity ? now + 400 * DAY : ve);
  if (!iv || !iv.length || iv[0][0] <= now) return null;
  return iv[0][0];
}

/** Om NOTAM-en gjelder noe av tidsrommet [fra, til] (null: alle tider). Ukjent tidsplan regnes som hele gyldigheten. */
export function notamInWindow(n, win) {
  if (!win) return true;
  const iv = intervals(n, win[0], win[1]);
  if (iv === null) { const [vs, ve] = validity(n); return vs <= win[1] && ve >= win[0]; }
  return iv.length > 0;
}
