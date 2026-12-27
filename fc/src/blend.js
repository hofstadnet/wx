// Vår egen modell: værmodellene satt sammen, vektet etter hvor godt hver har truffet målingene ved stedet.
//
// - Treffsikkerheten kommer fra fc_verify (src/verify.js): summer per sted, modell, ledetid, felt og måned.
// - For hvert felt (vind, kast, temperatur, retning) får hver modell en skjevhet (bias = snittavvik) og en vekt
//   1 / (feilvarians etter at skjevheten er trukket fra). Retningen har ingen skjevhet og vekt 1 / snittfeil².
// - Værtype: sommer (april–september) og vinter læres hver for seg når det er nok data (MIN_N timer), ellers samlet.
//   Samme ledetid først, ellers alle ledetidene.
// - Steder med lite data trekkes mot snittet for alle stedene (SHRINK timer), så ett sted med få timer ikke gir ville
//   vekter. Har ingen modeller nok data, blir alle like (vanlig snitt) uten retting.
// - Varselet regnes per time av modellene som har en verdi: vektet snitt av hver modell rettet for skjevheten. Retningen
//   som vektet vektorsnitt. Nedbøren vektet uten retting. Skybasen regnes av temperatur og duggpunkt etterpå.
// - Den heter «samlet» i kontrakten og lagres som egen modell i fc_day framover, så den sjekkes mot målingene på samme
//   måte som de andre (src/verify.js), og evaluate() sammenligner den med den beste enkeltmodellen på måneder den ikke
//   har lært av.

export const BLEND = 'samlet';
export const MIN_N = 100;
export const SHRINK = 300;
export const FIELDS = [['wind', 'w'], ['gust', 'g'], ['temp', 't'], ['dir', 'd']];
export const season = (month) => { const m = +String(month).slice(5, 7); return m >= 4 && m <= 9 ? 'summer' : 'winter'; };

/** Summene lagt sammen per modell og felt på tre nivåer: samme ledetid og årstid, samme årstid, alt. */
export function aggregate(rows, { lead, month }) {
  const s = season(month), out = { exact: {}, season: {}, all: {} };
  const add = (lvl, r) => {
    const k = `${r.model}|${r.var}`, t = (out[lvl][k] ||= { model: r.model, var: r.var, n: 0, se: 0, sae: 0, sse: 0 });
    t.n += r.n; t.se += r.se; t.sae += r.sae; t.sse += r.sse;
  };
  for (const r of rows) {
    if (r.model === BLEND || !r.n) continue;
    add('all', r);
    if (season(r.month) === s) { add('season', r); if (r.lead_d === lead) add('exact', r); }
  }
  return out;
}

const pick = (agg, model, v) => {
  for (const lvl of ['exact', 'season', 'all']) { const t = agg[lvl][`${model}|${v}`]; if (t && t.n >= MIN_N) return t; }
  return agg.all[`${model}|${v}`] || null;
};
const stats = (t, v) => {
  if (!t || !t.n) return null;
  if (v === 'dir') { const mae = t.sae / t.n; return { n: t.n, bias: 0, var: mae * mae }; }
  const bias = t.se / t.n;
  return { n: t.n, bias, var: Math.max(0.01, t.sse / t.n - bias * bias) };
};

/**
 * Vektene for ett sted: { felt: { modell: { w, bias, n } } } med vektene summert til 1 per felt. own: radene for
 * stedet, pool: radene for alle stedene (begge fra fc_verify). models: modellene som kan være med.
 */
export function weightsFrom(own, pool, models, { lead = 1, month }) {
  const a = aggregate(own, { lead, month }), b = aggregate(pool, { lead, month }), out = {};
  for (const [v] of FIELDS) {
    const per = {};
    for (const m of models) {
      const p = stats(pick(b, m, v), v);
      if (!p || p.n < MIN_N) continue;
      const o = stats(pick(a, m, v), v), n = o ? o.n : 0, k = n / (n + SHRINK);
      const bias = o ? k * o.bias + (1 - k) * p.bias : p.bias, vr = o ? k * o.var + (1 - k) * p.var : p.var;
      per[m] = { w: 1 / vr, bias: v === 'dir' ? 0 : bias, n };
    }
    const sum = Object.values(per).reduce((x, y) => x + y.w, 0);
    if (sum > 0) for (const m of Object.keys(per)) per[m].w /= sum;
    out[v] = per;
  }
  return out;
}

