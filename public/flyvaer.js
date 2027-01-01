// Flyværet de neste dagene per startsted (GET /api/v1/outlook, regnet ut i varselmodulen, fc/src/outlook.js).
// Viser bare det API-et gir. Grunnlag for egen vurdering, ikke et klarsignal.

import { $, el, svgEl, get, num, HttpError, loginNote, retryNote, takeoffHref } from './lib.js';
import { compass } from './wind.js';
import { loadModels, modelLabel, modelInfo } from './models.js';
import { startSync, prefChanged } from './sync.js';
import { showAreaMap, updateAreaMap, shareAreaMap } from './flyvaer-map.js';
import { setupAlert, alertChanged } from './push.js';
import { setCanLearn } from './learn.js';
import { accuracySection } from './accuracy.js';

const REASON = { wind: 'for mye vind', gust: 'kast', rain: 'nedbør', base: 'lav skybase', dir: 'vind utenfor sektoren', unknown: 'varselet mangler kast, nedbør eller skybase', dark: 'mørkt: sola står mer enn 6° under horisonten hele dagen', past: 'timene med dagslys har vært' };
const dayName = (date, today) => {
  const d = new Date(`${date}T12:00:00Z`);
  if (today === date) return 'I dag';
  const t = new Date(`${today}T12:00:00Z`);
  if ((d - t) / 864e5 === 1) return 'I morgen';
  return d.toLocaleDateString('nb-NO', { weekday: 'long', day: 'numeric', month: 'short' });
};
const pad = (h) => String(h).padStart(2, '0');
const OSLO = 'Europe/Oslo';
/** Datoen i Norge nå (åååå-mm-dd), regnet ved visning, ikke da flyværet ble regnet ut. */
export const osloDate = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: OSLO });
const clock = (iso) => new Intl.DateTimeFormat('nb-NO', { timeZone: OSLO, hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** «kl. 09–12 og 14–18» fra tidsrommene (UTC). Atskilte tidsrom står hver for seg. Faller tilbake på best for eldre svar. */
export function periodText(day) {
  const ps = Array.isArray(day.periods) ? day.periods : day.best ? [{ from: null, to: null, h: day.best }] : [];
  if (!ps.length) return '';
  const parts = ps.map((p) => (p.h ? `${pad(p.h[0] - 1)}–${pad(p.h[1])}` : `${clock(p.from)}–${clock(p.to)}`));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} og ${parts.at(-1)}` : parts[0];
  return `innenfor grensene kl. ${list}${ps.length > 1 ? ' (timer utenfor grensene mellom)' : ''}`;
}

// Rutenettet (startsteder × dager) bruker svaret fit fra varselmodulen, med samme regel og ord som «Kan det passe nå?» i
// Flylogg (fc/src/sitefit.js). Eldre svar uten fit faller tilbake på andelen timer (score).
export const STATE = { yes: 'Kan passe', maybe: 'Vanskelig', no: 'Trolig ikke', dark: 'Mørkt', past: 'Har vært' };
const WHY = { wind: 'vind', gust: 'kast', rain: 'regn', base: 'skybase', dir: 'retning', unknown: 'mangler data', dark: 'mørkt', past: 'har vært' };
/** Tilstanden for dagen: yes, maybe, no, dark eller past. */
export function dayState(day) {
  if (day.fit?.state) return day.fit.state;
  if (day.score == null) return day.reason === 'past' ? 'past' : 'dark';
  return day.score >= 60 ? 'yes' : day.score >= 30 ? 'maybe' : 'no';
}
/** «kl. 11–15» for det beste tidsrommet, eller tomt. */
export function bestSpan(day) {
  if (day.fit?.from && day.fit?.to) return `kl. ${clock(day.fit.from)}–${clock(day.fit.to)}`;
  const p = Array.isArray(day.periods) ? day.periods[0] : null;
  return p ? `kl. ${clock(p.from)}–${clock(p.to)}` : '';
}
/** Den korte teksten under ordet i ruta: tidsrommet når det kan passe, ellers det som stopper. */
export function cellNote(day) {
  const st = dayState(day);
  if (st === 'dark' || st === 'past') return '';
  if (st === 'yes') return bestSpan(day);
  const why = day.fit ? day.fit.reason : day.reason;
  if (st === 'maybe') return why ? WHY[why] || why : bestSpan(day);
  return why ? WHY[why] || why : '';
}
/** Kort dagnavn til kolonnene: «I dag», «I morgen», «Søn 3.». */
export function shortDay(date, today) {
  if (date === today) return 'I dag';
  const d = new Date(`${date}T12:00:00Z`), t = new Date(`${today}T12:00:00Z`);
  if ((d - t) / 864e5 === 1) return 'I morgen';
  const w = d.toLocaleDateString('nb-NO', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
  return `${w[0].toUpperCase()}${w.slice(1)} ${d.getUTCDate()}.`;
}
const RANK = { yes: 0, maybe: 1, no: 2, dark: 3, past: 4 };
const hoursLen = (d) => (d.fit?.from && d.fit?.to ? (Date.parse(d.fit.to) - Date.parse(d.fit.from)) / 3600e3 : 0);
/**
 * Sammendraget øverst: den beste dagen og stedet (flest timer på rad som kan passe, så andelen), og hvor mange steder
 * som kan passe hver dag. Bare dager som ikke har vært.
 */
export function summaryOf(sites, days, today) {
  const future = days.filter((d) => d >= today);
  const all = sites.flatMap((s) => s.days.filter((d) => future.includes(d.date)).map((d) => ({ s, d, st: dayState(d) })));
  const pick = (st) => all.filter((x) => x.st === st).sort((a, b) => hoursLen(b.d) - hoursLen(a.d) || (b.d.score ?? 0) - (a.d.score ?? 0) || a.d.date.localeCompare(b.d.date))[0];
  const name = (d) => { const n = dayName(d, today); return n === 'I dag' || n === 'I morgen' ? n.toLowerCase() : n.replace(/ \d.*$/, ''); };
  const best = pick('yes'), near = best ? null : pick('maybe');
  const span = (x) => bestSpan(x.d);
  const bestText = best ? `Best: ${name(best.d.date)}, ${best.s.name || best.s.station}${span(best) ? ` ${span(best)}` : ''}`
    : near ? `Ingen dager som kan passe. Nærmest: ${name(near.d.date)}, ${near.s.name || near.s.station}`
      : all.length ? 'Ingen dager som kan passe de neste dagene her.' : '';
  const per = future.map((date) => {
    const xs = all.filter((x) => x.d.date === date), yes = xs.filter((x) => x.st === 'yes').length;
    const lit = xs.filter((x) => x.st !== 'dark' && x.st !== 'past').length;
    const head = shortDay(date, today);
    if (!lit) return `${head}: mørkt eller har vært`;
    return `${head}: ${yes ? `${yes} av ${lit} kan passe` : xs.some((x) => x.st === 'maybe') ? 'vanskelig' : 'trolig ikke'}`;
  });
  return { best: bestText, days: per.join(' · ') };
}
const sortRows = (a, b) => RANK[dayState(a.d)] - RANK[dayState(b.d)] || hoursLen(b.d) - hoursLen(a.d) || (b.d.score ?? -1) - (a.d.score ?? -1)
  || b.d.agree - a.d.agree || String(a.s.name).localeCompare(String(b.s.name), 'nb');

/** Timene i dagen som en stripe: én rute per time i DAY_HOURS, fargen er svaret, pila er retningen vinden kommer fra. */
export function hourStrip(day, span = [10, 18]) {
  const by = new Map((day.fit_hours || []).map((h) => [h.hour, h]));
  if (!by.size) return [];
  const box = el('div', 'ol-hours');
  box.setAttribute('role', 'list');
  box.setAttribute('aria-label', 'Timene');
  for (let hr = span[0]; hr <= span[1]; hr++) {
    const h = by.get(hr), c = el('div', `ol-h h-${h ? h.state : 'none'}`);
    c.setAttribute('role', 'listitem');
    const from = String(hr - 1).padStart(2, '0');
    if (h) {
      const bits = [`${from}–${String(hr).padStart(2, '0')}: ${STATE[h.state].toLowerCase()}`];
      if (h.wind_ms != null) bits.push(`${num(h.wind_ms)} m/s${h.dir_deg != null ? ` fra ${compass(h.dir_deg)}` : ''}`);
      if (h.gust_ms != null) bits.push(`kast ${num(h.gust_ms)}`);
      if (h.state !== 'yes' && h.why) bits.push(WHY[h.why] || h.why);
      c.title = bits.join(', ');
      c.setAttribute('aria-label', c.title);
      if (h.dir_deg != null) {
        const svg = svgEl('svg', { viewBox: '0 0 20 20', class: 'ol-arrow', 'aria-hidden': 'true' });
        // Pila peker dit vinden blåser, altså motsatt av retningen den kommer fra
        const g = svgEl('g', { transform: `rotate(${(Math.round(h.dir_deg) + 180) % 360} 10 10)` });
        g.append(svgEl('path', { d: 'M10 3v14M5 8l5-5 5 5' }));
        svg.append(g);
        c.append(svg);
      }
    } else {
      c.title = `${from}–${String(hr).padStart(2, '0')}: mørkt eller har vært`;
      c.setAttribute('aria-label', c.title);
    }
    box.append(c);
  }
  const lab = el('div', 'ol-hl');
  lab.setAttribute('aria-hidden', 'true');
  for (let hr = span[0]; hr <= span[1]; hr++) lab.append(el('span', null, String(hr)));
  return [box, lab];
}

let data = null, chosen = null, query = null, dtOff = false, dtAsk = 0;
let focus = null;
// Under utprøving: siden viser ingen rangering før grensene og dagslyset er kontrollert mot offisielle varsler. ?utproving viser den.
export const TRIAL = false;
const trialOpen = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('utproving');


/** Termikken for dagen fra standardmodellen, med lenke til soundingen. Tom når den mangler. */
export function thermalLine(site, day) {
  const t = day.thermal;
  if (!t || t.ceiling_m == null) return [];
  const above = site.elevation_m == null ? null : Math.max(0, t.ceiling_m - site.elevation_m);
  const bits = [`Termikk til ca. ${num(t.ceiling_m, 0)} moh.${above != null ? ` (${num(above, 0)} m over start)` : ''} kl. ${pad(t.at)}`,
    t.cu_hours ? `cumulus ${t.cu_hours} t` : 'blått'];
  if (t.wstar_ms != null) bits.push(`W* opptil ${num(t.wstar_ms)} m/s`);
  if (t.cape_max >= 300) bits.push('fare for byger');
  const link = el('a', null, 'Sounding ›');
  link.href = site.kind === 'takeoff' ? `termikk.html?lat=${site.lat.toFixed(4)}&lon=${site.lon.toFixed(4)}` : `termikk.html#${encodeURIComponent(site.station)}`;
  return [el('p', 'ol-thermal', `${bits.join(' · ')} (${modelLabel(t.model)}) `, link)];
}

/** Lenke til startstedet i Flylogg når stasjonen står på et. Uten egne sektorer brukes retningene derfra. */
function takeoffLine(site) {
  if (!site.takeoff?.id) return [];
  if (site.kind === 'takeoff') return [el('p', 'quiet ol-takeoff', 'Ingen stasjon på starten: regnet for startstedet, med retningene fra Flylogg.')];
  const a = el('a', null, `${site.takeoff.name || 'Startstedet'} i Flylogg ›`);
  a.href = takeoffHref(site.takeoff.id);
  return [el('p', 'quiet ol-takeoff', 'Stasjonen står på starten: ', a)];
}

/** Én rad: navn, andelen timer innenfor grensene, timene, vind og enighet, eller hva som stopper. Nøytral farge. */
export function siteRow(site, day) {
  const li = el('li', 'ol-row');
  const a = el('a', 'ol-name', site.name || site.station);
  if (site.distance_km != null) a.append(el('span', 'quiet ol-dist', `${num(site.distance_km, 0)} km`));
  // Startsted uten stasjon: lenken går til startstedet i Flylogg, ikke til en stasjon
  a.href = site.kind === 'takeoff' && site.takeoff?.id ? takeoffHref(site.takeoff.id) : `./#/stasjon/${encodeURIComponent(site.station)}`;
  if (day.score == null) {
    li.classList.add(`st-${dayState(day)}`);
    li.dataset.station = site.station;
    li.append(el('div', 'ol-head', null, a, el('span', `ol-state k-${dayState(day)}`, STATE[dayState(day)])), el('p', 'quiet ol-agree', REASON[day.reason] || 'ingen timer å vurdere'));
    return li;
  }
  const bar = el('span', 'ol-bar');
  bar.append(el('span', `ol-fill s${Math.round(day.score / 10)}`));
  const facts = [];
  const when = periodText(day);
  if (when) facts.push(when);
  if (day.wind_ms) facts.push(`vind ${num(day.wind_ms[0])}–${num(day.wind_ms[2])} m/s${day.dir_deg != null ? ` fra ${compass(day.dir_deg)}` : ''}`);
  if (day.gust_max_ms != null) facts.push(`kast opptil ${num(day.gust_max_ms)} i minst én modell`);
  const split = day.agree * 2 < day.models;
  const names = (day.yes || []).map((m) => modelLabel(m)).join(', ');
  const agree = `${day.agree} av ${day.models} modeller har minst tre timer innenfor grensene${names ? ` (${names})` : ''}${split && day.agree ? ' · modellene er uenige' : ''}`;
  const st = dayState(day);
  li.classList.add(`st-${st}`);
  li.dataset.station = site.station;
  li.append(el('div', 'ol-head', null, a, el('span', `ol-state k-${st}`, `${STATE[st]}${st === 'yes' && bestSpan(day) ? ` ${bestSpan(day)}` : ''}`)),
    ...hourStrip(day, data?.hours), el('p', 'quiet ol-pct', `${day.score} % av timene innenfor grensene i snitt`, bar),
    ...thermalLine(site, day),
    el('p', 'ol-facts', facts.join(' · ')),
    el('p', 'quiet ol-agree', `${agree} · ${day.hours_n} timer med lys vurdert${day.twilight ? ' (med skumring)' : ''}${day.reason ? ` · stopper oftest: ${REASON[day.reason] || day.reason}` : ''}${day.corrected ? ' · gjort strengere for kjent feil her' : ''}`),
    ...takeoffLine(site), accuracyFold(site));
  return li;
}

/** «Hvor godt modellene har truffet her», lukket til den åpnes (public/accuracy.js). Startsted uten stasjon: fra Flylogg-id-en. */
export function accuracyUrl(site) {
  return site.kind === 'takeoff' && site.takeoff?.id
    ? `api/v1/takeoffs/${encodeURIComponent(site.takeoff.id)}/verify`
    : `api/v1/stations/${encodeURIComponent(site.station)}/verify-site`;
}
function accuracyFold(site) {
  const d = el('details', 'ol-acc', null, el('summary', null, 'Hvor godt modellene har truffet her'));
  d.addEventListener('toggle', () => {
    if (d.open && !d.querySelector('.acc')) d.append(accuracySection(accuracyUrl(site), { heading: null }));
  });
  return d;
}

/** «fra A, B og C via <kreditering>», fra modellene i API-et. */
export function fromText(info = modelInfo()) {
  const names = info.models.map((m) => m.label);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0] || 'værmodellene';
  return `fra ${list}${info.credit ? ` via ${info.credit}` : ''}`;
}

