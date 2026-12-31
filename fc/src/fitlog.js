// Treffsikkerheten for «Kan det passe nå?» over tid (beslutning 0020): svaret per startsted og dag lagres kvelden før
// (lead 1) og samme morgen (lead 0), og sammenlignes etterpå med målt vind på stasjonen og om noen fløy der.
//
// - Lagres: kvelden før fra kl. LOG_EVENING norsk tid, og samme morgen fra kl. LOG_MORNING, med samme regel og varsel
//   som kortet (siteFit), bare timene den dagen. Høyst PER_RUN steder per kjøring, så kallene fordeles over timene.
// - Målt (checkFit, WAIT_D døgn etter): høyeste timesnitt og høyeste kast i de samme timene som varselet (inDayHours).
//   Feiler oppslaget, prøves dagen igjen neste kjøring, og først etter GIVE_UP_D døgn gis den opp (checked 3). Startsteder
//   uten stasjon får ingen måling. «Vindfull» er målt snitt over WINDY_MS eller kast over GUSTY_MS.
// - Fløyet: antall piloter per startsted og dag fra Flylogg (importFitDays), uten navn og pilot-id. Turene kommer inn
//   når klubblistene hentes, så det slås opp når tallene lages, ikke når dagen sjekkes. En dag uten turer er ukjent,
//   ikke et bevis på at det ikke gikk.
// - fitTrack gir summene: per ledetid og svar antall dager, dager med måling, vindfulle dager, dager med turer.

import { siteFit } from './sitefit.js';
import { osloOf, DAY_HOURS, inDayHours } from './outlook.js';
import { addDays } from './collect.js';

export const LOG_EVENING = 18;
export const LOG_MORNING = 7;
export const PER_RUN = 24;
export const WAIT_D = 2;
export const GIVE_UP_D = 14;
export const WINDY_MS = 8;
export const GUSTY_MS = 12;
export const FIT_DAYS_BACK = 30;
const STATES = ['yes', 'maybe', 'no'];
const SLUG = /^[a-z0-9-]{1,64}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/** Hvilken dag og ledetid som skal lagres nå, eller null: kvelden før gir i morgen (1), morgenen gir i dag (0). */
export function logTarget(now) {
  const o = osloOf(now);
  if (o.hour >= LOG_EVENING) return { date: addDays(o.date, 1), lead: 1 };
  if (o.hour >= LOG_MORNING && o.hour < DAY_HOURS[0]) return { date: o.date, lead: 0 };
  return null;
}

/**
 * Svaret for én dag ut fra svaret fra siteFit: { state, reason, yes_h, hours }, eller null uten timer den dagen. state
 * følger det samlede svaret: «yes» når et tidsrom den dagen har MIN_HOURS timer på rad som kan passe.
 */
export function dayOf(fit, date) {
  const on = (iso) => osloOf(Date.parse(iso)).date === date;
  const list = (fit?.hours || []).filter((h) => on(h.valid));
  if (!list.length) return null;
  const w = (fit.verdict?.windows || []).filter((x) => on(x.to));
  const state = w.some((x) => x.state === 'yes') ? 'yes' : w.length ? 'maybe' : 'no';
  const why = {};
  for (const h of list) if (h.state !== 'yes' && h.why) why[h.why] = (why[h.why] || 0) + 1;
  const reason = state === 'yes' ? null : Object.entries(why).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return { state, reason, yes_h: list.filter((h) => h.state === 'yes').length, hours: list.length };
}

// Lagringen henter aldri varselet selv: den bruker det Flyværet har lagret (høyst seks timer gammelt, src/ahead.js),
// så den ikke spiser av kvoten for sidene
const NO_FETCH = async () => new Response(null, { status: 503 });

