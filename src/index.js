// Værtjenesten.
//
// - scheduled: innsamleren (src/harvest.js) hvert minutt. Eieren kan også starte én henting fra styringssiden.
// - fetch: API-et under /api/ bak Access (src/access.js). Sidene i public/ viser bare det API-et gir.
//   /api/token/v1/ og /api/mcp står utenfor Access og godtar bare tokener (src/tokenapi.js).
// - WxApi: RPC for Flylogg over service binding, uten offentlig adresse eller token.

import { appRedirect } from './redirect.js';
import { isKontoPath, konto, SITE as KONTO_SITE } from './konto.js';
import { viewerOf, viewerFromScope, scopeOf } from './viewer.js';
import { parseArea, outlookForArea, visibleMeta, clubOf, areaFromChoice } from './outlookarea.js';
import { limitsOf, clampFrom, forecastUntil, trimAhead, dateAllowed, limitsOut, hasRight, osloDate } from './levels.js';
import { traceFrom, traceFields, shortId } from './trace.js';
import { jsonTagged } from './etag.js';
import { WorkerEntrypoint } from 'cloudflare:workers';
import { userFor, sameSiteWrite, canLearn } from './access.js';
import { overlayInfo, overlayTile } from './overlay.js';
import { fieldsInfo, fieldTile } from './fields.js';
import { gridModels, gridStep } from './gridmaps.js';
import { airspace, bboxOf } from './airspace.js';
import { contacts } from './contacts.js';
import { notams } from './notams.js';
import { basemapInfo, basemapTile } from './basemap.js';
import { publicSources } from './sources.js';
import { cameraImage, cameraMap, cameraJob, cameraArchiveJob, cameraShots, cameraShot, cameraNow } from './cameras.js';
import { visionJob, visionTrial, visionResults, usage as visionUsage } from './vision.js';
import { daytextJob, daytextTrial, usage as daytextUsage, daytextConf, areaFacts, areaLabel, daytextFor } from './daytext.js';
import { stations, observations, observationsMany, hours, stationsNear, stationVisible, stationShareable, putStation, putFeed, feeds, feedForTest, setFeedEnabled, deleteFeed, deleteStation, authKeyNames } from './api.js';
import { collectFeed, harvest, testFeed } from './harvest.js';
import { collection, updateCollection } from './collection.js';
import { FORMATS } from './formats/index.js';
import { VERSION } from './contract.js';
import { ensureSchema } from './schema.js';
import { modelJob, modelDay, queueModelDays, importModelDays, busyCells } from './model.js';
import { discoverJob } from './discover.js';
import { rollupHours, thinObs, backfillJob, archiveBackfillJob, precipFixJob } from './history.js';
import { healthJob } from './health.js';
import { elevationJob } from './elevation.js';
import { geoJob, geoOf } from './geo.js';
import { takeoffSectors, stationSectorsJob } from './takeoffsectors.js';
import { takeoffNow, viewerFrom } from './takeoffnow.js';
import { numberJob } from './numbers.js';
import { localityJob } from './places.js';
import { errorCode, errorKind, errorAt } from './errors.js';
import { StationCache } from './stationcache.js';
import { notifyJob } from './notify.js';
import { fitAlertJob, latestNotice } from './fitalert.js';
import { alertsFor } from './varsler.js';
import { vapidKeys, saveSub, deleteSub } from './webpush.js';
import { exportFor } from './eksport.js';
import { lapseNear, toSeconds } from './lapse.js';
import { backupJob, dailyJob, restore, listBackups } from './backup.js';
import { record, recordHarvest, saveJob, cleanError, sampleFreshness, measure, measureDue, whenFree, health, status, sendStatus, areaOf } from './status.js';
import { menu, cards, search, favList } from './produkt.js';
import { takeoffsFor } from './takeoffs.js';
import { isTokenPath, tokenRoutes } from './tokenapi.js';

// Svaret når nivået ikke har termikk (rettigheten «thermal» fra Konto, Premium og opp)
const THERMAL_DENIED = { error: 'Termikk er med fra nivået Premium. Spør eieren om du vil ha det.', code: 'level' };

// Stasjonslista per visning (eier, VIP, andre, og unntak per person, src/viewer.js) i dette isolatet: hurtiglager, endringer og reserve (src/stationcache.js)
let cacheDb = null, cache = null;
function stationCache(env) {
  if (cacheDb !== env.WX_DB) { cacheDb = env.WX_DB; cache = new StationCache((scope) => stations(env.WX_DB, { owner: viewerFromScope(scope) })); }
  return cache;
}

// Tid i spørringen: ISO 8601 (2026-12-24T12:00:00Z) eller UTC-sekunder
function toUnix(v) {
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v) / 1000;
  if (!Number.isFinite(n)) throw new RangeError('ugyldig tid');
  return Math.floor(n);
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

