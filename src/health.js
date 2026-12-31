// Tilstanden til kildene og stasjonene, regnet ut én gang i timen (healthJob). Resultatet ligger i stations.alert
// (kort, fast tekst eller null) og vises på siden, og hele oversikten gir /api/admin/health til eieren.
//
// Kontrollene følger vanlig praksis for automatisk kvalitetskontroll av værstasjoner (WMO-retningslinjene og det nasjonale
// værtjenester bruker): grenser og indre samsvar ved innlesing (src/limits.js), og her i tillegg
// - stopp: kilden har ikke gitt nye målinger på lenge (mer enn 3 × takten og minst 2 timer),
// - fastlåst måler: vinden er nøyaktig den samme (oftest 0) i STUCK_H timer, mens andre stasjoner i nærheten har vind,
// - sprik mellom sensorer på samme sted: skålkors under halvparten av ultralyd i kulde tyder på ising,
// - lavt batteri: spenningen er under 90 % av vanlig nivå for stasjonen siste 30 dager.
// Tekstene er faste, så verken adresser eller innhold fra kilden havner i databasen eller loggen.

import { BATTERY } from './contract.js';
import { ensureSchema } from './schema.js';
import { STATION_ON } from './schedule.js';
import { distanceKm } from './api.js';
import { OBS_SINCE } from './history.js';

export const STUCK_H = 6;
// Uten temperaturmåler: samme 0,0 i alle målingene siste NO_TEMP_H timer, og minst NO_TEMP_N av dem. En ekte
// temperatur på nøyaktig 0,0 i et helt døgn skjer ikke.
export const NO_TEMP_H = 24;
export const NO_TEMP_N = 24;
export const ALERTS = {
  stopped: 'Ingen nye målinger på lenge',
  stuck: 'Vindmåleren ser ut til å stå fast',
  icing: 'Mulig ising: viser mye mindre vind enn sensoren ved siden av',
  battery: 'Lavt batteri',
  battery_falling: 'Batteriet faller raskt',
};
const now = () => Math.floor(Date.now() / 1000);
const STATUS_H = 2;
const SHARED_STOP_H = 6;

/** Kildene som har stoppet: { feed, station, since }. */
export async function stoppedFeeds(db, at = now()) {
  const { results } = await db.prepare(
    `SELECT id, station, last_obs, period_s, fails FROM feeds f WHERE enabled = 1 AND pause_until BETWEEN 0 AND ?1 AND ${STATION_ON('f', '?1')}`).bind(at).all();
  return results.filter((f) => {
    const limit = Math.max(2 * 3600, 3 * (f.period_s || 600));
    return f.last_obs == null ? f.fails >= 3 : at - f.last_obs > limit;
  }).map((f) => ({ feed: f.id, station: f.station, since: f.last_obs ?? null }));
}

/**
 * Siste kjente batterispenning per stasjon, med endring per døgn siste uke, lagret på stasjonen (battery_v, battery_at,
 * battery_trend), så den finnes også når stasjonen er stille. Stasjoner med batteri i obs siste 30 døgn, og de som alt
 * har en lagret spenning. Leser obs_hour bare per stasjon (primærnøkkelen), aldri hele tabellen.
 */
export async function batteryState(db, at = now()) {
  const { results: ids } = await db.prepare(
    `SELECT id FROM stations WHERE battery_at IS NOT NULL
     UNION SELECT s.id FROM stations s WHERE EXISTS
       (SELECT 1 FROM obs o WHERE o.station = s.id AND o.time >= ? AND o.battery_v IS NOT NULL)`).bind(at - 30 * 86400).all();
  const out = [];
  for (const { id } of ids) {
    const raw = await db.prepare(`SELECT time AS t, battery_v AS v FROM obs WHERE station = ? AND battery_v IS NOT NULL
                                   ORDER BY time DESC LIMIT 1`).bind(id).first();
    const hour = await db.prepare(`SELECT hour AS t, battery_v AS v FROM obs_hour WHERE station = ? AND hour >= ?
                                    AND battery_v IS NOT NULL ORDER BY hour DESC LIMIT 1`).bind(id, at - 400 * 86400).first();
    const last = raw && (!hour || raw.t >= hour.t) ? raw : hour;
    if (!last) continue;
    const week = await db.prepare(`SELECT AVG(battery_v) AS v FROM obs_hour WHERE station = ? AND hour BETWEEN ? AND ?
                                    AND battery_v IS NOT NULL`).bind(id, last.t - 8 * 86400, last.t - 6 * 86400).first();
    const trend = week?.v != null ? (last.v - week.v) / 7 : null;
    out.push({ id, v: last.v, at: last.t, trend });
  }
  if (out.length) await db.batch(out.map((b) => db.prepare(
    'UPDATE stations SET battery_v = ?, battery_at = ?, battery_trend = ? WHERE id = ?').bind(b.v, b.at, b.trend, b.id)));
  return out;
}