function render() {
  const days = [...new Set(data.sites.flatMap((s) => s.days.map((d) => d.date)))].sort();
  const today = osloDate();
  if (!chosen || !days.includes(chosen)) chosen = days.find((d) => d >= today) || days.at(-1);
  // Kolonnene: én knapp per dag, og én rad per startsted med en rute per dag. Rutene velger dagen og stedet.
  const pickDay = (d, station = null) => { chosen = d; focus = station; render(); if (station) showFocus(); };
  $('.ol-days').replaceChildren(el('th', 'ol-corner', null), ...days.map((d) => {
    const th = el('th');
    th.scope = 'col';
    const b = el('button', null, d < today ? `${shortDay(d, today)} (har vært)` : shortDay(d, today));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(d === chosen));
    b.addEventListener('click', () => pickDay(d));
    th.append(b);
    return th;
  }));
  const order = [...data.sites].sort((a, b) => {
    const best = (s) => Math.min(...days.filter((d) => d >= today).map((d) => { const x = s.days.find((y) => y.date === d); return x ? RANK[dayState(x)] : 9; }));
    return best(a) - best(b) || String(a.name).localeCompare(String(b.name), 'nb');
  });
  $('#ol-grid tbody').replaceChildren(...order.map((s) => {
    const tr = el('tr');
    const th = el('th', 'ol-site', null, el('span', 'ol-site-name', s.name || s.station));
    th.scope = 'row';
    if (s.distance_km != null) th.append(el('span', 'quiet ol-site-sub', `${num(s.distance_km, 0)} km`));
    tr.append(th, ...days.map((d) => {
      const td = el('td');
      const day = s.days.find((x) => x.date === d);
      if (!day) { td.append(el('span', 'ol-cell k-none', '–')); return td; }
      const st = d < today ? 'past' : dayState(day), note = d < today ? '' : cellNote(day);
      const b = el('button', `ol-cell k-${st}${d === chosen && focus === s.station ? ' on' : ''}`, null, el('b', null, STATE[st]), note ? el('span', null, note) : '');
      b.type = 'button';
      b.setAttribute('aria-label', `${s.name || s.station}, ${dayName(d, today)}: ${STATE[st].toLowerCase()}${note ? `, ${note}` : ''}`);
      b.setAttribute('aria-pressed', String(d === chosen && focus === s.station));
      b.addEventListener('click', () => pickDay(d, s.station));
      td.append(b);
      return td;
    }));
    return tr;
  }));
  $('#ol-grid').hidden = !order.length;
  $('#ol-key').hidden = !order.length;
  const sum = summaryOf(data.sites, days, today);
  $('.ol-sum-best').textContent = sum.best;
  $('.ol-sum-days').textContent = sum.days;
  $('#ol-sum').hidden = !sum.best;
  const rows = data.sites.map((s) => ({ s, d: s.days.find((x) => x.date === chosen) })).filter((x) => x.d).sort(sortRows);
  const title = $('#ol-day-title');
  title.textContent = chosen ? dayName(chosen, today).replace(/^./, (c) => c.toUpperCase()) : '';
  title.hidden = !rows.length;
  $('#ol-list').replaceChildren(...rows.map((x) => { const li = siteRow(x.s, x.d); if (x.s.station === focus) li.classList.add('on'); return li; }));
  const l = data.limits || {};
  $('#ol-foot').textContent = `Innenfor grensene: hele timen i dagslys (sola høyst 6° under horisonten, som grensen for «natt» i lufttrafikkreglene: paraglidere flyr ikke om natta uten at sikkerhetssystemet åpner for det, BSL D 4-7 § 7 a), vind fra en flybar sektor (gul teller halvt${l.LIGHT_MS ? `, og svak vind til og med ${String(l.LIGHT_MS).replace('.', ',')} m/s fra en annen kant teller også halvt` : ''}), høyst ${l.WIND_MAX} m/s, kast høyst ${l.GUST_MAX} m/s (opp til ${l.GUST_HARD ?? 10} teller halvt) og høyst ${l.GUST_SPREAD ?? 6} over snittet, under ${String(l.RAIN_MM ?? 0.2).replace('.', ',')} mm nedbør i timen, og skybase minst ${l.BASE_MARGIN} m over startstedet. Mangler varselet noe av dette, teller timen som utenfor. Tallet er snittet av andelen slike timer i hver modell. Vind i høyden, byger, ustabilitet og ising er ikke med. Regnet ut ${new Date(data.generated).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' })} ${fromText()}.`;
  $('#ol-status').textContent = !rows.length ? 'Ingen startsteder med sektorer har varsel for denne dagen.' : staleText(data, chosen, today);
  showDaytext(chosen, today, rows.length);
}

