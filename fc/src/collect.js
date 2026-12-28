// Innsamlingen: stedene, kvoten og hentingen fra arkivet (src/modelapi.js, oppsettet i src/models.js).
//
// - Stedene er de åpne stasjonene i wx med posisjon (RPC stations). Private stasjoner gir wx aldri ut over RPC.
// - Framover: hvert sted hentes når det har gått FORWARD_D dager siden sist, for dagene som mangler fram til i går.
// - Læring: før arkivet hentes bakover, hentes periodene der wx har målinger (TRAIN, sommerhalvårene) for stedene som
//   har målinger der, med ledetid 1 og flere modeller (de med collect: false i fc_kv «models»). Det er det den samlede modellen lærer av
//   (src/blend.js). Et kall koster da en tredjedel av et vanlig.
// - Bakover: resten av kvoten går til å hente bakover til START, 14 dager per kall.
// - Kvoten (FC_BUDGET, standard 3500 i døgnet) er godt under den gratis grensen hos leverandøren (10 000), og lar plass
//   til modellværet i wx. Svarer arkivet med 429 eller «limit exceeded», stopper jobben: til neste kjøring (minuttgrensen), en time eller til neste døgn.

import { BLEND, blendRow, weightsFor } from './blend.js';
import { SPAN, TRAIN_LEADS, TRAIN_VARS, requestUrl, weight, parseRuns } from './modelapi.js';
import { collectModels, loadModels, modelApi, modelConf } from './models.js';

export const START = '2024-01-01';
export const FORWARD_D = 7;
export const MAX_POINTS = 400;
// Periodene med målinger i wx, nyeste først: hentes bakover fra slutten av hver periode
export const TRAIN = [['2026-04-01', '2026-09-30'], ['2025-04-01', '2025-09-30'], ['2024-04-01', '2024-09-30']];
export const TRAIN_PROBE = ['2026-07-01', '2025-07-01']; // dager som sier om wx har målinger ved stedet
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const today = (now) => new Date(now).toISOString().slice(0, 10);
export const modelsOf = (env) => {
  const l = String(env.FC_MODELS || '').split(',').map((s) => s.trim()).filter((s) => /^[a-z0-9_]{2,40}$/.test(s));
  return l.length ? l : collectModels();
};