/** Lagrer svaret for stedene som mangler for dagen og ledetiden nå. Gir { date, lead, logged, left } eller { skipped }. */
export async function logFit(env, { now = Date.now(), fetcher } = {}) {
  const t = logTarget(now);
  if (!t) return { skipped: 'ikke tid' };
  const db = env.FC_DB;
  const { results } = await db.prepare(`SELECT DISTINCT COALESCE(takeoff, substr(id, 4)) AS takeoff FROM fc_points
    WHERE active = 1 AND sectors IS NOT NULL AND (takeoff IS NOT NULL OR id LIKE 'to-%')
      AND COALESCE(takeoff, substr(id, 4)) NOT IN (SELECT takeoff FROM fc_fit_log WHERE date = ?1 AND lead = ?2)
    ORDER BY random() LIMIT ?3`).bind(t.date, t.lead, PER_RUN + 1).all();
  const todo = results.map((r) => r.takeoff).filter((s) => SLUG.test(s)).slice(0, PER_RUN), st = [];
  let empty = 0;
  for (const takeoff of todo) {
    let fit = null;
    try { fit = await siteFit(env, takeoff, { now, fetcher: fetcher || NO_FETCH }); } catch { fit = null; }
    const d = dayOf(fit, t.date);
    if (!d) { empty++; continue; } // ingen timer ennå: prøves igjen neste kjøring
    st.push(db.prepare(`INSERT INTO fc_fit_log (takeoff, date, lead, state, reason, yes_h, hours, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
      ON CONFLICT DO NOTHING`).bind(takeoff, t.date, t.lead, d.state, d.reason, d.yes_h, d.hours, Math.floor(now / 1000)));
  }
  if (st.length) await db.batch(st);
  return { date: t.date, lead: t.lead, logged: st.length, empty, more: results.length > PER_RUN };
}

