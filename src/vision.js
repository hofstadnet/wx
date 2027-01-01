// Vurdering av kamerabildene med en bildemodell (en prøve). Modellen ser på det siste lagrede bildet og svarer med
// faste felt: skydekke, cumulus, skybasen mot toppen, bølgeskyer, vind på vannet, sikt og nedbør. Svarene lagres i
// tabellen vision_obs, ett per kamera og time, så de kan sammenlignes med målingene og varslene. Bildene lagres ikke
// på nytt, og ingenting her vises på siden ennå.
//
// Oppsettet står bare i databasen (app_kv 'vision', JSON):
//   { url, model, auth, headers, effort, max_month, sun_min_deg, wind_max_ms, gust_max_ms, noon_hour, tz, hourly, boost }
// boost = { month: 'YYYY-MM', max_month, every_min: 30 } gir et høyere tak og et bilde hver halvtime i dagslys, bare i
// den måneden (UTC). Måneden etter gjelder max_month igjen av seg selv, uten at noen må rydde.
// headers er faste hoder uten hemmeligheter (for eksempel versjonen av API-et).
// url er adressen til tjenesten (https), auth navnet på nøkkelen i auth_keys (mode 'header'), og nøkkelen selv ligger
// i hemmeligheten med samme navn. Uten oppsett, nøkkel eller oppsett for nøkkelen er det av.
//
// Når et bilde vurderes (vision.js:dueReason):
// - Sola står minst sun_min_deg over horisonten ved kameraet, og vinden ved nærmeste stasjon siste halvtime er innenfor
//   wind_max_ms (snitt) og gust_max_ms (kast). Ved sterkere vind er det ikke flybart, og bildet trengs ikke.
// - Med hourly: true hver time i dagslys uansett vind, så skydekke og sikt kan sammenlignes med varslene time for time.
// - I tillegg ett bilde ved noon_hour lokal tid hver dag uansett vær, så de dårlige dagene også er med.
// - Høyst max_month vurderinger i måneden til sammen (reservert før hvert kall, også de som feiler), så prisen har et
//   tak. Et bilde som alt er vurdert, sendes ikke på nytt.
// - Med boost i måneden også et bilde ved halvtimen (reason 'half'), fordelt etter dagslyset: halvtimebildene tas bare
//   så lenge forbruket ligger under taket ganget med andelen av månedens dagslys som er gått (paceOk), så kreditten ikke
//   brukes opp i de mørke dagene først og lyset lenger ut i måneden blir med.
import { kvConf, httpsUrl } from './kvconf.js';
import { authSpecs, authSpec } from './auth.js';
import { tzOffsetMs } from './time.js';
import { toCamera } from './cameras.js';

export const VISION_FIELDS = ['sky_cover_pct', 'cumulus', 'base_vs_top', 'lenticular', 'water', 'visibility', 'precip'];
const HOUR = 3600e3;
const SHOTS = 'cam/';
const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/;