async function handleApi(req, env, trace = traceFrom(null)) {
  const url = new URL(req.url);
  const user = await userFor(req, env);
  const path = url.pathname;
  // Forsiden sender «Logg inn med Google» hit. Access står foran /api/ og logger inn; så tilbake til siden. Uten tilgang
  // vises forsiden med beskjed om det. Bare faste adresser, aldri en adresse fra forespørselen (ingen åpen omdirigering).
  // Relative («../» fra /api/login er forsiden), så det virker også under en sti på en samlet side (docs/grunnsti.md).
  if (req.method === 'GET' && path === '/api/login') {
    return new Response(null, { status: 302, headers: { Location: user ? '../' : '../?ingen-tilgang', 'Cache-Control': 'no-store' } });
  }
  // Den samlede siden (src/produkt.js): uten tilgang tom meny, ingen kort og ingen treff, så skallet hopper over Været
  if (req.method === 'GET' && path.startsWith('/api/produkt/v1/')) return produkt(path, url, user, env, req);
  if (!user) return json({ error: 'Ingen tilgang' }, 403);
  // Konto svarer ikke, så tilgangen er ukjent: 503 og ingen data, og telles som feil (uten adresse eller IP)
  if (user.unavailable) {
    console.log(JSON.stringify({ job: 'access', error: 'access_unavailable' }));
    return json({ error: 'Får ikke sjekket innloggingen akkurat nå. Prøv igjen om litt', code: 'access_unavailable' }, 503);
  }
  // Endringer bare fra egen side: JSON i kroppen, og ikke fra et annet nettsted (CSRF), selv med gyldig innlogging
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameSiteWrite(req, env)) return json({ error: 'Ingen tilgang' }, 403);
  try {
    // Varsler i nettleseren (src/webpush.js, beslutning 0022): nøkkelen, abonnementet for denne enheten og teksten i
    // varselet. Personen er Konto-id-en, aldri adressen.
    if (path === '/api/push' || path === '/api/push/melding') return pushApi(req, env, user, path);
    if (req.method === 'GET' && path === '/api/me') return json({ owner: user.owner, level: user.owner ? 'admin' : (user.level || null), limits: limitsOut(limitsOf(user)), thermal: hasRight(user, 'thermal'), learn: await canLearn(user, env), version: VERSION });
    // Datakontrakten, versjon 1 (docs/kontrakt.md). En endring som bryter den, får /api/v2/.
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/api/v1/stations') {
      // Hurtiglager per visning; feiler databasen, gis forrige liste i inntil ti minutter (src/stationcache.js)
      const scope = scopeOf(viewerOf(user));
      const stale = (e) => console.log(JSON.stringify({ job: 'api', error: errorCode(e), stale: true }));
      // Med since (byggetidspunktet for lista siden har) bare det som er endret, så siden slipper å hente alle hvert minutt
      if (url.searchParams.has('since')) {
        const since = Number(url.searchParams.get('since'));
        if (!Number.isFinite(since) || since < 0) return json({ error: 'ugyldig since' }, 400);
        return jsonTagged(req, await stationCache(env).changes(scope, since, Date.now(), stale), `${scope}s`);
      }
      const all = (await stationCache(env).get(scope, Date.now(), stale)).list;
      // Med ids bare de stasjonene (høyst 20), for visningene oppå «I dag» på den samlede siden (public/overlay.js)
      if (url.searchParams.has('ids')) {
        const want = new Set(favList(url.searchParams.get('ids')));
        return json(all.filter((x) => want.has(x.id)));
      }
      return jsonTagged(req, all, scope);
    }
    let m;
    // Målingene for flere stasjoner i ett kall (vindgrafene i lista), høyst 20 stasjoner og to døgn: { id: [måling] }
    if (req.method === 'GET' && path === '/api/v1/observations') {
      const p = url.searchParams;
      const to = p.has('to') ? toUnix(p.get('to')) : Math.floor(Date.now() / 1000);
      const from = clampFrom(limitsOf(user), p.has('from') ? toUnix(p.get('from')) : to - 3 * 3600, Math.floor(Date.now() / 1000));
      const ids = String(p.get('ids') || '').split(',').map((x) => x.trim()).filter(Boolean);
      try { return json(await observationsMany(env.WX_DB, ids, from, to, { owner: viewerOf(user) })); } catch (e) { if (e instanceof RangeError) return json({ error: e.message }, 400); throw e; }
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/stations\/([^/]+)\/observations$/))) {
      const p = url.searchParams;
      const to = p.has('to') ? toUnix(p.get('to')) : Math.floor(Date.now() / 1000);
      // Historikken bakover etter nivået (src/levels.js)
      const from = clampFrom(limitsOf(user), p.has('from') ? toUnix(p.get('from')) : to - 86400, Math.floor(Date.now() / 1000));
      const obs = await observations(env.WX_DB, m[1], from, to, { owner: viewerOf(user) });
      return obs ? json(obs) : json({ error: 'Ikke funnet' }, 404);
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/stations\/([^/]+)\/hours$/))) {
      const p = url.searchParams;
      const to = p.has('to') ? toUnix(p.get('to')) : Math.floor(Date.now() / 1000);
      const from = clampFrom(limitsOf(user), p.has('from') ? toUnix(p.get('from')) : to - 7 * 86400, Math.floor(Date.now() / 1000));
      const h = (await hours(env.WX_DB, [m[1]], from, to, { owner: viewerOf(user) }))[m[1]];
      return h ? json(h) : json({ error: 'Ikke funnet' }, 404);
    }
    // Varselet og treffsikkerheten fra varselmodulen (FcApi). Bare for stasjoner brukeren ser; private stasjoner har
    // ingen varsler der. Feil hos modulen gir 503, og resten av siden virker som før.
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/stations\/([^/]+)\/(forecast|verify)$/))) {
      const id = decodeURIComponent(m[1]);
      if (!(await stationVisible(env.WX_DB, id, viewerOf(user)))) return json({ error: 'Ikke funnet' }, 404);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try {
        if (m[2] === 'forecast') return json(trimAhead(await env.FC.ahead(id), forecastUntil(limitsOf(user))));
        const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 7);
        return json(await env.FC.verify(id, since));
      } catch {
        return json({ error: 'Varslene svarer ikke nå' }, 503);
      }
    }
    // Hvor godt modellene har truffet ved en stasjon eller på et startsted i Flylogg (fc/src/siteverify.js,
    // schema/v1/siteverify.json), med ?lead=0–3 og ?season=summer|all. For et startsted uten stasjon regnes det fra
    // stasjoner i nærheten, og bare dem brukeren ser: de andre tas ut, og svaret regnes på nytt uten dem.
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/(stations|takeoffs)\/([^/]+)\/(verify-site|verify)$/))
      && (m[1] === 'stations') === (m[3] === 'verify-site')) {
      const id = decodeURIComponent(m[2]), q = url.searchParams, viewer = viewerOf(user);
      const lead = q.has('lead') ? Number(q.get('lead')) : 1, season = q.get('season') || 'summer';
      if (!Number.isInteger(lead) || lead < 0 || lead > 3 || !['summer', 'all'].includes(season)) return json({ error: 'Ugyldig valg' }, 400);
      if (m[1] === 'stations' && !(await stationVisible(env.WX_DB, id, viewer))) return json({ error: 'Ikke funnet' }, 404);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try {
        const VERIFY_ROUNDS = 3;
        // Alle stasjonene i svaret sjekkes, også når id-en er en stasjon (basis «station») og i hver nye runde: da
        // kan nye stasjoner i nærheten komme med. Står det fortsatt en skjult igjen etter MAX_ROUNDS, gis ikke svaret.
        let r = await env.FC.siteVerify(id, { lead, season });
        const skip = [];
        for (let round = 0; r; round++) {
          const hidden = [];
          for (const s of r.stations || []) if (!(await stationVisible(env.WX_DB, s.id, viewer))) hidden.push(s.id);
          if (!hidden.length) break;
          if (r.basis === 'station' || round >= VERIFY_ROUNDS) { r = null; break; }
          skip.push(...hidden);
          r = await env.FC.siteVerify(id, { lead, season, skip });
        }
        return r ? json(r) : json({ error: 'Ikke funnet' }, 404);
      } catch (e) {
        if (e?.name === 'RangeError') return json({ error: 'Ugyldig valg' }, 400);
        return json({ error: 'Varslene svarer ikke nå' }, 503);
      }
    }
    // Startstedene innen 5 km fra stasjonen, fra Flylogg (src/takeoffs.js, schema/v1/takeoffs.json)
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/stations\/([^/]+)\/takeoffs$/))) {
      const r = await takeoffsFor(env, decodeURIComponent(m[1]), { owner: viewerOf(user) });
      return r ? json(r) : json({ error: 'Ikke funnet' }, 404);
    }
    // Termikk og sounding fra varselmodulen (beslutning 0013): de neste døgnene, eller én dag fra arkivet med ?date
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/stations\/([^/]+)\/(thermal|thermal-verify)$/))) {
      const id = decodeURIComponent(m[1]), q = url.searchParams;
      // Termikk krever rettigheten «thermal» fra Konto (Premium og opp)
      if (!hasRight(user, 'thermal')) return json(THERMAL_DENIED, 403);
      if (!(await stationVisible(env.WX_DB, id, viewerOf(user)))) return json({ error: 'Ikke funnet' }, 404);
      const model = q.get('model'), date = q.get('date');
      if ((model != null && !/^[a-z0-9-]{2,20}$/.test(model)) || (date != null && !/^\d{4}-\d{2}-\d{2}$/.test(date))) return json({ error: 'ugyldig model eller date' }, 400);
      // En dag utenfor nivået finnes ikke for brukeren (src/levels.js)
      if (date != null && !dateAllowed(limitsOf(user), date)) return json({ error: 'Ikke funnet' }, 404);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try {
        if (m[2] === 'thermal-verify') return json(await env.FC.thermalVerify(id));
        const r = await env.FC.sounding(id, { model, date });
        if (!r) return json({ error: 'Ikke funnet' }, 404);
        // share: false når stasjonen ikke skal deles som bilde (som i stasjonslista)
        const out = trimAhead(r, forecastUntil(limitsOf(user)));
        return json((await stationShareable(env.WX_DB, id, viewerOf(user))) ? out : { ...out, share: false });
      } catch (e) {
        if (e instanceof RangeError || /ugyldig|ukjent/.test(String(e?.message))) return json({ error: 'ugyldig model eller date' }, 400);
        return json({ error: 'Varslene svarer ikke nå' }, 503);
      }
    }
    // Varselet for stasjonene i kartutsnittet fra én modell (?bbox=vest,sør,øst,nord&model=). Lagres ikke.
    if (req.method === 'GET' && path === '/api/v1/forecast-area') {
      const q = url.searchParams, model = q.get('model');
      const bbox = bboxOf(q.get('bbox'));
      if (!bbox || (model != null && !/^[a-z0-9-]{2,20}$/.test(model))) return json({ error: 'ugyldig bbox eller model' }, 400);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try {
        return json(trimAhead(await env.FC.area(bbox, { model }), forecastUntil(limitsOf(user))));
      } catch (e) {
        if (e instanceof RangeError || /ugyldig|ukjent/.test(String(e?.message))) return json({ error: 'ugyldig model' }, 400);
        return json({ error: 'Varslene svarer ikke nå' }, 503);
      }
    }
    // Sounding for et fritt punkt på kartet (?lat=&lon=&model=), rundet til ca. 5 km. Lagres ikke.
    if (req.method === 'GET' && path === '/api/v1/sounding') {
      if (!hasRight(user, 'thermal')) return json(THERMAL_DENIED, 403);
      const q = url.searchParams, model = q.get('model');
      const lat = Number(q.get('lat')), lon = Number(q.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (model != null && !/^[a-z0-9-]{2,20}$/.test(model))) return json({ error: 'ugyldig lat, lon eller model' }, 400);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try {
        const r = await env.FC.soundingAt(lat, lon, { model });
        return r ? json(trimAhead(r, forecastUntil(limitsOf(user)))) : json({ error: 'Punktet er utenfor området' }, 404);
      } catch (e) {
        if (e instanceof RangeError || /ugyldig|ukjent/.test(String(e?.message))) return json({ error: 'ugyldig model' }, 400);
        return json({ error: 'Varslene svarer ikke nå' }, 503);
      }
    }
    // Heldekkende varselkart fra en åpen karttjeneste (src/fields.js). Kilden står bare i databasen. Flisene ligger
    // under /api/v1/overlay/, som ikke har fartsgrensen for API-et i sonen.
    if (req.method === 'GET' && path === '/api/v1/fields') {
      const until = forecastUntil(limitsOf(user));
      const [info, models] = await Promise.all([fieldsInfo(env, { until }), gridModels(env, { until })]);
      return json({ ...info, models });
    }
    // Varselkartene fra modellfilene (src/gridmaps.js): ett rutenett per modell og time, under /api/v1/overlay/ som flisene
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/overlay\/grid\/([a-z0-9-]{1,30})\/(\d{4}-\d{2}-\d{2}T\d{2}:00:00Z)\.bin$/))) {
      // r: kjøringen siden har i lista. Er den byttet, svarer vi 404, så siden henter lista på nytt i stedet for å vise
      // timen fra en annen kjøring under den gamle adressen (som nettleseren holder i en time)
      return (await gridStep(env, m[1], m[2], { until: forecastUntil(limitsOf(user)), run: url.searchParams.get('r') })) || json({ error: 'Ikke funnet' }, 404);
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/overlay\/fields\/([a-z0-9-]{1,20})\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})\.png$/))) {
      try {
        const r = await fieldTile(env, { id: m[1], z: +m[2], x: +m[3], y: +m[4], t: url.searchParams.get('t'), size: url.searchParams.has('s') ? +url.searchParams.get('s') : 256 }, { until: forecastUntil(limitsOf(user)) });
        return r || json({ error: 'ugyldig flis' }, 400);
      } catch {
        return new Response(null, { status: 502 });
      }
    }
    // Kartlaget med termikk fra en ekstern kilde (src/overlay.js). Kilden står bare i databasen.
    if (req.method === 'GET' && path === '/api/v1/overlay') {
      // Bare dagene nivået gir (src/levels.js); uten «forecast:all» i dag og i morgen
      const info = await overlayInfo(env), lim = limitsOf(user);
      return json(lim.forecastAll ? info : { ...info, days: info.days.filter((d) => dateAllowed(lim, d.date)) });
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/overlay\/(\d)\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})\/(\d{2})\.png$/))) {
      // Dag 0 er i dag hos kilden. Uten «forecast:all» bare i dag og i morgen.
      if (!limitsOf(user).forecastAll && +m[1] > 1) return new Response(null, { status: 404 });
      try {
        const r = await overlayTile(env, { day: +m[1], z: +m[2], x: +m[3], y: +m[4], hour: +m[5], g: url.searchParams.get('g') });
        return r || json({ error: 'ugyldig flis' }, 400);
      } catch {
        return new Response(null, { status: 502 });
      }
    }
    // Luftrommet i et område fra den felles luftromstjenesten (src/airspace.js, schema/v1/airspace.json)
    if (req.method === 'GET' && path === '/api/v1/airspace') {
      const r = await airspace(env, url.searchParams.get('bbox'));
      return json(r.body, r.status);
    }
    // Hvem man ringer i en kontrollsone eller TIZ, fra telefonlista i luftromstjenesten (src/contacts.js, schema/v1/contacts.json)
    if (req.method === 'GET' && path === '/api/v1/contacts') {
      const r = await contacts(env, url.searchParams);
      return json(r.body, r.status);
    }
    // NOTAM i et område fra den felles luftromstjenesten (src/notams.js, schema/v1/notams.json)
    if (req.method === 'GET' && path === '/api/v1/notams') {
      const r = await notams(env, url.searchParams.get('bbox'));
      return json(r.body, r.status);
    }
    // Siste bilde fra et webkamera, gjennom Workeren og uten lagring (src/cameras.js). Bare kameraer som viser bilder hos
    // oss, og bare for den som ser stasjonen.
    // Lenken til kamerakartet rundt en stasjon, fra databasen (src/cameras.js)
    if (req.method === 'GET' && path === '/api/v1/camera-map') return json(await cameraMap(env.WX_DB));
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/cameras\/([^/]+)\/image$/))) {
      const r = await cameraImage(env, decodeURIComponent(m[1]), { owner: viewerOf(user) });
      return r || json({ error: 'Ikke funnet' }, 404);
    }
    // Tidslinja: bildene de siste timene, bare for kameraer der lagring er slått på (archive_h), samme synlighet
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/cameras\/([^/]+)\/shots$/))) {
      const r = await cameraShots(env, decodeURIComponent(m[1]), { owner: viewerOf(user) });
      return r ? json(r) : json({ error: 'Ikke funnet' }, 404);
    }
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/cameras\/([^/]+)\/shots\/(\d{1,13})$/))) {
      const r = await cameraShot(env, decodeURIComponent(m[1]), m[2], { owner: viewerOf(user) });
      return r || json({ error: 'Ikke funnet' }, 404);
    }
    // Kildene: navn, merke, gruppe og kreditering (schema/v1/sources.json). Hvilke det er, står bare i databasen.
    if (req.method === 'GET' && path === '/api/v1/sources') return json(await publicSources(env.WX_DB));
    // Bakgrunnskartet gjennom Workeren (src/basemap.js): krediteringen og flisene, aldri adressene
    if (req.method === 'GET' && path === '/api/v1/basemap') return json(await basemapInfo(env));
    if (req.method === 'GET' && (m = path.match(/^\/api\/v1\/basemap\/(\d|photo)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.png$/))) {
      try {
        const r = await basemapTile(env, { layer: m[1] === 'photo' ? 'photo' : +m[1], z: +m[2], x: +m[3], y: +m[4] });
        return r || json({ error: 'ugyldig flis' }, 400);
      } catch {
        return new Response(null, { status: 502 });
      }
    }
    // Flyværet de neste dagene per startsted (bare åpne stasjoner, regnet ut i varselmodulen)
    // Modellene i varslene: navn, farge og kreditering (schema/v1/models.json). Hvilke det er, står bare i databasen.
    if (req.method === 'GET' && path === '/api/v1/models') {
      if (!env.FC) return json({ models: [], credit: null, credit_url: null, thermal_default: null });
      try { return json(await env.FC.models()); } catch { return json({ error: 'Varslene svarer ikke nå' }, 503); }
    }
    if (req.method === 'GET' && path === '/api/v1/outlook') {
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      const q = url.searchParams;
      const filtered = q.has('area') || q.has('near');
      const area = filtered ? parseArea(q) : null;
      if (filtered && !area) return json({ error: 'Ugyldig område' }, 400);
      let outlook;
      try { outlook = await env.FC.outlook(); } catch { return json({ error: 'Varslene svarer ikke nå' }, 503); }
      if (!filtered) return json(outlook);
      const [meta, club] = await Promise.all([visibleMeta(env.WX_DB, user), area.kind === 'auto' ? clubOf(env, user) : null]);
      return json(outlookForArea(outlook, meta, area, { lim: limitsOf(user), club }));
    }
    // «Dagen forklart» (src/daytext.js): en kort tekst om hvorfor dagen ser bra eller dårlig ut i området, med samme
    // valg av område som /api/v1/outlook og date=åååå-mm-dd. Bare for dem oppsettet slipper til (audience), ellers 404.
    // Ikke i token-API-et eller MCP.
    if (req.method === 'GET' && path === '/api/v1/daytext') {
      const conf = await daytextConf(env.WX_DB);
      if (!conf || conf.audience === 'off' || (conf.audience === 'owner' && !user.owner) || !env.FC) return json({ error: 'Ikke funnet' }, 404);
      const q = url.searchParams, date = q.get('date') || '';
      const area = parseArea(q);
      if (!area || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'Ugyldig område eller dato' }, 400);
      let outlook;
      try { outlook = await env.FC.outlook(); } catch { return json({ error: 'Varslene svarer ikke nå' }, 503); }
      const [meta, club] = await Promise.all([visibleMeta(env.WX_DB, user), area.kind === 'auto' ? clubOf(env, user) : null]);
      const r = outlookForArea(outlook, meta, area, { lim: limitsOf(user), club });
      if (date < osloDate(Date.now())) return json({ text: null });
      const facts = areaFacts(r, date, areaLabel(r.area));
      const t = facts ? await daytextFor(env, facts, { conf }) : null;
      return json({ date, text: t });
    }
    // Dager som kan klaffe (en prøve, fc/src/klaff.js). Bygger på sammendraget av klubbturene fra Flylogg, så bare
    // eieren ser det, og det er ikke med i token-API-et eller MCP.
    if (req.method === 'GET' && path === '/api/v1/klaff') {
      if (!user.owner) return json({ error: 'Ikke funnet' }, 404);
      if (!env.FC) return json({ error: 'Varslene er ikke slått på' }, 503);
      try { return json(await env.FC.klaff()); } catch { return json({ error: 'Varslene svarer ikke nå' }, 503); }
    }
    if (req.method === 'GET' && path === '/api/v1/near') {
      const p = url.searchParams;
      return json(await stationsNear(env.WX_DB, p.get('lat'), p.get('lon'), p.get('km') || 30, { owner: viewerOf(user) }));
    }
    if (req.method === 'GET' && path === '/api/v1/lapse') {
      const p = url.searchParams;
      const at = p.get('time') ? toUnix(p.get('time')) : undefined;
      return json(await lapseNear(env.WX_DB, p.get('lat'), p.get('lon'), { at, owner: viewerOf(user) }));
    }
    if (!user.owner) return json({ error: 'Ikke funnet' }, 404);
    // Endringer krever samme opprinnelse, så en annen side ikke kan sende dem i brukerens navn
    if (req.method !== 'GET' && req.headers.get('Origin') !== url.origin) return json({ error: 'Feil opprinnelse' }, 403);
    if (req.method !== 'GET') stationCache(env).invalidate();
    // Bildevurderingen (src/vision.js), en prøve: svarene og en kjøring på lagrede bilder. Bare eieren.
    if (req.method === 'GET' && path === '/api/admin/vision') {
      const p = url.searchParams;
      return json(await visionResults(env.WX_DB, p.get('camera'), p.get('from'), p.get('to')));
    }
    if (req.method === 'GET' && path === '/api/admin/vision/usage') return json(await visionUsage(env.WX_DB));
    if (req.method === 'POST' && path === '/api/admin/vision/trial') {
      let b = {};
      try { b = await req.json(); } catch { b = {}; }
      const r = await visionTrial(env, { camera: b.camera, from: b.from, to: b.to, every_h: b.every_h, limit: b.limit, force: b.force === true, sun: b.sun === true });
      return json(r, r.error ? 400 : 200);
    }
    // «Dagen forklart» (src/daytext.js), en prøve: tekster for fakta som sendes med, og forbruket. Bare eieren.
    if (req.method === 'GET' && path === '/api/admin/daytext/usage') return json(await daytextUsage(env.WX_DB));
    if (req.method === 'POST' && path === '/api/admin/daytext/trial') {
      let b = {};
      try { b = await req.json(); } catch { b = {}; }
      const r = await daytextTrial(env, { model: b.model, items: b.items });
      return json(r, r.error ? 400 : 200);
    }
    if (req.method === 'GET' && path === '/api/admin/feeds') return json(await feeds(env.WX_DB));
    if (req.method === 'GET' && path === '/api/admin/collection') return json(await collection(env.WX_DB));
    if (req.method === 'POST' && path === '/api/admin/collection') return json(await updateCollection(env.WX_DB, await req.json()));
    if (req.method === 'POST' && path === '/api/admin/collection/now') {
      const { kind, id } = await req.json() || {};
      if (!['feeds', 'cameras'].includes(kind) || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)) {
        throw new RangeError('Velg én henting.');
      }
      let result;
      if (kind === 'feeds') {
        const feed = await feedForTest(env.WX_DB, id);
        const run = await collectFeed(env, feed, { manual: true });
        if (run) {
          await recordHarvest(env.WX_DB, [run], new Map([[id, feed.format]])).catch(() => {});
          result = run.kind;
        }
      } else {
        result = await cameraNow(env, id);
        if (result instanceof Response) return result;
      }
      if (!result) return json({ error: 'Henting er sperret eller allerede i gang. Se oppdatert status.' }, 409);
      return json({ result });
    }
    if (req.method === 'GET' && path === '/api/admin/formats') return json(Object.keys(FORMATS));
    if (req.method === 'GET' && path === '/api/admin/auth-keys') return json(await authKeyNames(env.WX_DB));
    // Kontrollen skriver (varsler, no_temp), så den kjøres bare med POST
    if (req.method === 'POST' && path === '/api/admin/health') return json(await healthJob(env.WX_DB));
    // Driftsstatus (src/status.js): oversikten, og POST måler størrelsen nå
    if (req.method === 'GET' && path === '/api/admin/status') return json(await status(env.WX_DB));
    if (req.method === 'POST' && path === '/api/admin/status') return json(await measure(env.WX_DB));
    if (req.method === 'GET' && path === '/api/admin/backups') return json(await listBackups(env));
    // Gjenoppretting fra en kopi, til en tom database som standard. Med merge beholdes rader som finnes, og svaret skiller
    // rader som ble satt inn, like rader og konflikter (src/backup.js, docs/drift.md)
    if (req.method === 'POST' && path === '/api/admin/restore') {
      const { date, after, merge, daily } = await req.json();
      if (!/^\d{4}-\d\d-\d\d$/.test(String(date))) return json({ error: 'ugyldig dato' }, 400);
      // daily: dagskopien av oppsettet (daily/<dato>/) i stedet for ukekopien
      if (after != null && !String(after).startsWith(`${daily === true ? 'daily' : 'backup'}/${date}/`)) return json({ error: 'ugyldig fortsettelse' }, 400);
      try {
        return json(await restore(env, date, { after: after ?? null, merge: merge === true, daily: daily === true }));
      } catch (e) {
        return json({ error: String(e?.message || e) }, 409);
      }
    }
    if (req.method === 'PUT' && (m = path.match(/^\/api\/admin\/stations\/([^/]+)$/))) {
      await putStation(env.WX_DB, m[1], await req.json());
      return json({ ok: true });
    }
    if (req.method === 'PUT' && (m = path.match(/^\/api\/admin\/feeds\/([^/]+)$/))) {
      await putFeed(env.WX_DB, m[1], await req.json(), FORMATS);
      return json({ ok: true });
    }
    if (req.method === 'POST' && (m = path.match(/^\/api\/admin\/feeds\/([^/]+)\/test$/))) {
      return json(await testFeed(env, await feedForTest(env.WX_DB, m[1])));
    }
    if (req.method === 'POST' && (m = path.match(/^\/api\/admin\/feeds\/([^/]+)\/enabled$/))) {
      const body = await req.json();
      await setFeedEnabled(env.WX_DB, m[1], body?.enabled === true);
      return json({ ok: true });
    }
    if (req.method === 'DELETE' && (m = path.match(/^\/api\/admin\/feeds\/([^/]+)$/))) {
      await deleteFeed(env.WX_DB, m[1]);
      return json({ ok: true });
    }
    if (req.method === 'DELETE' && (m = path.match(/^\/api\/admin\/stations\/([^/]+)$/))) {
      await deleteStation(env.WX_DB, m[1]);
      return json({ ok: true });
    }
    return json({ error: 'Ikke funnet' }, 404);
  } catch (e) {
    if (e instanceof RangeError || e instanceof SyntaxError) return json({ error: e.message }, 400);
    // Feltnavn fra OpenTelemetry, med sporings-ID-en fra nettleseren (src/trace.js), så feilkoden kan slås opp
    console.error({ 'event.name': 'hofstadnet.api.failed', severity_text: 'ERROR', 'service.name': 'wx', 'error.type': errorCode(e), 'error.kind': errorKind(e), 'code.function': errorAt(e), 'http.route': areaOf(path), ...traceFields(trace) });
    return json({ error: 'Intern feil', trace_id: trace.trace_id, code: shortId(trace.trace_id) }, 500);
  }
}

