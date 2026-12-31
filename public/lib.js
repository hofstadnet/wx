// Felles for forsiden og styringssiden. Ingen HTML fra tekst: alt bygges med textContent (Trusted Types er påslått).

import { traceparent, errorCode } from './trace.js';

export const $ = (s, root = document) => root.querySelector(s);

// Været på egen adresse. Under en sti (/vaeret/ på den samlede siden) er administrasjon og tokener stengt
// (beslutning 0002 i hofstadnet/app), så de sidene lenker hit i stedet.
/** Værets egen adresse: wx.<domene> når siden står på app.<domene>, ellers samme vert. */
export const ownSite = (loc = location) => `${loc.protocol}//${loc.host.replace(/^app\./, 'wx.')}/`;
export const underPath = (base = document.baseURI) => new URL('.', base).pathname !== '/';
/** Lenken til stedssiden for et startsted i Flylogg: samme samlede side under /vaeret/, ellers Flylogg på samme domene. */
export function takeoffHref(id, loc = location) {
  const hash = `#/flysted/${encodeURIComponent(id)}?fane=info`;
  const m = /^(.*\/)vaeret\/$/.exec(loc.pathname.replace(/[^/]*$/, ''));
  if (m) return `${loc.origin}${m[1]}flylogg/${hash}`;
  const host = /^wx\./.test(loc.hostname) ? loc.hostname.replace(/^wx\./, 'flights.') : 'flights.hofstad.net';
  return `https://${host}/${hash}`;
}

/** «Logg inn for å se …» med en knapp til innloggingen, i box. */
export function loginNote(box, what) {
  const a = document.createElement('a');
  a.className = 'hn-btn primary';
  a.href = 'api/login';
  a.textContent = 'Logg inn';
  box.replaceChildren(`Logg inn for å se ${what}. `, a);
}

/** Feil som et nytt forsøk kan rette: teksten og knappen «Prøv igjen», som på stasjonslista, stasjonssiden og I dag
 *  (docs/like-funksjoner.md i account). retry kalles ved trykk. */
export function retryNote(box, text, retry) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'link-btn';
  b.textContent = 'Prøv igjen';
  b.addEventListener('click', () => { box.textContent = 'Henter …'; retry(); });
  box.replaceChildren(`${text} `, b);
}

/** Viser i stedet for siden at den bare brukes på Værets egen adresse. true når siden står under en sti. */
export function ownSiteOnly(box, page, what) {
  if (!underPath() || !box) return false;
  const a = document.createElement('a');
  a.href = ownSite() + page;
  a.textContent = `${new URL(a.href).host} ↗`;
  box.replaceChildren(`${what} brukes på Værets egen adresse: `, a);
  box.hidden = false;
  return true;
}

/** Lager et element med klasse og tekst. Barn kan legges ved som resten av argumentene. */
export function el(tag, cls, text, ...children) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  e.append(...children.filter(Boolean));
  return e;
}