const num = (v, lo, hi, d) => (Number.isFinite(v) && v >= lo && v <= hi ? v : d);
export function checkVisionConf(c) {
  if (!c || typeof c !== 'object' || !httpsUrl(c.url) || typeof c.model !== 'string' || !/^[a-z0-9._-]{2,60}$/i.test(c.model)) return null;
  if (typeof c.auth !== 'string' || !/^[A-Z][A-Z0-9_]{1,40}$/.test(c.auth)) return null;
  return {
    url: c.url, model: c.model, auth: c.auth,
    headers: Object.fromEntries(Object.entries(c.headers && typeof c.headers === 'object' ? c.headers : {})
      .filter(([k, v]) => /^[a-z][a-z0-9-]{1,40}$/.test(k) && typeof v === 'string' && /^[\w.,-]{1,40}$/.test(v)).slice(0, 4)),
    effort: ['low', 'medium', 'high'].includes(c.effort) ? c.effort : 'low',
    max_month: num(c.max_month, 0, 20000, 600),
    sun_min_deg: num(c.sun_min_deg, -18, 30, 5),
    wind_max_ms: num(c.wind_max_ms, 0, 40, 8),
    gust_max_ms: num(c.gust_max_ms, 0, 50, 11),
    noon_hour: Number.isInteger(c.noon_hour) && c.noon_hour >= 0 && c.noon_hour <= 23 ? c.noon_hour : 12,
    hourly: c.hourly === true,
    tz: typeof c.tz === 'string' && /^[A-Za-z_]+\/[A-Za-z_]+$/.test(c.tz) ? c.tz : 'Europe/Oslo',
    boost: checkBoost(c.boost),
  };
}
function checkBoost(b) {
  if (!b || typeof b !== 'object' || typeof b.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(b.month)) return null;
  if (!Number.isFinite(b.max_month) || b.max_month < 0 || b.max_month > 20000) return null;
  return { month: b.month, max_month: b.max_month, every_min: b.every_min === 30 ? 30 : 60 };
}
/** Taket for måneden tidspunktet hører til: boost.max_month i boost-måneden, ellers max_month. */
export function capFor(conf, now) {
  return conf.boost && conf.boost.month === monthOf(now) ? conf.boost.max_month : conf.max_month;
}
/** Om halvtimebildene gjelder nå (boost med every_min 30 i denne måneden). */
export const halfHourOn = (conf, now) => !!conf.boost && conf.boost.month === monthOf(now) && conf.boost.every_min === 30;

/** Andelen av månedens dagslys (sola over sun_min_deg ved posisjonen) som er gått ved now, 0–1. Tipunkter hvert 10. min. */
export function daylightShare(lat, lon, sunMin, now) {
  const d = new Date(now), start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  let all = 0, gone = 0;
  for (let t = start; t < end; t += 600e3) if (sunElevation(lat, lon, t) >= sunMin) { all++; if (t <= now) gone++; }
  return all ? gone / all : 1;
}
/** Om det er rom for et halvtimebilde: forbruket er under taket ganget med andelen dagslys som er gått (pluss litt slakk). */
export function paceOk(conf, used, share, now) {
  return used < capFor(conf, now) * share + 12;
}
export const visionConf = (db) => kvConf(db, 'vision', checkVisionConf);

/** Solhøyden i grader ved posisjonen og tidspunktet (forenklet, nøyaktig til omtrent en halv grad). */
export function sunElevation(lat, lon, ms) {
  const rad = Math.PI / 180;
  const d = ms / 86400e3 - 10957.5; // dager siden J2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const ha = ((gmst * 15 + lon) * rad - ra);
  const el = Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha));
  return el / rad;
}

/** Hvorfor et bilde skal vurderes nå: 'flyable', 'hour', 'noon' eller null. wind = { wind, gust } siste halvtime eller null. */
export function dueReason(conf, { lat, lon, wind }, now) {
  const local = new Date(now + tzOffsetMs(now, conf.tz));
  if (local.getUTCHours() === conf.noon_hour) return 'noon';
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || sunElevation(lat, lon, now) < conf.sun_min_deg) return null;
  if (conf.hourly) return 'hour';
  if (!wind || !Number.isFinite(wind.wind)) return null;
  if (wind.wind > conf.wind_max_ms || (Number.isFinite(wind.gust) && wind.gust > conf.gust_max_ms)) return null;
  return 'flyable';
}