/** Rulle til stedet som ble valgt i rutenettet (på mobil står lista under rutenettet). */
function showFocus() {
  const li = focus && document.querySelector(`#ol-list li[data-station="${CSS.escape(focus)}"]`);
  if (li) li.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

/** Knappene øverst åpner og lukker hver sin boks (område, varsel, forklaring). */
function toggle(btn, box) {
  btn.addEventListener('click', () => {
    const open = box.hidden;
    box.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  });
}

// «Dagen forklart»: en kort tekst for området og dagen (GET /api/v1/daytext, src/daytext.js). Koden har vurdert tallene,
// og teksten er enten skrevet av KI fra dem eller malteksten fra koden. Uten tilgang (404) spørres det ikke mer.
export const DT_NOTE = { ai: 'Skrevet av KI fra varseltallene for området. Kan ta feil. Vurder selv.', code: 'Laget fra varseltallene for området. Vurder selv.' };
async function showDaytext(date, today, n) {
  const box = $('#ol-daytext');
  if (!box) return;
  const ask = ++dtAsk;
  if (dtOff || !query || !n || date < today) { box.hidden = true; return; }
  try {
    const r = await get(`api/v1/daytext?${query}&date=${date}`);
    if (ask !== dtAsk) return;
    const t = r?.text;
    if (!t?.tekst) { box.hidden = true; return; }
    box.dataset.k = t.konklusjon || '';
    $('.ol-dt-title', box).textContent = t.tittel;
    $('.ol-dt-text', box).textContent = t.tekst;
    $('.ol-dt-note', box).textContent = t.ai ? DT_NOTE.ai : DT_NOTE.code;
    box.hidden = false;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) dtOff = true;
    if (ask === dtAsk) box.hidden = true;
  }
}