export const SVG = 'http://www.w3.org/2000/svg';
export function svgEl(name, attrs = {}) {
  const e = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

/** Tall med komma som desimaltegn, eller tankestrek når verdien mangler. */
// toLocaleString lager en ny formatering for hvert tall, og kartet formaterer tusenvis per tegning. Én per antall desimaler.
const NUM = new Map();
export function num(v, d = 1) {
  if (v == null) return '–';
  const x = Math.round(Number(v) * 10 ** d) / 10 ** d || 0; // aldri «−0,0»
  let f = NUM.get(d);
  if (!f) NUM.set(d, (f = new Intl.NumberFormat('nb-NO', { minimumFractionDigits: d, maximumFractionDigits: d })));
  return f.format(x);
}

export const fmtTime = (t) => (t ? new Date(t * 1000).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' }) : '–');
const CLOCK = new Intl.DateTimeFormat('nb-NO', { hour: '2-digit', minute: '2-digit' });
export const clock = (ms) => CLOCK.format(new Date(ms));

/** Hvor gammel en måling er, kort: «nå», «4 min», «2 t», eller datoen. */
/**
 * Batteriet fra API-et (station.battery: voltage_v, time, trend_v_per_day, level), eller siste måling. Gir tekst og
 * om det er lavt. Ingen prosent: kurven er ukjent.
 */
export function batteryInfo(s) {
  const b = s?.battery;
  const v = b?.voltage_v ?? s?.latest?.battery_v;
  if (v == null) return null;
  const t = b?.trend_v_per_day;
  const arrow = t != null && Math.abs(t) >= 0.01 ? (t < 0 ? ' ↘' : ' ↗') : '';
  const low = b?.level === 'low' || b?.level === 'sleep';
  const when = b?.time ? ` · ${ageText(b.time)}` : '';
  return { v, low, sleep: b?.level === 'sleep', text: `${num(v, 2)} V${arrow}${when}`, short: `${num(v, 2)}${arrow}` };
}

export function ageText(iso, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 90) return 'nå';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} t`;
  return new Date(iso).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short' });
}

export const QUALITY_TEXT = { icing: 'Mulig ising', calm_cold: 'Stille i kulde: kan være frosset' };

export class HttpError extends Error {
  constructor(status, message, code = null) { super(code ? `${message}. Feilkode: ${code}` : message); this.status = status; this.code = code; }
}

export const LOGIN_TEXT = 'Innloggingen har gått ut. Last siden på nytt for å logge inn.';

export const TIMEOUT_MS = 12e3;

/**
 * revalidate: nettleseren spør med If-None-Match og bruker sin kopi når API-et svarer 304 (ingenting nytt), så
 * stasjonslista nesten ikke koster data når den hentes hvert minutt. Kopien brukes aldri uten å spørre API-et.
 */
export async function get(path, { revalidate = false } = {}) {
  // Access sender en utløpt innlogging videre til innloggingssiden. Det skal ikke se ut som manglende dekning.
  // Et nett som henger (vanlig på fjellet) gir opp etter TIMEOUT_MS og vises som manglende dekning.
  // Hvert kall får en ny sporings-ID, så en feil kan slås opp på statussiden (trace.js)
  const tp = traceparent();
  const r = await fetch(path, { credentials: 'same-origin', headers: { traceparent: tp }, cache: revalidate ? 'no-cache' : 'no-store', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (r.type === 'opaqueredirect' || r.status === 401) throw new HttpError(401, LOGIN_TEXT);
  if (!r.ok) {
    const body = r.status >= 500 || r.status === 403 ? await r.json().catch(() => null) : null;
    const code = r.status >= 500 ? errorCode(body, tp) : null;
    // Tilgangen kunne ikke sjekkes (Flylogg svarer ikke): ikke det samme som at brukeren mangler tilgang.
    // 403 med code «level»: tilgang til Været, men ikke til akkurat dette i nivået (for eksempel termikk)
    const text = r.status === 403 ? (body?.code === 'level' && typeof body.error === 'string' ? body.error : 'Du har ikke tilgang til værsiden') : body?.code === 'access_unavailable' ? body.error : `Værtjenesten svarte med en feil (${r.status})`;
    throw new HttpError(r.status, text, code);
  }
  return r.json();
}

export async function send(method, path, body) {
  const tp = traceparent();
  const init = { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', traceparent: tp } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(path, init);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, data.error || `Feil ${r.status}`, r.status >= 500 ? errorCode(data, tp) : null);
  return data;
}

/** Krediteringen, som lenke til kilden når den finnes. */
export function credit(s, { short = false } = {}) {
  const c = el('span', 'credit');
  // Kort navn i radene: det som står foran første parentes eller komma («Navn værstasjon (side), drevet …» gir «Navn værstasjon»)
  const text = short && s.credit ? (s.credit.split(/\s*[(,]/)[0].trim() || s.credit) : s.credit;
  if (s.credit_url && /^https?:\/\//.test(s.credit_url)) {
    const a = el('a', null, text || 'Kilde');
    a.title = s.credit || 'Kilde'; a.href = s.credit_url; a.rel = 'noopener noreferrer'; a.target = '_blank';
    c.append(a);
  } else c.textContent = text || '';
  return c;
}

/** Vind og kast som linjer, med akse i m/s og klokkeslett. */
export function windChart(rows, { label = 'Vind og kast', height = 220, width = 900 } = {}) {
  const W = width, H = height, L = 36, B = 24, T = 8;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': label });
  const pts = rows.filter((r) => r.wind_ms != null || r.gust_ms != null);
  if (!pts.length) return svg;
  const t0 = Date.parse(pts[0].time), t1 = Math.max(Date.parse(pts[pts.length - 1].time), t0 + 1);
  const max = Math.max(5, ...pts.map((r) => Math.max(r.wind_ms ?? 0, r.gust_ms ?? 0)));
  const top = Math.ceil(max / 5) * 5;
  const x = (t) => L + ((Date.parse(t) - t0) / (t1 - t0)) * (W - L - 8);
  const y = (v) => T + (1 - v / top) * (H - T - B);
  for (let v = 0; v <= top; v += 5) {
    svg.append(svgEl('line', { x1: L, x2: W - 8, y1: y(v), y2: y(v), class: 'grid' }));
    const lab = svgEl('text', { x: L - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' });
    lab.textContent = String(v); svg.append(lab);
  }
  const span = t1 - t0, ticks = Math.max(3, Math.floor(W / 90));
  const step = [3600e3, 2 * 3600e3, 3 * 3600e3, 6 * 3600e3, 12 * 3600e3, 24 * 3600e3].find((s) => span / s <= ticks) || 24 * 3600e3;
  for (let h = Math.ceil(t0 / step) * step; h <= t1; h += step) {
    const lab = svgEl('text', { x: x(new Date(h).toISOString()), y: H - 6, class: 'axis', 'text-anchor': 'middle' });
    lab.textContent = clock(h); svg.append(lab);
  }
  for (const [key, cls] of [['gust_ms', 'gust'], ['wind_ms', 'wind']]) {
    const d = pts.filter((r) => r[key] != null).map((r) => `${x(r.time).toFixed(1)},${y(r[key]).toFixed(1)}`).join(' ');
    if (d) svg.append(svgEl('polyline', { points: d, class: cls }));
  }
  return svg;
}

/**
 * Slår sammen målinger vi har med nye (sortert på tid, uten dubletter) og tar bort det som er eldre enn from (sekunder).
 * Brukes så siden bare henter det som er nytt siden sist, og bruker lite data når den oppdateres hvert minutt.
 */
export function mergeRows(old, fresh, from) {
  const by = new Map();
  for (const r of [...(old || []), ...(fresh || [])]) by.set(r.time, r);
  const min = from * 1000;
  return [...by.values()].filter((r) => Date.parse(r.time) >= min).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

/**
 * Hvor neste henting starter: 30 min før den siste målingen vi har, så målinger som kommer sent med eldre tid, og
 * felt som fylles ut senere, også kommer med. mergeRows bytter ut dubletter med den nye raden.
 */
export const OVERLAP_S = 30 * 60;
export const sinceLast = (rows, from) => (rows?.length ? Math.max(from, Math.floor(Date.parse(rows[rows.length - 1].time) / 1000) - OVERLAP_S) : from);
