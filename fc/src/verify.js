// Treffsikkerheten: varslene i fc_day mot timeverdiene fra wx (RPC hours), per sted, modell, ledetid, felt og måned.
//
// - Varslet vind ved timen T er et øyeblikksbilde, og kast og nedbør gjelder timen før. Begge sammenlignes med
//   timeverdien som starter T − 1 t (obs_hour.hour er starten på timen).
// - Retning telles bare når målt vind er minst DIR_MIN m/s. hit er antallet innen 45°, sae summen av vinkelfeilen.
// - Lagret som summer (n, se, sae, sse), så månedene og stedene kan legges sammen: bias = se/n, mae = sae/n,
//   rmse = sqrt(sse/n).
// - En dag sjekkes først etter WAIT_D døgn, så målinger som kommer sent, er med.

import { addDays } from './collect.js';

export const WAIT_D = 2;
export const DIR_MIN = 2;
export const WINDOW_D = 40;
// Feltet i lagringen, feltet i timeverdien og navnet i fc_verify
export const CHECKS = [['w', 'wind_ms', 'wind'], ['g', 'gust_ms', 'gust'], ['t', 'temp_c', 'temp'], ['d', 'dir_deg', 'dir']];
const PER_CALL = 20; // stasjoner per kall til hours

export const angle = (a, b) => { const x = Math.abs(a - b) % 360; return x > 180 ? 360 - x : x; };

/** Summene for én varseldag mot timene ({ tid i sekunder: time }). Gir { var: { n, se, sae, sse, hit } }. */
export function score(data, byHour, date) {
  const out = {}, t0 = Date.parse(date + 'T00:00:00Z') / 1000;
  for (const [, , v] of CHECKS) out[v] = { n: 0, se: 0, sae: 0, sse: 0, hit: 0 };
  for (let k = 0; k < (data.w || []).length; k++) {
    const o = byHour.get(t0 + (data.h0 + k - 1) * 3600);
    if (!o) continue;
    for (const [s, f, v] of CHECKS) {
      const fc = data[s]?.[k], ob = o[f];
      if (fc == null || ob == null || !Number.isFinite(fc) || !Number.isFinite(ob)) continue;
      if (v === 'dir') {
        if (!(o.wind_ms >= DIR_MIN)) continue;
        const e = angle(fc, ob), a = out[v];
        a.n++; a.sae += e; a.sse += e * e; if (e <= 45) a.hit++;
        continue;
      }
      const e = fc - ob, a = out[v];
      a.n++; a.se += e; a.sae += Math.abs(e); a.sse += e * e;
    }
  }
  return out;
}

/** Én kjøring: høyst limit varseldager. Gir { days, points }. */
export async function verify(env, { now = Date.now(), limit = 5000 } = {}) {
  const db = env.FC_DB;
  const last = addDays(new Date(now).toISOString().slice(0, 10), -WAIT_D);
  const all = (await db.prepare(`SELECT point, model, date, lead_d, data FROM fc_day WHERE verified = 0 AND date <= ?1
    ORDER BY date, point LIMIT ?2`).bind(last, limit).all()).results;
  if (!all.length) return { days: 0, points: 0 };
  // Høyst WINDOW_D dager per kjøring: 20 stasjoner × 41 dager × 24 timer holder seg godt under grensen i hours
  // (50 000 stasjoner × timer per kall)
  const end = addDays(all[0].date, WINDOW_D - 1), results = all.filter((r) => r.date <= end);
  // Timene for hvert sted i tidsrommet radene dekker
  const span = new Map();
  for (const r of results) {
    const s = span.get(r.point) || { from: r.date, to: r.date };
    if (r.date < s.from) s.from = r.date; if (r.date > s.to) s.to = r.date;
    span.set(r.point, s);
  }
  const hours = new Map();
  const ids = [...span.keys()];
  for (let i = 0; i < ids.length; i += PER_CALL) {
    const part = ids.slice(i, i + PER_CALL);
    const from = part.map((id) => span.get(id).from).sort()[0], to = part.map((id) => span.get(id).to).sort().pop();
    let got = null;
    try {
      got = await env.WX.hours(part, Date.parse(from + 'T00:00:00Z') / 1000 - 3600, Date.parse(addDays(to, 1) + 'T00:00:00Z') / 1000);
    } catch (e) {
      // Et kall som avvises, skal ikke stoppe resten: disse stedene prøves igjen neste kjøring
      if (!(e instanceof RangeError) && e?.name !== 'RangeError') throw e;
      for (const id of part) hours.set(id, null);
      continue;
    }
    for (const id of part) {
      const m = new Map();
      for (const h of (got && got[id]) || []) m.set(Date.parse(h.time) / 1000, h);
      hours.set(id, m);
    }
  }
  const sums = new Map(), st = [];
  for (const r of results) {
    const by = hours.get(r.point);
    if (by === null) continue; // kallet ble avvist: prøves igjen
    if (by && by.size) {
      const s = score(JSON.parse(r.data), by, r.date), month = r.date.slice(0, 7);
      for (const [v, a] of Object.entries(s)) {
        if (!a.n) continue;
        const k = [r.point, r.model, r.lead_d, v, month].join('|'), t = sums.get(k) || { n: 0, se: 0, sae: 0, sse: 0, hit: 0 };
        for (const f of ['n', 'se', 'sae', 'sse', 'hit']) t[f] += a[f];
        sums.set(k, t);
      }
    }
    // verified 1: sjekket, 2: ingen målinger å sjekke mot
    st.push(db.prepare('UPDATE fc_day SET verified = ?5 WHERE point = ?1 AND model = ?2 AND date = ?3 AND lead_d = ?4')
      .bind(r.point, r.model, r.date, r.lead_d, by && by.size ? 1 : 2));
  }
  for (const [k, t] of sums) {
    const [point, model, lead, v, month] = k.split('|');
    st.push(db.prepare(`INSERT INTO fc_verify (point, model, lead_d, var, month, n, se, sae, sse, hit) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
      ON CONFLICT DO UPDATE SET n = n + ?6, se = se + ?7, sae = sae + ?8, sse = sse + ?9, hit = hit + ?10`)
      .bind(point, model, +lead, v, month, t.n, t.se, t.sae, t.sse, t.hit));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return { days: results.length, points: span.size };
}

// Dager uten målinger (verified 2) sjekkes igjen ukentlig, men bare de siste RECHECK_DAYS dagene: sene målinger og
// historikk for nye stasjoner kommer innen da. Eldre dager ble ellers satt tilbake og sjekket hver uke uten at noe kunne
// endre seg, og det ga to skrevne rader per dag (raden og indeksen) to ganger. Er det hentet historikk langt bakover,
// settes alle tilbake én gang for hånd: UPDATE fc_day SET verified = 0 WHERE verified = 2.
export const RECHECK_DAYS = 45;
export async function recheckNoObs(db, now) {
  const from = new Date(now - RECHECK_DAYS * 86400e3).toISOString().slice(0, 10);
  return (await db.prepare('UPDATE fc_day SET verified = 0 WHERE verified = 2 AND date >= ?').bind(from).run()).meta?.changes ?? 0;
}
