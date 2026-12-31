// Dager som kan klaffe (GET /api/v1/klaff, en prøve regnet ut i varselmodulen, fc/src/klaff.js). Bare for eieren.
// Viser bare det API-et gir, og sier alltid hvor ofte dager med så høye poeng ble gode, og at en dag ingen fløy er
// ukjent. På flyværsiden viser den bare lenken hit når eieren er logget inn.

import { $, el, get, num, HttpError, takeoffHref, loginNote, retryNote } from './lib.js';

const dayName = (date, today) => {
  if (date === today) return 'I dag';
  const d = new Date(`${date}T12:00:00Z`), t = new Date(`${today}T12:00:00Z`);
  if ((d - t) / 864e5 === 1) return 'I morgen';
  return d.toLocaleDateString('nb-NO', { weekday: 'long', day: 'numeric', month: 'short' });
};
const short = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '–');
const auc = (v) => (v == null ? '–' : num(v, 2));

/** Hvor ofte dager med så høye poeng ble gode i prøven, i ord. */
export function bandText(band) {
  if (!band || !band.days) return 'For få dager med så høye poeng i prøven til å si hvor ofte det har truffet.';
  return `I prøven ble ${band.good} av ${band.days} dager med ${band.from} poeng eller mer gode (${pct(band.good, band.days)}). Noen fløy ${band.flown} av dem.`;
}

/** Én dag for et sted: poeng, hvor ofte det har truffet, hva som trakk, og de mest like dagene noen fløy. */
export function dayRow(day, today) {
  const li = el('li', 'kl-day');
  const bar = el('span', 'ol-bar');
  bar.append(el('span', `ol-fill s${Math.round(day.score / 10)}`));
  const pulls = [
    day.up.length ? `trekker opp: ${day.up.map((u) => u.label).join(', ')}` : null,
    day.down.length ? `trekker ned: ${day.down.map((u) => u.label).join(', ')}` : null,
    day.thermal_top_m != null ? `termikktopp ${day.thermal_top_m} moh. i varselet` : null,
  ].filter(Boolean).join(' · ');
  const like = el('ul', 'kl-like');
  for (const s of day.similar) {
    like.append(el('li', null, `${short(s.date)}: ${s.pilots} ${s.pilots === 1 ? 'pilot' : 'piloter'}${s.km != null ? `, lengste ${num(s.km, 0)} km` : ''}${s.top_m != null ? `, topp ${num(s.top_m, 0)} moh.` : ''}${s.good ? ' (god dag)' : ''}`));
  }
  li.append(el('div', 'ol-head', null, el('span', 'kl-when', dayName(day.date, today)), el('span', 'ol-score', `${day.score}`)), bar,
    el('p', 'ol-facts', pulls || 'Ingen felt skiller seg ut.'),
    el('p', 'quiet ol-agree', bandText(day.band)),
    day.similar.length ? el('p', 'quiet ol-agree', 'Mest like dager noen fløy:') : null, day.similar.length ? like : null);
  return li;
}

/** Ett sted: dagene, eller hvorfor det ikke finnes poeng, og hvordan prøven gikk. */
export function siteBlock(site, today) {
  const li = el('li', 'ol-row');
  // Stedet er et startsted i Flylogg (start_id hos kilden), så navnet lenker til stedssiden der
  const name = /^\d{1,9}$/.test(String(site.id ?? '')) ? el('a', 'ol-name', site.name || site.id) : el('span', 'ol-name', site.name || site.id);
  if (name.tagName === 'A') name.href = takeoffHref(`fl-${site.id}`);
  li.append(el('div', 'ol-head', null, name));
  if (!site.ready) {
    const h = site.history;
    li.append(el('p', 'quiet ol-agree', `Ingen poeng ennå: ${site.reason}.${h ? ` Historikken har ${h.days} dager, ${h.flown} med turer og ${h.good} gode, i ${h.seasons} sesonger. Det trengs minst 15 gode dager i to sesonger.` : ''}`));
    return li;
  }
  const days = el('ol', 'kl-days');
  days.append(...site.days.map((d) => dayRow(d, today)));
  if (!site.days.length) days.append(el('li', 'quiet', 'Ingen varsel for de neste dagene (bare april–september).'));
  const t = site.test, h = site.history, c = site.check;
  const seasons = Object.entries(t.per_season).map(([y, v]) => `${y}: ${auc(v)}`).join(', ');
  li.append(days,
    el('p', 'quiet ol-agree', `Prøven, på sesonger modellen ikke lærte av: skiller gode dager fra resten med ${auc(t.auc_good)} (0,5 er tilfeldig, 1 er perfekt; per sesong ${seasons}). De 20 % høyest rangerte dagene fanget ${t.top20_good} av ${h.good} gode. Blant dagene noen fløy, skiller den bare ${auc(t.auc_among_flown)}.`),
    el('p', 'quiet ol-agree', c.days ? `Etterkontrollen: ${c.high} av ${c.days} dager hadde 60 poeng eller mer dagen før. Noen fløy ${c.high_flown} av dem, og ${c.high_good} ble gode.` : 'Etterkontrollen har ingen dager ennå.'));
  return li;
}

export function render(data, today = new Date().toISOString().slice(0, 10)) {
  $('#kl-list').replaceChildren(...data.sites.map((s) => siteBlock(s, today)));
  $('#kl-status').textContent = data.sites.length ? '' : 'Ingen startsteder ennå. De kommer fra Flylogg.';
  $('#kl-foot').textContent = `Poengene (0–100) er hvor stor del av dagene i historikken (april–september fra 2020) som lignet mindre på en god dag. En god dag er minst én tur på ${data.good_day.km} km eller en termikktopp minst ${data.good_day.above_takeoff_m} m over startstedet. Dager ingen fløy, telles som ikke gode i læringen fordi vi ikke vet, så poengene sier mer om «flybart» enn om «best». ${data.source ? `Kilde: ${data.source}. ` : ''}Regnet ut ${new Date(data.generated).toLocaleString('nb-NO', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.`;
}

async function load() {
  try {
    render(await get('api/v1/klaff'));
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) { loginNote($('#kl-status'), 'siden'); return; }
    if (e instanceof HttpError && (e.status === 403 || e.status === 404)) { $('#kl-status').textContent = e.status === 403 ? e.message : 'Siden er bare for eieren.'; return; }
    retryNote($('#kl-status'), e instanceof HttpError ? 'Dagene kunne ikke hentes nå.' : 'Ingen forbindelse.', load);
  }
}

if (typeof document !== 'undefined') {
  if (document.querySelector('#kl-list')) load();
  const link = document.querySelector('#klaff-link');
  if (link) get('api/me').then((m) => { link.hidden = !m.owner; }).catch(() => {});
}
