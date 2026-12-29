// Dager som kan klaffe (beslutning 0014): kjenner igjen mønsteret i været på gode flydager fra historikken i de nye
// varslene, per startsted. En prøve: den sier hvor mye en dag ligner dager det har gått bra, ikke at det blir bra.
//
// - Fasit: et sammendrag per startsted og dag fra Flylogg (importFlyDays): antall piloter, lengste tur og høyeste
//   termikktopp. Uten navn og pilot-id. En dag ingen fløy, er ukjent, ikke dårlig, men telles som «ikke god» i
//   læringen fordi vi ikke vet bedre. Det står i svaret.
// - Været: en regional værmodell fra et åpent arkiv (src/gridsource.js), kjøringen kl. 12 UTC dagen før, i ruta nærmest
//   startstedet. Kilden står i databasen (fc_kv «klaff:source»), ikke i repoet. Historikken fylles bakover til 2020
//   (april–september), 20 dager per time.
// - Læringen: logistisk regresjon per sted, lært på nytt når fasiten eller historikken har endret seg, høyst én
//   gang i døgnet. Hvor godt den treffer, måles ved å lære på alle sesonger unntatt én og prøve på den (per sesong).
// - Svaret: poeng 0–100 (hvor stor andel av dagene i historikken som lignet mindre på en god dag), hvor ofte dager med
//   så høye poeng var gode i prøvene, feltene som trakk mest opp og ned, og de mest like dagene noen fløy.

import { gridIndex, fetchRun, fetchZ0, dayFeatures, validSource } from './gridsource.js';

export const FEATURES = ['top', 'blh', 'tmax', 'spread', 'cl', 'lo', 'cv', 'g', 'w', 'w8', 'rh8', 'lr', 'pr'];
export const LABELS = {
  top: 'termikktopp', blh: 'grenselag', tmax: 'temperatur', spread: 'høy skybase', cl: 'skydekke', lo: 'lavt skydekke',
  cv: 'byger', g: 'kast', w: 'vind ved bakken', w8: 'vind i høyden', rh8: 'fukt i høyden', lr: 'temperaturfall', pr: 'nedbør',
};
export const START = '2020-04-01';
export const MONTHS = [4, 5, 6, 7, 8, 9];
export const GOOD_KM = 15;
export const GOOD_ABOVE = 800; // termikktopp minst så mye over startstedet
export const MIN_GOOD = 15;
export const MIN_SEASONS = 2;
/** Kilden fra databasen (src/gridsource.js, SOURCE_FIELDS), eller null. */
export async function readSource(db) {
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'klaff:source'").first();
  let src = null;
  try { src = r ? JSON.parse(r.v) : null; } catch { /* ugyldig */ }
  return validSource(src) ? src : null;
}

export const BACKFILL = 20; // dager per kjøring og sted (to kall per dag)
const DAY = 864e5;

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(Date.parse(d + 'T00:00:00Z') + n * DAY);
const inSeason = (d) => MONTHS.includes(+d.slice(5, 7));

export function isGood(day, takeoff) {
  if (!day) return false;
  return (day.km ?? 0) >= GOOD_KM || (day.top != null && takeoff != null && day.top >= takeoff + GOOD_ABOVE);
}

// ---------- Fasiten fra Flylogg ----------

const SITE_ID = /^[A-Za-z0-9_-]{1,40}$/, DATE = /^\d{4}-\d{2}-\d{2}$/;
const num = (x, lo, hi) => (Number.isFinite(x) && x >= lo && x <= hi ? x : null);

/**
 * Sammendraget for stedene fra Flylogg erstatter det som lå der: [{ id, name, lat, lon, takeoff_m, days: [{ date, pilots,
 * km, top_m }] }]. Bare tall, ingen navn på piloter. Gir antall steder og dager lagret.
 */
