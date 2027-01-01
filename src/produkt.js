// Været som del av den samlede siden (app.hofstad.net): meny, kort til «I dag» og søk, etter kontrakten i
// hofstadnet/app docs/produkt.md (schema/v1/produkt-*.json her). Bare tekst og tall; skallet bygger elementene selv.
//
// - Svarene bygger på stasjonslista for den som spør (synlighet og unntak per person, src/viewer.js) og grensene i
//   nivået (src/levels.js), så de aldri viser mer enn Været selv gjør.
// - Favorittene og området på Flyvær hentes alltid fra Konto (public/sync.js, src/index.js kontoPrefs), aldri fra
//   nettleseren, så en annen pilot på samme PC ikke får sine. Et valgt område går foran klubben og favorittene.
// - Ingen kildenavn: radene har bare stasjonens navn, som også vises i Været.

import { dateAllowed, limitsOf, osloDate, hasRight } from './levels.js';
import { distanceKm } from './api.js';

/** Radiusen rundt hovedstarten til klubben på kortet, som standardvalget på Flyvær. */
const CLUB_RADIUS_KM = 50; // NEAR_KM.default i src/outlookarea.js (ikke importert: den importerer api.js)

export const PRODUKT_VERSION = 1;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_FAV = 20;
// Grensene for målt vind nå: snittvind, kast og forskjellen mellom dem. Flyværet (fc/src/outlook.js LIMITS) tillater 6
// over snittet i varslet, fordi kastene i modellene ligger 4–6 m/s over snittet også på flydager (beslutning 0020)
export const LIMITS = { WIND_MAX: 6, GUST_MAX: 8, GUST_SPREAD: 3, WIND_BAD: 9, GUST_BAD: 12 };
// En måling eldre enn dette er ikke «nå»
export const FRESH_S = 3600;
export const HERO_FRESH_S = 30 * 60;
// Timene (norsk tid) toppkortet kan vises i, så det ikke sier «flybart» midt på natta
const HERO_HOURS = [8, 20];
const TZ = 'Europe/Oslo';

const COMPASS = ['N', 'NNØ', 'NØ', 'ØNØ', 'Ø', 'ØSØ', 'SØ', 'SSØ', 'S', 'SSV', 'SV', 'VSV', 'V', 'VNV', 'NV', 'NNV'];
const compass = (deg) => (deg == null ? '' : COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]);
const round = (v) => (v == null ? null : Math.round(v));
const href = (id) => `#/stasjon/${encodeURIComponent(id)}`;
const nameOf = (s) => s.name || s.id;

/** Favorittene fra ?fav=: gyldige id-er, uten like, høyst MAX_FAV. */
export function favList(param) {
  if (!param) return [];
  return [...new Set(String(param).split(',').map((s) => s.trim()).filter((s) => ID.test(s)))].slice(0, MAX_FAV);
}

/** Hvor godt retningen passer: 1 i grønn sektor, 0,5 i gul, 0 utenfor, null uten sektorer eller retning. */
export function sectorFit(dir, sectors) {
  if (dir == null || !Array.isArray(sectors) || !sectors.length) return null;
  let best = 0;
  for (const s of sectors) {
    const [from, to, q] = Array.isArray(s) ? s : [s?.from, s?.to, s?.quality];
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const a = ((from % 360) + 360) % 360, b = ((to % 360) + 360) % 360, x = ((dir % 360) + 360) % 360;
    if (a <= b ? x >= a && x <= b : x >= a || x <= b) best = Math.max(best, q === 'marginal' || q === 'yellow' ? 0.5 : 1);
  }
  return best;
}

// Varsler fra kontrollen (src/health.js) og kvalitetsflagg (src/quality.js) som gjør vindtallene usikre. Samme
// vurdering som stasjonsvisningen (doubtful i public/wind.js): fastlåst måler, ising, stoppet stasjon.
const DOUBT_ALERT = /fast|ising|ingen nye/i;
const DOUBT_FLAGS = ['icing', 'calm_cold'];
/** Om vindmålingen er tvilsom: varsel fra kontrollen, kvalitetsflagg på målingen eller feil hos kilden. */
export const doubtfulWind = (s) => DOUBT_ALERT.test(s?.alert || '') || !!s?.status
  || (s?.latest?.quality || []).some((q) => DOUBT_FLAGS.includes(q));