/** Regner ut varslene og lagrer dem på stasjonene. Gir oversikten. */
export async function healthJob(db, at = now()) {
  await ensureSchema(db);
  const alerts = new Map();
  const add = (id, key) => { if (id && id !== '*' && !alerts.has(id)) alerts.set(id, key); };

  const stopped = await stoppedFeeds(db, at);
  // En stasjon har stoppet bare når alle kildene dens har stoppet
  const { results: feedCount } = await db.prepare(`SELECT station, COUNT(*) AS n FROM feeds f WHERE enabled = 1 AND pause_until BETWEEN 0 AND ?1 AND ${STATION_ON('f', '?1')} GROUP BY station`).bind(at).all();
  const per = new Map(feedCount.map((r) => [r.station, r.n]));
  const stoppedPer = new Map();
  for (const s of stopped) stoppedPer.set(s.station, (stoppedPer.get(s.station) || 0) + 1);
  for (const [st, n] of stoppedPer) if (n >= (per.get(st) || 1)) add(st, 'stopped');

  // Stasjoner fra en felles kilde (stasjon «*»): kilden kan gå fint mens én
  // stasjon har stoppet. Stoppet når siste måling er eldre enn SHARED_STOP_H timer, men fra den siste uka (eldre er
  // nedlagt eller tatt ut, og varsles ikke). Stasjoner der kilden selv melder feil, får kildens tekst lenger ned.
  const { results: shared } = await db.prepare(
    `SELECT * FROM (SELECT s.id AS station, (SELECT MAX(o.time) FROM obs o WHERE o.station = s.id AND o.time >= ?1) AS last
      FROM stations s WHERE s.source_ref IS NOT NULL AND s.source_status IS NULL AND s.pause_until BETWEEN 0 AND ?2
        AND NOT EXISTS (SELECT 1 FROM feeds f WHERE f.station = s.id AND f.enabled = 1)
        AND EXISTS (SELECT 1 FROM feeds f WHERE f.station = '*' AND f.enabled = 1 AND f.pause_until BETWEEN 0 AND ?2 AND s.source_ref LIKE f.format || ':%'))
      WHERE last IS NOT NULL`).bind(at - 7 * 86400, at).all();
  for (const r of shared) if (at - r.last > SHARED_STOP_H * 3600) { add(r.station, 'stopped'); stopped.push({ feed: '*', station: r.station, since: r.last }); }

  // Fastlåst måler og ising: målingene de siste STUCK_H timene
  const since = at - STUCK_H * 3600;
  const { results: recent } = await db.prepare(
    `SELECT o.station, COUNT(*) AS n, MIN(o.wind_ms) AS lo, MAX(o.wind_ms) AS hi, AVG(o.wind_ms) AS avg, MIN(o.time) AS first,
            AVG(o.temp_c) AS t, s.lat, s.lon, s.place, s.sensor
       ${OBS_SINCE} AND o.time >= ? WHERE o.wind_ms IS NOT NULL GROUP BY o.station`).bind(since).all();
  for (const r of recent) {
    if (r.n < 4 || r.first > since + 3600 || r.lo !== r.hi) continue;
    const windyNear = recent.some((o) => o.station !== r.station && o.lat != null && r.lat != null && o.avg >= 3
      && distanceKm(o, r) <= 30);
    if (windyNear) add(r.station, 'stuck');
  }
  const byPlace = new Map();
  for (const r of recent) if (r.place) { if (!byPlace.has(r.place)) byPlace.set(r.place, []); byPlace.get(r.place).push(r); }
  for (const list of byPlace.values()) {
    const sonic = list.find((r) => r.sensor === 'ultrasonic');
    if (!sonic || sonic.avg < 3) continue;
    for (const r of list) if (r !== sonic && r.sensor === 'cup' && r.avg < 0.5 * sonic.avg && (r.t ?? sonic.t) <= 1) add(r.station, 'icing');
  }

  // Uten temperaturmåler: 0,0 i alle målingene de siste NO_TEMP_H timene (minst NO_TEMP_N). Da lagres 0 som manglende
  // fra og med det tidsrommet, merket temp_masked så verdien kan settes tilbake. Eldre målinger røres ikke.
  // Kommer det en annen temperatur senere, slås det av igjen.
  const tFrom = at - NO_TEMP_H * 3600;
  const { results: temps } = await db.prepare(
    `SELECT o.station, COUNT(o.temp_c) AS n, SUM(o.temp_c = 0) AS zero, s.no_temp ${OBS_SINCE} AND o.time >= ?
      GROUP BY o.station`).bind(tFrom).all();
  const noTemp = [];
  for (const r of temps) {
    if (!r.no_temp && r.n >= NO_TEMP_N && r.zero === r.n) {
      noTemp.push(r.station);
      await db.batch([
        db.prepare('UPDATE stations SET no_temp = 1 WHERE id = ?').bind(r.station),
        db.prepare('UPDATE obs SET temp_c = NULL, temp_masked = 1 WHERE station = ? AND temp_c = 0 AND time >= ?').bind(r.station, tFrom),
        db.prepare('UPDATE obs_hour SET temp_c = NULL, temp_masked = 1 WHERE station = ? AND temp_c = 0 AND hour >= ?')
          .bind(r.station, Math.floor(tFrom / 3600) * 3600),
      ]);
    } else if (r.no_temp && r.n > r.zero) {
      await db.prepare('UPDATE stations SET no_temp = 0 WHERE id = ?').bind(r.station).run();
    }
  }

  // Kilden melder selv om feil (tomt batteri, frakoblet) og stasjonen har ikke gitt tall på STATUS_H timer: kildens tekst
  const { results: said } = await db.prepare(
    `SELECT s.id, s.source_status FROM stations s WHERE s.source_status IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM obs o WHERE o.station = s.id AND o.time >= ?)`).bind(at - STATUS_H * 3600).all();
  for (const r of said) add(r.id, r.source_status);

  // Lavt batteri
  const { results: batt } = await db.prepare(
    `SELECT o.station, (SELECT battery_v FROM obs o2 WHERE o2.station = o.station AND o2.battery_v IS NOT NULL ORDER BY time DESC LIMIT 1) AS last,
            AVG(o.battery_v) AS usual, COUNT(*) AS n
       ${OBS_SINCE} AND o.time >= ? WHERE o.battery_v IS NOT NULL GROUP BY o.station`).bind(at - 30 * 86400).all();
  for (const b of batt) if (b.n >= 24 && b.last != null && b.last < 0.9 * b.usual) add(b.station, 'battery');
  for (const b of await batteryState(db, at)) {
    if (b.v < BATTERY.warn_v) add(b.id, `Lavt batteri: ${b.v.toFixed(2).replace('.', ',')} V`);
    else if (b.trend != null && b.trend < 0 && (b.v - BATTERY.sleep_v) / -b.trend < 14) add(b.id, 'battery_falling');
  }

  const st = [db.prepare('UPDATE stations SET alert = NULL WHERE alert IS NOT NULL')];
  for (const [id, key] of alerts) st.push(db.prepare('UPDATE stations SET alert = ? WHERE id = ?').bind(ALERTS[key] ?? key, id));
  await db.batch(st);
  return { stopped, alerts: Object.fromEntries(alerts), no_temp: noTemp };
}
