// Varselmodulen i værtjenesten (beslutning 0011). Egen Worker og database: henter varsler fra flere værmodeller,
// slik de var før timen kom, og regner ut hvor godt hver modell har truffet ved hver stasjon.
//
// - Jobben (hver time): stedene fra wx én gang i døgnet, så hentingen (src/collect.js) og treffsikkerheten
//   (src/verify.js). Hver del har egen feilhåndtering, og ingenting her kan stoppe innsamlingen i wx.
// - Ut går bare RPC-en FcApi (service binding). Ingen adresse, ingen HTTP-API.

import { runJob as run, jobsState } from './runjob.js';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { ensureSchema } from './schema.js';
import { syncPoints, collect, addDays, probeTrain, allModels } from './collect.js';
import { weightsFor, blendAhead, evaluate, evalTable } from './blend.js';
import { cloudbase } from './contract.js';
import { verify, recheckNoObs } from './verify.js';
import { toHours, toVerify, modelName } from './contract.js';
import { loadModels, modelApiId, thermalModels, defaultThermal, publicModels } from './models.js';
import { ahead } from './ahead.js';
import { buildOutlook, readOutlook, REFRESH_S, LIMITS } from './outlook.js';
import { siteFit, fitAt, sitesNow } from './sitefit.js';
import { siteVerify } from './siteverify.js';
import { logFit, checkFit, importFitDays, fitTrack } from './fitlog.js';
import { favoritesFit } from './favfit.js';
import { sounding, checkThermal, thermalVerify, thermalRows } from './sounding.js';
import { soundingAt } from './point.js';
import { areaAhead } from './area.js';
import { klaffJob, importFlyDays, readKlaff } from './klaff.js';
import { gridJob } from './gridmaps.js';

// Bare FcApi og default eksporteres: Workers godtar bare håndterere og klasser som navngitte eksporter.
const VERSION = 1;
const GRID_CRON = '*/10 * * * *';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_:.*-]{1,80}$/;
const modelId = (m) => modelApiId(m);
// Skjemaet og modelloppsettet (fc_kv, src/models.js) før hvert kall
const ready = async (db) => { await ensureSchema(db); await loadModels(db); };