// Svaret modellen skal gi. Feltene er korte koder, så de kan telles og sammenlignes. Grensene (0–100, lengden på
// tekstene) står ikke i skjemaet, fordi ikke alle tjenester godtar dem der; clean() håndhever dem.
export const VISION_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['usable', 'sky_cover_pct', 'cumulus', 'base_vs_top', 'lenticular', 'water', 'visibility', 'precip', 'near', 'far', 'note'],
  properties: {
    usable: { type: 'boolean', description: 'Om bildet er lyst og klart nok til å vurdere' },
    sky_cover_pct: { type: 'integer', description: 'Prosent av synlig himmel, 0 til 100' },
    cumulus: { type: 'string', enum: ['none', 'few', 'building', 'towering', 'unknown'] },
    base_vs_top: { type: 'string', enum: ['above', 'at', 'below', 'no_base', 'unknown'] },
    lenticular: { type: 'boolean' },
    water: { type: 'string', enum: ['calm', 'ripples', 'whitecaps', 'many_whitecaps', 'not_visible'] },
    visibility: { type: 'string', enum: ['good', 'moderate', 'poor', 'fog'] },
    precip: { type: 'string', enum: ['none', 'showers_nearby', 'rain', 'snow', 'unknown'] },
    near: { type: 'string', description: 'Kort om forholdene ved kameraet' },
    far: { type: 'string', description: 'Kort om forholdene lenger unna' },
    note: { type: 'string', description: 'Annet som er viktig for en pilot, eller tomt' },
  },
};
const PROMPT = 'Bildet er fra et webkamera ved et startsted for paragliding. Beskriv været slik en pilot vil vite det. '
  + 'Skydekke i prosent av synlig himmel. Cumulus: none, few, building (vokser), towering (store, mulige byger). '
  + 'base_vs_top: om skybasen ligger over, ved eller under toppen kameraet står på (at = toppen i skyen). '
  + 'lenticular: linseformede skyer eller rotorskyer som tyder på bølger. '
  + 'water: hvordan vannflaten ser ut, hvis den synes (whitecaps = skumskavler). '
  + 'Svar unknown eller not_visible når det ikke kan sees, og usable=false når bildet er for mørkt eller uskarpt. '
  + 'near og far: én kort setning på norsk hver, høyst 150 tegn. note: høyst to korte setninger, høyst 250 tegn. Ikke beskriv personer, kjøretøy eller bygninger.';

/** Ber modellen vurdere ett bilde. Gir { result, tokens } eller kaster med en kort feil uten adresse eller nøkkel. */
export async function assess(env, conf, image, type, { fetcher = fetch, specs } = {}) {
  const s = authSpec(specs || await authSpecs(env.WX_DB), conf.auth);
  const key = env[conf.auth];
  if (!s || s.mode !== 'header' || !key) throw new Error('mangler nøkkel');
  const u = new URL(conf.url);
  if (u.hostname !== s.host || u.protocol !== 'https:') throw new Error('nøkkelen hører til en annen vert');
  let b64 = '';
  const bytes = new Uint8Array(image);
  for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  b64 = btoa(b64);
  const body = {
    model: conf.model, max_tokens: 4000,
    output_config: { effort: conf.effort, format: { type: 'json_schema', schema: VISION_SCHEMA } },
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: /png/.test(type) ? 'image/png' : 'image/jpeg', data: b64 } },
      { type: 'text', text: PROMPT },
    ] }],
  };
  const r = await fetcher(conf.url, {
    method: 'POST', body: JSON.stringify(body),
    headers: { ...conf.headers, 'content-type': 'application/json', [s.param]: key },
  });
  if (!r.ok) throw new Error(`svar ${r.status}`);
  const j = await r.json();
  if (j.stop_reason !== 'end_turn') throw new Error(`stopp ${String(j.stop_reason).slice(0, 30)}`);
  const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  let result;
  try { result = JSON.parse(text); } catch { throw new Error('ugyldig svar'); }
  const inTok = j.usage?.input_tokens || 0, outTok = j.usage?.output_tokens || 0;
  return { result: clean(result), tokens: inTok + outTok, in: inTok, out: outTok };
}

const ENUMS = Object.fromEntries(Object.entries(VISION_SCHEMA.properties).filter(([, p]) => p.enum).map(([k, p]) => [k, p.enum]));
/** Bare feltene i skjemaet, med gyldige verdier, og korte tekster. */
export function clean(r) {
  const out = { usable: r?.usable === true, lenticular: r?.lenticular === true };
  out.sky_cover_pct = Number.isInteger(r?.sky_cover_pct) && r.sky_cover_pct >= 0 && r.sky_cover_pct <= 100 ? r.sky_cover_pct : null;
  for (const [k, vals] of Object.entries(ENUMS)) out[k] = vals.includes(r?.[k]) ? r[k] : null;
  for (const [k, n] of [['near', 200], ['far', 200], ['note', 300]]) out[k] = typeof r?.[k] === 'string' ? r[k].replace(/[\u0000-\u001f<>]/g, ' ').slice(0, n) : '';
  return out;
}