/**
 * Vinden nå på én stasjon: { value, tone, flyable }. tone etter styrke og sektor (ok, warn, bad, calm). flyable bare når
 * målingen er fersk, vind og kast er målt og innenfor grensene, retningen er rett inn i en grønn sektor, det ikke er
 * meldt nedbør, og ingen varsler gjør målingen tvilsom.
 */
export function windNow(s, now = Date.now()) {
  const o = s.latest;
  const age = o?.time ? (now - Date.parse(o.time)) / 1000 : Infinity;
  if (!o || o.wind_ms == null || !(age <= FRESH_S)) return { value: 'Ingen ferske målinger', short: 'ingen ferske', tone: 'calm', flyable: false };
  const w = o.wind_ms, g = o.gust_ms;
  const value = `${round(w)}${g != null ? ` (${round(g)})` : ''} m/s${o.dir_deg != null ? ` ${compass(o.dir_deg)}` : ''}`;
  // Kort form til radene på «I dag»: alltid vind (kast) retning, med – når kast mangler, og m/s i notatet på kortet
  const short = `${round(w)} (${g != null ? round(g) : '–'})${o.dir_deg != null ? ` ${compass(o.dir_deg)}` : ''}`;
  let strength = 'ok';
  if (w > LIMITS.WIND_BAD || (g != null && g > LIMITS.GUST_BAD)) strength = 'bad';
  else if (w > LIMITS.WIND_MAX || (g != null && (g > LIMITS.GUST_MAX || g - w > LIMITS.GUST_SPREAD))) strength = 'warn';
  const fit = sectorFit(o.dir_deg, s.sectors);
  let tone = strength;
  if (strength === 'ok') tone = fit == null ? 'calm' : fit === 1 ? 'ok' : fit === 0.5 ? 'warn' : 'bad';
  const dry = !(o.precip_mm > 0) && !(o.precip_1h_mm > 0);
  const doubt = doubtfulWind(s);
  // En tvilsom måling vises nøytralt: verken grønn eller rød, siden vi ikke vet hva vinden er
  if (doubt) tone = 'calm';
  return { value: doubt ? `${value} (usikker måling)` : value, short: doubt ? `~${short}` : short, tone, flyable: strength === 'ok' && fit === 1 && g != null && dry && !doubt && age <= HERO_FRESH_S };
}

const osloHour = (ms) => +new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms));

/** Menyen for Været. «Dager som kan klaffe» bare for eieren. Administrasjonen står i Konto › Admin, og tokener lages i Konto › Innstillinger, aldri her. */
export function menu(user) {
  if (!user || user.unavailable) return { v: PRODUKT_VERSION, items: [] };
  // Gruppert etter hva en vil gjøre, med ikon på hvert punkt (app docs/produkt.md, høyst 12)
  const items = [
    { id: 'stasjoner', label: 'Stasjoner', href: '#/liste', icon: 'liste', group: 'Nå' },
    { id: 'kart', label: 'Kart', href: '#/kart', icon: 'kart', group: 'Nå' },
    { id: 'flyvaer', label: 'Fremover', href: 'flyvaer', icon: 'sol', group: 'Varsel' },
  ];
  if (hasRight(user, 'thermal')) items.push({ id: 'termikk', label: 'Termikk', href: 'termikk', icon: 'graf', group: 'Varsel' });
  if (user.owner) items.push({ id: 'klaff', label: 'Dager som kan klaffe', href: 'klaff', icon: 'tid', group: 'Varsel' });
  // «Kilder og lisenser» står nederst på sidene (public/shell.js), ikke i menyen (eierens valg 28.12.2026). Krediteringen
  // ved selve dataene blir stående, fordi lisensene krever den.
  // Stasjoner og kilder og Drift (bare eieren) står ikke her: de nås fra Admin i Konto, som samler administrasjonen
  // for alle delene (konto/admin). Sidene selv er uendret.
  return { v: PRODUKT_VERSION, items: items.slice(0, 12) };
}

