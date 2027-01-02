// Stasjonskortet, den kompakte raden og retningsringen. Brukes av lista, kartet og stasjonssiden.

import { el, svgEl, num, ageText, credit, QUALITY_TEXT, batteryInfo } from './lib.js';
import { camButton, camRestore, cameraStrip } from './camera.js';
import { LEVELS, windLevel, gustiness, compass, sectorMatch, parseSectors, SECTOR_TEXT, SECTOR_SYMBOL, windTrend, SITES, SOURCES, sourceOf, freshness, doubtful, sourceKind, SOURCE_TAG, cadenceText, sensorText, compareSensors, sensorName, siteKind, siteLabel, placeText, stationHref, stationNo, sourceStationId, countyOf } from './wind.js';

export const kmText = (km) => (km == null ? null : km < 10 ? `${num(km)} km` : `${Math.round(km)} km`);

/** Retningspil i en ring. Pila peker dit vinden blåser; sektorene som passer stedet er tegnet i ringen. */
export function dirDial(deg, sectors, match, { ticks = true } = {}) {
  const svg = svgEl('svg', { viewBox: '0 0 100 100', class: `dial${match ? ' m-' + match : ''}`, 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: 50, cy: 50, r: 42, class: 'ring' }));
  const pt = (a, r) => [50 + r * Math.sin((a * Math.PI) / 180), 50 - r * Math.cos((a * Math.PI) / 180)];
  for (const s of parseSectors(sectors)) {
    const span = ((s.to - s.from) % 360 + 360) % 360 || 360;
    const [x1, y1] = pt(s.from, 42), [x2, y2] = pt(s.from + Math.min(span, 359.9), 42);
    svg.append(svgEl('path', { d: `M ${x1} ${y1} A 42 42 0 ${span > 180 ? 1 : 0} 1 ${x2} ${y2}`, class: `sector ${s.quality}` }));
  }
  if (ticks) {
    for (const [a, t] of [[0, 'N'], [90, 'Ø'], [180, 'S'], [270, 'V']]) {
      const [x, y] = pt(a, 31);
      const tx = svgEl('text', { x, y: y + 4, class: 'cardinal', 'text-anchor': 'middle' });
      tx.textContent = t; svg.append(tx);
    }
  }
  if (deg != null) {
    const g = svgEl('g', { transform: `rotate(${(deg + 180) % 360} 50 50)` });
    g.append(svgEl('path', { d: 'M 50 27 L 60 46 L 54 43.5 L 54 73 L 46 73 L 46 43.5 L 40 46 Z', class: 'arrow' }));
    svg.append(g);
  } else svg.append(svgEl('circle', { cx: 50, cy: 50, r: 4, class: 'calm-dot' }));
  return svg;
}

/** Liten graf for de siste timene, med vind og kast. */
export function sparkline(rows) {
  const W = 300, H = 56;
  const pts = rows.filter((r) => r.wind_ms != null);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  if (pts.length < 2) return svg;
  const t0 = Date.parse(pts[0].time), t1 = Math.max(Date.parse(pts[pts.length - 1].time), t0 + 1);
  const top = Math.max(6, ...rows.map((r) => r.gust_ms ?? r.wind_ms ?? 0)) * 1.1;
  const x = (r) => ((Date.parse(r.time) - t0) / (t1 - t0)) * W;
  const y = (v) => H - 2 - (v / top) * (H - 4);
  const line = (key) => rows.filter((r) => r[key] != null).map((r) => `${x(r).toFixed(1)},${y(r[key]).toFixed(1)}`).join(' ');
  const w = line('wind_ms');
  svg.append(svgEl('polygon', { points: `0,${H} ${w} ${W},${H}`, class: 'area' }));
  const g = line('gust_ms');
  if (g) svg.append(svgEl('polyline', { points: g, class: 'gust' }));
  svg.append(svgEl('polyline', { points: w, class: 'wind' }));
  return svg;
}

function trendText(rows) {
  const d = windTrend(rows, 60);
  if (d == null) return null;
  if (Math.abs(d) < 0.5) return '→ stabil siste time';
  return `${d > 0 ? '↑ økt' : '↓ avtatt'} ${num(Math.abs(d))} m/s siste time`;
}