/** Snitt og høyeste kast siste halvtime ved stasjonene, eller null. */
async function windAt(db, stations, now) {
  if (!stations.length) return null;
  const since = Math.floor(now / 1000) - 1800;
  const q = `SELECT avg(wind_ms) w, max(gust_ms) g, count(wind_ms) n FROM obs WHERE station IN (${stations.map(() => '?').join(',')}) AND time >= ?`;
  const r = await db.prepare(q).bind(...stations, since).first();
  return r && r.n > 0 ? { wind: r.w, gust: r.g } : null;
}

/** Stasjonene et kamera hører til (egen stasjon eller samme sted), med posisjon. */
async function stationsOf(db, c) {
  if (c.station) return (await db.prepare('SELECT id, lat, lon FROM stations WHERE id = ?').bind(c.station).all()).results;
  if (c.place) return (await db.prepare('SELECT id, lat, lon FROM stations WHERE place = ?').bind(c.place).all()).results;
  return [];
}

async function latestShot(env, id, now) {
  const page = await env.RAW.list({ prefix: `${SHOTS}${id}/`, startAfter: `${SHOTS}${id}/${String(now - HOUR).padStart(13, '0')}` });
  let best = null;
  for (const o of page.objects) { const at = Number(o.key.split('/')[2]); if (Number.isFinite(at) && at <= now && (!best || at > best)) best = at; }
  return best;
}

// Forbruket føres for seg (tabellen vision_usage, én rad per måned), ikke ved å telle svarene: hvert kall reserverer
// en plass før det sendes, med én SQL-setning som bare øker når taket ikke er nådd. Da holder taket også ved gjentatte
// og samtidige kjøringer, og kall som feiler, teller med.
const monthOf = (now) => new Date(now).toISOString().slice(0, 7);

/** Reserverer én vurdering i måneden. Gir true når det var plass. */
export async function reserve(db, conf, now) {
  const m = monthOf(now);
  await db.prepare('INSERT OR IGNORE INTO vision_usage (month) VALUES (?)').bind(m).run();
  const r = await db.prepare('UPDATE vision_usage SET reserved = reserved + 1 WHERE month = ?1 AND reserved < ?2').bind(m, capFor(conf, now)).run();
  return (r.meta?.changes || 0) === 1;
}
/** Fører ett kall. u er { in, out } med tokens fra svaret; summen føres også i tokens. */
async function settle(db, now, ok, u = {}) {
  const i = u.in || 0, o = u.out || 0;
  await db.prepare(`UPDATE vision_usage SET ${ok ? 'done = done + 1, tokens = tokens + ?2 + ?3, in_tok = in_tok + ?2, out_tok = out_tok + ?3' : 'failed = failed + 1'} WHERE month = ?1`)
    .bind(...(ok ? [monthOf(now), i, o] : [monthOf(now)])).run();
}
/** Forbruket i måneden: { month, reserved, done, failed, tokens }. */
export async function usage(db, now = Date.now()) {
  const m = monthOf(now);
  return (await db.prepare('SELECT month, reserved, done, failed, tokens FROM vision_usage WHERE month = ?').bind(m).first())
    || { month: m, reserved: 0, done: 0, failed: 0, tokens: 0 };
}

/**
 * Vurderer ett lagret bilde og lagrer svaret. Brukes av jobben og av prøven. Et bilde som alt er vurdert, sendes ikke
 * på nytt uten force. Gir svaret, 'done' når det fantes, null når bildet mangler, eller 'cap' når taket er nådd.
 */