const dayLabel = (date, today) => {
  if (date === today) return 'I dag';
  const d = Date.parse(`${date}T12:00:00Z`), t = Date.parse(`${today}T12:00:00Z`);
  if (Math.round((d - t) / 864e5) === 1) return 'I morgen';
  return new Date(d).toLocaleDateString('nb-NO', { weekday: 'short', timeZone: 'UTC' }).replace('.', '');
};
// Samme ord og regel som rutenettet på Fremover (public/flyvaer.js dayState): svaret fit fra varselmodulen, ellers andelen
const dayState = (d) => d.fit?.state || (d.score == null ? 'dark' : d.score >= 60 ? 'yes' : d.score >= 30 ? 'maybe' : 'no');
const STATE_WORD = { yes: 'kan passe', maybe: 'vanskelig', no: 'trolig ikke', dark: 'mørkt' };
const TONE = { yes: 'ok', maybe: 'warn', no: 'calm', dark: 'calm' };
const RANK = { yes: 0, maybe: 1, no: 2, dark: 3 };
const spanOf = (d) => {
  if (!d.fit?.from || !d.fit?.to || d.fit.state !== 'yes') return '';
  const h = (iso) => String(osloHour(Date.parse(iso))).padStart(2, '0');
  return ` ${h(d.fit.from)}–${h(d.fit.to)}`;
};
/** «I morgen kan passe 11–15» til kortet på I dag. */
const dayValue = (day, today) => `${dayLabel(day.date, today)} ${STATE_WORD[dayState(day)]}${spanOf(day)}`;
/** Sorteringen av dager: negativ når a er bedre (kan passe før vanskelig, så høyest andel). */
const better = (a, b) => RANK[dayState(a)] - RANK[dayState(b)] || (b.score ?? 0) - (a.score ?? 0);

/** Mørketid: dagene framover har ingen timer med lys nok til å fly (eller de har vært i dag). */
const isDark = (days) => days.length > 0 && days.every((d) => d.score == null && (d.reason === 'dark' || d.reason === 'past'));

/** Kortet med flyværet: beste dag per startsted, favorittene først. null når varselet mangler. */
export function outlookCard(outlook, { visible, favs, lim, now = Date.now(), club = null, clubKm = CLUB_RADIUS_KM, countyOf = () => null, picked = null }) {
  if (!outlook || !Array.isArray(outlook.sites)) return null;
  const today = osloDate(now), fav = new Set(favs);
  if (picked) return pickedCard(outlook, { visible, fav, lim, now, today, picked });
  // Uten klubb: fylket der flest av favorittene står, som standardvalget på Flyvær. Uten det heller: ingen steder langt
  // unna, bare en oppfordring om å velge område.
  let county = null;
  if (!club) {
    const n = new Map();
    for (const id of favs) { const c = countyOf(id); if (c) n.set(c, (n.get(c) || 0) + 1); }
    county = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'nb'))[0]?.[0] || null;
    if (!county) return { id: 'flyvaer', title: 'Flyvær de neste dagene', priority: 30, href: 'flyvaer', kind: 'status', tone: 'calm', note: 'Velg området ditt på Flyvær, så vises flyværet der her.' };
  }
  const best = [];
  let inArea = 0, dark = 0;
  for (const site of outlook.sites) {
    if (county && (site.kind === 'takeoff' ? site.place?.county : countyOf(site.station)) !== county) continue;
    // Startsteder uten stasjon (kind «takeoff») ser alle innloggede
    if (!visible.has(site.station) && site.kind !== 'takeoff') continue;
    // Med klubb: bare startstedene rundt hovedstarten, som standardvalget på Flyvær
    if (club && !(Number.isFinite(site.lat) && distanceKm(club, site) <= clubKm)) continue;
    inArea += 1;
    const ahead = (site.days || []).filter((d) => d.date >= today && dateAllowed(lim, d.date, now));
    if (isDark(ahead)) dark += 1;
    const days = ahead.filter((d) => d.score != null);
    if (!days.length) continue;
    const top = days.reduce((a, b) => (better(b, a) < 0 ? b : a));
    best.push({ site, day: top, fav: fav.has(site.station) });
  }
  best.sort((a, b) => (b.fav - a.fav) || better(a.day, b.day) || String(a.site.name).localeCompare(String(b.site.name), 'nb'));
  const base = { id: 'flyvaer', title: club ? `Flyvær rundt ${club.name || 'klubben'}` : `Flyvær i ${county}`, priority: 60, href: 'flyvaer' };
  const rows = best.filter((b) => b.day.score > 0).slice(0, 5);
  const where = club ? `innen ${clubKm} km fra ${club.name || 'hovedstarten til klubben'}` : `i ${county}`;
  const sites = `${inArea === 1 ? 'det ene startstedet' : `de ${inArea} startstedene`} ${where}`;
  const status = (note) => ({ ...base, kind: 'status', tone: 'calm', note });
  if (!inArea) return status(`Ingen startsteder med flyvær ${where}.`);
  if (!best.length && dark === inArea) return status(`Mørketid: for lite lys til å fly de neste dagene ved ${sites}.`);
  if (!best.length) return status(`Varselet har ingen dager å vurdere ennå ved ${sites}.`);
  if (!rows.length) return status(`Ingen dager innenfor grensene de neste dagene ved ${sites}.`);
  return {
    ...base, kind: 'list',
    rows: rows.map(({ site, day }) => ({ label: site.name || site.station, value: dayValue(day, today), tone: TONE[dayState(day)], href: site.kind === 'takeoff' ? 'flyvaer' : href(site.station) })),
  };
}

