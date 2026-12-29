// Driftsstatus for eieren (GET /api/admin/status, src/status.js). Bare tall om systemet: jobber, kilder per format,
// svartider og feil, størrelse og sikkerhetskopi. Kildene vises med id fra databasen, aldri adressen.

import { $, el, num, svgEl, ageText, get, send, HttpError, ownSiteOnly } from './lib.js';

// Driften for alle delene står i Status › Avansert: under den samlede siden /status/ der, ellers status.<domene>
{
  const a = $('#st-all');
  if (a) a.href = /^\/vaeret\//.test(location.pathname) ? '../status/#/avansert'
    : /^wx\./.test(location.hostname) ? `https://${location.hostname.replace(/^wx\./, 'status.')}/#/avansert` : '#';
}

const JOB_TEXT = {
  harvest: 'Innsamling fra kildene', model: 'Modellvær', rollup: 'Timeverdier', health: 'Kontroll av stasjonene og varsel',
  fresh: 'Måling av ferske kilder', backup: 'Sikkerhetskopi', backfill: 'Historikk bakover',
  'backfill-archive': 'Historikk bakover, arkiv', discover: 'Nye åpne stasjoner', thin: 'Tynning av gamle målinger',
  measure: 'Måling av størrelse', elevation: 'Høyde for nye stasjoner', report: 'Sending til den felles statussiden',
};
const STATE = {
  ok: ['I orden', 'ok'], never: ['Ikke kjørt ennå', 'calm'], failed: ['Feilet', 'bad'], late: ['For lenge siden', 'warn'],
  running: ['Pågår', 'calm'], burning: ['Mange feil', 'bad'], low: ['For få ferske', 'bad'],
};
const SLO_TEXT = {
  availability: ['Tilgjengelighet', 'Kall til API-et uten feil på serveren'],
  latency: ['Svartid', 'Kall som svarer raskt nok'],
  freshness: ['Ferske kilder', 'Påslåtte kilder med nye målinger, målt hver time'],
};

const ago = (t) => (t ? ageText(new Date(t * 1000).toISOString()) : '–');
const pct = (v, d = 2) => (v == null ? '–' : `${num(v * 100, d)} %`);
const int = (v) => (v == null ? '–' : Number(v).toLocaleString('nb-NO'));
const bytes = (b) => (b == null ? '–' : b >= 1e9 ? `${num(b / 1e9, 2)} GB` : `${num(b / 1e6, 1)} MB`);

/** Merke med tilstanden: ikon og tekst, aldri bare farge. */
function badge(state) {
  const [text, kind] = STATE[state] || [state, 'calm'];
  return el('span', `st-badge st-${kind}`, `${kind === 'ok' ? '✓' : kind === 'bad' ? '✕' : kind === 'warn' ? '!' : '•'} ${text}`);
}

function table(head, rows) {
  const t = el('table');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', null, h));
  t.append(el('thead', null, null, tr));
  const body = el('tbody');
  for (const r of rows) {
    const row = el('tr');
    for (const c of r) row.append(c instanceof Node ? el('td', null, null, c) : el('td', null, c == null ? '–' : String(c)));
    body.append(row);
  }
  t.append(body);
  return t;
}