export async function importFlyDays(db, sites, now = Date.now()) {
  if (!Array.isArray(sites) || sites.length > 200) throw new RangeError('ugyldig');
  const src = await readSource(db);
  let n = 0;
  for (const s of sites) {
    if (!SITE_ID.test(String(s?.id)) || !Array.isArray(s.days) || s.days.length > 20000) throw new RangeError('ugyldig');
    const lat = num(s.lat, 50, 75), lon = num(s.lon, -10, 40);
    if (lat == null || lon == null) throw new RangeError('ugyldig');
    const g = src ? gridIndex(src.proj, lat, lon) : null;
    const name = String(s.name ?? '').slice(0, 80), takeoff = num(s.takeoff_m, 0, 3000);
    const old = await db.prepare('SELECT j, i FROM fc_klaff_sites WHERE id = ?').bind(s.id).first();
    const moved = !old || !g || old.j !== g.j || old.i !== g.i;
    await db.prepare(`INSERT INTO fc_klaff_sites (id, name, lat, lon, takeoff_m, j, i, z0, active, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9)
      ON CONFLICT(id) DO UPDATE SET name = ?2, lat = ?3, lon = ?4, takeoff_m = ?5, j = ?6, i = ?7, z0 = CASE WHEN ?10 THEN NULL ELSE z0 END, active = ?8, updated_at = ?9`)
      .bind(s.id, name, lat, lon, takeoff, g?.j ?? null, g?.i ?? null, g || !src ? 1 : 0, now, moved ? 1 : 0).run();
    if (moved && old) await db.prepare('DELETE FROM fc_klaff_wx WHERE site = ?').bind(s.id).run();
    const rows = s.days.filter((d) => DATE.test(String(d?.date)));
    const stmts = [db.prepare('DELETE FROM fc_klaff_days WHERE site = ?').bind(s.id)];
    for (const d of rows) stmts.push(db.prepare('INSERT OR REPLACE INTO fc_klaff_days (site, date, pilots, km, top_m) VALUES (?, ?, ?, ?, ?)')
      .bind(s.id, d.date, Math.max(0, Math.min(999, Math.round(Number(d.pilots) || 0))), num(d.km, 0, 2000), num(d.top_m, 0, 9000)));
    for (let k = 0; k < stmts.length; k += 100) await db.batch(stmts.slice(k, k + 100));
    await db.prepare("INSERT INTO fc_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2").bind('klaff:import:' + s.id, String(now)).run();
    n += rows.length;
  }
  return { sites: sites.length, days: n };
}

// ---------- Været fra kilden ----------

async function saveWx(db, site, date, lead, run, data, now) {
  await db.prepare(`INSERT INTO fc_klaff_wx (site, date, lead, run, data, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(site, date, lead) DO UPDATE SET run = ?4, data = ?5, at = ?6`).bind(site, date, lead, run, JSON.stringify(data), now).run();
}

/** Dagene i sesongen fra START til i går som mangler ledetid 1, nyeste først. */
export async function missingDays(db, site, today, limit) {
  const { results } = await db.prepare('SELECT date FROM fc_klaff_wx WHERE site = ? AND lead = 1').bind(site).all();
  const have = new Set(results.map((r) => r.date)), out = [];
  for (let d = addDays(today, -1); d >= START && out.length < limit; d = addDays(d, -1)) {
    // Utenfor sesongen: hopp til 1. oktober samme år (eller året før), så neste dag er 30. september
    if (!inSeason(d)) { d = d.slice(5, 7) > '09' ? `${d.slice(0, 4)}-10-01` : `${+d.slice(0, 4) - 1}-10-01`; continue; }
    if (!have.has(d)) out.push(d);
  }
  return out;
}

/**
 * Jobben (hver time): terreng for nye steder, varselet for i morgen og i overmorgen fra dagens kjøring kl. 12 (når den
 * er i arkivet), og BACKFILL dager bakover per sted. Så læring og poeng.
 */