const bestDays = (outlook, { visible, fav, lim, now, today }) => {
  const best = [];
  for (const site of outlook.sites) {
    if (!visible.has(site.station) && site.kind !== 'takeoff') continue;
    const days = (site.days || []).filter((d) => d.score != null && d.date >= today && dateAllowed(lim, d.date, now));
    if (!days.length) continue;
    best.push({ site, day: days.reduce((a, b) => (better(b, a) < 0 ? b : a)), fav: fav.has(site.station) });
  }
  return best.sort((a, b) => (b.fav - a.fav) || better(a.day, b.day) || String(a.site.name).localeCompare(String(b.site.name), 'nb'));
};

/**
 * Kortet når personen har valgt område på Flyvær (wx.flyvaerArea i Konto). outlook er da alt filtrert på området
 * (outlookForArea i src/outlookarea.js), og picked er området slik det ble forstått.
 */
function pickedCard(outlook, { visible, fav, lim, now, today, picked }) {
  const where = picked.kind === 'place' ? `rundt ${picked.name || 'stedet du har valgt'}` : picked.kind === 'all' ? 'på alle startstedene' : `i ${picked.name}`;
  const base = { id: 'flyvaer', title: picked.kind === 'all' ? 'Flyvær de neste dagene' : `Flyvær ${where}`, priority: 60, href: 'flyvaer' };
  const best = bestDays(outlook, { visible, fav, lim, now, today });
  const rows = best.filter((b) => b.day.score > 0).slice(0, 5);
  const shown = outlook.sites.filter((site) => visible.has(site.station) || site.kind === 'takeoff');
  if (!best.length && shown.length && shown.every((site) => isDark((site.days || []).filter((d) => d.date >= today && dateAllowed(lim, d.date, now)))))
    return { ...base, kind: 'status', tone: 'calm', note: `Mørketid: for lite lys til å fly de neste dagene ${where}.` };
  if (!best.length) return { ...base, kind: 'status', tone: 'calm', note: `Ingen startsteder med flyvær ${where}.` };
  if (!rows.length) return { ...base, kind: 'status', tone: 'calm', note: `Ingen dager innenfor grensene ${where} de neste dagene.` };
  return {
    ...base, kind: 'list',
    rows: rows.map(({ site, day }) => ({ label: site.name || site.station, value: dayValue(day, today), tone: TONE[dayState(day)], href: site.kind === 'takeoff' ? 'flyvaer' : href(site.station) })),
  };
}

/**
 * Kortene til «I dag»: toppkortet «flybart på favoritt nå» (bare når det gjelder), favorittene nå, kartet og flyværet.
 * list: stasjonene brukeren ser. outlook: flyværet fra varselmodulen, eller null.
 */
/**
 * Stegene i «Kom i gang» på «I dag»: område og favoritter. Bygger bare på valgene i Konto (wx.flyvaerArea og
 * wx.favorites) og klubben fra Flylogg: med klubb er området alt valgt (radius rundt hovedstarten). Hopp over lagrer
 * skallet selv i Konto (komigang).
 */
export function steps(user, { favs = [], areaChosen = false, club = null } = {}) {
  if (!user || user.unavailable) return [];
  return [
    { id: 'omrade', title: 'Velg området du flyr i', label: 'Velg område', href: 'flyvaer', done: !!(areaChosen || club),
      note: club ? `Flyvær viser startstedene rundt ${club.name || 'klubben din'}. Du kan velge et annet område.` : 'Flyvær viser startstedene der, så du slipper hele landet.' },
    { id: 'favoritter', title: 'Legg til favorittstasjoner', label: 'Finn stasjoner', href: '#/liste', done: favs.length > 0,
      note: 'Trykk på stjerna ved stasjonene du bruker, så ser du vinden der på I dag.' },
  ];
}

const FIT_TEXT = { 1: 'Rett inn', 0.5: 'Grenseretning', 0: 'Utenfor' };
// Én desimal, som på stasjonskortet
const clampNum = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v * 10) / 10)) : null);
const ageShort = (sec) => `${sec < 3600 ? `${Math.max(1, Math.round(sec / 60))} min` : sec < 172800 ? `${Math.round(sec / 3600)} t` : `${Math.round(sec / 86400)} d`} siden`;