// Hvilke steder som betyr mest for flyging: startsteder, målere nær et startsted, fjell og høyt liggende, landinger,
// så resten. Veistasjoner sist. Innenfor samme nivå høyest først, så id, så utvalget blir det samme hver gang.
export const NEAR_KM = 15;
const km = (a, b) => {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return 6371 * Math.hypot(x, y);
};
export function rankPoints(list) {
  const takeoffs = list.filter((s) => s.site === 'takeoff');
  const rank = (s) => {
    if (s.kind === 'road' || s.site === 'road') return 9;
    if (s.site === 'takeoff') return 0;
    if (takeoffs.some((t) => km(s, t) <= NEAR_KM)) return 1;
    if (s.site === 'mountain' || s.elevation_m >= 600) return 2;
    if (s.site === 'landing') return 3;
    return 4;
  };
  const r = new Map(list.map((s) => [s.id, rank(s)]));
  return [...list].sort((a, b) => r.get(a.id) - r.get(b.id) || (b.elevation_m ?? -1) - (a.elevation_m ?? -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// En stasjon står på starten når den er innen 500 m fra hovedstarten og høyst 150 m høyere eller lavere (samme regel
// som lenkene mellom stasjon og startsted i wx og Flylogg, src/takeoffs.js).
export const ON_TAKEOFF_KM = 0.5, ON_TAKEOFF_DZ = 150;
const SECTOR_OK = (x) => x && Number.isFinite(x.from) && Number.isFinite(x.to) && x.from >= 0 && x.from < 360 && x.to >= 0 && x.to < 360
  && (x.quality === 'good' || x.quality === 'marginal');

/**
 * Kobler stasjonene til startstedene i Flylogg (FlightsAccess.launchSectors over wx): for hvert startsted den nærmeste
 * stasjonen på starten, ikke vei. Har en stasjon på starten egne sektorer, beholder den dem. Ellers får den nærmeste
 * sektorene og navnet til stedet. Gir Map stasjons-id → { id, name, sectors|null }.
 */
export function onTakeoff(list, takeoffs) {
  const out = new Map();
  for (const t of Array.isArray(takeoffs) ? takeoffs : []) {
    if (!t || typeof t.id !== 'string' || !Number.isFinite(t.lat) || !Number.isFinite(t.lon)) continue;
    const sectors = Array.isArray(t.sectors) ? t.sectors.filter(SECTOR_OK).slice(0, 8) : [];
    const near = list.filter((s) => s.kind !== 'road' && s.site !== 'road' && km(s, t) <= ON_TAKEOFF_KM
      && !(Number.isFinite(s.elevation_m) && Number.isFinite(t.elevation_m) && Math.abs(s.elevation_m - t.elevation_m) > ON_TAKEOFF_DZ))
      .sort((a, b) => km(a, t) - km(b, t) || (a.id < b.id ? -1 : 1));
    if (!near.length) continue;
    const name = typeof t.name === 'string' ? t.name.slice(0, 80) : null;
    const own = near.filter((s) => Array.isArray(s.sectors) && s.sectors.length);
    for (const s of own) if (!out.has(s.id)) out.set(s.id, { id: t.id, name, sectors: null });
    if (!own.length && sectors.length && !out.has(near[0].id)) out.set(near[0].id, { id: t.id, name, sectors });
  }
  return out;
}

// Punktene for startsteder uten stasjon: id «to-<startsted>», høyst MAX_TAKEOFFS
export const TAKEOFF_PREFIX = 'to-', MAX_TAKEOFFS = 200;
const TAKEOFF_ID = /^[A-Za-z0-9_-]{1,60}$/;
const PLACE_KEYS = ['country', 'region', 'county', 'municipality', 'locality'];
const placeJson = (p) => {
  if (!p || typeof p !== 'object') return null;
  const o = Object.fromEntries(PLACE_KEYS.map((k) => [k, typeof p[k] === 'string' && p[k].trim() ? p[k].trim().slice(0, 80) : null]));
  return Object.values(o).some(Boolean) ? JSON.stringify(o) : null;
};

async function takeoffsOf(env) {
  if (!env.WX?.takeoffSectors) return [];
  try { const r = await env.WX.takeoffSectors(); return Array.isArray(r) ? r : []; } catch { return []; }
}

/** Stedene fra wx: nye legges inn, de som er borte, slås av. Gir { added, active }. */
export async function syncPoints(env, now = Date.now()) {
  const db = env.FC_DB, list = await env.WX.stations();
  const open = (Array.isArray(list) ? list : [])
    .filter((s) => s && typeof s.id === 'string' && Number.isFinite(s.lat) && Number.isFinite(s.lon) && s.visibility !== 'owner');
  // Stasjoner på et startsted i Flylogg regnes som startsted, og uten egne sektorer får de stedets
  const takeoffs = await takeoffsOf(env);
  const tk = onTakeoff(open, takeoffs);
  const marked = open.map((s) => (tk.has(s.id) ? { ...s, site: 'takeoff' } : s));
  // Over MAX_POINTS: de som betyr mest for flyging (rankPoints)
  const ok = rankPoints(marked).slice(0, MAX_POINTS).map((s) => open.find((o) => o.id === s.id));
  const start = addDays(today(now), -FORWARD_D - 1), at = Math.floor(now / 1000);
  // Navn, beliggenhet og sektorer trengs til flyværet (src/outlook.js)
  const st = ok.map((s) => {
    const t = tk.get(s.id), sectors = t?.sectors || (Array.isArray(s.sectors) && s.sectors.length ? s.sectors : null);
    return db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, done_to, back_to, added_at, name, site, sectors, takeoff, takeoff_name)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) ON CONFLICT(id) DO UPDATE SET lat = ?2, lon = ?3, elevation_m = ?4, active = 1,
      name = ?8, site = ?9, sectors = ?10, takeoff = ?11, takeoff_name = ?12`)
    .bind(s.id, s.lat, s.lon, Number.isFinite(s.elevation_m) ? s.elevation_m : null, start, addDays(start, 1), at,
      typeof s.name === 'string' ? s.name.slice(0, 80) : null, typeof s.site === 'string' ? s.site : null,
      sectors ? JSON.stringify(sectors) : null, t?.id ?? null, t?.name ?? null);
  });
  // Startsteder med retninger uten noen stasjon på starten: et eget punkt (kind «takeoff») bare til flyværet, med
  // stedet (fylke, kommune) fra wx. Det hentes ikke arkiv, læring eller kontroll for dem, siden ingen måler står der.
  const covered = new Set([...tk.values()].filter((t) => ok.some((s) => tk.get(s.id) === t)).map((t) => t.id));
  const free = takeoffs.filter((t) => t && TAKEOFF_ID.test(String(t.id)) && Number.isFinite(t.lat) && Number.isFinite(t.lon)
    && !covered.has(t.id) && Array.isArray(t.sectors) && t.sectors.some(SECTOR_OK)).slice(0, MAX_TAKEOFFS);
  for (const t of free) {
    const sectors = t.sectors.filter(SECTOR_OK).slice(0, 8), name = typeof t.name === 'string' ? t.name.slice(0, 80) : null;
    st.push(db.prepare(`INSERT INTO fc_points (id, lat, lon, elevation_m, kind, done_to, back_to, added_at, name, site, sectors, takeoff, takeoff_name, place, train_obs)
      VALUES (?1, ?2, ?3, ?4, 'takeoff', ?5, ?6, ?7, ?8, 'takeoff', ?9, ?10, ?8, ?11, 0) ON CONFLICT(id) DO UPDATE SET lat = ?2, lon = ?3, elevation_m = ?4,
      active = 1, name = ?8, sectors = ?9, takeoff = ?10, takeoff_name = ?8, place = ?11`)
      .bind(`${TAKEOFF_PREFIX}${t.id}`, t.lat, t.lon, Number.isFinite(t.elevation_m) ? t.elevation_m : null, START, START, at, name,
        JSON.stringify(sectors), t.id, placeJson(t.place)));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  const ids = JSON.stringify(ok.map((s) => s.id));
  await db.prepare(`UPDATE fc_points SET active = 0 WHERE kind = 'station' AND id NOT IN (SELECT value FROM json_each(?1))`).bind(ids).run();
  // Uten svar fra Flylogg beholdes punktene for startstedene som de var
  if (takeoffs.length) await db.prepare(`UPDATE fc_points SET active = 0 WHERE kind = 'takeoff' AND id NOT IN (SELECT value FROM json_each(?1))`)
    .bind(JSON.stringify(free.map((t) => `${TAKEOFF_PREFIX}${t.id}`))).run();
  const n = await db.prepare('SELECT COUNT(*) AS n FROM fc_points WHERE active = 1').first();
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('points-at', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(String(now)).run();
  return { stations: ok.length, takeoffs: free.length, active: n.n, flylogg: takeoffs.length > 0 };
}

// Ekstra modeller til den samlede modellen: modellene i fc_kv «models» med collect: false (eller den eldre lista
// fc_kv «extra-models»). De hentes til læringen (ledetid 1) og varselet framover, ikke i hele arkivet.
const ID_RE = /^[a-z0-9_.-]{2,40}$/;
export async function extraModels(db) {
  await loadModels(db);
  const conf = modelConf().models.filter((m) => !m.collect).map((m) => m.api);
  let old = [];
  try { const l = JSON.parse((await kv(db, 'extra-models')) || '[]'); old = Array.isArray(l) ? l.filter((m) => ID_RE.test(m)) : []; } catch { old = []; }
  return [...new Set([...conf, ...old])].slice(0, 6);
}

/** Modellene til læringen og varselet framover: de vanlige og de ekstra, uten dem kilden har avvist. */
export async function allModels(env) {
  const bad = new Set(JSON.parse((await kv(env.FC_DB, 'bad-models')) || '[]'));
  return [...new Set([...modelsOf(env), ...(await extraModels(env.FC_DB))])].filter((m) => !bad.has(m));
}

/** Merker en ekstra modell som kilden ikke kjenner (svar 400 som nevner den), så den ikke spørres om igjen. */
export async function markBad(db, text) {
  const hit = (await extraModels(db)).filter((m) => String(text).includes(m));
  if (!hit.length) return false;
  const bad = new Set(JSON.parse((await kv(db, 'bad-models')) || '[]'));
  hit.forEach((m) => bad.add(m));
  await setKv(db, 'bad-models', JSON.stringify([...bad]));
  return true;
}

/** Neste periode å lære av etter dagen d (bakover), eller 'done'. */
export function trainStep(next, span = SPAN) {
  const i = TRAIN.findIndex(([a, b]) => next >= a && next <= b);
  if (i < 0) return { from: null, to: null, after: 'done' };
  const [a] = TRAIN[i], from = [a, addDays(next, -(span - 1))].sort().pop();
  const after = from > a ? addDays(from, -1) : (TRAIN[i + 1] ? TRAIN[i + 1][1] : 'done');
  return { from, to: next, after };
}

/** Om wx har målinger ved stedene i sommerhalvåret: én dag per periode, 20 steder per kall. Gir antallet sjekket. */
export async function probeTrain(env, limit = 100) {
  const db = env.FC_DB;
  const pts = (await db.prepare("SELECT id FROM fc_points WHERE active = 1 AND kind = 'station' AND train_obs IS NULL LIMIT ?").bind(limit).all()).results.map((r) => r.id);
  for (let i = 0; i < pts.length; i += 20) {
    const part = pts.slice(i, i + 20), has = new Set();
    for (const d of TRAIN_PROBE) {
      const t = Date.parse(d + 'T00:00:00Z') / 1000;
      const got = await env.WX.hours(part, t, t + 86400);
      for (const id of part) if (got?.[id]?.length) has.add(id);
    }
    await db.batch(part.map((id) => db.prepare('UPDATE fc_points SET train_obs = ?2, train_next = COALESCE(train_next, ?3) WHERE id = ?1')
      .bind(id, has.has(id) ? 1 : 0, TRAIN[0][1])));
  }
  return pts.length;
}

async function kv(db, k) { const r = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind(k).first(); return r ? r.v : null; }
const setKv = (db, k, v) => db.prepare('INSERT INTO fc_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(k, v).run();

/** Brukt kvote i dag (UTC). */
export async function used(db, now = Date.now()) {
  const v = await kv(db, 'quota');
  const q = v ? JSON.parse(v) : null;
  return q && q.day === today(now) ? q.used : 0;
}

/** Arbeidet: framover først (eldst først), så bakover (nyest først). */
export async function plan(db, now, max) {
  const last = addDays(today(now), -1), due = addDays(today(now), -FORWARD_D);
  const fwd = (await db.prepare(`SELECT id, lat, lon, elevation_m, done_to, back_to FROM fc_points
    WHERE active = 1 AND kind = 'station' AND fails < 5 AND done_to <= ?1 ORDER BY done_to LIMIT ?2`).bind(due, max).all()).results
    .map((p) => ({ p, dir: 'fwd', from: addDays(p.done_to, 1), to: [last, addDays(p.done_to, SPAN)].sort()[0] }));
  const train = fwd.length >= max ? [] : (await db.prepare(`SELECT id, lat, lon, elevation_m, done_to, back_to, train_next FROM fc_points
    WHERE active = 1 AND kind = 'station' AND fails < 5 AND train_obs = 1 AND train_next IS NOT NULL AND train_next <> 'done' ORDER BY train_next DESC, id LIMIT ?1`)
    .bind(max - fwd.length).all()).results
    .map((p) => { const st = trainStep(p.train_next); return { p, dir: 'train', from: st.from, to: st.to, after: st.after }; })
    .filter((w) => w.from);
  const used2 = fwd.length + train.length;
  const back = used2 >= max ? [] : (await db.prepare(`SELECT id, lat, lon, elevation_m, done_to, back_to FROM fc_points
    WHERE active = 1 AND kind = 'station' AND fails < 5 AND back_to > ?1 ORDER BY back_to DESC LIMIT ?2`).bind(START, max - used2).all()).results
    .map((p) => ({ p, dir: 'back', from: [START, addDays(p.back_to, -SPAN)].sort().pop(), to: addDays(p.back_to, -1) }));
  return [...fwd, ...train, ...back].filter((w) => w.from <= w.to);
}

/** Den samlede modellen for radene fra ett kall: én rad per dato og ledetid. Gir antallet. */
export async function storeBlend(db, point, got, models, at) {
  const groups = new Map();
  for (const r of got) { const k = `${r.date}|${r.lead_d}`; (groups.get(k) || groups.set(k, []).get(k)).push(r); }
  const W = {}, st = [];
  for (const [k, list] of groups) {
    const [date, lead] = k.split('|'), l = +lead;
    W[l] ||= await weightsFor(db, point, models, { lead: l, month: date.slice(0, 7) });
    const data = blendRow(list, W[l]);
    if (data) st.push(db.prepare(`INSERT INTO fc_day (point, model, date, lead_d, data, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT DO NOTHING`).bind(point, BLEND, date, l, JSON.stringify(data), at));
  }
  for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
  return st.length;
}

// Grensene hos kilden: per minutt (stopper bare denne kjøringen), per time (venter en time) og per døgn (venter til
// neste døgn, UTC). Ukjent tekst behandles som timegrensen.
class Quota extends Error { constructor(kind = 'hour') { super('kvote'); this.stop = true; this.kind = kind; } }
export const quotaKind = (text) => (/minutely/i.test(text) ? 'minute' : /daily/i.test(text) ? 'day' : 'hour');
// Høyst så mye av kvoten i én kjøring, så jobbene som går samtidig, holder seg under minuttgrensen hos kilden
export const RUN_WEIGHT = 300;

async function fetchRuns(env, w, models, fetcher, opt = {}) {
  const headers = { Accept: 'application/json' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const url = requestUrl(w.p, w.from, w.to, models, opt);
  if (!url) throw new Quota();
  const r = await fetcher(url, { headers, signal: AbortSignal.timeout(30e3) });
  const text = await r.text();
  if (r.status === 429 || /limit exceeded/i.test(text)) throw new Quota(quotaKind(text));
  if (r.status === 400 && await markBad(env.FC_DB, text)) { const e = new Error('modell'); e.retry = true; throw e; }
  if (!r.ok) throw new Error(`status ${r.status}`);
  return parseRuns(JSON.parse(text), models, opt);
}

/**
 * Én kjøring: høyst calls kall og innenfor kvoten for døgnet. Gir { calls, rows, failed, used }.
 * Radene skrives med ON CONFLICT DO NOTHING: et varsel som alt er lagret, blir stående som det var.
 */
export async function collect(env, { now = Date.now(), fetcher = fetch, calls = 40 } = {}) {
  await loadModels(env.FC_DB, now);
  const db = env.FC_DB, models = modelsOf(env), budget = Number(env.FC_BUDGET) || 3500;
  // Uten oppsett i fc_kv (src/models.js) hentes ingenting
  if (!modelApi().runs_url || !models.length) return { skipped: 'mangler oppsett' };
  let trainModels = await allModels(env);
  const trainOpt = { leads: TRAIN_LEADS, vars: TRAIN_VARS };
  let spent = await used(db, now), sent = 0, rows = 0, failed = 0;
  // Svarte kilden at grensen er nådd, venter vi en time (ikke resten av døgnet)
  const pause = Number(await kv(db, 'quota-pause')) || 0;
  if (now < pause) return { calls: 0, rows: 0, failed: 0, used: spent, paused: true };
  const work = await plan(db, now, calls);
  let runSpent = 0;
  const at = Math.floor(now / 1000);
  for (const w of work) {
    const train = w.dir === 'train', ms = train ? trainModels : models, opt = train ? trainOpt : {};
    const cost = weight((Date.parse(w.to) - Date.parse(w.from)) / 864e5 + 1, ms, opt);
    if (spent + cost > budget || runSpent + cost > (Number(env.FC_RUN_WEIGHT) || RUN_WEIGHT)) break;
    spent += cost; runSpent += cost; sent++;
    let got;
    try { got = await fetchRuns(env, w, ms, fetcher, opt); } catch (e) {
      if (e.stop) {
        spent -= cost; sent--;
        if (e.kind !== 'minute') await setKv(db, 'quota-pause', String(e.kind === 'day' ? Date.parse(addDays(today(now), 1) + 'T00:05:00Z') : now + 3600e3));
        break;
      }
      if (e.retry) { trainModels = await allModels(env); continue; } // prøves igjen uten modellen neste gang
      failed++;
      await db.prepare('UPDATE fc_points SET fails = fails + 1 WHERE id = ?').bind(w.p.id).run();
      continue;
    }
    const st = got.map((r) => db.prepare(`INSERT INTO fc_day (point, model, date, lead_d, data, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT DO NOTHING`).bind(w.p.id, r.model, r.date, r.lead_d, JSON.stringify(r.data), at));
    st.push(w.dir === 'fwd'
      ? db.prepare('UPDATE fc_points SET done_to = ?2, fails = 0 WHERE id = ?1').bind(w.p.id, w.to)
      : train ? db.prepare('UPDATE fc_points SET train_next = ?2, fails = 0 WHERE id = ?1').bind(w.p.id, w.after)
        : db.prepare('UPDATE fc_points SET back_to = ?2, fails = 0 WHERE id = ?1').bind(w.p.id, w.from));
    for (let i = 0; i < st.length; i += 100) await db.batch(st.slice(i, i + 100));
    rows += got.length;
    // Framover: den samlede modellen lagres som egen modell, så den sjekkes mot målingene som de andre
    if (w.dir === 'fwd' && got.length) rows += await storeBlend(db, w.p.id, got, ms, at);
  }
  await setKv(db, 'quota', JSON.stringify({ day: today(now), used: spent }));
  return { calls: sent, rows, failed, used: spent };
}