/** Én gang i døgnet: stedene fra wx, nye forsøk for steder som feilet, og dager uten målinger sjekkes igjen ukentlig. */
const DAILY_V = 3;
async function daily(env, now) {
  // DAILY_V økes når utvalget av steder endres i koden, så det regnes på nytt med en gang etter publisering
  const db = env.FC_DB, day = `${new Date(now).toISOString().slice(0, 10)}:${DAILY_V}`;
  const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'daily'").first();
  if (r && r.v === day) return { skipped: true };
  // Svarte ikke Flylogg med startstedene, prøves stedene igjen etter en time (samme døgn), ikke først i morgen
  const retry = Number((await db.prepare("SELECT v FROM fc_kv WHERE k = 'daily-retry'").first())?.v) || 0;
  if (r && r.v === `${day}:uten-startsteder` && now < retry) return { skipped: true };
  const s = await syncPoints(env, now);
  if (!s.flylogg) await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('daily-retry', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(String(now + 3600e3)).run();
  await db.prepare('UPDATE fc_points SET fails = 0').run();
  if (new Date(now).getUTCDay() === 1) await recheckNoObs(db, now);
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('daily', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(s.flylogg ? day : `${day}:uten-startsteder`).run();
  return s;
}

async function runScheduled(env, now = Date.now()) {
  await ready(env.FC_DB);
  // Utfallet av hver jobb lagres i fc_kv, så Været kan melde det til Status (src/runjob.js)
  const runJob = (id, fn) => run(id, fn, undefined, env.FC_DB);
  await runJob('fc-points', () => daily(env, now));
  await runJob('fc-train-probe', () => probeTrain(env));
  await runJob('fc-collect', () => collect(env, { now, calls: Number(env.FC_CALLS) || 40 }));
  await runJob('fc-verify', () => verify(env, { now }));
  await runJob('fc-blend-eval', async () => evaluate(env, { models: await allModels(env), now }));
  await runJob('fc-thermal-check', () => checkThermal(env, { now }));
  await runJob('fc-outlook', async () => {
    const o = await readOutlook(env.FC_DB);
    // Nye grenser, eller nye steder (syncPoints skriver «points-at»), gir ny utregning med en gang
    const pointsAt = Number((await env.FC_DB.prepare("SELECT v FROM fc_kv WHERE k = 'points-at'").first())?.v) || 0;
    if (o && JSON.stringify(o.limits) === JSON.stringify(LIMITS) && now - Date.parse(o.generated) < REFRESH_S * 1000 - 60e3
      && Date.parse(o.generated) >= pointsAt) return { skipped: true };
    return buildOutlook(env, { now });
  });
  // Rett etter Flyværet, så svaret lagres fra det samme varselet, og før klaff, som kan bruke resten av tiden
  await runJob('fc-fit-log', () => logFit(env, { now }));
  await runJob('fc-fit-check', () => checkFit(env, { now }));
  await runJob('fc-klaff', () => klaffJob(env, { now }));
}

export class FcApi extends WorkerEntrypoint {
  version() { return VERSION; }

  /** De faste jobbene og når de sist gikk, til Status (src/runjob.js). Bare navn, tider og «tidsfrist»/«feil». */
  async jobs() {
    await ready(this.env.FC_DB);
    return jobsState(this.env.FC_DB);
  }

  /** Varslene for en stasjon og dager (UTC, høyst 31): timer i schema/v1/forecast.json, eldste først. */
  async forecast(station, from, to, { lead = null, model = null } = {}) {
    if (!ID.test(String(station)) || !DAY.test(String(from)) || !DAY.test(String(to)) || to < from || addDays(from, 30) < to) throw new RangeError('ugyldig');
    const db = this.env.FC_DB;
    await ready(db);
    // Bare steder som fortsatt er åpne stasjoner i wx: blir en stasjon privat, svarer modulen ikke lenger for den
    const p = await db.prepare('SELECT id, lat, lon, elevation_m FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
    if (!p) return [];
    let sql = 'SELECT model, date, lead_d, data FROM fc_day WHERE point = ?1 AND date BETWEEN ?2 AND ?3';
    const args = [station, from, to];
    if (Number.isInteger(lead)) { sql += ` AND lead_d = ?${args.length + 1}`; args.push(lead); }
    if (typeof model === 'string') { sql += ` AND model = ?${args.length + 1}`; args.push(modelId(model)); }
    const { results } = await db.prepare(sql + ' ORDER BY date, model, lead_d').bind(...args).all();
    return results.flatMap((r) => toHours(p, r)).sort((a, b) => a.valid.localeCompare(b.valid));
  }

  /** Varselet framover for en stasjon, alle modellene, fra i går til to døgn fram (schema/v1/forecast.json). */
  async ahead(station) {
    if (!ID.test(String(station))) throw new RangeError('ugyldig');
    const db = this.env.FC_DB;
    await ready(db);
    const hours = await ahead(this.env, station);
    if (!hours.length) return hours;
    // Vår egen modell («samlet», src/blend.js) lagt til som egne timer
    const p = await db.prepare('SELECT elevation_m FROM fc_points WHERE id = ?').bind(station).first();
    const W = await weightsFor(db, station, await allModels(this.env), { lead: 1 });
    return blendAhead(hours, W, (t, td) => cloudbase(t, td, p?.elevation_m));
  }

  /** Vektene i den samlede modellen ved en stasjon: { felt: { modell: { w, bias, n } } } (src/blend.js). */
  async weights(station, { lead = 1, month = null } = {}) {
    if (!ID.test(String(station)) || !Number.isInteger(lead) || lead < 0 || lead > 3 || (month != null && !/^\d{4}-\d{2}$/.test(String(month)))) throw new RangeError('ugyldig');
    const db = this.env.FC_DB;
    await ready(db);
    const p = await db.prepare('SELECT id FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
    if (!p) return null;
    const W = await weightsFor(db, station, await allModels(this.env), { lead, ...(month ? { month } : {}) });
    const out = {};
    for (const [v, per] of Object.entries(W)) out[v] = Object.fromEntries(Object.entries(per).map(([m, x]) => [modelName(m), { weight: Math.round(x.w * 1000) / 1000, bias: Math.round(x.bias * 100) / 100, n: x.n }]));
    return out;
  }

  /** Testen av den samlede modellen på måneder den ikke har lært av, mot hver modell og beste enkeltmodell. */
  async blendEval() {
    const db = this.env.FC_DB;
    await ready(db);
    const r = await db.prepare("SELECT v FROM fc_kv WHERE k = 'blend-eval'").first();
    const t = evalTable(r ? JSON.parse(r.v) : null);
    if (t) for (const v of Object.keys(t.vars)) t.vars[v] = t.vars[v].map((x) => ({ ...x, model: modelName(x.model) }));
    return t;
  }

  /** Flyværet de neste dagene per startsted (schema/v1/outlook.json), eller null før første utregning. */
  async outlook() {
    await ready(this.env.FC_DB);
    return readOutlook(this.env.FC_DB);
  }

  /**
   * «Kan det passe nå?» for et startsted i Flylogg (id som i takeoffSectors): timene de neste to døgnene med samme regel
   * som Flyværet (schema/v1/sitefit.json), eller null når stedet ikke har retninger.
   */
  async siteFit(takeoff) {
    await ready(this.env.FC_DB);
    const fit = await siteFit(this.env, takeoff);
    if (!fit) return fit;
    // Hvor godt svaret har truffet for alle stedene til nå (src/fitlog.js); feiler det, vises svaret uten
    try { fit.track = await fitTrack(this.env.FC_DB); } catch { /* uten */ }
    return fit;
  }

  /**
   * «Kan det passe nå?» for mange startsteder i Flylogg på en gang (schema/v1/sitesnow.json), bare fra lagret varsel:
   * timen som kommer og det samlede svaret per sted, til filteret i lista over flysteder. Høyst 100 steder.
   */
  async sitesNow(takeoffs) {
    await ready(this.env.FC_DB);
    return sitesNow(this.env, takeoffs);
  }

  /**
   * «Kan det passe nå?» for en posisjon som ikke er et startsted i Flyværet (egne startsteder i Flylogg): { lat, lon,
   * elevation_m, sectors }. Samme regel og svar som siteFit, med varselet fra nærmeste punkt (near_km). null når
   * ingen punkter er nær nok. Posisjonen lagres ikke.
   */
  async fitAt(place) {
    await ready(this.env.FC_DB);
    const fit = await fitAt(this.env, place || {});
    if (!fit) return fit;
    try { fit.track = await fitTrack(this.env.FC_DB); } catch { /* uten */ }
    return fit;
  }

  /**
   * Antall piloter per startsted og dag fra Flylogg, uten navn og pilot-id: [{ takeoff, days: [{ date, pilots }] }],
   * siste døgn. Fasit for hvor ofte «Kan det passe nå?» treffer (src/fitlog.js).
   */
  async importFitDays(list) {
    await ensureSchema(this.env.FC_DB);
    return importFitDays(this.env.FC_DB, list);
  }

  /** Hvor ofte «Kan det passe nå?» har truffet siden since (YYYY-MM-DD), for alle stedene eller ett. */
  async fitTrack(since = null, takeoff = null) {
    if ((since != null && !DAY.test(String(since))) || (takeoff != null && !/^[a-z0-9-]{1,64}$/.test(String(takeoff)))) throw new RangeError('ugyldig');
    await ensureSchema(this.env.FC_DB);
    return fitTrack(this.env.FC_DB, { ...(since ? { since } : {}), takeoff });
  }

  /**
   * Favorittstasjonene som kan passe på datoen (YYYY-MM-DD), etter raden kvelden før i treffsikkerheten, for e-posten
   * til eieren (src/fitalert.js i wx): { checked, missing, sites: [{ takeoff, name, hours, windows }] }.
   */
  async favoritesFit(ids, date) {
    await ready(this.env.FC_DB);
    return favoritesFit(this.env, ids, date);
  }

  /** Treffsikkerheten ved en stasjon (schema/v1/verify.json), for månedene fra og med since (YYYY-MM). */
  async verify(station, since = null) {
    if (!ID.test(String(station)) || (since != null && !/^\d{4}-\d{2}$/.test(String(since)))) throw new RangeError('ugyldig');
    const db = this.env.FC_DB;
    await ready(db);
    const { results } = await db.prepare(`SELECT v.model, v.lead_d, v.var, v.month, v.n, v.se, v.sae, v.sse, v.hit FROM fc_verify v
      JOIN fc_points p ON p.id = v.point AND p.active = 1 WHERE v.point = ?1 AND v.month >= ?2`)
      .bind(station, since || '0000-00').all();
    return toVerify(station, results);
  }

  /**
   * Hvor godt hver modell har truffet på et flysted (startsted i Flylogg) eller ved en stasjon (schema/v1/siteverify.json,
   * src/siteverify.js). options: { lead (0–3), season ('summer' eller 'all'), skip (stasjoner som ikke skal være med) }.
   * null når stedet ikke er med i varslene.
   */
  async siteVerify(id, options = {}) {
    await ready(this.env.FC_DB);
    const o = options || {};
    return siteVerify(this.env, String(id ?? ''), { lead: o.lead ?? 1, season: o.season ?? 'summer', skip: o.skip || [] });
  }

  /**
   * Termikk og sounding for en stasjon (schema/v1/sounding.json): de neste tre døgnene, eller én dag fra arkivet over
   * tidligere varsler (date, UTC). model er kortnavnet fra models(); uten model brukes standardmodellen. null for
   * private og ukjente.
   */
  async sounding(station, { model = null, date = null } = {}) {
    await ready(this.env.FC_DB);
    const m = model ?? defaultThermal();
    if (!ID.test(String(station)) || !m || !thermalModels()[m] || (date != null && !DAY.test(String(date)))) throw new RangeError('ugyldig');
    return sounding(this.env, station, { model: m, date });
  }

  /** Sounding for et fritt punkt (rundet til ca. 5 km), de neste døgnene. Lagres ikke. null utenfor Norden. */
  /** Varselet for stasjonene i et kartutsnitt [vest, sør, øst, nord], fra én modell. Lagres ikke (fc/src/area.js). */
  async area(bbox, { model = null } = {}) {
    await ready(this.env.FC_DB);
    return areaAhead(this.env, bbox, { model });
  }

  async soundingAt(lat, lon, { model = null } = {}) {
    await ready(this.env.FC_DB);
    const m = model ?? defaultThermal();
    if (!m || !thermalModels()[m]) throw new RangeError('ugyldig');
    return soundingAt(this.env, lat, lon, { model: m });
  }

  /** Hvor godt skybasen i termikkvarselet har truffet den målte, per modell og ledetid, siste år. */
  async thermalVerify(station) {
    if (!ID.test(String(station))) throw new RangeError('ugyldig');
    const db = this.env.FC_DB;
    await ready(db);
    const p = await db.prepare('SELECT id FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
    if (!p) return [];
    return thermalVerify(db, station, new Date(Date.now() - 365 * 864e5).toISOString());
  }

  /** De lagrede termikktimene for en stasjon og dager (UTC, høyst 31), til Flylogg og analysen mot turene. */
  async thermalHours(station, from, to, { model = null } = {}) {
    const db = this.env.FC_DB;
    await ready(db);
    if (!ID.test(String(station)) || !DAY.test(String(from)) || !DAY.test(String(to)) || to < from || addDays(from, 30) < to
      || (model != null && !thermalModels()[model])) throw new RangeError('ugyldig');
    const p = await db.prepare('SELECT id FROM fc_points WHERE id = ? AND active = 1').bind(station).first();
    if (!p) return [];
    return thermalRows(db, station, from, to, { model });
  }

  /**
   * Modellene slik siden viser dem (schema/rpc/FcApi.json, models): { models: [{ id, label, color, thermal }], credit,
   * credit_url, thermal_default }. Fra oppsettet i fc_kv; tom liste uten oppsett.
   */
  async models() {
    await ready(this.env.FC_DB);
    return publicModels();
  }

  /** Dager som kan klaffe per startsted (schema/v1/klaff.json). En prøve, se fc/src/klaff.js. */
  async klaff() {
    await ensureSchema(this.env.FC_DB);
    return readKlaff(this.env.FC_DB);
  }

  /** Sammendraget per startsted og dag fra Flylogg (uten navn og pilot-id), som fasit for klaff. */
  async importFlyDays(sites) {
    await ensureSchema(this.env.FC_DB);
    return importFlyDays(this.env.FC_DB, sites);
  }

  /** Hvor langt innsamlingen er kommet: steder, dager lagret og sjekket, og kvoten brukt i dag. */
  async status() {
    const db = this.env.FC_DB;
    await ready(db);
    const p = await db.prepare('SELECT COUNT(*) AS n, MIN(back_to) AS back_to, MIN(done_to) AS done_to FROM fc_points WHERE active = 1').first();
    const d = await db.prepare('SELECT COUNT(*) AS n, SUM(verified = 1) AS checked FROM fc_day').first();
    const q = await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota'").first();
    return { points: p.n, back_to: p.back_to, done_to: p.done_to, days: d.n, checked: d.checked || 0, quota: q ? JSON.parse(q.v) : null };
  }
}

export default {
  async fetch() { return new Response('Not found', { status: 404 }); },
  async scheduled(event, env, ctx) {
    // Varselkartene fra modellfilene (src/gridmaps.js) har sin egen takt, så de ikke venter på timejobben
    if (event.cron === GRID_CRON) ctx.waitUntil((async () => { await ensureSchema(env.FC_DB); await run('fc-grid', () => gridJob(env, { now: event.scheduledTime }), undefined, env.FC_DB); })());
    else ctx.waitUntil(runScheduled(env, event.scheduledTime));
  },
};