/** Sektorene som { from, to, q } til ringen på «I dag». Tåler [fra, til, kvalitet] og objekter, som sectorFit. */
export function sectorsOut(sectors) {
  if (!Array.isArray(sectors)) return [];
  const out = [];
  for (const x of sectors.slice(0, 8)) {
    const [from, to, q] = Array.isArray(x) ? x : [x?.from, x?.to, x?.quality ?? x?.q];
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    out.push({ from: ((from % 360) + 360) % 360, to: ((to % 360) + 360) % 360, q: q === 'marginal' || q === 'yellow' ? 'marginal' : 'good' });
  }
  return out;
}

const QUALITY_SHORT = { icing: 'Mulig ising', calm_cold: 'Mulig fastfrosset måler' };
/** Hvorfor målingen er usikker, kort, som på stasjonskortet: feil hos kilden, varselet fra kontrollen, eller kvalitetsflagget. */
export function doubtText(s) {
  const pick = s?.status || (DOUBT_ALERT.test(s?.alert || '') ? s.alert : null);
  if (pick) return String(pick).split(':')[0].trim().slice(0, 80);
  const q = (s?.latest?.quality || []).find((x) => QUALITY_SHORT[x]);
  return q ? QUALITY_SHORT[q] : null;
}

/**
 * Én favoritt som på stasjonskortet i Været (stations i kontrakten): vind og kast, retning med sektorene, hvordan
 * retningen passer, temperatur og alder. Uten ferske målinger bare navnet og alderen, så gamle tall ikke leses som nå.
 */
export function stationOut(s, w, now = Date.now()) {
  const o = s.latest;
  const age = o?.time ? (now - Date.parse(o.time)) / 1000 : Infinity;
  const out = { id: s.id, label: nameOf(s), href: href(s.id), tone: w.tone };
  const sectors = sectorsOut(s.sectors);
  if (sectors.length) out.sectors = sectors;
  if (!o || o.wind_ms == null || !(age <= FRESH_S)) {
    if (Number.isFinite(age)) out.age = ageShort(age);
    const why = doubtText(s);
    if (why || Number.isFinite(age)) out.flag = why || 'Gammel måling';
    return out;
  }
  out.wind = clampNum(o.wind_ms, 0, 99);
  if (o.gust_ms != null) out.gust = clampNum(o.gust_ms, 0, 99);
  if (o.dir_deg != null) out.dir = ((Math.round(o.dir_deg) % 360) + 360) % 360;
  const fit = sectorFit(o.dir_deg, s.sectors);
  if (fit != null && !(o.wind_ms === 0 && !o.gust_ms)) out.fit = FIT_TEXT[fit];
  if (o.temp_c != null) out.temp = clampNum(o.temp_c, -80, 60);
  out.age = ageShort(age);
  if (doubtfulWind(s)) { out.flag = doubtText(s) || 'Usikker måling'; delete out.fit; }
  return out;
}

/**
 * Siste bilde fra webkameraene ved favorittene (images i kontrakten), høyst tre, i favorittenes rekkefølge. Bare
 * stasjonens egne kameraer, ikke dem «i nærheten», og bare kameraer som viser bildet hos oss. Synligheten er alt
 * avgjort i stasjonslista (src/cameras.js camerasFor), så kortet viser aldri mer enn Været.
 */