/** Målt vind for dagene som er gamle nok. Gir { days, measured }. */
export async function checkFit(env, { now = Date.now(), limit = 200 } = {}) {
  const db = env.FC_DB, last = addDays(osloOf(now).date, -WAIT_D);
  const { results } = await db.prepare(`SELECT l.takeoff, l.date, p.id AS point FROM fc_fit_log l
    LEFT JOIN fc_points p ON p.takeoff = l.takeoff AND p.kind = 'station' AND p.active = 1
    WHERE l.checked = 0 AND l.date <= ?1 GROUP BY l.takeoff, l.date ORDER BY l.date LIMIT ?2`).bind(last, limit).all();
  if (!results.length) return { days: 0, measured: 0 };
  const byPoint = new Map();
  for (const r of results) if (r.point) (byPoint.get(r.point) || byPoint.set(r.point, []).get(r.point)).push(r.date);
  const obs = new Map(), failed = new Set();
  if (byPoint.size) {
    const ids = [...byPoint.keys()], dates = results.map((r) => r.date).sort();
    for (let i = 0; i < ids.length; i += 20) {
      const part = ids.slice(i, i + 20);
      let got = null;
      try {
        if (!env.WX) throw new Error('mangler binding');
        got = await env.WX.hours(part, Date.parse(dates[0] + 'T00:00:00Z') / 1000 - 7200, Date.parse(addDays(dates.at(-1), 1) + 'T00:00:00Z') / 1000);
        if (!got || typeof got !== 'object') throw new Error('ugyldig svar');
      } catch {
        // En feil i oppslaget er ikke «ingen måling»: dagene blir stående og prøves igjen neste kjøring
        for (const id of part) failed.add(id);
        continue;
      }
      for (const id of part) for (const [date, x] of Object.entries(dayObs(got[id] || []))) obs.set(id + '|' + date, x);
    }
  }
  const st = [], giveUp = addDays(last, -GIVE_UP_D);
  let measured = 0, retry = 0;
  for (const r of results) {
    // checked 1: målt, 2: ingen måling (ingen stasjon eller ingen timer), 3: oppslaget feilet i GIVE_UP_D døgn (gitt opp,
    // telles ikke i treffsikkerheten). 0 (ventende) blir stående når oppslaget feilet.
    if (r.point && failed.has(r.point)) {
      if (r.date >= giveUp) { retry++; continue; }
      st.push(db.prepare('UPDATE fc_fit_log SET checked = 3 WHERE takeoff = ?1 AND date = ?2').bind(r.takeoff, r.date));
      continue;
    }
    const o = r.point ? obs.get(r.point + '|' + r.date) : null;
    if (o) measured++;
    st.push(db.prepare('UPDATE fc_fit_log SET checked = ?3, obs_wind = ?4, obs_gust = ?5 WHERE takeoff = ?1 AND date = ?2')
      .bind(r.takeoff, r.date, o ? 1 : 2, o?.wind ?? null, o?.gust ?? null));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return retry ? { days: results.length, measured, retry } : { days: results.length, measured };
}

/**
 * Høyeste timesnitt og kast per dag i de samme timene som varselet vurderes for: timen som slutter mellom DAY_HOURS
 * norsk tid (inDayHours i outlook.js). time i hours er starten på timen, så 09–10 er med og 18–19 ikke, som i varselet,
 * der valid er slutten på timen.
 */
export function dayObs(hours) {
  const out = {};
  for (const h of hours) {
    const t = Date.parse(h.time);
    if (!Number.isFinite(t)) continue;
    if (!inDayHours(t + 3600e3)) continue;
    const o = osloOf(t + 3600e3);
    const x = out[o.date] || (out[o.date] = { wind: null, gust: null, n: 0 });
    if (Number.isFinite(h.wind_ms)) { x.wind = Math.max(x.wind ?? 0, h.wind_ms); x.n++; }
    if (Number.isFinite(h.gust_ms)) x.gust = Math.max(x.gust ?? 0, h.gust_ms);
  }
  for (const [d, x] of Object.entries(out)) { if (!x.n) delete out[d]; else { x.wind = r1(x.wind); x.gust = r1(x.gust); delete x.n; } }
  return out;
}

/**
 * Antall piloter per startsted og dag fra Flylogg: [{ takeoff, days: [{ date, pilots }] }]. Erstatter dagene for de siste
 * FIT_DAYS_BACK døgnene for stedene som er med. Gir { sites, days }.
 */
export async function importFitDays(db, list, now = Date.now()) {
  if (!Array.isArray(list) || list.length > 500) throw new RangeError('ugyldig');
  const from = addDays(new Date(now).toISOString().slice(0, 10), -FIT_DAYS_BACK), st = [];
  let sites = 0, days = 0;
  for (const s of list) {
    if (!s || !SLUG.test(String(s.takeoff)) || !Array.isArray(s.days) || s.days.length > 400) continue;
    sites++;
    st.push(db.prepare('DELETE FROM fc_fit_days WHERE takeoff = ?1 AND date >= ?2').bind(s.takeoff, from));
    for (const d of s.days) {
      const p = Number(d?.pilots);
      if (!DATE.test(String(d?.date)) || d.date < from || !Number.isInteger(p) || p < 1 || p > 10000) continue;
      st.push(db.prepare('INSERT INTO fc_fit_days (takeoff, date, pilots) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET pilots = ?3').bind(s.takeoff, d.date, p));
      days++;
    }
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return { sites, days };
}

/**
 * Summene siden since (YYYY-MM-DD): { since, windy_ms, gusty_ms, leads: { 0|1: { yes|maybe|no: { days, measured, windy,
 * flown } } } }. Bare dager som er sjekket. takeoff gir bare det stedet.
 */
export async function fitTrack(db, { since = '2000-01-01', takeoff = null } = {}) {
  const { results } = await db.prepare(`SELECT l.lead, l.state, COUNT(*) AS days, SUM(l.checked = 1) AS measured,
      SUM(l.obs_wind > ?2 OR l.obs_gust > ?3) AS windy, SUM(d.pilots IS NOT NULL) AS flown
    FROM fc_fit_log l LEFT JOIN fc_fit_days d ON d.takeoff = l.takeoff AND d.date = l.date
    WHERE l.checked IN (1, 2) AND l.state IS NOT NULL AND l.date >= ?1 AND (?4 IS NULL OR l.takeoff = ?4)
    GROUP BY l.lead, l.state`).bind(since, WINDY_MS, GUSTY_MS, takeoff).all();
  const leads = {};
  for (const lead of [0, 1]) leads[lead] = Object.fromEntries(STATES.map((s) => [s, { days: 0, measured: 0, windy: 0, flown: 0 }]));
  for (const r of results) {
    if (!leads[r.lead] || !STATES.includes(r.state)) continue;
    leads[r.lead][r.state] = { days: r.days || 0, measured: r.measured || 0, windy: r.windy || 0, flown: r.flown || 0 };
  }
  return { since, windy_ms: WINDY_MS, gusty_ms: GUSTY_MS, leads };
}
