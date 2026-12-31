// Beskjed kvelden før når en av favorittstasjonene kan passe i morgen: e-post til eieren (beslutning 0021) og varsel i
// nettleseren til alle som har slått det på (beslutning 0022, src/webpush.js).
//
// - Samme svar som «Kan det passe nå?» i Flylogg: raden kvelden før i treffsikkerheten (fc/src/favfit.js,
//   FcApi.favoritesFit), så e-posten varsler det som måles. Bare «kan passe» (minst tre timer på rad) tas med.
//   «Kan være vanskelig» gir ingen e-post.
// - Egne grenser for vind og kast (wx.fitAlert, limitsOf): bare strengere enn regelen. Timene må både kunne passe og
//   holde seg innenfor grensene, minst tre timer på rad, ellers ingen beskjed for stedet. E-posten sier grensene.
// - Favorittene og valget (wx.favorites og wx.fitAlert, public/sync.js) står i Konto og hentes med ACCOUNT.ownerPrefs.
//   Bare eieren: e-posten går til ALERT_TO, den bekreftede mottakeradressen i e-postrutingen (som src/notify.js).
// - Av som standard. Eieren slår den på under Flyvær (public/flyvaer.js).
// - Kjøres i egen cron (FIT_CRON i src/index.js) mellom SEND_HOURS norsk tid. Høyst én e-post per kveld: datoen som er
//   sjekket, står i app_kv 'notify:fit'. Svarer ikke Konto, prøves det igjen neste time. Varselmodulen lagrer svarene fra
//   kl. 18 og noen steder om gangen, så mangler noen av favorittene ennå, ventes det til neste time (til siste forsøk).
// - Bare favoritter ved et startsted kan vurderes, høyst MAX_POINTS. Ett kall til varselmodulen per forsøk.
// - Varsler i nettleseren: personene som har valget på (ACCOUNT.prefsWith, uten adresser) og minst én enhet i push_subs.
//   Svaret per person og dag lagres i fit_notices, så hver får høyst ett varsel per kveld, og service workeren henter
//   teksten derfra (/api/push/melding). Konto gir personene side for side. Høyst MAX_PEOPLE personer per kjøring; resten
//   står som ventende (left) og tas neste time.
// Loggene har bare antall, aldri adresser eller steder.

import { pushTo } from './webpush.js';

export const SEND_HOURS = [18, 20]; // norsk tid, begge med: første forsøk kl. 18, siste kl. 20
export const MAX_POINTS = 20;
export const MAX_PEOPLE = 40;
export const MAX_PAGES = 20;
export const KV = 'notify:fit';
const OSLO = 'Europe/Oslo';
const OK_ID = /^[\w.:-]{1,64}$/;