/** Vektene for stedet fra databasen. before: bare måneder før denne (YYYY-MM), til testing. */
export async function weightsFor(db, point, models, { lead = 1, month, before = null } = {}) {
  month ||= new Date().toISOString().slice(0, 7);
  const lim = before ? ' AND month < ?2' : '';
  const own = (await db.prepare(`SELECT model, lead_d, var, month, n, se, sae, sse FROM fc_verify WHERE point = ?1${lim}`)
    .bind(...(before ? [point, before] : [point])).all()).results;
  const pool = await poolRows(db, before);
  return weightsFrom(own, pool, models, { lead, month });
}

const poolCache = new Map();
/** Summene for alle stedene, per modell, ledetid, felt og måned (lagres i minnet i ti minutter). */
export async function poolRows(db, before = null) {
  const k = before || '-', c = poolCache.get(k);
  if (c && Date.now() - c.at < 600e3 && c.db === db) return c.rows;
  const lim = before ? ' WHERE month < ?1' : '';
  const rows = (await db.prepare(`SELECT model, lead_d, var, month, SUM(n) AS n, SUM(se) AS se, SUM(sae) AS sae, SUM(sse) AS sse
    FROM fc_verify${lim} GROUP BY model, lead_d, var, month`).bind(...(before ? [before] : [])).all()).results;
  poolCache.set(k, { at: Date.now(), db, rows });
  return rows;
}

const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Én time: verdiene per modell ({ modell: { w, g, d, t, td, p } }) satt sammen med vektene. Modeller uten vekt for et
 * felt er ikke med i det feltet; har ingen vekt, brukes et vanlig snitt uten retting. Gir { w, g, d, t, td, p } eller null.
 */
export function mix(vals, W) {
  const ms = Object.keys(vals).filter((m) => vals[m] && vals[m].w != null);
  if (!ms.length) return null;
  const lin = (v, s, { fix = true, floor = null } = {}) => {
    const have = ms.filter((m) => vals[m][s] != null && Number.isFinite(vals[m][s]));
    if (!have.length) return null;
    const ww = W?.[v] || {}, use = have.filter((m) => ww[m]?.w > 0);
    const list = use.length ? use : have, tot = use.length ? use.reduce((a, m) => a + ww[m].w, 0) : list.length;
    let x = 0;
    for (const m of list) x += (use.length ? ww[m].w : 1) * (vals[m][s] - (use.length && fix ? ww[m].bias : 0));
    x /= tot;
    return r1(floor == null ? x : Math.max(floor, x));
  };
  const dir = () => {
    const have = ms.filter((m) => vals[m].d != null), ww = W?.dir || {}, use = have.filter((m) => ww[m]?.w > 0), list = use.length ? use : have;
    if (!list.length) return null;
    let x = 0, y = 0;
    for (const m of list) {
      const k = (use.length ? ww[m].w : 1) * Math.max(0.1, vals[m].w || 0), a = (vals[m].d * Math.PI) / 180;
      x += k * Math.cos(a); y += k * Math.sin(a);
    }
    return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
  };
  const t = lin('temp', 't');
  // Duggpunktet følger temperaturen: samme vekter og samme retting, og aldri over temperaturen
  const td0 = lin('temp', 'td', { fix: false }), tdBias = (() => {
    const ww = W?.temp || {}, use = ms.filter((m) => ww[m]?.w > 0 && vals[m].td != null);
    return use.length ? use.reduce((a, m) => a + ww[m].w * ww[m].bias, 0) / use.reduce((a, m) => a + ww[m].w, 0) : 0;
  })();
  const td = td0 == null ? null : r1(t == null ? td0 - tdBias : Math.min(t, td0 - tdBias));
  return { w: lin('wind', 'w', { floor: 0 }), g: lin('gust', 'g', { floor: 0 }), d: dir(), t, td, p: lin('precip', 'p', { fix: false, floor: 0 }) };
}

/** Rader i fc_day (kort format) for én dato og ledetid, alle modellene: den samlede raden, eller null. */
export function blendRow(rows, W) {
  const list = rows.filter((r) => r.model !== BLEND);
  if (list.length < 2) return null;
  const d0 = (r) => (typeof r.data === 'string' ? JSON.parse(r.data) : r.data);
  const ds = list.map((r) => ({ m: r.model, d: d0(r) })), n = Math.max(...ds.map((x) => x.d.w?.length || 0)), h0 = ds[0].d.h0;
  const out = { h0, w: [], g: [], d: [], t: [], td: [], c: [], p: [] };
  for (let k = 0; k < n; k++) {
    const vals = {};
    for (const x of ds) vals[x.m] = { w: x.d.w?.[k] ?? null, g: x.d.g?.[k] ?? null, d: x.d.d?.[k] ?? null, t: x.d.t?.[k] ?? null, td: x.d.td?.[k] ?? null, p: x.d.p?.[k] ?? null };
    const r = mix(vals, W) || {};
    for (const s of ['w', 'g', 'd', 't', 'td', 'p']) out[s].push(r[s] ?? null);
    out.c.push(null);
  }
  return out.w.some((x) => x != null) ? out : null;
}