/** Konto-id-en til den innloggede, eller null når Konto ikke svarer. Lokalt uten Konto: eieren. */
async function personOf(env, user) {
  if (!env.ACCOUNT?.access) return user?.owner ? 'eier' : null;
  try { const r = await env.ACCOUNT.access(user.email, KONTO_SITE); return r?.ok && r.allowed && typeof r.id === 'string' ? r.id : null; } catch { return null; }
}

async function pushApi(req, env, user, path) {
  const db = env.WX_DB;
  if (req.method === 'GET' && path === '/api/push') return json({ key: (await vapidKeys(db)).pub });
  const person = await personOf(env, user);
  if (!person) return json({ error: 'Kan ikke sjekke kontoen akkurat nå, prøv igjen om litt' }, 503);
  if (req.method === 'GET' && path === '/api/push/melding') return json(await latestNotice(db, person));
  if (path !== '/api/push' || (req.method !== 'PUT' && req.method !== 'DELETE')) return json({ error: 'Ikke funnet' }, 404);
  const t = await req.text();
  if (t.length > 4096) return json({ error: 'For stor' }, 413);
  let body;
  try { body = JSON.parse(t || '{}'); } catch { return json({ error: 'Ugyldig JSON' }, 400); }
  if (req.method === 'DELETE') return json({ ok: await deleteSub(db, person, body?.endpoint) });
  const id = await saveSub(db, person, body?.endpoint);
  return id ? json({ ok: true }) : json({ error: 'Ukjent push-tjeneste' }, 400);
}

