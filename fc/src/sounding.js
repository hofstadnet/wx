// Henting og lagring av soundingene (src/thermal.js, beslutning 0013).
//
// - Framover: tre døgn for ett sted og én modell, hentet når noen åpner termikken eller flyværet regnes ut, og lagret
//   FRESH_S (siden) eller OUTLOOK_S (flyværet). Egen kvote (FC_THERMAL_BUDGET, standard 1500 i døgnet).
// - Bakover: én dag fra arkivet over tidligere varsler, til å sammenligne med turene. En dag som er hentet, hentes
//   aldri igjen.
// - Hver time lagres også som en kort rad i fc_thermal (sted, modell, time, ledetid), første gang den er varslet med den
//   ledetiden. Raden skrives aldri om. Jobben sammenligner skybasen med den målte ved stasjonene (RPC lapse i wx)
//   når timen er over, så vi vet hvor godt hver modell treffer.

import { soundingUrl, soundingWeight, parseSounding, thermalHours, PAST_FROM } from './thermal.js';
import { thermalModels, defaultThermal } from './models.js';
import { osloOf } from './outlook.js';

export const FRESH_S = 3 * 3600;
export const OUTLOOK_S = 12 * 3600;
const STALE_S = 24 * 3600;
export const CHECK_PER_RUN = 40;
export const CHECK_DAYS = 3;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function spend(db, cost, budget, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-thermal'").first();
  const q = r ? JSON.parse(r.v) : null, used = q && q.day === day ? q.used : 0;
  if (used + cost > budget) return false;
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('quota-thermal', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1")
    .bind(JSON.stringify({ day, used: used + cost })).run();
  return true;
}

const COLS = ['top_m', 'base_m', 'ceiling_m', 'cu', 'wstar_ms', 'lapse_c_km', 'bl_m', 'wind_ms', 'dir_deg', 'cape_jkg', 'temp_c', 'dewpoint_c'];

/** De korte radene for timene, bare de som ikke finnes fra før med samme ledetid. */
export async function storeRows(db, point, model, hours, at) {
  const rows = hours.filter((h) => h.ceiling_m != null);
  if (!rows.length) return 0;
  const sql = `INSERT OR IGNORE INTO fc_thermal (point, model, valid, lead_d, at, ${COLS.join(', ')})
    VALUES (${['?', '?', '?', '?', '?', ...COLS.map(() => '?')].join(', ')})`;
  await db.batch(rows.map((h) => db.prepare(sql).bind(point, model, h.valid, h.lead_d, at,
    ...COLS.map((c) => (c === 'cu' ? (h.cu == null ? null : h.cu ? 1 : 0) : h[c])))));
  return rows.length;
}

/**
 * Soundingen for en stasjon: { station, name, elevation_m, model, models, issued, past, hours } der hours er timene i
 * schema/v1/thermal.json med profilen. null når stasjonen ikke er et sted her (privat eller ukjent).
 */
export async function sounding(env, station, { model = defaultThermal(), date = null, maxAge = FRESH_S, now = Date.now(), fetcher = fetch } = {}) {
  if (!model || !thermalModels()[model]) throw new RangeError('ukjent modell');
  const today = new Date(now).toISOString().slice(0, 10);
  if (date != null && (!DAY.test(date) || date < PAST_FROM || date >= today)) throw new RangeError('ugyldig dato');
  const db = env.FC_DB;
  const p = await db.prepare('SELECT id, name, lat, lon, elevation_m FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
  if (!p) return null;
  const kind = date || 'ahead', t = Math.floor(now / 1000);
  const row = await db.prepare('SELECT at, data FROM fc_sounding WHERE point = ?1 AND model = ?2 AND kind = ?3').bind(station, model, kind).first();
  const out = (r, fresh) => {
    const data = JSON.parse(r.data);
    return {
      station: p.id, name: p.name ?? null, lat: p.lat, lon: p.lon, elevation_m: p.elevation_m ?? null, model,
      models: Object.keys(thermalModels()), issued: new Date(r.at * 1000).toISOString().replace('.000Z', 'Z'), past: !!date, fresh,
      hours: thermalHours(p, model, data, date ? null : r.at, { levels: true }),
    };
  };
  if (row && (date || t - row.at < maxAge)) return out(row, true);
  const stale = () => (row && t - row.at < STALE_S ? out(row, false) : { ...emptyOf(p, model, date), fresh: false });
  if (!(await spend(db, soundingWeight(), Number(env.FC_THERMAL_BUDGET) || 1500, now))) return stale();
  try {
    const headers = { Accept: 'application/json' };
    if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
    const url = soundingUrl(p, model, { date });
    if (!url) return stale();
    const r = await fetcher(url, { headers, signal: AbortSignal.timeout(15e3) });
    if (!r.ok) return stale();
    const data = parseSounding(await r.json());
    if (!data) return stale();
    await db.prepare(`INSERT INTO fc_sounding (point, model, kind, at, data) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(point, model, kind) DO UPDATE SET at = ?4, data = ?5`).bind(station, model, kind, t, JSON.stringify(data)).run();
    await storeRows(db, station, model, thermalHours(p, model, data, date ? null : t), t);
    return out({ at: t, data: JSON.stringify(data) }, true);
  } catch {
    return stale();
  }
}

function emptyOf(p, model, date) {
  return { station: p.id, name: p.name ?? null, lat: p.lat, lon: p.lon, elevation_m: p.elevation_m ?? null, model,
    models: Object.keys(thermalModels()), issued: null, past: !!date, hours: [] };
}

/**
 * Sammenligner skybasen i varselet med den målte ved stasjonene (RPC lapse i wx) for timer som er over, i dagslys
 * 10–18 norsk tid, høyst CHECK_PER_RUN rader per kjøring. Skybasen i målingene er fra en lavtliggende stasjon, så den
 * sammenlignes med skybasen regnet fra modellens bakkeverdier, ikke med toppen.
 */
export async function checkThermal(env, { now = Date.now() } = {}) {
  const db = env.FC_DB;
  if (!env.WX || typeof env.WX.lapse !== 'function') return { skipped: 'no-wx' };
  const to = new Date(now - 2 * 3600e3).toISOString(), from = new Date(now - CHECK_DAYS * 864e5).toISOString();
  const { results } = await db.prepare(`SELECT t.point, t.model, t.valid, t.lead_d, p.lat, p.lon FROM fc_thermal t
    JOIN fc_points p ON p.id = t.point WHERE t.checked = 0 AND t.valid <= ?1 AND t.valid >= ?2 ORDER BY t.valid DESC LIMIT ?3`)
    .bind(to, from, CHECK_PER_RUN * 4).all();
  const cache = new Map();
  let n = 0, found = 0;
  const upd = db.prepare('UPDATE fc_thermal SET checked = ?5, obs_base_m = ?6, obs_lapse = ?7 WHERE point = ?1 AND model = ?2 AND valid = ?3 AND lead_d = ?4');
  const writes = [];
  for (const r of results) {
    const h = osloOf(Date.parse(r.valid)).hour;
    if (h < 10 || h > 18) { writes.push(upd.bind(r.point, r.model, r.valid, r.lead_d, 3, null, null)); continue; }
    const k = `${r.point}|${r.valid}`;
    if (!cache.has(k)) {
      if (n >= CHECK_PER_RUN) continue;
      n++;
      try { cache.set(k, await env.WX.lapse(r.lat, r.lon, r.valid)); } catch { cache.set(k, null); }
    }
    const m = cache.get(k);
    if (!m) continue; // prøves igjen neste kjøring
    const base = Number.isFinite(m.base_m) ? m.base_m : null, lapse = Number.isFinite(m.lapse_c_per_km) ? m.lapse_c_per_km : null;
    if (base != null || lapse != null) found++;
    writes.push(upd.bind(r.point, r.model, r.valid, r.lead_d, base != null || lapse != null ? 1 : 2, base, lapse));
  }
  // Timer for gamle til å sjekkes, gis opp
  writes.push(db.prepare('UPDATE fc_thermal SET checked = 2 WHERE checked = 0 AND valid < ?').bind(from));
  for (let i = 0; i < writes.length; i += 50) await db.batch(writes.slice(i, i + 50));
  return { asked: n, found };
}

/**
 * Hvor godt skybasen i varselet har truffet den målte ved stasjonen: per modell og ledetid { n, bias_m, mae_m } og
 * temperaturfallet { n, bias } (varselet bakke–700 hPa mot målt mellom stasjonene, bare som pekepinn).
 */
export async function thermalVerify(db, station, since) {
  const { results } = await db.prepare(`SELECT model, lead_d, COUNT(obs_base_m) AS n, AVG(base_m - obs_base_m) AS bias,
      AVG(ABS(base_m - obs_base_m)) AS mae, COUNT(obs_lapse) AS nl, AVG(lapse_c_km - obs_lapse) AS lbias
    FROM fc_thermal WHERE point = ?1 AND checked = 1 AND valid >= ?2 GROUP BY model, lead_d ORDER BY model, lead_d`)
    .bind(station, since).all();
  const r0 = (x) => (x == null ? null : Math.round(x)), r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
  return results.filter((r) => r.n || r.nl).map((r) => ({
    station, model: r.model, lead_d: r.lead_d, n: r.n, base_bias_m: r0(r.bias), base_mae_m: r0(r.mae),
    lapse_n: r.nl, lapse_bias: r1(r.lbias),
  }));
}

/**
 * De korte radene for et sted og dager (UTC), til Flylogg og analysen mot turene: [{ model, valid, lead_d, top_m, ... }].
 */
export async function thermalRows(db, station, from, to, { model = null } = {}) {
  let sql = `SELECT model, valid, lead_d, ${COLS.join(', ')}, obs_base_m, obs_lapse FROM fc_thermal WHERE point = ?1 AND valid >= ?2 AND valid < ?3`;
  const args = [station, `${from}T00:00:00Z`, `${to}T24:00:00Z`];
  if (model) { sql += ' AND model = ?4'; args.push(model); }
  const { results } = await db.prepare(sql + ' ORDER BY valid, model, lead_d').bind(...args).all();
  return results.map((r) => ({ station, ...r, cu: r.cu == null ? null : !!r.cu }));
}