// Hentingen stopper etter BUDGET_MS, så resten av timesjobben og læringen rekker å gå. Det som står igjen, hentes neste time.
export const BUDGET_MS = 5 * 60e3;
export async function klaffJob(env, { now = Date.now(), fetcher = fetch, backfill = BACKFILL, budget = BUDGET_MS, clock = Date.now } = {}) {
  const until = clock() + budget;
  const db = env.FC_DB, today = iso(now);
  const src = await readSource(db);
  if (!src) return { skipped: 'ingen kilde' };
  // Steder fra før kilden fantes, får ruta nå
  const { results: noGrid } = await db.prepare('SELECT id, lat, lon FROM fc_klaff_sites WHERE active = 1 AND j IS NULL').all();
  for (const s of noGrid) {
    const g = gridIndex(src.proj, s.lat, s.lon);
    await db.prepare('UPDATE fc_klaff_sites SET j = ?, i = ?, active = ? WHERE id = ?').bind(g?.j ?? null, g?.i ?? null, g ? 1 : 0, s.id).run();
  }
  const { results: sites } = await db.prepare('SELECT * FROM fc_klaff_sites WHERE active = 1 AND j IS NOT NULL').all();
  let fetched = 0, failed = 0, stopped = false;
  for (const s of sites) {
    if (clock() >= until) { stopped = true; break; }
    const pt = { j: s.j, i: s.i };
    try {
      if (s.z0 == null) {
        s.z0 = await fetchZ0(src, pt, addDays(today, -1), { fetcher, env });
        await db.prepare('UPDATE fc_klaff_sites SET z0 = ? WHERE id = ?').bind(s.z0, s.id).run();
      }
      // Kjøringen kl. 12 ligger i arkivet et par timer etter
      const run = new Date(now).getUTCHours() >= 16 ? today : addDays(today, -1);
      const have = await db.prepare('SELECT run FROM fc_klaff_wx WHERE site = ? AND date = ? AND lead = 1').bind(s.id, addDays(run, 1)).first();
      if (!have && inSeason(addDays(run, 1)) || !have && inSeason(addDays(run, 2))) {
        const r = await fetchRun(src, pt, run, 21, 51, { fetcher, env });
        await saveWx(db, s.id, addDays(run, 1), 1, run, dayFeatures(r, 0, s.z0), now);
        await saveWx(db, s.id, addDays(run, 2), 2, run, dayFeatures(r, 24, s.z0), now);
        fetched++;
      }
    } catch { failed++; }
    for (const d of await missingDays(db, s.id, today, backfill)) {
      if (clock() >= until) { stopped = true; break; }
      try {
        const r = await fetchRun(src, pt, addDays(d, -1), 21, 27, { fetcher, env });
        await saveWx(db, s.id, d, 1, addDays(d, -1), dayFeatures(r, 0, s.z0), now);
        fetched++;
      } catch (e) {
        // Mangler kjøringen i arkivet, prøves dagen ikke igjen
        if (e.status === 404 || /mangler/.test(e.message)) await saveWx(db, s.id, d, 1, addDays(d, -1), null, now);
        failed++;
      }
    }
  }
  let trained = 0;
  for (const s of sites) {
    if (await train(db, s, now)) trained++;
    await logScores(db, s.id, today, now);
  }
  return { sites: sites.length, fetched, failed, trained, ...(stopped ? { more: true } : {}) };
}

// ---------- Læringen ----------