/** Linja med høyde, beliggenhet, avstand og område, i små versaler som i Flylogg. Kilden står i merket foran. */
function metaLine(s, km, { area = true } = {}) {
  // Hver del i eget element, så beliggenheten kan skjules på smal skjerm og høyden alltid står
  const parts = [[s.elevation_m != null ? `${Math.round(s.elevation_m)} moh` : null, 'm-elev'],
    [kmText(km), 'm-km'], [area ? s.area || placeText(s) : null, 'm-area']].filter(([t]) => t);
  return parts.map(([t, c], i) => el('span', c, i ? ` · ${t}` : t));
}

/**
 * Merket for hva stasjonen er og hvor den står: form og tekst, ikke farge (fargen viser vindstyrke). Leverandøren og
 * eieren står i forklaringen og som lenke ved tallene.
 */
export function sourceTag(s) {
  const k = siteKind(s);
  const t = el('span', `src st-${k}`, null, el('span', 'src-shape'), el('span', null, siteLabel(s)));
  const by = [`målinger fra ${SOURCES[sourceOf(s)] || 'annen kilde'}`, s.owner?.name ? `eies av ${s.owner.name}` : null, cadenceText(s)].filter(Boolean).join(', ');
  t.title = `${siteLabel(s)}: ${by}`;
  return t;
}

/** Pila er grønn bare når vinden både står rett inn og har et passe nivå. Samme regel i kort, rad og kart. */
export const dirState = (match, level) => (match === 'in' && (level === 'ok' || level === 'calm') ? 'in' : match === 'in' ? 'in-strong' : match);

/** «Bare deg»: stasjonen vises bare for eieren av siden, fordi den er privat. */
export function onlyYou(s) {
  if (s.visibility !== 'owner') return null;
  const t = el('span', 'only-you', 'Bare deg');
  t.title = 'Privat stasjon: bare du ser målingene her, fordi eieren av stasjonen ikke har sagt ja til at andre får se dem.';
  return t;
}

const meta = (s, km, opts) => el('span', 'meta', null, sourceTag(s), onlyYou(s), ...metaLine(s, km, opts));
/** Linja under navnet på kortet (merket, høyde, beliggenhet), også for det lille kortet på kartet på «I dag» (overlay.js). */
export const stationMeta = (s, opts) => meta(s, null, opts);

/** De viktigste merkene under tallene: temperatur, kvalitetsflagg og lavt batteri. Samme tekst som på kortet. */
export function quickFacts(s) {
  const o = s.latest;
  if (!o) return [];
  const out = [];
  if (o.temp_c != null) out.push(el('span', 'chip', `${num(o.temp_c)} °C`));
  for (const q of o.quality || []) out.push(el('span', 'chip flag', `⚠ ${QUALITY_TEXT[q] || q}`));
  const bat = batteryInfo(s);
  if (bat?.low) out.push(el('span', 'chip flag', `⚠ Batteri ${bat.text} (lavt)`));
  return out;
}

/**
 * Alle målerne på samme sted, hver på sin linje med eget navn (fra databasen), vind, kast, retning og alder, og et
 * varsel når de spriker. Hovedmåleren står først.
 */
function alsoBlock(s, cls = 'also', ctx = null, lines = true) {
  if (!s.also?.length) return null;
  const box = el('div', cls);
  const base = s.placeName || s.name;
  for (const o of lines ? [s, ...s.also] : []) {
    const l = o.latest;
    const fresh = freshness(o) === 'fresh';
    const line = el('p', `also-line${o === s ? ' main' : ''}`, null,
      el('span', 'also-name', sensorName(o, base)),
      el('strong', 'also-v', l ? `${num(l.wind_ms)}` : '–'), el('span', 'k', l ? ' m/s' : ''),
      el('span', 'k', l ? ` · kast ${num(l.gust_ms)}${l.dir_deg != null ? ` · ${compass(l.dir_deg)}` : ''} · ${fresh ? '' : '⚠ '}${ageText(l.time)}` : ' · ingen målinger'));
    if (o !== s) {
      const go = el('a', 'also-go', 'Grafer');
      go.href = stationHref(o);
      line.append(' · ', go);
      // Hver måler har egen stjerne: et sted som står i et kort, vises ikke igjen lenger ned, så stjerna må være her
      if (ctx?.toggleFav) line.append(starButton(o, ctx));
    }
    box.append(line);
  }
  for (const o of s.also) {
    const diff = compareSensors(s, o);
    if (diff) box.append(el('p', 'also-warn', `⚠ ${diff}`));
  }
  return box.childElementCount ? box : null;
}