/** Valgene til personen i Konto (api/konto/prefs), med JWT-en fra forespørselen: favorittene og området på Flyvær. Tomt ved feil. */
async function kontoPrefs(req, env, user) {
  const none = { favs: [], area: null };
  if (!env.ACCOUNT?.handle || !user?.email || !req) return none;
  try {
    const r = await env.ACCOUNT.handle(new Request(new URL('/api/konto/prefs', req.url), { headers: req.headers }), { email: user.email, site: KONTO_SITE });
    if (!r.ok) return none;
    const prefs = (await r.json())?.prefs;
    const v = prefs?.favorites?.v;
    return { favs: Array.isArray(v) ? favList(v.map(String).join(',')) : [], area: prefs?.flyvaerArea?.v ?? null };
  } catch { return none; }
}

// Meny, kort og søk til den samlede siden (hofstadnet/app docs/produkt.md). Svarene er per bruker, så bare privat
// mellomlagring. Feiler varselmodulen, kommer kortene uten flyværet. Søketeksten logges aldri.
const produktJson = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': status === 200 ? 'private, max-age=60' : 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
async function produkt(path, url, user, env, req) {
  const part = path.slice('/api/produkt/v1/'.length);
  if (!['meny', 'kort', 'sok', 'eksport', 'varsler'].includes(part)) return json({ error: 'Ikke funnet' }, 404);
  if (user?.unavailable) return json({ error: 'Får ikke sjekket innloggingen akkurat nå. Prøv igjen om litt', code: 'access_unavailable' }, 503);
  if (part === 'meny') return produktJson(menu(user));
  // Varsler i Konto (src/varsler.js): det som er aktuelt nå og antall enheter, bare for den innloggede
  if (part === 'varsler') {
    if (!user) return json({ error: 'Logg inn' }, 401);
    const person = await personOf(env, user);
    if (!person) return json({ error: 'Kan ikke sjekke kontoen akkurat nå, prøv igjen om litt' }, 503);
    return produktJson(await alertsFor(env.WX_DB, person));
  }
  // «Last ned alt ditt»: varslene i nettleseren (src/eksport.js). Uten innlogging eller Konto-id: ingen filer
  if (part === 'eksport') {
    if (!user) return json({ error: 'Logg inn' }, 401);
    const person = await personOf(env, user);
    if (!person) return json({ error: 'Kan ikke sjekke kontoen akkurat nå, prøv igjen om litt' }, 503);
    return new Response(JSON.stringify(await exportFor(env.WX_DB, person)), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
  try {
    return await produktData(part, url, user, env, req);
  } catch (e) {
    console.log(JSON.stringify({ job: 'produkt', error: errorCode(e) }));
    return json({ error: 'Været svarer ikke nå' }, 503);
  }
}
async function produktData(part, url, user, env, req) {
  if (!user) return produktJson(part === 'kort' ? cards(null, []) : search(null, [], ''));
  const scope = scopeOf(viewerOf(user));
  const stale = (e) => console.log(JSON.stringify({ job: 'produkt', error: errorCode(e), stale: true }));
  const { list } = await stationCache(env).get(scope, Date.now(), stale);
  if (part === 'sok') return produktJson(search(user, list, String(url.searchParams.get('q') ?? '').slice(0, 60)));
  let outlook = null;
  if (env.FC) { try { outlook = await env.FC.outlook(); } catch { /* kortene kommer uten flyværet */ } }
  // Favorittene og området er alltid de som følger personen i Konto (public/sync.js), aldri det som ligger i nettleseren:
  // på en delt PC kan det være en annen pilot sitt. ?fav fra eldre skall brukes ikke.
  const prefs = await kontoPrefs(req, env, user);
  const { area, clubKm } = areaFromChoice(prefs.area);
  let picked = null;
  if (outlook && area) {
    const r = outlookForArea(outlook, await visibleMeta(env.WX_DB, user), area, { lim: limitsOf(user) });
    if (r.area && !r.area.auto && r.area.kind !== 'none') { outlook = r; picked = r.area; }
  }
  // Klubben trengs også uten varsel: med klubb er området i «Kom i gang» alt valgt
  const club = !picked ? await clubOf(env, user) : null;
  const areaChosen = !!prefs.area && prefs.area.kind !== 'none' && prefs.area.kind !== 'auto';
  return produktJson(cards(user, list, { favs: prefs.favs, outlook, club, clubKm, picked, areaChosen }));
}

export default {
  async fetch(req, env, ctx) {
    // Overgangen til den samlede siden (src/redirect.js). Uten APP_REDIRECT gjør den ingenting.
    const moved = appRedirect(req, env);
    if (moved) return moved;
    const path = new URL(req.url).pathname;
    // Den åpne helsesjekken for varslingen: bare tilstander, ingen tall eller tekst (src/status.js)
    if (path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        await ensureSchema(env.WX_DB);
        const body = await health(env.WX_DB);
        return json(body, body.ok ? 200 : 503);
      } catch { return json({ ok: false }, 503); }
    }
    // Den felles kontoen (src/konto.js): /konto/ og /api/konto/
    if (isKontoPath(path)) return konto(req, env);
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);
    // Svartid og status per del av API-et. Bare stien som fast navn, aldri spørrestrengen, brukeren eller innholdet.
    const t = Date.now();
    let res;
    try {
      // Tokenene først: disse adressene ser aldri på innloggingen fra Access
      res = isTokenPath(path) ? await tokenRoutes(req, env) : await handleApi(req, env, traceFrom(req.headers.get('traceparent')));
      // Også etter skrivingen, så en liste bygget mens den pågikk, ikke blir stående
      if (res.ok && req.method !== 'GET' && req.method !== 'HEAD' && path.startsWith('/api/admin/')) stationCache(env).invalidate();
    } catch (e) {
      record(env, ctx, path, 500, Date.now() - t);
      throw e;
    }
    record(env, ctx, path, res.status, Date.now() - t);
    return res;
  },
  async scheduled(event, env, ctx) {
    // Størrelsesmålingen i en egen kjøring: kjøringen hvert minutt gjør hundrevis av spørringer, og 51 over ble grensen
    // for spørringer per kjøring nådd, så både målingen og innsamleren feilet uten å lagre noe (29.12.2026).
    // E-posten kvelden før om favorittene (src/fitalert.js) i egen kjøring, med kall til Konto og varselmodulen
    if (event.cron === FIT_CRON) {
      ctx.waitUntil(runJob(env, 'fit-alert', () => fitAlertJob(env)));
      return;
    }
    if (event.cron === MEASURE_CRON) {
      ctx.waitUntil(measureDue(env.WX_DB).then((due) => due && runJob(env, 'measure', () => measure(env.WX_DB))).catch(() => {}));
      return;
    }
    // Innsamleren hvert minutt. Utfallet telles per format (src/status.js), aldri per adresse.
    ctx.waitUntil(runJob(env, 'harvest', async () => {
      const out = await harvest(env);
      if (out.length) {
        const { results } = await env.WX_DB.prepare('SELECT id, format FROM feeds').all();
        await recordHarvest(env.WX_DB, out, new Map(results.map((f) => [f.id, f.format]))).catch(() => {});
      }
      return { n: out.length, new: out.filter((r) => r.kind === 'new').length, errors: out.filter((r) => r.kind === 'error').length };
    }, { quiet: true }));
    // Modellværet én gang i timen, sju minutter over
    const min = new Date(event.scheduledTime).getUTCMinutes();
    if (min === 7) ctx.waitUntil(runJob(env, 'model', () => modelJob(env, { calls: Number(env.MODEL_CALLS) || 150 })));
    // Timeverdiene for de siste 26 timene (fanger målinger som kom sent), to over hver time, og tynning av gamle målinger
    // én gang i døgnet (regner timene på nytt før den sletter)
    // Engangsretting av nedbøren som ble telt flere ganger (src/history.js precipFixJob), ett døgn per time
    if (min === 27) ctx.waitUntil(runJob(env, 'precip-fix', () => precipFixJob(env.WX_DB, event.scheduledTime / 1000), { quiet: true }));
    if (min === 2) ctx.waitUntil(runJob(env, 'rollup', () => rollupHours(env.WX_DB, event.scheduledTime / 1000 - 26 * 3600, event.scheduledTime / 1000)));
    if (min === 41 && new Date(event.scheduledTime).getUTCHours() === 3) ctx.waitUntil(runJob(env, 'thin', () => thinObs(env.WX_DB, undefined, 200000)));
    // Kontrollen av kilder og stasjoner én gang i timen, og sikkerhetskopien (ukentlig, i biter hvert tiende minutt)
    if (min === 13) ctx.waitUntil(runJob(env, 'health', async () => {
      const r = await healthJob(env.WX_DB);
      // Feilkoden fra sendingen logges (for eksempel E_RECIPIENT_NOT_ALLOWED), aldri adressene
      const n = await notifyJob(env).catch((e) => ({ error: /^E_[A-Z_]{2,40}$/.test(e?.code) ? e.code : 'feil' }));
      return { stopped: r.stopped.length, alerts: Object.keys(r.alerts).length, mail: n.error ?? (n.test ? 'test' : n.sent ?? n.skipped) };
    }));
    // Hvert femte minutt: en hel kopi av Været tar da omtrent et døgn
    if (min % 5 === 3) ctx.waitUntil(runJob(env, 'backup', () => backupJob(env)));
    // Dagskopien av oppsettet: forsøk hver time fra kl. 02 UTC til den er tatt (src/backup.js)
    if (min === 23) ctx.waitUntil(runJob(env, 'backup_daily', () => dailyJob(env)));
    // Høyden for nye stasjoner uten høyde (veistasjoner), én gang i timen
    if (min === 17) ctx.waitUntil(runJob(env, 'elevation', () => elevationJob(env)));
    // Stedsnivåene (land, fylke, kommune) for stasjoner som ikke er slått opp, hvert tiende minutt
    if (min % 10 === 6) ctx.waitUntil(runJob(env, 'geo', () => geoJob(env)));
    if (min % 10 === 9) ctx.waitUntil(runJob(env, 'numbers', () => numberJob(env)));
    // Nærmeste by eller sted fra tabellen places, uten kall ut, hvert tiende minutt
    if (min % 10 === 4) ctx.waitUntil(runJob(env, 'places', () => localityJob(env)));
    // Historikk bakover (src/history.js): tidsseriene hvert andre minutt, arkivet hvert femte. Uten oppsett: ingenting.
    if (min % 2 === 0) ctx.waitUntil(runJob(env, 'backfill', () => backfillJob(env)));
    if (min % 5 === 1) ctx.waitUntil(runJob(env, 'backfill-archive', () => archiveBackfillJob(env)));
    // Nye åpne stasjoner i områdene, ett område hvert femte minutt (gjør ingenting når alle er sjekket den siste uka)
    if (min % 5 === 3) ctx.waitUntil(runJob(env, 'discover', () => discoverJob(env)));
    // Kameralistene (src/cameras.js): sjekkes 23 over hver time, hver liste hentes når den er gammel nok (standard daglig)
    if (min === 23) ctx.waitUntil(runJob(env, 'cameras', () => cameraJob(env)));
    // Tidslinja for webkameraene: hvert femte minutt, nye bilder lagres og gamle slettes (src/cameras.js)
    if (min % 5 === 2) ctx.waitUntil(runJob(env, 'camera-archive', () => cameraArchiveJob(env)));
    // Bildevurderingen én gang i timen, rett etter at bildene er lagret (av uten oppsett og nøkkel), og ved halvtimen
    // bare i en måned med boost (app_kv 'vision')
    if (min === 8) ctx.waitUntil(runJob(env, 'vision', () => visionJob(env)));
    if (min === 38) ctx.waitUntil(runJob(env, 'vision', () => visionJob(env, { half: true })));
    // «Dagen forklart»: bare en bestilt prøve (app_kv 'daytext_trial'), ellers ingenting (src/daytext.js)
    if (min === 33) ctx.waitUntil(runJob(env, 'daytext', () => daytextJob(env), { quiet: true }));
    // Driftsstatus: hvor ferske kildene er (hver time), og størrelsen (én gang i døgnet, etter tynningen)
    if (min === 19) ctx.waitUntil(runJob(env, 'fresh', () => sampleFreshness(env.WX_DB)));
    // Startretningene fra Flylogg til stasjonene som står på en start, så retningsringen viser dem (src/takeoffsectors.js)
    if (min === 45) ctx.waitUntil(runJob(env, 'sectors', () => stationSectorsJob(env)));
    // Målingen går 03:51 UTC i sin egen kjøring (MEASURE_CRON), og tas igjen 51 over hver time samme dag hvis den ikke
    // ble lagret (src/status.js)
    // Sammendraget til den felles statussiden hvert femte minutt (bare når bindingen STATUS finnes)
    if (min % 5 === 4) ctx.waitUntil(runJob(env, 'report', () => sendStatus(env, { version: VERSION }), { quiet: true }));
  },
};