/** Timene framover (kontraktformat) med den samlede modellen lagt til som egne timer. */
export function blendAhead(hours, W, cloudbase) {
  const by = new Map();
  for (const h of hours) { if (h.model === BLEND) continue; const k = h.valid; (by.get(k) || by.set(k, []).get(k)).push(h); }
  const out = [];
  for (const [valid, list] of by) {
    if (list.length < 2) continue;
    const vals = {};
    for (const h of list) vals[h.model] = { w: h.wind_ms, g: h.gust_ms, d: h.dir_deg, t: h.temp_c, td: h.dewpoint_c, p: h.precip_mm };
    const r = mix(vals, W);
    if (!r || r.w == null) continue;
    const f = list[0];
    out.push({ station: f.station, lat: f.lat, lon: f.lon, model: BLEND, issued: f.issued, valid, wind_ms: r.w, gust_ms: r.g, dir_deg: r.d,
      temp_c: r.t, dewpoint_c: r.td, cloud_low_pct: null, precip_mm: r.p, cloudbase_m: cloudbase(r.t, r.td), thermal_top_m: null });
  }
  return [...hours, ...out].sort((a, b) => a.valid.localeCompare(b.valid) || a.model.localeCompare(b.model));
}

// ---------- Testen: på måneder den ikke har lært av ----------
// Vektene læres bare av månedene før TEST_FROM, og den samlede modellen regnes for testmånedene med ledetid 1 for hvert
// sted, mot målingene fra wx. Den sammenlignes med hver enkeltmodell, med et vanlig snitt, og med «beste enkeltmodell»:
// den som hadde minst feil ved stedet i læringsmånedene (et valg man kunne gjort på forhånd). Resultatet lagres i
// fc_kv «blend-eval» og bygges opp noen steder per kjøring.

export const TEST_FROM = '2026-08', TEST_TO = '2026-09';
export const EVAL_POINTS = 8; // steder per kjøring
const EVAL_VARS = [['wind', 'w', 'wind_ms'], ['gust', 'g', 'gust_ms'], ['temp', 't', 'temp_c']];

const acc = (o, k, e) => { const t = (o[k] ||= { n: 0, sae: 0, sse: 0 }); t.n++; t.sae += Math.abs(e); t.sse += e * e; };

/** Feilene for ett sted: rader fra fc_day (ledetid 1), timene fra wx ({ sek: time }) og vektene. */
export function scorePoint(rows, byHour, W, trainBest) {
  const sums = {};
  const days = new Map();
  for (const r of rows) { if (r.model === BLEND) continue; (days.get(r.date) || days.set(r.date, []).get(r.date)).push(r); }
  for (const [date, list] of days) {
    const ds = list.map((r) => ({ m: r.model, d: typeof r.data === 'string' ? JSON.parse(r.data) : r.data }));
    const t0 = Date.parse(date + 'T00:00:00Z') / 1000, n = Math.max(...ds.map((x) => x.d.w?.length || 0));
    for (let k = 0; k < n; k++) {
      const o = byHour.get(t0 + (ds[0].d.h0 + k - 1) * 3600);
      if (!o) continue;
      const vals = {};
      for (const x of ds) vals[x.m] = { w: x.d.w?.[k] ?? null, g: x.d.g?.[k] ?? null, d: x.d.d?.[k] ?? null, t: x.d.t?.[k] ?? null, td: x.d.td?.[k] ?? null, p: x.d.p?.[k] ?? null };
      const have = Object.keys(vals).filter((m) => vals[m].w != null);
      if (have.length < 2) continue;
      const b = mix(vals, W), eq = mix(vals, null);
      for (const [v, s, f] of EVAL_VARS) {
        const ob = o[f];
        if (ob == null || !Number.isFinite(ob)) continue;
        const all = have.filter((m) => vals[m][s] != null);
        if (all.length < 2 || b?.[s] == null) continue;
        const S = (sums[v] ||= {});
        acc(S, BLEND, b[s] - ob);
        acc(S, 'snitt', eq[s] - ob);
        for (const m of all) acc(S, m, vals[m][s] - ob);
        const best = trainBest?.[v];
        if (best && vals[best]?.[s] != null) acc(S, 'beste', vals[best][s] - ob);
      }
    }
  }
  return sums;
}