export function fitLogistic(X, y, { lam = 1, iter = 3000, rate = 0.5 } = {}) {
  const n = X.length, m = X[0].length, mu = new Array(m).fill(0), sd = new Array(m).fill(0);
  for (const r of X) r.forEach((v, k) => { mu[k] += v / n; });
  for (const r of X) r.forEach((v, k) => { sd[k] += (v - mu[k]) ** 2 / n; });
  for (let k = 0; k < m; k++) sd[k] = Math.sqrt(sd[k]) || 1;
  const Z = X.map((r) => r.map((v, k) => (v - mu[k]) / sd[k]));
  const w = new Array(m + 1).fill(0);
  for (let it = 0; it < iter; it++) {
    const g = new Array(m + 1).fill(0);
    for (let a = 0; a < n; a++) {
      let s = w[0];
      for (let k = 0; k < m; k++) s += w[k + 1] * Z[a][k];
      const e = 1 / (1 + Math.exp(-s)) - y[a];
      g[0] += e;
      for (let k = 0; k < m; k++) g[k + 1] += e * Z[a][k];
    }
    for (let k = 0; k <= m; k++) w[k] -= (rate * (g[k] + (k ? lam * w[k] : 0))) / n;
  }
  return { mu, sd, w };
}
export function predict(model, x) {
  let s = model.w[0];
  for (let k = 0; k < x.length; k++) s += model.w[k + 1] * ((x[k] - model.mu[k]) / model.sd[k]);
  return 1 / (1 + Math.exp(-s));
}
export function auc(s, t) {
  let p = 0, n = 0, sum = 0;
  for (let a = 0; a < s.length; a++) if (t[a]) { p++; for (let b = 0; b < s.length; b++) if (!t[b]) sum += s[a] > s[b] ? 1 : s[a] === s[b] ? 0.5 : 0; } else n++;
  return p && n ? Math.round((sum / (p * n)) * 100) / 100 : null;
}