export async function assessShot(env, conf, c, at, reason, { fetcher = fetch, specs, now = Date.now(), force = false } = {}) {
  if (!force && await env.WX_DB.prepare('SELECT 1 FROM vision_obs WHERE camera = ? AND at = ?').bind(c.id, at).first()) return 'done';
  const o = await env.RAW.get(`${SHOTS}${c.id}/${String(at).padStart(13, '0')}`);
  if (!o) return null;
  const image = await o.arrayBuffer();
  if (!await reserve(env.WX_DB, conf, now)) return 'cap';
  let got;
  try { got = await assess(env, conf, image, o.httpMetadata?.contentType || 'image/jpeg', { fetcher, specs }); } catch (e) { await settle(env.WX_DB, now, false); throw e; }
  await settle(env.WX_DB, now, true, got);
  await env.WX_DB.prepare(`INSERT INTO vision_obs (camera, at, reason, model, data, tokens, checked) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
    ON CONFLICT(camera, at) DO UPDATE SET reason = excluded.reason, model = excluded.model, data = excluded.data, tokens = excluded.tokens, checked = excluded.checked`)
    .bind(c.id, at, reason, conf.model, JSON.stringify(got.result), got.tokens, now).run();
  return got.result;
}

/**
 * En bestilt prøve (app_kv 'vision_trial', JSON { camera, from, to, every_h, limit }, eller en liste med høyst seks
 * slike) kjøres av jobben én gang og
 * slettes, så prøven kan settes i gang fra databasen uten innlogging. Gir svaret fra visionTrial, eller null.
 */
async function queuedTrial(env, fetcher, now) {
  const row = await env.WX_DB.prepare("SELECT v FROM app_kv WHERE k = 'vision_trial'").first().catch(() => null);
  if (!row) return null;
  await env.WX_DB.prepare("DELETE FROM app_kv WHERE k = 'vision_trial'").run();
  let list = [];
  try { list = [].concat(JSON.parse(row.v) || []).slice(0, 6); } catch { list = []; }
  let trial = 0, trialFailed = 0, error;
  for (const b of list) {
    const r = await visionTrial(env, { camera: b?.camera, from: b?.from, to: b?.to, every_h: b?.every_h, limit: b?.limit, force: b?.force === true, sun: b?.sun === true, fetcher, now });
    if (r.error) { error = r.error; continue; }
    trial += r.results.filter((x) => !x.error && !x.skipped).length; trialFailed += r.results.filter((x) => x.error).length;
  }
  return { trial, trial_failed: trialFailed, ...(error ? { error } : {}) };
}

/**
 * Jobben, én gang i timen (minutt 8): for hvert kamera med lagring, det siste bildet når det er grunn til å vurdere det.
 * Med half: true er det kjøringen ved halvtimen (minutt 38), som bare gjør noe med boost i måneden, bare i dagslys og
 * bare når forbruket ligger i takt med dagslyset (paceOk). Bestilte prøver kjøres bare ved hel time.
 */
export async function visionJob(env, { fetcher = fetch, now = Date.now(), half = false } = {}) {
  const conf = await visionConf(env.WX_DB);
  if (!conf || !env.RAW || !env[conf.auth]) return { assessed: 0, off: true };
  if (half && !halfHourOn(conf, now)) return { assessed: 0, half: 'av' };
  const trial = half ? null : await queuedTrial(env, fetcher, now);
  let used = half ? (await usage(env.WX_DB, now)).reserved : 0;
  const { results } = await env.WX_DB.prepare(
    'SELECT id, station, place, mode, image_url, archive_h FROM cameras WHERE enabled = 1 AND archive_h > 0').all();
  const specs = await authSpecs(env.WX_DB);
  let assessed = 0, skipped = 0, failed = 0, capped = false;
  for (const c of results) {
    if (capped) break;
    if (!ID.test(String(c.id)) || toCamera(c).mode !== 'image') continue;
    const st = await stationsOf(env.WX_DB, c);
    const pos = st.find((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon)) || {};
    let reason;
    if (half) {
      const lit = Number.isFinite(pos.lat) && Number.isFinite(pos.lon) && sunElevation(pos.lat, pos.lon, now) >= conf.sun_min_deg;
      reason = lit && paceOk(conf, used, daylightShare(pos.lat, pos.lon, conf.sun_min_deg, now), now) ? 'half' : null;
    } else reason = dueReason(conf, { lat: pos.lat, lon: pos.lon, wind: await windAt(env.WX_DB, st.map((s) => s.id), now) }, now);
    if (!reason) { skipped++; continue; }
    const at = await latestShot(env, c.id, now);
    if (!at) { skipped++; continue; }
    let r;
    try { r = await assessShot(env, conf, c, at, reason, { fetcher, specs, now }); } catch { failed++; continue; }
    if (r === 'cap') capped = true;
    else if (r && r !== 'done') { assessed++; used++; }
    else skipped++;
  }
  const out = { assessed, skipped, failed, ...(capped ? { capped } : {}) };
  return trial ? { ...out, ...trial } : out;
}