/** Modellen med minst feil per felt ved stedet i læringsmånedene. */
export function bestOf(rows) {
  const out = {};
  for (const [v] of EVAL_VARS) {
    const by = {};
    for (const r of rows) if (r.var === v && r.model !== BLEND && r.lead_d === 1) { const t = (by[r.model] ||= { n: 0, sse: 0 }); t.n += r.n; t.sse += r.sse; }
    const ok = Object.entries(by).filter(([, t]) => t.n >= MIN_N).sort((a, b) => a[1].sse / a[1].n - b[1].sse / b[1].n);
    if (ok.length) out[v] = ok[0][0];
  }
  return out;
}

/** Én kjøring av testen: EVAL_POINTS nye steder. Gir { points, done }. */
export async function evaluate(env, { models, now = Date.now(), limit = EVAL_POINTS } = {}) {
  const db = env.FC_DB;
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'blend-eval'").first();
  let st = r ? JSON.parse(r.v) : null;
  // Starter på nytt hver uke, så nye læringsdata kommer med
  if (!st || st.test_from !== TEST_FROM || now - Date.parse(st.started) > 7 * 864e5) {
    st = { test_from: TEST_FROM, test_to: TEST_TO, started: new Date(now).toISOString(), updated: null, points: [], sums: {} };
  }
  const from = TEST_FROM + '-01', toD = new Date(Date.UTC(+TEST_TO.slice(0, 4), +TEST_TO.slice(5, 7), 0)).toISOString().slice(0, 10);
  // Bare steder som har læringsdata fra før testmånedene. Læringen henter bakover fra september, så testmånedene kommer
  // først: uten dette ble stedene merket som ferdige før de hadde noe å lære av.
  const cand = (await db.prepare(`SELECT DISTINCT point FROM fc_day WHERE lead_d = 1 AND date BETWEEN ?1 AND ?2 AND verified = 1
    AND point IN (SELECT DISTINCT point FROM fc_verify WHERE month < ?3)`)
    .bind(from, toD, TEST_FROM).all()).results.map((x) => x.point).filter((p) => !st.points.includes(p)).sort().slice(0, limit);
  const pool = await poolRows(db, TEST_FROM);
  for (const id of cand) {
    const own = (await db.prepare('SELECT model, lead_d, var, month, n, se, sae, sse FROM fc_verify WHERE point = ?1 AND month < ?2').bind(id, TEST_FROM).all()).results;
    const rows = (await db.prepare('SELECT model, date, data FROM fc_day WHERE point = ?1 AND lead_d = 1 AND date BETWEEN ?2 AND ?3')
      .bind(id, from, toD).all()).results;
    const got = await env.WX.hours([id], Date.parse(from + 'T00:00:00Z') / 1000 - 3600, Date.parse(toD + 'T00:00:00Z') / 1000 + 86400);
    const byHour = new Map(((got && got[id]) || []).map((h) => [Date.parse(h.time) / 1000, h]));
    st.points.push(id);
    if (!byHour.size || !own.length) continue;
    const W = weightsFrom(own, pool, models, { lead: 1, month: TEST_FROM });
    const s = scorePoint(rows, byHour, W, bestOf(own));
    for (const [v, per] of Object.entries(s)) for (const [m, t] of Object.entries(per)) {
      const a = ((st.sums[v] ||= {})[m] ||= { n: 0, sae: 0, sse: 0 });
      a.n += t.n; a.sae += t.sae; a.sse += t.sse;
    }
  }
  st.updated = new Date(now).toISOString();
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('blend-eval', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(JSON.stringify(st)).run();
  return { points: cand.length, done: st.points.length };
}

/** Testen som tabell: per felt og modell n, snittfeil og rmse, best først. */
export function evalTable(st) {
  if (!st) return null;
  const out = {};
  for (const [v, per] of Object.entries(st.sums || {})) {
    out[v] = Object.entries(per).filter(([, t]) => t.n > 0)
      .map(([m, t]) => ({ model: m, n: t.n, mae: Math.round((t.sae / t.n) * 100) / 100, rmse: Math.round(Math.sqrt(t.sse / t.n) * 100) / 100 }))
      .sort((a, b) => a.rmse - b.rmse);
  }
  return { test_from: st.test_from, test_to: st.test_to, train_before: st.test_from, points: st.points.length, updated: st.updated, vars: out };
}