/** Feltene som tall, med snittet der et felt mangler. */
function matrix(rows) {
  const mean = FEATURES.map((f) => { const v = rows.map((r) => r.wx[f]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; });
  return { X: rows.map((r) => FEATURES.map((f, k) => r.wx[f] ?? mean[k])), mean };
}

async function loadRows(db, site) {
  const { results } = await db.prepare(`SELECT w.date, w.data, d.pilots, d.km, d.top_m FROM fc_klaff_wx w
    LEFT JOIN fc_klaff_days d ON d.site = w.site AND d.date = w.date WHERE w.site = ? AND w.lead = 1 AND w.data != 'null' ORDER BY w.date`).bind(site).all();
  return results.map((r) => ({ date: r.date, wx: JSON.parse(r.data), day: r.pilots ? { pilots: r.pilots, km: r.km, top: r.top_m } : null }));
}

/** Lær modellen for et sted når fasiten eller historikken har endret seg (høyst én gang i døgnet). Gir true om den ble lært. */
export async function train(db, site, now = Date.now()) {
  const key = 'klaff:model:' + site.id;
  const imp = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind('klaff:import:' + site.id).first();
  if (!imp) return false;
  const old = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind(key).first();
  const rows = (await loadRows(db, site.id)).filter((r) => r.date < iso(now));
  const stamp = `${imp.v}:${rows.length}`;
  const prev = old ? JSON.parse(old.v) : null;
  if (prev && (prev.stamp === stamp || now - prev.at < DAY)) return false;
  const model = buildModel(rows, site.takeoff_m);
  model.stamp = stamp; model.at = now;
  await db.prepare('INSERT INTO fc_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(key, JSON.stringify(model)).run();
  return true;
}

/** Modellen og prøven fra radene: { ready, reason?, days, flown, good, seasons, test: {...}, fit, mean, train, flownDays }. */
export function buildModel(rows, takeoff) {
  const y = rows.map((r) => (isGood(r.day, takeoff) ? 1 : 0)), fl = rows.map((r) => (r.day ? 1 : 0));
  const years = [...new Set(rows.map((r) => r.date.slice(0, 4)))];
  const seasons = years.filter((yr) => rows.some((r, k) => y[k] && r.date.startsWith(yr)));
  const base = { ready: false, days: rows.length, flown: fl.reduce((a, b) => a + b, 0), good: y.reduce((a, b) => a + b, 0), seasons: years.length };
  if (base.good < MIN_GOOD || years.length < MIN_SEASONS || seasons.length < MIN_SEASONS) return { ...base, reason: 'for lite historikk' };
  const { X, mean } = matrix(rows);
  // Prøven: lær på alle sesonger unntatt én, og prøv på den
  const S = new Array(rows.length).fill(0), perYear = {};
  for (const yr of years) {
    const tr = rows.map((r) => !r.date.startsWith(yr)), Xt = X.filter((_, k) => tr[k]), yt = y.filter((_, k) => tr[k]);
    if (!yt.some(Boolean)) continue;
    const m = fitLogistic(Xt, yt, { iter: 800 });
    rows.forEach((r, k) => { if (!tr[k]) S[k] = predict(m, X[k]); });
    const ix = rows.map((r, k) => (r.date.startsWith(yr) ? k : -1)).filter((k) => k >= 0);
    perYear[yr] = auc(ix.map((k) => S[k]), ix.map((k) => y[k]));
  }
  const order = S.map((s, k) => k).sort((a, b) => S[b] - S[a]), n20 = Math.max(1, Math.round(rows.length / 5));
  // Hvor ofte dager med så høye poeng var gode i prøven: poengene er rangen blant dagene
  const rank = new Array(rows.length);
  order.forEach((k, r) => { rank[k] = Math.round(100 * (1 - r / rows.length)); });
  const bands = [80, 60, 40, 0].map((lo, b, arr) => {
    const hi = b ? arr[b - 1] : 101, ix = rank.map((s, k) => (s >= lo && s < hi ? k : -1)).filter((k) => k >= 0);
    return { from: lo, days: ix.length, good: ix.filter((k) => y[k]).length, flown: ix.filter((k) => fl[k]).length };
  });
  const fit = fitLogistic(X, y);
  const train = X.map((x) => predict(fit, x)).sort((a, b) => a - b).map((p) => Math.round(p * 1e4) / 1e4);
  const flownDays = rows.map((r, k) => (r.day ? { date: r.date, x: X[k].map((v, f) => Math.round(((v - fit.mu[f]) / fit.sd[f]) * 100) / 100), pilots: r.day.pilots, km: r.day.km, top_m: r.day.top, good: !!y[k] } : null)).filter(Boolean);
  return {
    ...base, ready: true,
    test: { auc_good: auc(S, y), auc_flown: auc(S, fl), auc_among_flown: auc(S.filter((_, k) => fl[k]), y.filter((_, k) => fl[k])),
      top20_good: order.slice(0, n20).filter((k) => y[k]).length, per_season: perYear, bands },
    fit, mean, train, flownDays,
  };
}

// ---------- Etterkontrollen ----------

/** Poenget for i dag og i morgen skrives én gang (det som var varslet), så det kan sammenlignes med fasiten etterpå. */
export async function logScores(db, site, today, now) {
  const m = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind('klaff:model:' + site).first();
  const model = m ? JSON.parse(m.v) : null;
  if (!model?.ready) return;
  const { results } = await db.prepare("SELECT date, lead, data FROM fc_klaff_wx WHERE site = ? AND date >= ? AND data != 'null'").bind(site, today).all();
  for (const r of results) {
    await db.prepare('INSERT OR IGNORE INTO fc_klaff_log (site, date, lead, score, at) VALUES (?, ?, ?, ?, ?)')
      .bind(site, r.date, r.lead, scoreDay(model, JSON.parse(r.data)).score, now).run();
  }
}

/** Etterkontrollen så langt: dagene med poeng minst 60 dagen før, og hvor mange av dem noen fløy og som ble gode. */
async function liveCheck(db, site, takeoff, today) {
  const { results } = await db.prepare(`SELECT l.score, d.pilots, d.km, d.top_m FROM fc_klaff_log l
    LEFT JOIN fc_klaff_days d ON d.site = l.site AND d.date = l.date WHERE l.site = ? AND l.lead = 1 AND l.date < ?`).bind(site, today).all();
  const hi = results.filter((r) => r.score >= 60);
  return { days: results.length, high: hi.length, high_flown: hi.filter((r) => r.pilots).length,
    high_good: hi.filter((r) => r.pilots && isGood({ km: r.km, top: r.top_m }, takeoff)).length };
}

// ---------- Svaret ----------

/** Poengene for en dag: rang blant dagene i historikken, sjansen fra modellen, det som trakk mest, og like flydager. */
export function scoreDay(model, wx) {
  const x = FEATURES.map((f, k) => wx[f] ?? model.mean[k]);
  const p = predict(model.fit, x);
  let lo = 0, hi = model.train.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (model.train[m] < p) lo = m + 1; else hi = m; }
  const score = Math.round((100 * lo) / Math.max(1, model.train.length));
  const z = x.map((v, k) => (v - model.fit.mu[k]) / model.fit.sd[k]);
  const parts = FEATURES.map((f, k) => ({ field: f, label: LABELS[f], effect: Math.round(model.fit.w[k + 1] * z[k] * 100) / 100 }));
  const up = parts.filter((c) => c.effect > 0.15).sort((a, b) => b.effect - a.effect).slice(0, 2);
  const down = parts.filter((c) => c.effect < -0.15).sort((a, b) => a.effect - b.effect).slice(0, 2);
  const like = model.flownDays.map((d) => ({ d, dist: d.x.reduce((s, v, k) => s + (v - z[k]) ** 2, 0) }))
    .sort((a, b) => a.dist - b.dist).slice(0, 3).map(({ d }) => ({ date: d.date, pilots: d.pilots, km: d.km, top_m: d.top_m, good: d.good }));
  const band = model.test.bands.find((b) => score >= b.from);
  return { score, chance: Math.round(p * 100) / 100, up, down, similar: like,
    band: band ? { from: band.from, days: band.days, good: band.good, flown: band.flown } : null };
}

/** Svaret for alle stedene (schema/v1/klaff.json): poeng for i dag og de neste dagene, og hvor godt det har truffet. */
export async function readKlaff(db, now = Date.now()) {
  const today = iso(now), src = await readSource(db);
  const { results: sites } = await db.prepare('SELECT id, name, lat, lon, takeoff_m FROM fc_klaff_sites WHERE active = 1 ORDER BY name').all();
  const out = [];
  for (const s of sites) {
    const m = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind('klaff:model:' + s.id).first();
    const model = m ? JSON.parse(m.v) : null;
    const site = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, takeoff_m: s.takeoff_m,
      history: model ? { days: model.days, flown: model.flown, good: model.good, seasons: model.seasons } : null,
      ready: !!model?.ready, reason: model?.ready ? null : model?.reason || 'lærer ennå', test: model?.ready ? model.test : null,
      check: await liveCheck(db, s.id, s.takeoff_m, today), days: [] };
    if (model?.ready) {
      const { results } = await db.prepare('SELECT date, lead, run, data FROM fc_klaff_wx WHERE site = ? AND date >= ? AND data != \'null\' ORDER BY date, lead').bind(s.id, today).all();
      const seen = new Set();
      for (const r of results) {
        if (seen.has(r.date)) continue; // korteste ledetid først
        seen.add(r.date);
        const wx = JSON.parse(r.data);
        site.days.push({ date: r.date, lead_d: r.lead, issued: `${r.run}T12:00:00Z`, thermal_top_m: wx.top == null ? null : Math.round(wx.top), ...scoreDay(model, wx) });
      }
    }
    out.push(site);
  }
  return { generated: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), trial: true, source: src ? `${src.credit}, kjøringen kl. 12 UTC dagen før` : null,
    good_day: { km: GOOD_KM, above_takeoff_m: GOOD_ABOVE }, sites: out };
}