/** Varsel om at dagen har vært, eller at utregningen er gammel. Tom ellers. */
export function staleText(d, date, today = osloDate(), now = Date.now()) {
  const when = new Date(d.generated).toLocaleString('nb-NO', { timeZone: OSLO, weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (date < today) return `Dagen har vært. Dette er varselet som ble regnet ut ${when}, bare som historikk.`;
  if (now - Date.parse(d.generated) > 12 * 3600e3) return `Flyværet ble sist regnet ut ${when} og kan være utdatert.`;
  return '';
}

// Området som vises. Valget huskes i nettleseren (wx.flyvaerArea), aldri posisjonen: «Nær meg» lagrer bare at det
// er valgt og avstanden, og posisjonen spørres om igjen ved neste besøk. Et fast sted (startsted) huskes som id. Uten
// eget valg viser API-et startstedene rundt hovedstarten til klubben (area=auto), ellers fylket der flest av favorittene
// står, ellers bes brukeren velge. Valget følger personen mellom enheter gjennom Konto (sync.js). «Alle startsteder» er
// et valg, ikke start.
const AREA_KEY = 'wx.flyvaerArea';
const AREA_V = 2;
const KIND_LABEL = { counties: 'Fylke', regions: 'Region', municipalities: 'Kommune' };
const KIND_OF = { counties: 'county', regions: 'region', municipalities: 'municipality' };
const store = {
  // Valg uten v: 2 er fra før standarden ble området rundt klubben (28.12.2026), og går ikke lenger foran den
  get() { try { const v = JSON.parse(localStorage.getItem(AREA_KEY)); return v && v.v === AREA_V ? v : null; } catch { return null; } },
  // local: bare på denne enheten (posisjonen kunne ikke hentes her, valget gjelder fortsatt de andre)
  set(v, { local = false } = {}) {
    try { if (v) localStorage.setItem(AREA_KEY, JSON.stringify({ ...v, v: AREA_V })); else localStorage.removeItem(AREA_KEY); } catch { /* privat modus */ }
    if (!local) prefChanged('flyvaerArea');
  },
};
const favs = () => { try { return (JSON.parse(localStorage.getItem('wx.favorites')) || []).slice(0, 20); } catch { return []; } };
let here = null;
// Punktet valgt på kartet (avrundet, huskes ikke): vises som «Nær meg» rundt punktet
let picked = null;

/** Spørringen til API-et for et lagret valg. Posisjonen rundes til to desimaler (om lag 1 km) før den sendes. */
export function areaQuery(choice, pos, favList = []) {
  const p = new URLSearchParams();
  if (choice?.kind === 'near' && pos) { p.set('near', `${pos.lat.toFixed(2)},${pos.lon.toFixed(2)}`); p.set('km', String(choice.km || 50)); }
  else if (choice?.kind === 'all') p.set('area', 'all');
  else if (['county', 'region', 'municipality'].includes(choice?.kind) && choice.name) p.set('area', `${choice.kind}:${choice.name}`);
  else if (choice?.kind === 'place' && choice.station) { p.set('area', `place:${choice.station}`); p.set('km', String(choice.km || 50)); }
  else {
    p.set('area', 'auto');
    if (choice?.kind === 'club' && choice.km) p.set('km', String(choice.km));
    if (favList.length) p.set('fav', favList.join(','));
  }
  return `api/v1/outlook?${p}`;
}

const RADIUS = new Set(['near', 'club', 'place']);
const KIND_WORD = { county: 'fylket', region: 'regionen', municipality: 'kommunen' };
/** Hvilket område som vises, i én setning, så det aldri er tvil om hvorfor et sted er med. */
export function areaText(a) {
  if (!a) return '';
  if (a.kind === 'club') return `Viser startstedene innen ${a.km} km fra ${a.name || 'hovedstarten til klubben din'}, der klubben din oftest flyr fra.`;
  if (a.kind === 'place') return `Viser startstedene innen ${a.km} km fra ${a.name || 'stedet du har valgt'}.`;
  if (a.kind === 'near' && a.point) return `Viser startstedene innen ${a.km} km fra punktet du valgte på kartet.`;
  if (a.kind === 'near') return `Viser startstedene innen ${a.km} km fra der du er.`;
  if (a.kind === 'all') return 'Viser alle startstedene.';
  if (KIND_WORD[a.kind]) return `Viser startstedene i ${a.name}${a.from === 'favorites' ? ', der flest av favorittene dine står' : ''}.`;
  return '';
}
/** Kort navn på området til knappen øverst: «Rundt klubben · 50 km», «Harstad», «Alle startsteder». */
export function areaShort(a) {
  if (!a || a.kind === 'none') return 'Velg område';
  if (a.kind === 'club') return `Rundt klubben · ${a.km} km`;
  if (a.kind === 'place') return `${a.name || 'Fast sted'} · ${a.km} km`;
  if (a.kind === 'near') return `${a.point ? 'Punkt på kartet' : 'Nær meg'} · ${a.km} km`;
  if (a.kind === 'all') return 'Alle startsteder';
  return a.name || 'Område';
}
/** Tømmer rutenettet, sammendraget og lista (ikke noe område valgt, eller ingen steder). */
function clearView() {
  $('#ol-list').replaceChildren(); $('.ol-days').replaceChildren(); $('#ol-grid tbody').replaceChildren();
  $('#ol-grid').hidden = true; $('#ol-key').hidden = true; $('#ol-sum').hidden = true; $('#ol-day-title').hidden = true;
  $('#ol-foot').textContent = ''; $('#ol-daytext').hidden = true;
}

function fillAreas(d) {
  const pick = $('#ol-area-pick'), a = d.area || {};
  const opt = (value, text) => { const o = el('option', null, text); o.value = value; return o; };
  const opts = [opt('none', 'Velg område …'),
    opt('auto', a.kind === 'club' ? `Rundt klubben${a.name ? ` (${a.name})` : ''}` : 'Rundt klubben (ellers favorittene)'),
    opt('all', 'Alle startsteder')];
  if (a.kind === 'near') opts.push(opt('near', a.point ? 'Punkt på kartet' : 'Nær meg'));
  const group = (label, list) => { if (!list.length) return; const g = el('optgroup'); g.label = label; g.append(...list); opts.push(g); };
  group('Fast sted', (d.areas?.places || []).map((x) => opt(`place:${x.station}`, x.name)));
  for (const k of ['counties', 'regions', 'municipalities']) group(KIND_LABEL[k], (d.areas?.[k] || []).map((x) => opt(`${KIND_OF[k]}:${x.name}`, `${x.name} (${x.count})`)));
  pick.replaceChildren(...opts);
  pick.value = a.kind === 'near' ? 'near' : a.kind === 'club' ? 'auto' : a.kind === 'place' ? `place:${a.station}`
    : a.kind === 'all' || a.kind === 'none' ? a.kind : `${a.kind}:${a.name}`;
  $('#ol-km').hidden = !RADIUS.has(a.kind);
  if (RADIUS.has(a.kind)) $('#ol-km').value = String(a.km);
  $('#ol-near').setAttribute('aria-pressed', String(a.kind === 'near' && !a.point));
}

function askPosition(auto = false) {
  if (!navigator.geolocation) { if (!auto) $('#ol-status').textContent = 'Nettleseren kan ikke gi posisjon.'; return; }
  $('#ol-near').classList.add('busy');
  navigator.geolocation.getCurrentPosition((p) => {
    $('#ol-near').classList.remove('busy');
    here = { lat: p.coords.latitude, lon: p.coords.longitude };
    store.set({ kind: 'near', km: Number($('#ol-km').value) || 50 });
    load();
  }, () => {
    $('#ol-near').classList.remove('busy');
    if (!auto) $('#ol-status').textContent = 'Fikk ikke posisjonen. Sjekk at nettleseren har lov, eller velg et område.';
    else { store.set(null, { local: true }); load(); }
  }, { maximumAge: 600e3, timeout: 15e3 });
}

// Spørringen som sist ble hentet (eller hentes nå). Synkroniseringen fra Konto henter bare på nytt når den endrer den.
let asked = null;
async function load({ ifChanged = false } = {}) {
  try {
    const choice = picked ? { kind: 'near', km: Number($('#ol-km').value) || 50 } : store.get();
    if (choice?.kind === 'near' && !here && !picked) { askPosition(true); return; }
    const q = areaQuery(choice, picked || here, favs());
    if (ifChanged && q === asked) return;
    asked = q;
    query = q.slice(q.indexOf('?') + 1);
    [data] = await Promise.all([get(q), loadModels()]);
    if (!data || !Array.isArray(data.sites)) { $('#ol-status').textContent = 'Flyværet er ikke regnet ut ennå. Det gjøres hver sjette time.'; return; }
    if (picked && data.area?.kind === 'near') data.area = { ...data.area, point: true };
    if (data.areas) fillAreas(data);
    $('#ol-area-note').textContent = areaText(data.area);
    $('#ol-area-label').textContent = areaShort(data.area);
    if (!$('#ol-map-box').hidden) updateAreaMap(data, picked);
    if (data.area?.kind === 'none') {
      $('#ol-status').textContent = 'Velg området du vil se flyværet for, eller trykk «Nær meg».';
      $('#ol-area-box').hidden = false; $('#ol-area-btn').setAttribute('aria-expanded', 'true');
      clearView();
      return;
    }
    if (!data.sites.length && RADIUS.has(data.area?.kind)) {
      $('#ol-status').textContent = 'Ingen startsteder med flyvær innenfor avstanden. Velg en større avstand eller et annet område.';
      clearView();
      return;
    }
    render();
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) { loginNote($('#ol-status'), 'flyværet'); return; }
    if (e instanceof HttpError && e.status === 403) { $('#ol-status').textContent = e.message; return; }
    retryNote($('#ol-status'), e instanceof HttpError ? 'Flyværet kunne ikke hentes nå.' : 'Ingen forbindelse.', load);
  }
}

if (typeof document !== 'undefined' && document.querySelector('#ol-list')) {
  if (TRIAL && !trialOpen()) $('#ol-status').textContent = 'Under utprøving. Rangeringen vises ikke før den er kontrollert mot målinger og offisielle varsler. Se varselet på stasjonssiden i mellomtiden.';
  else {
    $('#ol-area-pick').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === 'near') return;
      here = null; picked = null;
      const km = Number($('#ol-km').value) || 50;
      if (v === 'none' || v === 'auto') store.set(null);
      else if (v === 'all') store.set({ kind: 'all' });
      else if (v.startsWith('place:')) store.set({ kind: 'place', station: v.slice(6), km });
      else { const i = v.indexOf(':'); store.set({ kind: v.slice(0, i), name: v.slice(i + 1) }); }
      load();
    });
    $('#ol-near').addEventListener('click', () => { picked = null; askPosition(false); });
    const mapOn = { onPlace(p) { picked = null; here = null; store.set({ kind: 'place', station: p.station, km: Number($('#ol-km').value) || 50 }); load(); },
      onPoint(pt) { picked = pt; here = null; load(); } };
    $('#ol-map-btn').addEventListener('click', async () => {
      const box = $('#ol-map-box'), open = box.hidden;
      box.hidden = !open; $('#ol-map-help').hidden = !open; $('#ol-snap-row').hidden = !open;
      $('#ol-map-btn').setAttribute('aria-expanded', String(open));
      if (open) await showAreaMap(box, data, picked, mapOn);
      else { $('#ol-snap').hidden = true; $('#ol-snap-btn').setAttribute('aria-expanded', 'false'); }
    });
    // Del kartet som bilde: områdeteksten som tittel og tiden det ble laget, så mottakeren vet hvor gammelt det er
    $('#ol-snap-btn').addEventListener('click', async () => {
      const p = $('#ol-snap'), show = p.hidden;
      p.hidden = !show;
      $('#ol-snap-btn').setAttribute('aria-expanded', String(show));
      if (!show) return;
      const now = new Date().toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' kl.');
      await shareAreaMap(p, { title: 'Flyvær de neste dagene', sub: `${(data && areaText(data.area)) || ''} Laget ${now}.`.trim() });
    });
    $('#ol-km').addEventListener('change', () => {
      const km = Number($('#ol-km').value), c = store.get(), shown = data?.area?.kind;
      if (picked) { load(); return; }
      if (c?.kind === 'near' || c?.kind === 'place') store.set({ ...c, km });
      else if (!c && shown === 'club') store.set({ kind: 'club', km });
      else if (c?.kind === 'club') store.set(km === 50 ? null : { kind: 'club', km });
      else return;
      load();
    });
    toggle($('#ol-area-btn'), $('#ol-area-box'));
    toggle($('#ol-alert-btn'), $('#ol-alert'));
    toggle($('#ol-learn-btn'), $('#ol-learn'));
    load();
    // Varselet kvelden før ligger bak bjella, som vises når det kan brukes, og sier «På» når det er slått på
    $('#ol-alert-btn').hidden = true;
    setupAlert({ onMe: setCanLearn, onReady: () => { $('#ol-alert-btn').hidden = false; },
      onState: (on) => { $('.ol-bell-on').hidden = !on; $('#ol-alert-btn').setAttribute('aria-label', on ? 'Varsel kvelden før (på)' : 'Varsel kvelden før'); } });
    startSync((keys) => { if (keys.includes('fitAlert')) alertChanged(); if (keys.includes('flyvaerArea')) here = null; if (keys.some((k) => k !== 'fitAlert')) load({ ifChanged: true }); });
    // «I dag» og dataene regnes på nytt når fanen blir aktiv igjen, f.eks. etter midnatt
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && data) load(); });
  }
}