/**
 * RPC for Flylogg (service binding med entrypoint «WxApi»). Samme datakontrakt som /api/v1/. Flylogg avgjør selv
 * hvem som får se været, så RPC-en gir bare stasjoner som alle med tilgang kan se (visibility «all»), aldri de som
 * bare er for eieren. from og to er UTC-sekunder.
 */
export class WxApi extends WorkerEntrypoint {
  version() { return VERSION; }
  async stations() { return stations(this.env.WX_DB, { owner: false }); }
  async observations(station, from, to) { return observations(this.env.WX_DB, station, from, to, { owner: false }); }
  /** Timeverdier for opptil 20 stasjoner og 366 dager: { stasjon: [timer] } (schema/v1/observation-hour.json). */
  async hours(stationIds, from, to) { return hours(this.env.WX_DB, stationIds, from, to, { owner: false }); }
  /** Stasjonene innenfor km fra punktet, nærmest først, med distance_km. */
  async stationsNear(lat, lon, km) { return stationsNear(this.env.WX_DB, lat, lon, km, { owner: false }); }
  /**
   * Været nå ved et startsted i Flylogg (src/takeoffnow.js, schema/v1/takeoffnow.json): stasjonene innen 15 km og
   * kameraene som hører til stedet (koblet for hånd, eller på stasjonene på starten). who: { owner, rights, deny } fra
   * Konto via Flylogg, så private stasjoner og kameraene deres bare kommer med for dem som har lov.
   */
  async takeoffNow(takeoff, pos, who) { return takeoffNow(this.env.WX_DB, takeoff, pos, who); }
  /**
   * Retningene det kan startes i per startsted, fra Flylogg (FLIGHTS.launchSectors), med fylke og kommune for stedet
   * (src/takeoffsectors.js), til varselmodulen: [{ id, name, lat, lon, elevation_m, sectors, place }]. Tom liste når
   * Flylogg ikke svarer innen 10 s. Ingenting om personer.
   */
  async takeoffSectors() { return takeoffSectors(this.env); }
  /**
   * «Kan det passe nå?» for et startsted i Flylogg (fc/src/sitefit.js, schema/v1/sitefit.json): varselet de neste to
   * døgnene mot retningene på stedet, med samme regel som Flyvær. null når stedet ikke har retninger eller varslene
   * ikke er slått på. Bare startstedet går inn, ingenting om hvem som spør.
   */
  async takeoffFit(takeoff) {
    if (!this.env.FC) return null;
    return this.env.FC.siteFit(String(takeoff ?? ''));
  }
  /**
   * «Kan det passe nå?» for mange startsteder i Flylogg på en gang (schema/v1/sitesnow.json), bare fra varsel som er
   * lagret, til filteret i lista over flysteder. Bare id-ene går inn. null når varslene er av.
   */
  async takeoffsNow(takeoffs) {
    if (!this.env.FC) return null;
    return this.env.FC.sitesNow(Array.isArray(takeoffs) ? takeoffs.slice(0, 100).map(String) : []);
  }
  /**
   * «Kan det passe nå?» for et eget startsted i Flylogg: { lat, lon, elevation_m, sectors } (schema/v1/sitefit.json med
   * takeoff null og near_km). null når ingen punkter er nær nok eller varslene er av. Posisjonen lagres ikke.
   */
  async positionFit(place) {
    if (!this.env.FC) return null;
    const p = place && typeof place === 'object' ? place : {};
    return this.env.FC.fitAt({ lat: p.lat, lon: p.lon, elevation_m: p.elevation_m ?? null, sectors: p.sectors });
  }
  /**
   * Siste bilde fra et webkamera (samme regler som GET /api/v1/cameras/<id>/image). Uten who bare kameraer alle
   * innloggede ser; med who ({ owner, rights, deny } fra Konto via Flylogg) det den personen ser: { type, body, at } med body som ArrayBuffer og at i millisekunder (null når kilden ikke oppgir det), eller
   * null for ukjent, skjult og når kilden ikke svarer. Adressen til kilden går aldri ut.
   */
  async cameraImage(id, who) {
    const r = await cameraImage(this.env, id, { owner: viewerFrom(who) });
    if (!r || !r.ok) return null;
    const at = Date.parse(r.headers.get('Last-Modified') || '');
    return { type: r.headers.get('Content-Type'), body: await r.arrayBuffer(), at: Number.isFinite(at) ? at : null };
  }
  /**
   * Land, landsdel, fylke, kommune og sted for et punkt, slått opp som for stasjonene (src/geo.js, schema/v1/place.json),
   * eller null. For startstedene i Flylogg, som lagrer svaret selv. Ingenting om hvem som spør, lagres eller logges.
   */
  async placeOf(lat, lon) { return geoOf(this.env, lat, lon); }
  /** Målt temperaturfall og skybase nær punktet ved tidspunktet (standard nå): schema/v1/lapse.json. */
  // at: UTC-sekunder, millisekunder eller ISO-tid. Uten eier: private stasjoner er aldri med.
  async lapse(lat, lon, at) { return lapseNear(this.env.WX_DB, lat, lon, { at: toSeconds(at), owner: false }); }
  /** Modellværet for en rute og dag: { day, queued } (src/model.js, schema/v1/model-day.json). */
  async modelDay(cell, date) { await ensureSchema(this.env.WX_DB); return modelDay(this.env.WX_DB, cell, date); }
  /** Legger [rute, dato]-par i køen. prio 1 når noen venter. Gir antallet nye. */
  async queueModelDays(pairs, prio = 0) { await ensureSchema(this.env.WX_DB); return queueModelDays(this.env.WX_DB, pairs, prio); }
  /** Rutene med flest dager med modellvær fra og med from: [{ cell, n }], flest først (src/model.js). */
  async busyCells(from, limit = 25) { await ensureSchema(this.env.WX_DB); return busyCells(this.env.WX_DB, from, limit); }
  /** Bare for flyttingen fra Flylogg: lagrede dager ({ cell, date, data }), høyst 1000 per kall. */
  async importModelDays(rows) { await ensureSchema(this.env.WX_DB); return importModelDays(this.env.WX_DB, rows); }
  /**
   * Sammendraget per startsted og dag fra klubbturene (antall piloter, lengste tur, høyeste termikktopp, uten navn og
   * pilot-id), som fasit for dager som kan klaffe. Sendes videre til varselmodulen (FcApi.importFlyDays).
   */
  async importFlyDays(sites) {
    if (!this.env.FC) throw new Error('Varslene er ikke slått på');
    return this.env.FC.importFlyDays(sites);
  }

