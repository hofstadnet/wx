// Flyværet de neste dagene per startsted (GET /api/v1/outlook, regnet ut i varselmodulen, fc/src/outlook.js).
// Viser bare det API-et gir. Grunnlag for egen vurdering, ikke et klarsignal.

import { $, el, get, num, HttpError } from './lib.js';
import { compass } from './wind.js';
import { loadModels, modelLabel, modelInfo } from './models.js';

const REASON = { wind: 'for mye vind', gust: 'kast', rain: 'nedbør', base: 'lav skybase', dir: 'vind utenfor sektoren', unknown: 'varselet mangler kast, nedbør eller skybase', dark: 'ingen timer med dagslys', past: 'timene med dagslys har vært' };
const dayName = (date, today) => {
  const d = new Date(`${date}T12:00:00Z`);
  if (today === date) return 'I dag';
  const t = new Date(`${today}T12:00:00Z`);
  if ((d - t) / 864e5 === 1) return 'I morgen';
  return d.toLocaleDateString('nb-NO', { weekday: 'long', day: 'numeric', month: 'short' });
};
const pad = (h) => String(h).padStart(2, '0');

let data = null, chosen = null;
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
  link.href = `/termikk.html#${encodeURIComponent(site.station)}`;
  return [el('p', 'ol-thermal', `${bits.join(' · ')} (${modelLabel(t.model)}) `, link)];
}

/** Én rad: navn, andelen timer innenfor grensene, timene, vind og enighet, eller hva som stopper. Nøytral farge. */
export function siteRow(site, day) {
  const li = el('li', 'ol-row');
  const a = el('a', 'ol-name', site.name || site.station);
  a.href = `/#/stasjon/${encodeURIComponent(site.station)}`;
  if (day.score == null) {
    li.append(el('div', 'ol-head', null, a, el('span', 'ol-score quiet', '–')), el('p', 'quiet ol-agree', REASON[day.reason] || 'ingen timer å vurdere'));
    return li;
  }
  const bar = el('span', 'ol-bar');
  bar.append(el('span', `ol-fill s${Math.round(day.score / 10)}`));
  const facts = [];
  if (day.best) facts.push(`innenfor grensene kl. ${pad(day.best[0] - 1)}–${pad(day.best[1])}`);
  if (day.wind_ms) facts.push(`vind ${num(day.wind_ms[0])}–${num(day.wind_ms[2])} m/s${day.dir_deg != null ? ` fra ${compass(day.dir_deg)}` : ''}`);
  if (day.gust_max_ms != null) facts.push(`kast opptil ${num(day.gust_max_ms)} i minst én modell`);
  const split = day.agree * 2 < day.models;
  const names = (day.yes || []).map((m) => modelLabel(m)).join(', ');
  const agree = `${day.agree} av ${day.models} modeller har minst tre timer innenfor grensene${names ? ` (${names})` : ''}${split && day.agree ? ' · modellene er uenige' : ''}`;
  li.append(el('div', 'ol-head', null, a, el('span', 'ol-score', `${day.score} %`)), bar,
    ...thermalLine(site, day),
    el('p', 'ol-facts', facts.join(' · ')),
    el('p', 'quiet ol-agree', `${agree} · ${day.hours_n} timer med dagslys vurdert${day.reason ? ` · stopper oftest: ${REASON[day.reason] || day.reason}` : ''}${day.corrected ? ' · gjort strengere for kjent feil her' : ''}`));
  return li;
}

/** «fra A, B og C via <kreditering>», fra modellene i API-et. */
export function fromText(info = modelInfo()) {
  const names = info.models.map((m) => m.label);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} og ${names.at(-1)}` : names[0] || 'værmodellene';
  return `fra ${list}${info.credit ? ` via ${info.credit}` : ''}`;
}

function render() {
  const days = [...new Set(data.sites.flatMap((s) => s.days.map((d) => d.date)))].sort();
  const today = data.sites.flatMap((s) => s.days).find((d) => d.today)?.date || days[0];
  if (!chosen || !days.includes(chosen)) chosen = days[0];
  $('.ol-days').replaceChildren(...days.map((d) => {
    const b = el('button', null, dayName(d, today));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(d === chosen));
    b.addEventListener('click', () => { chosen = d; render(); });
    return b;
  }));
  const rows = data.sites.map((s) => ({ s, d: s.days.find((x) => x.date === chosen) })).filter((x) => x.d)
    .sort((a, b) => (b.d.score ?? -1) - (a.d.score ?? -1) || b.d.agree - a.d.agree || String(a.s.name).localeCompare(String(b.s.name), 'nb'));
  $('#ol-list').replaceChildren(...rows.map((x) => siteRow(x.s, x.d)));
  const l = data.limits || {};
  $('#ol-foot').textContent = `Innenfor grensene: hele timen i dagslys, vind fra en flybar sektor (gul teller halvt), høyst ${l.WIND_MAX} m/s, kast høyst ${l.GUST_MAX} m/s og høyst ${l.GUST_SPREAD} over snittet, ikke nedbør, og skybase minst ${l.BASE_MARGIN} m over startstedet. Mangler varselet noe av dette, teller timen som utenfor. Tallet er snittet av andelen slike timer i hver modell. Vind i høyden, byger, ustabilitet og ising er ikke med. Regnet ut ${new Date(data.generated).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' })} ${fromText()}.`;
  $('#ol-status').textContent = rows.length ? '' : 'Ingen startsteder med sektorer har varsel for denne dagen.';
}

async function load() {
  try {
    [data] = await Promise.all([get('/api/v1/outlook'), loadModels()]);
    if (!data || !Array.isArray(data.sites)) { $('#ol-status').textContent = 'Flyværet er ikke regnet ut ennå. Det gjøres hver sjette time.'; return; }
    render();
  } catch (e) {
    $('#ol-status').textContent = e instanceof HttpError && (e.status === 401 || e.status === 403) ? 'Logg inn på forsiden for å se flyværet.'
      : e instanceof HttpError ? 'Flyværet kunne ikke hentes nå. Prøv igjen litt senere.' : 'Ingen forbindelse.';
  }
}

if (typeof document !== 'undefined' && document.querySelector('#ol-list')) {
  if (TRIAL && !trialOpen()) $('#ol-status').textContent = 'Under utprøving. Rangeringen vises ikke før den er kontrollert mot målinger og offisielle varsler. Se varselet på stasjonssiden i mellomtiden.';
  else load();
}