export function favImages(mine) {
  const out = [], seen = new Set();
  for (const s of mine) {
    for (const c of s.cameras || []) {
      if (out.length >= 3) return out;
      if (c.mode !== 'image' || c.near_m != null || typeof c.image !== 'string' || !/^\/api\/v1\/cameras\/[a-z0-9-]+\/image$/.test(c.image) || seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({ id: c.id, src: c.image.slice(1), label: String(c.name || 'Webkamera').slice(0, 80), href: href(s.id), station: s.id, ...(c.shots ? { timeline: true } : {}) });
    }
  }
  return out;
}

export function cards(user, list, { favs = [], outlook = null, now = Date.now(), club = null, clubKm, picked = null, areaChosen = false } = {}) {
  if (!user || user.unavailable) return { v: PRODUKT_VERSION, cards: [] };
  const byId = new Map(list.map((s) => [s.id, s]));
  const mine = favs.map((id) => byId.get(id)).filter(Boolean);
  const out = [];
  const winds = mine.map((s) => ({ s, w: windNow(s, now) }));
  const h = osloHour(now);
  const go = h >= HERO_HOURS[0] && h < HERO_HOURS[1] ? winds.filter((x) => x.w.flyable) : [];
  if (go.length) {
    const first = go[0];
    out.push({
      id: 'flybart', title: 'Vind innenfor grensene på favoritt nå', priority: 95, hero: true, kind: 'stat', href: href(first.s.id),
      value: nameOf(first.s), unit: first.w.value,
      note: `${go.length > 1 ? `Også ${go.slice(1, 3).map((x) => nameOf(x.s)).join(' og ')}. ` : ''}Ferske målinger av vind og kast er innenfor grensene og rett inn i sektoren. Et grunnlag for egen vurdering, ikke en vurdering av om det er flybart.`,
      action: { label: 'Se stasjonen', href: href(first.s.id) },
    });
  }
  const imgs = favImages(mine);
  if (mine.length) {
    out.push({
      id: 'favoritter', title: 'Favoritter nå', priority: 80, kind: 'list', href: '#/liste',
      rows: winds.slice(0, 5).map(({ s, w }) => ({ label: nameOf(s), value: w.short, tone: w.tone, href: href(s.id) })),
      // Som stasjonskortet i Været, og siste bilde fra kameraene ved favorittene (rows står for eldre skall)
      stations: winds.slice(0, 5).map(({ s, w }) => stationOut(s, w, now)),
      ...(imgs.length ? { images: imgs } : {}),
      // Stasjonene og bildene åpnes i et vindu oppå «I dag» (public/overlay.js), uten å bytte side
      viewer: 'overlay.js',
      // ~ står bare i rows, som eldre skall viser. stations har grunnen i flag.
      note: 'Vind (kast) i m/s.',
    });
  } else {
    out.push({ id: 'favoritter', title: 'Favoritter nå', priority: 40, kind: 'status', tone: 'calm', href: '#/liste', note: 'Ingen favoritter ennå. Trykk på stjerna ved en stasjon i Været, så kommer vinden der hit.' });
  }
  // Kartet med favorittene og stasjonene rundt, med vinden nå (public/mapcard.js lager det i skallet)
  if (mine.length) {
    out.push({ id: 'kart', title: 'Kart', priority: 70, kind: 'map', href: '#/kart', map: { module: 'mapcard.js', ids: mine.slice(0, 20).map((s) => s.id) } });
  }
  const ol = outlookCard(outlook, { visible: new Set(byId.keys()), favs, lim: limitsOf(user), now, club, clubKm, picked, countyOf: (id) => byId.get(id)?.county || null });
  if (ol) out.push(ol);
  return { v: PRODUKT_VERSION, cards: out.slice(0, 4), steps: steps(user, { favs, areaChosen: areaChosen || !!picked, club }) };
}

const SITE = { takeoff: 'Startsted', landing: 'Landing', mountain: 'Fjell', valley: 'Dal', coast: 'Kyst', road: 'Vei' };
const fold = (s) => String(s ?? '').toLocaleLowerCase('nb').normalize('NFC');

/** Søk blant stasjonene brukeren ser: navn, sted, kommune, fylke og stasjonsnummer. Minst 2 tegn, høyst 8 treff. */
export function search(user, list, q) {
  const term = fold(q).trim();
  if (!user || user.unavailable || term.length < 2) return { v: PRODUKT_VERSION, hits: [] };
  const scored = [];
  for (const s of list) {
    const name = fold(s.name);
    let rank = null;
    if (s.number != null && String(s.number) === term) rank = 0;
    else if (name.startsWith(term)) rank = 1;
    else if (name.split(/[\s-]+/).some((w) => w.startsWith(term))) rank = 2;
    else if (name.includes(term)) rank = 3;
    else if ([s.locality, s.municipality, s.county].some((v) => fold(v).startsWith(term))) rank = 4;
    if (rank == null) continue;
    scored.push({ s, rank: rank + (s.site === 'takeoff' ? 0 : 0.5) });
  }
  scored.sort((a, b) => a.rank - b.rank || String(a.s.name).localeCompare(String(b.s.name), 'nb'));
  return {
    v: PRODUKT_VERSION,
    hits: scored.slice(0, 8).map(({ s }) => ({
      kind: 'stasjon', label: nameOf(s), href: href(s.id),
      sub: [SITE[s.site] || 'Stasjon', s.elevation_m != null ? `${round(s.elevation_m)} moh` : null, s.locality || s.municipality].filter(Boolean).join(' · '),
    })),
  };
}