/** Søyler per dag for én verdi, med verdien som tooltip og dagene under. Tallene står også i tabellen. */
function bars(rows, value, { label, fmt = int, warn } = {}) {
  const W = 640, H = 120, pad = 18, l = rows.slice(-30);
  const max = Math.max(1, ...l.map(value));
  const w = (W - 2) / Math.max(l.length, 1);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H + pad}`, role: 'img', 'aria-label': label, class: 'st-bars' });
  svg.append(svgEl('line', { x1: 0, x2: W, y1: H, y2: H, class: 'st-axis' }));
  l.forEach((d, i) => {
    const v = value(d), h = Math.max(v ? 2 : 0, (v / max) * (H - 8));
    const g = svgEl('g');
    const r = svgEl('rect', { x: i * w + 1, y: H - h, width: Math.max(1, w - 2), height: h, rx: Math.min(4, w / 4), class: warn?.(d) ? 'st-bar st-bar-bad' : 'st-bar' });
    const hit = svgEl('rect', { x: i * w, y: 0, width: w, height: H, class: 'st-hit' });
    const tip = svgEl('title');
    tip.textContent = `${d.day}: ${fmt(v)}${warn?.(d) ? ` · ${warn(d)}` : ''}`;
    g.append(r, hit, tip);
    svg.append(g);
  });
  const first = l[0]?.day, last = l[l.length - 1]?.day;
  if (first) {
    const a = svgEl('text', { x: 0, y: H + pad - 4, class: 'st-tick' }); a.textContent = first.slice(5);
    const b = svgEl('text', { x: W, y: H + pad - 4, class: 'st-tick', 'text-anchor': 'end' }); b.textContent = last.slice(5);
    svg.append(a, b);
  }
  const box = el('figure', 'st-chart', null, el('figcaption', null, `${label} · høyest ${fmt(max)}`));
  box.append(svg);
  return box;
}

function link(href, text) {
  const a = el('a', null, text);
  a.href = href;
  return a;
}

function tile(title, value, sub, state) {
  const t = el('div', 'st-tile');
  t.append(el('span', 'st-tile-t', title), el('strong', null, value));
  if (state) t.append(badge(state));
  if (sub) t.append(el('span', 'quiet', sub));
  return t;
}

function render(s) {
  const failing = s.jobs.filter((j) => j.state === 'failed' || j.state === 'late');
  const fresh = s.sources.formats.reduce((t, x) => t + x.fresh, 0), total = s.sources.formats.reduce((t, x) => t + x.total, 0);
  const avail = s.slo.find((x) => x.id === 'availability');
  $('#st-summary').replaceChildren(el('div', 'st-tiles', null,
    tile('Jobber', `${s.jobs.length - failing.length} av ${s.jobs.length}`, failing.length ? failing.map((j) => JOB_TEXT[j.id] || j.id).join(', ') : 'Alle går som de skal', failing.length ? 'failed' : 'ok'),
    tile('Ferske kilder nå', total ? `${fresh} av ${total}` : 'Ingen på', null, s.sources.state),
    tile('API-et i dag og i går', s.errors.api === 'ok' ? 'Få feil' : 'Mange feil', null, s.errors.api),
    tile('Tilgjengelighet 28 d', pct(avail?.value), avail?.n ? `${int(avail.n)} kall` : 'Ingen kall ennå'),
  ));

  $('#st-slo').replaceChildren(table(['Mål', 'Krav', 'Målt', 'Feilbudsjett igjen', 'Grunnlag'], s.slo.map((x) => {
    const [name, desc] = SLO_TEXT[x.id] || [x.id, ''];
    const n = el('span', null, null, el('strong', null, name), el('span', 'credit', x.id === 'latency' ? `${desc} (under ${num(s.slowMs / 1000, 1)} s)` : desc));
    const budget = x.budget == null ? '–' : el('span', `st-budget ${x.budget < 0 ? 'st-bad' : x.budget < 0.25 ? 'st-warn' : 'st-ok'}`, x.budget < 0 ? `Brutt (${pct(x.budget, 0)})` : pct(x.budget, 0));
    return [n, pct(x.target, 1), pct(x.value), budget, x.n ? `${int(x.n)} (${int(x.bad)} dårlige)` : 'Ingen data ennå'];
  })), el('p', 'quiet', 'Feilbudsjettet er hvor mye som kan gå galt før målet brytes. Under 0 er målet brutt.'));

  const src = [table(['Format', 'Påslått', 'Ferske', 'Andel'], s.sources.formats.map((x) => [x.format, x.total, x.fresh, pct(x.total ? x.fresh / x.total : null, 0)]))];
  if (s.sources.stopped.length) {
    src.push(el('h3', null, 'Stoppet'), table(['Kilde', 'Format', 'Siste måling'], s.sources.stopped.map((x) => [x.feed, x.format, x.since ? ago(x.since) : 'Aldri'])),
      el('p', 'quiet', null, link('stasjoner.html', 'Se og test kildene under Stasjoner og kilder')));
  } else if (total) src.push(el('p', 'quiet', 'Ingen kilder har stoppet.'));
  $('#st-sources').replaceChildren(...src);

  $('#st-jobs').replaceChildren(table(['Jobb', 'Tilstand', 'Sist kjørt', 'Sist i orden', 'Tid', 'Feil'], s.jobs.map((j) => [
    el('span', null, null, el('strong', null, JOB_TEXT[j.id] || j.id), el('span', 'credit', `${j.id} · varsel etter ${j.hours < 1 ? `${Math.round(j.hours * 60)} min` : `${j.hours} t`}`)),
    badge(j.state), ago(j.at), ago(j.ok), j.ms == null ? '–' : `${num(j.ms / 1000, 1)} s`, j.error ? `${j.error}${j.fails > 1 ? ` (${j.fails} på rad)` : ''}` : '',
  ])));

  const hd = s.harvest.days;
  $('#st-harvest').replaceChildren(
    hd.length ? bars(hd, (d) => d.new, { label: 'Hentinger med nye målinger per dag (rødt: over 5 % feil)', warn: (d) => (d.errors > 0.05 * d.n ? `${int(d.errors)} feil av ${int(d.n)}` : '') }) : el('p', 'quiet', 'Ingen hentinger ennå.'),
    el('h3', null, 'Siste 7 dager per format'),
    table(['Format', 'Hentinger', 'Nye', 'Uendret', 'Feil', 'Andel feil', 'Målinger'], s.harvest.week.map((x) => [x.format, int(x.n), int(x.new), int(x.same), int(x.errors), pct(x.n ? x.errors / x.n : null, 1), int(x.rows)])),
  );

  const tr = s.traffic;
  $('#st-api').replaceChildren(
    tr.length ? bars(tr, (d) => d.n, { label: 'Kall til API-et per dag (rødt: feil på serveren)', warn: (d) => (d.errors ? `${int(d.errors)} feil` : '') }) : el('p', 'quiet', 'Ingen kall ennå.'),
    table(['Del', 'Kall', 'Feil', 'Trege', 'Snitt', 'Lengste', 'Siste feil'], s.api.map((x) => [x.area, int(x.n), int(x.errors), int(x.slow), `${int(x.avg)} ms`, `${int(x.max)} ms`, x.lastError ? ago(x.lastError) : ''])),
  );

  const days = s.days, d = days[days.length - 1];
  $('#st-size').replaceChildren(...(d ? [
    el('div', 'st-tiles', null,
      tile('Databasen', bytes(d.dbBytes), 'D1 tillater 10 GB'),
      tile('Målinger', int(d.obs), `${int(d.obsDay)} siste døgn`),
      tile('Timeverdier', int(d.obsHour)),
      tile('Stasjoner', int(d.stations), `${int(d.stationsAll)} synlige for alle · ${int(d.feedsOn)} av ${int(d.feeds)} kilder på`)),
    days.length > 1 ? bars(days, (x) => x.dbBytes || 0, { label: 'Størrelsen på databasen', fmt: bytes }) : null,
    el('p', 'quiet', `Målt ${d.day}. Måles hver natt.`),
  ].filter(Boolean) : [el('p', 'quiet', 'Ikke målt ennå. Trykk «Mål størrelsen nå».')]));

  const b = s.backup;
  $('#st-backup').replaceChildren(b ? table(['Kopi', 'Tilstand', 'Startet', 'Deler', 'Rader'], [[b.date, badge(b.state), ago(b.started), int(b.parts), int(b.rows)]])
    : el('p', 'quiet', 'Ingen kopi ennå.'));
}

async function load() {
  $('#st-msg').textContent = 'Henter …';
  try {
    const s = await get('api/admin/status');
    $('#status').hidden = false;
    render(s);
    $('#st-msg').textContent = `Oppdatert ${new Date(s.at * 1000).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) {
    if (e instanceof HttpError && (e.status === 403 || e.status === 404)) { $('#denied').hidden = false; $('#st-msg').textContent = ''; return; }
    $('#st-msg').textContent = e.message;
  }
}

$('#st-reload').addEventListener('click', load);
$('#st-measure').addEventListener('click', async (ev) => {
  ev.target.disabled = true;
  try { await send('POST', 'api/admin/status', {}); await load(); } catch (e) { $('#st-msg').textContent = e.message; } finally { ev.target.disabled = false; }
});
if (!ownSiteOnly($('#denied'), 'status', 'Driftsstatusen')) load();