  /**
   * Antall piloter per startsted i Flylogg og dag, uten navn og pilot-id ([{ takeoff, days: [{ date, pilots }] }]), som
   * fasit for hvor ofte «Kan det passe nå?» treffer. Sendes videre til varselmodulen (FcApi.importFitDays).
   */
  async importFitDays(list) {
    if (!this.env.FC) throw new Error('Varslene er ikke slått på');
    return this.env.FC.importFitDays(list);
  }
}

// Kjører en fast jobb, logger utfallet og lagrer det i app_kv «job:<id>» for statussiden (src/status.js). En feil stopper
// ikke de andre jobbene. Feilteksten lagres uten adresser, og loggen får bare «feil».
const MEASURE_CRON = '51 * * * *';
// 37 over hver time kl. 16–19 UTC, så jobben treffer 18–20 norsk tid både sommer og vinter (fitalert.js sjekker timen)
const FIT_CRON = '37 16-19 * * *';

async function runJob(env, job, fn, { quiet = false } = {}) {
  const at = Math.floor(Date.now() / 1000), t = Date.now();
  let r, error = null;
  try {
    await ensureSchema(env.WX_DB);
    r = await fn();
    if (!quiet) console.log(JSON.stringify({ job, ...(typeof r === 'object' && r && !Array.isArray(r) ? r : { n: Array.isArray(r) ? r.length : r }) }));
  } catch (e) {
    error = cleanError(e);
    // Flate nøkler: «error.type» ved siden av «error» blir slått sammen i loggen, så typen forsvant
    console.log(JSON.stringify({ job, error: 'feil', error_type: errorCode(e), error_kind: errorKind(e), code_function: errorAt(e) }));
  }
  // Tilstanden lagres også når databasen er opptatt et øyeblikk, ellers ser det ut som om jobben aldri gikk
  await whenFree(() => saveJob(env.WX_DB, job, { at, ms: Date.now() - t, error, info: r }), { tries: 3 }).catch(() => {});
}