/** Datoen (åååå-mm-dd) og timen i Norge for et tidspunkt. */
export function oslo(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: OSLO, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
export const nextDate = (date) => new Date(Date.parse(`${date}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
const clock = (iso) => new Intl.DateTimeFormat('nb-NO', { timeZone: OSLO, hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const median = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const r0 = (x) => (x == null ? null : Math.round(x));
const DIRS = ['N', 'NØ', 'Ø', 'SØ', 'S', 'SV', 'V', 'NV'];
export const compass = (deg) => (deg == null ? null : DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]);

/**
 * Vind, kast og retning i hvert tidsrom fra timene til stedet: [{ from, to, wind_ms, gust_ms, dir_deg }].
 * Uten tidsrom (varselet er ikke lagret lenger) en tom liste: e-posten sier da bare at stedet kan passe.
 */
export function windowsOf(site) {
  return (site?.windows || []).map((w) => {
    const from = Date.parse(w.from), to = Date.parse(w.to);
    const hs = (site.hours || []).filter((h) => { const t = Date.parse(h.valid); return t > from && t <= to; });
    const dirs = hs.map((h) => h.dir_deg).filter((d) => d != null);
    // Retningen som snitt av vektorene, så 350° og 10° gir nord og ikke sør
    const x = dirs.reduce((a, d) => a + Math.sin((d * Math.PI) / 180), 0), y = dirs.reduce((a, d) => a + Math.cos((d * Math.PI) / 180), 0);
    const gusts = hs.map((h) => h.gust_ms).filter((v) => v != null);
    return { from: w.from, to: w.to, wind_ms: median(hs.map((h) => h.wind_ms).filter((v) => v != null)),
      gust_ms: gusts.length ? Math.max(...gusts) : null,
      dir_deg: dirs.length ? (Math.round((Math.atan2(x, y) * 180) / Math.PI) + 360) % 360 : null };
  });
}

/**
 * Egne grenser for vind og kast i varselet (wx.fitAlert { on, wind, gust }, public/push.js). Bare strengere enn regelen
 * for «Kan det passe nå?» (fc/src/outlook.js LIMITS): timene må først kunne passe der, og så holde seg innenfor
 * grensene. Gir { wind, gust } (null = regelen) eller null uten egne grenser.
 */
export const LIMIT_RANGE = { wind: [2, 5], gust: [4, 9] };
export function limitsOf(prefs) {
  const v = prefs?.fitAlert?.v || {};
  const pick = (k) => (Number.isInteger(v[k]) && v[k] >= LIMIT_RANGE[k][0] && v[k] <= LIMIT_RANGE[k][1] ? v[k] : null);
  const wind = pick('wind'), gust = pick('gust');
  return wind == null && gust == null ? null : { wind, gust };
}

export const MIN_RUN = 3; // timer på rad, som «kan passe» i regelen
const HOUR = 36e5;
const isoOf = (t) => new Date(t).toISOString().replace('.000Z', 'Z'); // samme form som timene fra varselmodulen

/**
 * Stedet med bare timene innenfor grensene: tidsrommene som kan passe, kuttet til timene der vinden (median av
 * modellene) og kastene (den høyeste) er innenfor, og bare tidsrom med minst MIN_RUN timer på rad. Gir null når ingen
 * tidsrom holder, eller når timene mangler (grensene kan ikke sjekkes, så ingen beskjed i stedet for en feil).
 */
export function withinLimits(site, limits) {
  if (!limits) return site;
  const inYes = (h) => { const t = Date.parse(h.valid); return (site.windows || []).some((w) => t > Date.parse(w.from) && t <= Date.parse(w.to)); };
  const ok = (h) => inYes(h) && h.wind_ms != null && h.gust_ms != null
    && (limits.wind == null || h.wind_ms <= limits.wind) && (limits.gust == null || h.gust_ms <= limits.gust);
  const hs = (site.hours || []).filter(ok).sort((a, b) => Date.parse(a.valid) - Date.parse(b.valid));
  const runs = [];
  for (const h of hs) {
    const t = Date.parse(h.valid), last = runs.at(-1);
    if (last && t - last.end === HOUR) { last.end = t; last.n++; } else runs.push({ start: t - HOUR, end: t, n: 1 });
  }
  const windows = runs.filter((r) => r.n >= MIN_RUN)
    .map((r) => ({ from: isoOf(r.start), to: isoOf(r.end), state: 'yes' }));
  return windows.length ? { ...site, windows } : null;
}

/** Grensene som tekst: «vind høyst 4 m/s og kast høyst 7 m/s». */
export function limitsText(l) {
  if (!l) return '';
  return [l.wind != null ? `vind høyst ${l.wind} m/s` : null, l.gust != null ? `kast høyst ${l.gust} m/s` : null].filter(Boolean).join(' og ');
}

/** Stedene som kan passe for personen: med egne grenser bare de som holder seg innenfor, med tidsrommene etter dem. */
export const sitesFor = (sites, limits) => (sites || []).map((x) => withinLimits(x, limits)).filter(Boolean)
  .map((x) => ({ name: x.name || 'Favoritt', windows: windowsOf(x) }));

/** Én linje per sted: «- Heia: kl. 11–15, vind 4 m/s fra SV, kast opptil 7 m/s». */
/** Navnet på stedet som én linje uten kontrolltegn: det kommer fra registeret over startsteder og står i emnefeltet. */
export const plainName = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Ukjent sted';

export function lineOf(s) {
  const parts = s.windows.map((w) => {
    const wind = [w.wind_ms != null ? `vind ${r0(w.wind_ms)} m/s${w.dir_deg != null ? ` fra ${compass(w.dir_deg)}` : ''}` : null,
      w.gust_ms != null ? `kast opptil ${r0(w.gust_ms)} m/s` : null].filter(Boolean).join(', ');
    return `kl. ${clock(w.from)}–${clock(w.to)}${wind ? `, ${wind}` : ''}`;
  });
  return `- ${plainName(s.name)}${parts.length ? `: ${parts.join('; ')}` : ''}`;
}

const DAY = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('nb-NO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

/** Emne og tekst i e-posten. */
export function mailOf(list, date, site, limits = null) {
  const w = list[0]?.windows?.[0];
  const subject = list.length === 1 ? `Flyvær i morgen: ${plainName(list[0].name)} kan passe${w ? ` kl. ${clock(w.from)}–${clock(w.to)}` : ''}`
    : `Flyvær i morgen: ${list.length} av favorittene kan passe`;
  const text = [`Kan passe i morgen, ${DAY(date)}, etter værmodellene:`, '', ...list.map(lineOf), '',
    ...(limits ? [`Bare timene med ${limitsText(limits)}, etter grensene du har satt under Flyvær.`, ''] : []),
    'Dette er modeller, ikke målinger, og ikke et klarsignal. Vind i høyden, byger og turbulens er ikke med. Se på målingene og vurder selv før du drar.',
    '', site ? `Flyvær: ${site}flyvaer.html` : '', '',
    'Du får denne e-posten fordi den er slått på under Flyvær. Slå den av samme sted.'].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  return { subject: subject.slice(0, 120), text };
}

/** Favorittene som kan sjekkes: gyldige id-er, uten like, høyst MAX_POINTS. */
export function favoritesOf(prefs) {
  const v = prefs?.favorites?.v;
  return Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && OK_ID.test(x)))].slice(0, MAX_POINTS) : [];
}
export const isOn = (prefs) => prefs?.fitAlert?.v?.on === true;

/** Jobben: e-posten til eieren og varslene i nettleseren, hver for seg, så en feil i den ene ikke stopper den andre. */
export async function fitAlertJob(env, { now = Date.now(), fetcher } = {}) {
  const mail = await ownerMailJob(env, { now }).catch(() => ({ error: 'feil' }));
  const push = await pushJob(env, { now, ...(fetcher ? { fetcher } : {}) }).catch(() => ({ error: 'feil' }));
  return { mail, push };
}

/**
 * Dagen varselet gjelder, sett fra når det vises: «i morgen, fredag 1. januar», «i dag, fredag 1. januar», ellers bare
 * datoen. Varselet kan bli liggende hos push-tjenesten og vises etter midnatt, så det regnes når teksten hentes.
 */
export function dayWord(date, now = Date.now()) {
  if (!date) return 'i morgen';
  const today = oslo(now).date, day = DAY(date);
  return date === today ? `i dag, ${day}` : date === nextDate(today) ? `i morgen, ${day}` : day;
}

/** Teksten i varselet i nettleseren: { title, body }. Uten steder en nøytral tekst. date: dagen varselet gjelder. */
export function noticeOf(sites, date = null, now = Date.now()) {
  if (!sites?.length) return { title: 'Flyvær', body: 'Åpne Flyvær for å se de neste dagene.' };
  const parts = sites.slice(0, 4).map((x) => (x.windows?.[0] ? `${plainName(x.name)} kl. ${clock(x.windows[0].from)}–${clock(x.windows[0].to)}` : plainName(x.name)));
  const more = sites.length > 4 ? ` og ${sites.length - 4} til` : '';
  const when = dayWord(date, now);
  return { title: (sites.length === 1 ? `${plainName(sites[0].name)} kan passe ${when}` : `${sites.length} favoritter kan passe ${when}`).slice(0, 80),
    body: `${parts.join(', ')}${more}. Etter værmodellene, ikke et klarsignal.` };
}

/**
 * Varslene i nettleseren. Gir { people, sent, devices, failed, waiting, left } eller { skipped } / { error }. sent: personer der
 * minst én enhet tok imot, devices: enheter som tok imot, failed: personer der ingen enhet tok imot, left: personer som
 * venter til neste kjøring (bare med når det er noen). fetcher går til
 * pushTo (testene).
 */
export async function pushJob(env, { now = Date.now(), fetcher } = {}) {
  const db = env.WX_DB;
  if (!env.ACCOUNT?.prefsWith || !env.FC?.favoritesFit) return { skipped: 'mangler binding' };
  const { date: today, hour } = oslo(now);
  if (hour < SEND_HOURS[0] || hour > SEND_HOURS[1]) return { skipped: 'ikke nå' };
  const date = nextDate(today);
  await db.prepare('DELETE FROM fit_notices WHERE date < ?1').bind(today).run();
  const { results: subs } = await db.prepare('SELECT DISTINCT person FROM push_subs').all();
  if (!subs.length) return { skipped: 'ingen enheter' };
  // Alle sidene fra Konto (markøren next), så ingen faller utenfor lista
  const all = [];
  let after = null, pages = 0;
  do {
    const r = await env.ACCOUNT.prefsWith('vaeret', 'fitAlert', ...(after ? [{ after }] : [])).catch(() => null);
    if (!r?.ok) return { error: 'konto' };
    all.push(...(r.people || []));
    after = typeof r.next === 'string' && r.next ? r.next : null;
  } while (after && ++pages < MAX_PAGES);
  const { results: done } = await db.prepare('SELECT person FROM fit_notices WHERE date = ?1').bind(date).all();
  const has = new Set(subs.map((x) => x.person)), seen = new Set(done.map((x) => x.person));
  // Slått av et annet sted (Konto › Innstillinger › Varsler eller en annen enhet): enhetene slettes, som når varselet
  // slås av på enheten selv (personvernsiden)
  for (const p of all) {
    if (p?.id && has.has(p.id) && p.prefs?.fitAlert?.v?.on === false) {
      await db.prepare('DELETE FROM push_subs WHERE person = ?1').bind(p.id).run();
      has.delete(p.id);
    }
  }
  const due = all.filter((p) => p?.id && has.has(p.id) && !seen.has(p.id) && isOn(p.prefs));
  // Høyst MAX_PEOPLE per kjøring; resten står som ventende (left) og tas neste time
  const todo = due.slice(0, MAX_PEOPLE), left = due.length - todo.length;
  let people = 0, sent = 0, devices = 0, failed = 0, waiting = 0;
  for (const p of todo) {
    const favs = favoritesOf(p.prefs);
    let sites = [];
    if (favs.length) {
      const fit = await env.FC.favoritesFit(favs, date).catch(() => null);
      if (!fit) continue; // prøves igjen neste time
      if (fit.missing && hour < SEND_HOURS[1]) { waiting++; continue; }
      sites = sitesFor(fit.sites, limitsOf(p.prefs));
    }
    await db.prepare('INSERT INTO fit_notices (person, date, sites, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING')
      .bind(p.id, date, JSON.stringify(sites), Math.floor(now / 1000)).run();
    people++;
    if (!sites.length) continue;
    const x = await pushTo(env, p.id, { now, ...(fetcher ? { fetcher } : {}) });
    // Sendt bare når push-tjenesten tok imot på minst én enhet. Feilet alle, prøves det igjen neste time (til siste
    // forsøk); etter det står varselet med pushed = 0, og det prøves ikke mer, fordi det snart er utdatert.
    if (x.sent > 0) { sent++; devices += x.sent; }
    else if (x.failed > 0 && hour < SEND_HOURS[1]) { failed++; await db.prepare('DELETE FROM fit_notices WHERE person = ?1 AND date = ?2').bind(p.id, date).run(); continue; }
    else failed++;
    await db.prepare('UPDATE fit_notices SET pushed = ?3 WHERE person = ?1 AND date = ?2').bind(p.id, date, x.sent).run();
  }
  return left ? { people, sent, devices, failed, waiting, left } : { people, sent, devices, failed, waiting };
}

/** Varselet personen sist fikk for i dag eller senere, til service workeren: { title, body, url }. */
export async function latestNotice(db, person, now = Date.now()) {
  const row = await db.prepare(`SELECT date, sites FROM fit_notices WHERE person = ?1 AND date >= ?2 AND sites <> '[]'
    ORDER BY date DESC LIMIT 1`).bind(person, oslo(now).date).first();
  let sites = [];
  try { sites = row ? JSON.parse(row.sites) : []; } catch { sites = []; }
  return { ...noticeOf(sites, row?.date || null, now), url: 'flyvaer.html' };
}

/**
 * E-posten til eieren. Gir { sent, places } eller { skipped } med grunnen, eller { error } når Konto ikke svarte
 * (prøves igjen neste time). now kan settes i testene.
 */
export async function ownerMailJob(env, { now = Date.now() } = {}) {
  const db = env.WX_DB;
  if (!env.EMAIL || !env.ALERT_TO || !env.ALERT_FROM) return { skipped: 'ikke satt opp' };
  if (!env.ACCOUNT?.ownerPrefs || !env.FC?.favoritesFit) return { skipped: 'mangler binding' };
  const { date: today, hour } = oslo(now);
  if (hour < SEND_HOURS[0] || hour > SEND_HOURS[1]) return { skipped: 'ikke nå' };
  const done = await db.prepare('SELECT v FROM app_kv WHERE k = ?1').bind(KV).first().catch(() => null);
  if (done?.v === today) return { skipped: 'sjekket' };
  const mark = () => db.prepare('INSERT INTO app_kv (k, v) VALUES (?1, ?2) ON CONFLICT (k) DO UPDATE SET v = excluded.v').bind(KV, today).run();
  const r = await env.ACCOUNT.ownerPrefs('vaeret').catch(() => null);
  if (!r?.ok) return { error: 'konto' };
  if (!isOn(r.prefs)) { await mark(); return { skipped: 'av' }; }
  const favs = favoritesOf(r.prefs);
  if (!favs.length) { await mark(); return { skipped: 'ingen favoritter' }; }
  const date = nextDate(today);
  const fit = await env.FC.favoritesFit(favs, date).catch(() => null);
  if (!fit) return { error: 'varsel' };
  if (fit.missing && hour < SEND_HOURS[1]) return { skipped: 'venter', missing: fit.missing };
  const limits = limitsOf(r.prefs);
  const list = sitesFor(fit.sites, limits);
  if (list.length) {
    const site = env.WX_HOSTNAME ? `https://${env.WX_HOSTNAME}/` : null;
    const m = mailOf(list, date, site, limits);
    await env.EMAIL.send({ from: env.ALERT_FROM, to: env.ALERT_TO, subject: m.subject, text: m.text });
  }
  await mark();
  return { sent: list.length ? 1 : 0, places: list.length, checked: fit.checked, missing: fit.missing };
}