export function starButton(s, ctx) {
  const fav = ctx.isFav(s.id);
  const star = el('button', 'star', null);
  star.type = 'button';
  star.append(svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }));
  star.firstChild.append(svgEl('path', { d: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z' }));
  star.setAttribute('aria-pressed', String(fav));
  star.setAttribute('aria-label', fav ? `Fjern ${s.name} fra favoritter` : `Legg ${s.name} til favoritter`);
  star.addEventListener('click', (e) => { e.stopPropagation(); ctx.toggleFav(s.id); });
  return star;
}

/** Ett kort for en stasjon. Navnet er lenken til stasjonssiden, og hele kortet er trykkflate. */
export function card(s, ctx, { big = false, link = true, compact = false, mates = true } = {}) {
  const o = s.latest;
  const fr = freshness(s);
  const stale = fr !== 'fresh';
  // Med fastlåst måler eller ising får tallene ingen farge og ingen sektor, så de ikke leses som flybart
  const doubt = doubtful(s);
  const level = o && !stale && !doubt ? windLevel(o.wind_ms, o.gust_ms) : null;
  const match = o && !stale && !doubt ? sectorMatch(o.dir_deg, s.sectors) : null;
  const art = el('article', `card hn-card${big ? '' : ' hn-glow'}${level ? ' lvl-' + level : ''}${stale || doubt ? ' stale' : ''}${big ? ' big' : ''}${compact ? ' compact' : ''}`);
  art.dataset.id = s.id;

  const head = el('div', 'card-head');
  const title = el(link ? 'a' : 'div', 'card-title', null, el(big ? 'h1' : 'h3', 'name', s.name), meta(s, ctx.km(s)));
  if (link) title.href = stationHref(s);
  head.append(title, (big ? null : camButton(s, art)) || '', starButton(s, ctx));
  art.append(head);

  const ageEl = el('p', `age${fr === 'old' && o ? ' old' : stale ? ' old' : ''}`);
  if (o) {
    const a = ageText(o.time);
    ageEl.append(el('span', null, stale ? `⚠ Gammel måling, ${a === 'nå' ? 'nå' : a}` : a === 'nå' ? 'Målt nå nettopp' : `Målt for ${a} siden`));
    const cad = cadenceText(s);
    if (s.also?.length || cad) ageEl.append(el('span', 'sep', ' · '), el('span', null, [s.also?.length ? sensorText(s) : null, cad].filter(Boolean).join(', ')));
    ageEl.title = new Date(o.time).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' });
  } else ageEl.append(el('span', null, 'Ingen målinger ennå'));
  // Kilden står ved tallene, med lenke til stasjonens egen side når den finnes
  if (s.credit || s.credit_url) ageEl.append(el('span', 'sep', ' · '), credit(s));
  art.append(ageEl);
  if (s.status) art.append(el('p', 'status-line', `⚠ ${s.status}`));
  if (s.alert && s.alert !== s.status) art.append(el('p', 'status-line', `⚠ ${s.alert}`));
  if (!o) { if (big) art.append(cameraStrip(s) || ''); return art; }

  const body = el('div', 'card-body');
  const wind = el('div', 'wind-box');
  wind.append(
    el('p', 'wind-now', null, el('span', 'v', num(o.wind_ms)), el('span', 'u', 'm/s')),
    el('p', 'gust', null, el('span', 'k', 'Kast '), el('strong', null, num(o.gust_ms)),
      o.wind_min_ms != null ? el('span', 'k', ` · lav ${num(o.wind_min_ms)}`) : null, el('span', 'k', ' m/s')),
  );
  if (level) wind.append(el('p', `lvl lvl-${level}`, `${LEVELS[level].symbol} ${LEVELS[level].label}`));
  body.append(wind);

  const dir = el('div', 'dir-box');
  // Grønn pil bare når vinden både står rett inn og har et passe nivå
  dir.append(dirDial(o.wind_ms === 0 && o.gust_ms === 0 ? null : o.dir_deg, s.sectors, dirState(match, level)));
  dir.append(el('p', 'dir-text', o.dir_deg == null || (o.wind_ms === 0 && o.gust_ms === 0) ? (o.wind_ms === 0 ? 'Stille' : 'Retning –') : `Fra ${compass(o.dir_deg)} ${Math.round(o.dir_deg)}°`));
  // Rett inn, men for sterkt: ikke grønt, så et raskt blikk ikke leser «flybart»
  const strong = match === 'in' && (level === 'warn' || level === 'bad');
  if (match) dir.append(el('p', `match m-${strong ? 'in-strong' : match}`, strong ? `${SECTOR_SYMBOL.in} Rett inn, men sterk` : `${SECTOR_SYMBOL[match]} ${SECTOR_TEXT[match]}`));
  body.append(dir);
  art.append(body);

  // mates: false når målerne på stedet alt står som faner over kortet (arket på kartet): bare avvikene mellom dem
  art.append(alsoBlock(s, 'also', ctx, mates) || '');
  if (compact) return art;
  const facts = [];
  const gu = gustiness(o.wind_ms, o.gust_ms);
  if (gu) facts.push(el('span', `chip g-${gu.key}`, gu.label));
  if (o.temp_c != null) facts.push(el('span', 'chip', `${num(o.temp_c)} °C`));
  if (o.cloudbase_m != null) facts.push(el('span', 'chip', `Skybase ${Math.round(o.cloudbase_m)} moh`));
  if (big) {
    if (o.dewpoint_c != null) facts.push(el('span', 'chip', `Duggpunkt ${num(o.dewpoint_c)} °C`));
    if (o.rh_pct != null) facts.push(el('span', 'chip', `Fukt ${num(o.rh_pct, 0)} %`));
    if (o.pressure_hpa != null) facts.push(el('span', 'chip', `${num(o.pressure_hpa, 0)} hPa`));
  }
  if (big && s.visibility === 'owner') facts.push(el('span', 'chip', 'Bare deg: privat stasjon, andre ser den ikke'));
  // Eieren (bare når den er offentlig oppgitt), med lenke når den finnes og er https
  // På stasjonssiden: ID-en, og hvor stasjonen står (by/sted, kommune, fylke)
  if (big) {
    const where = [placeText(s), countyOf(s)].filter(Boolean).join(', ');
    if (where) facts.push(el('span', 'chip', where));
    const no = stationNo(s), src = sourceStationId(s);
    if (no) facts.push(el('span', 'chip chip-id', `Stasjon ${no}`));
    if (src) facts.push(el('span', 'chip chip-id', `Kildens id ${src}`));
  }
  if (big && s.owner?.name) {
    const c = el('span', 'chip', 'Eies av ');
    if (/^https:\/\//.test(s.owner.url || '')) { const a = el('a', null, s.owner.name); a.href = s.owner.url; a.rel = 'noopener noreferrer'; a.target = '_blank'; c.append(a); }
    else c.append(s.owner.name);
    facts.push(c);
  }
  // Batteriet: alltid når det er lavt, ellers på stasjonssiden
  const bat = batteryInfo(s);
  if (bat && (big || bat.low)) facts.push(el('span', `chip${bat.low ? ' flag' : ''}`, `${bat.low ? '⚠ ' : ''}Batteri ${bat.text}${bat.sleep ? ' (dvale)' : bat.low ? ' (lavt)' : ''}`));
  for (const q of o.quality || []) facts.push(el('span', 'chip flag', `⚠ ${QUALITY_TEXT[q] || q}`));
  if (facts.length) art.append(el('p', 'facts', null, ...facts));

  if (big) art.append(cameraStrip(s) || '');

  const rows = ctx.spark?.(s.id);
  if (rows && rows.length > 1 && !big) {
    const t = trendText(rows);
    art.append(el('div', 'spark-wrap', null, sparkline(rows), el('p', 'spark-label', `Siste 3 timer${t ? ' · ' + t : ''}`)));
  }
  return art;
}

/** Kompakt rad for lista over alle stasjoner: nivå, navn, vind og kast, retning og alder. */
export function row(s, ctx, { area = false, placeName = null } = {}) {
  const o = s.latest;
  const fr = freshness(s);
  const stale = fr !== 'fresh';
  const doubt = doubtful(s);
  const level = o && !stale && !doubt ? windLevel(o.wind_ms, o.gust_ms) : null;
  const match = o && !stale && !doubt ? sectorMatch(o.dir_deg, s.sectors) : null;
  const li = el('li', `row${level ? ' lvl-' + level : ''}${stale || doubt ? ' stale' : ''}`);
  li.dataset.id = s.id;
  const a = el('a', 'row-main');
  a.href = stationHref(s);
  const calm = o && o.wind_ms === 0 && o.gust_ms === 0;
  const dir = el('span', 'row-dir', null, dirDial(calm ? null : o?.dir_deg, s.sectors, dirState(match, level), { ticks: false }),
    el('span', 'row-dir-t', o?.dir_deg == null || calm ? '–' : compass(o.dir_deg)));
  a.append(
    el('span', 'row-lvl', level ? LEVELS[level].symbol : '–'),
    el('span', 'row-name', null, el('span', 'name', placeName ? sensorName(s, placeName) : s.name), meta(s, ctx.km(s), { area })),
    el('span', 'row-wind', null, el('strong', null, num(o?.wind_ms)), el('span', 'meta', `kast ${num(o?.gust_ms)}`)),
    dir,
  );
  const age = el('span', `row-age${stale || s.alert ? ' old' : ''}`, s.status ? `⚠ ${s.status}` : [o ? (stale ? `⚠ ${ageText(o.time)}` : ageText(o.time)) : 'Ingen målinger', s.alert ? `⚠ ${s.alert}` : null].filter(Boolean).join(' · '));
  a.append(age);
  if (cadenceText(s) === 'timeverdier' && !s.status) age.append(el('span', 'cad', ' · time'));
  li.append(a, el('span', 'row-act', null, camButton(s, li), starButton(s, ctx)));
  // Kilden med lenke til stasjonens side ved tallene på hver rad (noen kilder krever det)
  // Samme sted: gruppert står stedsnavnet over radene, ellers en kort merknad. Varsel når målerne spriker.
  if (s.also?.length) {
    const note = el('div', 'row-also');
    if (!placeName) note.append(el('p', 'also-line', `Samme sted som ${s.also.map((o) => o.name).join(', ')}`));
    if (!placeName) for (const o of s.also) { const d = compareSensors(s, o); if (d) note.append(el('p', 'also-warn', `⚠ ${d}`)); }
    if (note.childNodes.length) li.append(note);
  }
  if (s.credit || s.credit_url) li.append(el('span', 'row-credit', null, credit(s, { short: true })));
  camRestore(s, li);
  return li;
}

/**
 * Kort oversikt over én måler, for pekeren eller tastaturfokus på kartet: navn, type og kilde, snitt, kast og retning,
 * temperatur, alder og høyde, og en liten vindgraf når den er hentet. Ingen lenker, så den kan ligge over kartet.
 */
export function peek(s, rows) {
  const o = s.latest;
  const fr = freshness(s);
  const stale = fr !== 'fresh';
  const doubt = doubtful(s);
  const level = o && !stale && !doubt ? windLevel(o.wind_ms, o.gust_ms) : null;
  const box = el('div', `peek-one${level ? ' lvl-' + level : ''}${stale || doubt ? ' stale' : ''}`);
  box.append(el('p', 'peek-name', s.name),
    el('p', 'peek-meta', [siteLabel(s), SOURCES[sourceOf(s)] || null, s.elevation_m != null ? `${Math.round(s.elevation_m)} moh` : null].filter(Boolean).join(' · ')));
  if (!o) { box.append(el('p', 'peek-age', 'Ingen målinger ennå')); return box; }
  const calm = o.wind_ms === 0 && o.gust_ms === 0;
  box.append(el('p', 'peek-wind', null,
    el('span', 'peek-v', null, el('strong', null, num(o.wind_ms)), el('span', 'u', ' m/s')),
    el('span', 'k', `kast ${num(o.gust_ms)}`),
    o.dir_deg == null || calm ? null : el('span', 'k', `fra ${compass(o.dir_deg)} (${Math.round(o.dir_deg)}°)`),
    o.temp_c != null ? el('span', 'k', `${num(o.temp_c)} °C`) : null));
  const a = ageText(o.time);
  box.append(el('p', `peek-age${stale ? ' old' : ''}`, [stale ? `⚠ Gammel måling, ${a}` : a === 'nå' ? 'Målt nå nettopp' : `Målt for ${a} siden`,
    level ? `${LEVELS[level].symbol} ${LEVELS[level].label}` : null].filter(Boolean).join(' · ')));
  for (const t of [s.status, s.alert !== s.status ? s.alert : null]) if (t) box.append(el('p', 'peek-age old', `⚠ ${t}`));
  // Kilden slik den skal krediteres, også på kartet (noen kilder krever det ved videre publisering)
  if (s.credit) box.append(el('p', 'peek-age', s.credit));
  if (rows && rows.length > 1) box.append(el('div', 'peek-spark', null, sparkline(rows), el('p', 'spark-label', 'Siste 3 timer')));
  return box;
}