/** Prøven: vurderer opptil limit lagrede bilder i tidsrommet, uten grensene for vær og dagslys. Bare eieren. */
export async function visionTrial(env, { camera, from, to, every_h = 3, limit = 10, force = false, sun = false, fetcher = fetch, now = Date.now() } = {}) {
  const conf = await visionConf(env.WX_DB);
  if (!conf || !env.RAW || !env[conf.auth]) return { error: 'Bildevurderingen er ikke satt opp' };
  const c = await env.WX_DB.prepare('SELECT id, station, place, mode, image_url, archive_h FROM cameras WHERE id = ? AND enabled = 1').bind(String(camera)).first();
  if (!c || !ID.test(c.id)) return { error: 'Ukjent kamera' };
  const n = Math.max(1, Math.min(48, Number(limit) || 10));
  if ((await usage(env.WX_DB, now)).reserved >= capFor(conf, now)) return { error: 'Taket for måneden er nådd' };
  // Med sun: true bare bilder tatt i dagslys (sola over sun_min_deg ved kameraets stasjon), så mørke bilder ikke koster
  let lit = () => true;
  if (sun === true) {
    const pos = (await stationsOf(env.WX_DB, c)).find((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon));
    if (!pos) return { error: 'Kameraet har ingen posisjon' };
    lit = (at) => sunElevation(pos.lat, pos.lon, at) >= conf.sun_min_deg;
  }
  const page = await env.RAW.list({ prefix: `${SHOTS}${c.id}/`, startAfter: `${SHOTS}${c.id}/${String(Number(from) || 0).padStart(13, '0')}` });
  const end = Number(to) || now;
  const step = Math.max(0.5, Number(every_h) || 3) * HOUR;
  const picked = [];
  for (const at of page.objects.map((o) => Number(o.key.split('/')[2])).filter(Number.isFinite).sort((a, b) => a - b)) {
    if (at > end || picked.length >= n) break;
    if (!lit(at)) continue;
    if (!picked.length || at - picked[picked.length - 1] >= step) picked.push(at);
  }
  const specs = await authSpecs(env.WX_DB);
  const out = [];
  for (const at of picked) {
    const when = new Date(at).toISOString();
    let r;
    try { r = await assessShot(env, conf, c, at, 'trial', { fetcher, specs, now, force: force === true }); } catch (e) { out.push({ at: when, error: String(e.message).slice(0, 60) }); continue; }
    if (r === 'cap') { out.push({ at: when, error: 'Taket for måneden er nådd' }); break; }
    out.push(r === 'done' ? { at: when, skipped: 'vurdert før' } : r ? { at: when, ...r } : { at: when, error: 'Bildet finnes ikke' });
  }
  return { camera: c.id, model: conf.model, results: out };
}

/** Svarene for et kamera i tidsrommet, eldste først. Bare eieren. */
export async function visionResults(db, camera, from, to) {
  const { results } = await db.prepare('SELECT at, reason, model, data, tokens FROM vision_obs WHERE camera = ?1 AND at >= ?2 AND at <= ?3 ORDER BY at LIMIT 500')
    .bind(String(camera), Number(from) || 0, Number(to) || Date.now()).all();
  return results.map((r) => { let d = {}; try { d = JSON.parse(r.data); } catch { d = {}; } return { at: new Date(r.at).toISOString(), reason: r.reason, model: r.model, tokens: r.tokens, ...d }; });
}
