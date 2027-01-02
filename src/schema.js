// Tabellene i værdatabasen (D1, binding WX_DB). Lages ved første bruk etter at definisjonen er endret (merket «schema» i
// app_kv, ensureSchema). Nye kolonner legges til med addColumn.
//
// - stations: stasjonene, med posisjon, høyde og tidssone. Navn og kreditering vises på siden.
// - stations.visibility: owner (bare eieren), vip (VIP og Admin i Konto) eller all (alle med tilgang). Håndheves i
//   src/api.js med src/viewer.js.
// - feeds: hvor og hvordan hver stasjon hentes. Adressen ligger bare her, aldri i koden, testene eller loggene.
//   enabled er 0 til det er avklart at kilden kan hentes (for private stasjoner: et ja fra eieren).
// - obs: målingene i enhetene fra datakontrakten, én rad per stasjon og tid (UTC-sekunder).
// - model_days og model_need: modellværet per rute og dag, og køen (src/model.js).
// - konto_token_calls: dagskvoten for tokenene fra den felles kontoen (src/tokenapi.js).
// - cameras: webkameraene ved stasjonene (src/cameras.js). Adressene ligger bare her.
// - camera_takeoffs: kameraene koblet for hånd til startsteder i Flylogg, med hva de viser (src/takeoffnow.js).

const TABLES = [
  `CREATE TABLE IF NOT EXISTS stations (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, lat REAL, lon REAL, masl REAL,
    tz TEXT NOT NULL DEFAULT 'Europe/Oslo', credit TEXT, kind TEXT NOT NULL DEFAULT 'private'
  )`,
  `CREATE TABLE IF NOT EXISTS feeds (
    id TEXT PRIMARY KEY, station TEXT NOT NULL, format TEXT NOT NULL, url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0, min_s INTEGER NOT NULL DEFAULT 60, max_s INTEGER NOT NULL DEFAULT 3600,
    period_s INTEGER, next_at INTEGER NOT NULL DEFAULT 0, last_obs INTEGER, misses INTEGER NOT NULL DEFAULT 0,
    fails INTEGER NOT NULL DEFAULT 0, etag TEXT, last_modified TEXT, last_at INTEGER, last_status INTEGER,
    keep_raw INTEGER NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS obs (
    station TEXT NOT NULL, time INTEGER NOT NULL, wind_ms REAL, gust_ms REAL, dir_deg REAL, temp_c REAL,
    dewpoint_c REAL, rh_pct REAL, pressure_hpa REAL, cloudbase_m REAL, flags INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (station, time)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS feeds_due ON feeds (enabled, next_at)`,
  // Kildene (src/sources.js): navnet og krediteringen som vises, merket på kartet, gruppen i filteret, om stasjonene er
  // lokale (rundt merke), og oppsettet for stasjoner som legges inn automatisk (config, JSON). Bare i databasen.
  `CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, label TEXT NOT NULL, tag TEXT, grp TEXT, grp_label TEXT,
    local INTEGER NOT NULL DEFAULT 0, credit TEXT, credit_url TEXT, config TEXT, sort INTEGER NOT NULL DEFAULT 0)`,
  // Nøklene kildene får (src/auth.js): navnet på hemmeligheten, verten den bare sendes til, og hvordan. Skrives aldri
  // fra API-et, så en endret adresse i feeds aldri kan sende en nøkkel et annet sted.
  `CREATE TABLE IF NOT EXISTS auth_keys (name TEXT PRIMARY KEY, host TEXT NOT NULL, mode TEXT NOT NULL, param TEXT,
    param2 TEXT, extra TEXT)`,
  // Små tilstander for jobbene (for eksempel fremdriften i sikkerhetskopien, src/backup.js)
  `CREATE TABLE IF NOT EXISTS app_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  // Steder (byer, tettsteder, grender) med posisjon, for nærmeste sted ved stasjonene (src/places.js). Lastes inn
  // utenfra én gang, står aldri i repoet.
  `CREATE TABLE IF NOT EXISTS places (id INTEGER PRIMARY KEY, cc TEXT, name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, pop INTEGER)`,
  `CREATE INDEX IF NOT EXISTS places_lat ON places (lat)`,
  // Områdene som åpne stasjoner hentes automatisk for (src/discover.js): punkt og radius i km
  `CREATE TABLE IF NOT EXISTS areas (id TEXT PRIMARY KEY, name TEXT, lat REAL NOT NULL, lon REAL NOT NULL,
    km REAL NOT NULL DEFAULT 30, enabled INTEGER NOT NULL DEFAULT 1, last_at INTEGER, last_error TEXT)`,
  // Timeverdiene (src/history.js), beholdt for alltid. src: obs (bygd av målingene) eller kilden de ble hentet fra
  `CREATE TABLE IF NOT EXISTS obs_hour (
    station TEXT NOT NULL, hour INTEGER NOT NULL, wind_ms REAL, gust_ms REAL, wind_min_ms REAL, dir_deg REAL, temp_c REAL,
    dewpoint_c REAL, rh_pct REAL, pressure_hpa REAL, precip_mm REAL, snow_cm REAL, radiation_wm2 REAL,
    n INTEGER NOT NULL DEFAULT 0, flags INTEGER NOT NULL DEFAULT 0, src TEXT,
    PRIMARY KEY (station, hour)
  ) WITHOUT ROWID`,
  // Henting bakover (src/history.js, backfillJob): én rad per stasjon og periode, next er neste dag som skal hentes
  `CREATE TABLE IF NOT EXISTS backfill (station TEXT NOT NULL, start TEXT NOT NULL, stop TEXT NOT NULL, next TEXT,
    done INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (station, start)) WITHOUT ROWID`,
  // Modellvær per rute (0,1°) og dag (src/model.js). data er dagen i det korte formatet, at er UTC-sekunder.
  `CREATE TABLE IF NOT EXISTS model_days (cell TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL, at INTEGER,
    PRIMARY KEY (cell, date)) WITHOUT ROWID`,
  // Dagene som skal hentes. prio 1: noen venter på dem. tries: kall som ikke ga data.
  `CREATE TABLE IF NOT EXISTS model_need (cell TEXT NOT NULL, date TEXT NOT NULL, prio INTEGER NOT NULL DEFAULT 0,
    tries INTEGER NOT NULL DEFAULT 0, at INTEGER, PRIMARY KEY (cell, date)) WITHOUT ROWID`,
  // Dagskvoten for tokenene fra den felles kontoen (hn_…, src/tokenapi.js). id er tokenets id hos Konto, ikke tokenet.
  `CREATE TABLE IF NOT EXISTS konto_token_calls (id TEXT PRIMARY KEY, day TEXT NOT NULL, calls INTEGER NOT NULL) WITHOUT ROWID`,
  // Driftsstatus (src/status.js): svartider og feil i API-et per dag og del, hentingene per format, hvor ferske kildene
  // er (én måling i timen), og størrelsen (én måling per dag)
  `CREATE TABLE IF NOT EXISTS metrics_api (day TEXT NOT NULL, area TEXT NOT NULL, n INTEGER NOT NULL, errors INTEGER NOT NULL,
    slow INTEGER NOT NULL, ms INTEGER NOT NULL, max_ms INTEGER NOT NULL, last_error INTEGER, PRIMARY KEY (day, area))`,
  // Hentingene fra kildene per dag og format: kall, nye målinger, uendret og feil
  `CREATE TABLE IF NOT EXISTS metrics_feed (day TEXT NOT NULL, format TEXT NOT NULL, n INTEGER NOT NULL, new INTEGER NOT NULL,
    same INTEGER NOT NULL, errors INTEGER NOT NULL, rows INTEGER NOT NULL, PRIMARY KEY (day, format))`,
  // Hvor ferske kildene er, målt én gang i timen: summen av påslåtte og av ferske kilder per dag og format
  `CREATE TABLE IF NOT EXISTS metrics_fresh (day TEXT NOT NULL, format TEXT NOT NULL, samples INTEGER NOT NULL,
    total INTEGER NOT NULL, fresh INTEGER NOT NULL, PRIMARY KEY (day, format))`,
  // Webkameraene ved stasjonene (src/cameras.js): hvilken stasjon eller hvilket sted (place) de hører til, navnet,
  // om siden bare lenker til kilden (link) eller viser siste bilde (image), og krediteringen. Adressene står bare her.
  `CREATE TABLE IF NOT EXISTS cameras (id TEXT PRIMARY KEY, station TEXT, place TEXT, name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'link', page_url TEXT, image_url TEXT, credit TEXT, credit_url TEXT, refresh_s INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0)`,
  // Webkameraene koblet for hånd til startsteder i Flylogg (src/takeoffnow.js): takeoff er id-en til flystedet, view
  // hva kameraet viser derfra («ser mot …»). Koblingen går foran avstanden: stedssiden viser bare kameraer herfra og
  // kameraene ved stasjonene på selve starten. Hvem som ser kameraet, avgjøres som før av kameraet (audience).
  `CREATE TABLE IF NOT EXISTS camera_takeoffs (camera TEXT NOT NULL, takeoff TEXT NOT NULL, view TEXT,
    sort INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (camera, takeoff)) WITHOUT ROWID`,
  // Bildevurderingen (src/vision.js): ett svar per kamera og bilde, felt som JSON, hvorfor bildet ble vurdert
  // (flyable, noon, trial) og hvor mange tegn (tokens) det kostet. Bildene selv ligger i R2 og slettes som før.
  `CREATE TABLE IF NOT EXISTS vision_obs (camera TEXT NOT NULL, at INTEGER NOT NULL, reason TEXT, model TEXT,
    data TEXT NOT NULL, tokens INTEGER, checked INTEGER, PRIMARY KEY (camera, at)) WITHOUT ROWID`,
  // Forbruket i bildevurderingen per måned (YYYY-MM): reserverte kall (taket), vellykkede, feilede og tokens
  `CREATE TABLE IF NOT EXISTS vision_usage (month TEXT PRIMARY KEY, reserved INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0)`,
  // Forbruket i «Dagen forklart» (src/daytext.js, en prøve) per måned, med eget tak adskilt fra bildevurderingen
  `CREATE TABLE IF NOT EXISTS daytext_usage (month TEXT PRIMARY KEY, reserved INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0)`,
  // Tekstene til «Dagen forklart» på Flyvær, per SHA-256 av faktaene og modellen. tekst NULL = kallet er i gang.
  // Slettes etter 14 dager (pruneDaytext)
  `CREATE TABLE IF NOT EXISTS daytext_cache (hash TEXT PRIMARY KEY, at INTEGER NOT NULL, model TEXT, tittel TEXT, tekst TEXT,
    ai INTEGER NOT NULL DEFAULT 0)`,
  // Størrelse og antall, én måling per dag
  `CREATE TABLE IF NOT EXISTS metrics_daily (day TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER)`,
  // Varsler i nettleseren (src/webpush.js): én rad per enhet, med Konto-id-en til personen og adressen hos push-tjenesten
  `CREATE TABLE IF NOT EXISTS push_subs (id TEXT PRIMARY KEY, person TEXT NOT NULL, endpoint TEXT NOT NULL, created_at INTEGER NOT NULL,
    last_ok INTEGER, fails INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS push_subs_person ON push_subs (person)`,
  // Varselet kvelden før per person og dag (src/fitalert.js): stedene som kan passe, som service workeren henter teksten fra
  `CREATE TABLE IF NOT EXISTS fit_notices (person TEXT NOT NULL, date TEXT NOT NULL, sites TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (person, date)) WITHOUT ROWID`,
];

// Kolonner som er lagt til etter at tabellene ble laget: [tabell, kolonne, definisjon]
const COLUMNS = [
  // Tokens inn og ut hver for seg i forbruket av språkmodellene, så Status kan regne KI-kostnaden (ut koster mer enn inn).
  // tokens er fortsatt summen; det som ikke er delt, er fra før kolonnene kom
  ['vision_usage', 'in_tok', 'INTEGER NOT NULL DEFAULT 0'],
  ['vision_usage', 'out_tok', 'INTEGER NOT NULL DEFAULT 0'],
  ['daytext_usage', 'in_tok', 'INTEGER NOT NULL DEFAULT 0'],
  ['daytext_usage', 'out_tok', 'INTEGER NOT NULL DEFAULT 0'],
  // Henting bakover: tidsoppløsningen som gir målinger (PT1H, ellers PT10M), og forrang (høyest først)
  ['backfill', 'res', 'TEXT'],
  ['backfill', 'prio', 'INTEGER NOT NULL DEFAULT 0'],
  // Varsel på e-post per stasjon (src/notify.js): på eller av, og varselet som sist er sendt
  ['stations', 'notify', 'INTEGER NOT NULL DEFAULT 0'],
  ['stations', 'notified', 'TEXT'],
  ['stations', 'owner_name', 'TEXT'],
  ['stations', 'owner_url', 'TEXT'],
  ['stations', 'battery_v', 'REAL'],
  ['stations', 'battery_at', 'INTEGER'],
  ['stations', 'battery_trend', 'REAL'],
  ['stations', 'notify_ok', 'INTEGER NOT NULL DEFAULT 0'],
  ['stations', 'notify_last', 'TEXT'],
  ['stations', 'notify_at', 'INTEGER'],
  // Navnet på en nøkkel i tabellen auth_keys som sendes med til kilden
  ['feeds', 'auth', 'TEXT'],
  // Kilden (sources.id) for henting og kreditering. Stasjonen arver den fra kilden, eller har sin egen.
  ['feeds', 'source', 'TEXT'],
  ['stations', 'source', 'TEXT'],
  // Kort feiltekst fra siste henting (aldri adressen eller innhold fra kilden)
  ['feeds', 'last_error', 'TEXT'],
  // Manuell pause i UTC-sekunder. 0 er normal drift, -1 venter på eieren.
  ['feeds', 'pause_until', 'INTEGER NOT NULL DEFAULT 0'],
  ['feeds', 'claim_until', 'INTEGER NOT NULL DEFAULT 0'],
  ['cameras', 'pause_until', 'INTEGER NOT NULL DEFAULT 0'],
  ['cameras', 'retry_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['cameras', 'image_fails', 'INTEGER NOT NULL DEFAULT 0'],
  ['cameras', 'archive_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['feeds', 'fetch_group', 'TEXT'],
  ['cameras', 'fetch_group', 'TEXT'],
  // Pause for én stasjon (samme verdier som feeds.pause_until): egne kilder hentes ikke, og målinger fra felles
  // hentinger forkastes for den (src/harvest.js mapRefs).
  ['stations', 'pause_until', 'INTEGER NOT NULL DEFAULT 0'],
  // Hvem som ser stasjonen: owner = bare eieren, all = alle med tilgang. Eldre stasjoner blir owner.
  ['stations', 'visibility', "TEXT NOT NULL DEFAULT 'owner'"],
  // Samme måler fra to kilder: id-en til stasjonen som vises. Stasjonen med duplicate_of tas ikke med i lista, men
  // målingene og historikken blir liggende og kan fortsatt hentes med id-en.
  ['stations', 'duplicate_of', 'TEXT'],
  // Stedsnivåene fra posisjonen (src/geo.js). geo_at er når de ble slått opp, og settes til null når stasjonen flyttes.
  ['stations', 'country', 'TEXT'],
  ['stations', 'region', 'TEXT'],
  ['stations', 'county', 'TEXT'],
  ['stations', 'municipality', 'TEXT'],
  ['stations', 'locality', 'TEXT'],
  ['stations', 'locality_at', 'INTEGER'],
  ['stations', 'geo_at', 'INTEGER'],
  // Fast stasjonsnummer hos oss, fra 10001 (src/numbers.js)
  ['stations', 'number', 'INTEGER'],
  // Lenke til der målingene kommer fra, vist sammen med krediteringen
  ['stations', 'credit_url', 'TEXT'],
  // Id-en hos kilden for formater med mange stasjoner i ett svar: «<format>:<id>», f.eks. measurements:101
  ['stations', 'source_ref', 'TEXT'],
  // Flybare vindretninger: JSON-liste med { from, to, quality } i grader med klokka (quality good eller marginal)
  ['stations', 'sectors', 'TEXT'],
  // Startretningene fra startstedet i Flylogg når stasjonen står på starten (src/takeoffsectors.js); sectors går foran
  ['stations', 'sectors_auto', 'TEXT'],
  // Fritt navn på området, så stasjonene kan grupperes
  ['stations', 'area', 'TEXT'],
  // Kort, fast tekst når kilden sier at stasjonen ikke gir tall nå (src/harvest.js, STATUS)
  ['stations', 'source_status', 'TEXT'],
  // Beliggenhet: takeoff, landing, mountain, valley, coast, road. site_auto = 1 når den er foreslått (src/classify.js)
  ['stations', 'site', 'TEXT'],
  ['stations', 'site_auto', 'INTEGER NOT NULL DEFAULT 1'],
  // Flere sensorer på samme sted: samme place, og sensor sier hva slags måler det er (f.eks. ultrasonic, cup)
  ['stations', 'place', 'TEXT'],
  ['stations', 'sensor', 'TEXT'],
  // Ekstra lenke på kortet, for eksempel stasjonens egen side
  ['stations', 'info_url', 'TEXT'],
  // Fineste tidsoppløsning hos kilden, i sekunder (PT10M = 600), for å gruppere kildene
  ['stations', 'res_s', 'INTEGER'],
  // Flere målinger
  ['obs', 'wind_min_ms', 'REAL'],
  ['obs', 'precip_mm', 'REAL'],
  // Nedbør den siste timen slik kilden gir den (glidende eller fra hel time), ikke siden forrige måling
  ['obs', 'precip_1h_mm', 'REAL'],
  ['obs', 'snow_cm', 'REAL'],
  ['obs', 'radiation_wm2', 'REAL'],
  // Batterispenningen til stasjonen, der kilden gir den 
  ['obs', 'battery_v', 'REAL'],
  ['obs_hour', 'battery_v', 'REAL'],
  // Varsel fra kontrollen (src/health.js): kort, fast tekst eller null
  ['stations', 'alert', 'TEXT'],
  // 1 når stasjonen ikke har temperaturmåler og sender 0,0 i stedet (src/health.js). Da lagres 0 som manglende.
  ['stations', 'no_temp', 'INTEGER NOT NULL DEFAULT 0'],
  // 1 der en 0,0 fra kilden er lagret som manglende fordi stasjonen er merket no_temp. Kan settes tilbake:
  // UPDATE obs SET temp_c = 0, temp_masked = 0 WHERE station = ? AND temp_masked = 1 (og det samme for obs_hour).
  ['obs', 'temp_masked', 'INTEGER NOT NULL DEFAULT 0'],
  ['obs_hour', 'temp_masked', 'INTEGER NOT NULL DEFAULT 0'],
  // Hvor høyden kommer fra når den ikke er oppgitt av kilden: 'dem' = anslått fra høydemodellen (src/elevation.js)
  ['stations', 'masl_src', 'TEXT'],
  // Område for hele landet (landkode, for eksempel NO): punktet og radiusen brukes ikke (src/discover.js)
  ['areas', 'country', 'TEXT'],
  // Webkameraer fra en kameraliste (src/cameras.js, cameraJob): posisjon, kilden i app_kv 'camera_sources', id-en hos
  // kilden, hvor nær en stasjon de må stå for å vises der (meter), og når de sist var med i lista
  ['cameras', 'lat', 'REAL'],
  ['cameras', 'lon', 'REAL'],
  ['cameras', 'source', 'TEXT'],
  ['cameras', 'ext_ref', 'TEXT'],
  ['cameras', 'near_m', 'INTEGER'],
  ['cameras', 'seen_at', 'INTEGER'],
  // 1: bildet går rett gjennom uten hurtiglager hos oss (eieren har sagt ja til visning, men ikke til mellomlagring)
  ['cameras', 'no_cache', 'INTEGER NOT NULL DEFAULT 0'],
  // Tidslinja: hvor mange timer bildene tas vare på (0 = av, høyst 24). Bare når vilkårene tillater lagring.
  ['cameras', 'archive_h', 'INTEGER NOT NULL DEFAULT 0'],
  // Hvem som ser kameraet: 'station' (følger stasjonen) eller 'all' (alle innloggede, bare etter ja fra eieren)
  ['cameras', 'audience', "TEXT NOT NULL DEFAULT 'station'"],
  // Om bildet kan deles fra siden (kopieres, lastes ned, GIF): 1 ja, 0 nei, 2 bare VIP og høyere, NULL = ja bare for kameraer fra en
  // kameraliste (source), som har åpne vilkår. Kameraer lagt inn for hånd (en eiers kamera) deles ikke før eieren har sagt ja.
  ['cameras', 'share', 'INTEGER'],
  // Direktevisningen: når siste henting fra kilden startet (sekunder). Kameraer uten hurtiglager (no_cache) hentes høyst
  // én gang per LIVE_S, uansett hvor mange som ser på (src/cameras.js, cameraImage)
  ['cameras', 'live_at', 'INTEGER NOT NULL DEFAULT 0'],
  // Om bilder av stasjonen (grafer, kart) kan deles fra siden: 0 nei, 1 ja, 2 bare VIP og høyere, NULL = ja når
  // stasjonen ikke er bare for eieren (src/viewer.js, shareOk)
  ['stations', 'share', 'INTEGER'],
  // Varselet kvelden før (src/fitalert.js): antall enheter der push-tjenesten tok imot varselet (NULL = ikke forsøkt)
  ['fit_notices', 'pushed', 'INTEGER'],
];

// Indekser som bruker kolonner fra COLUMNS, så de lages etter dem. Uten dem leser jobbene hele tabeller i hvert kall:
// - feeds_station: «har stasjonen en egen kilde» (harvest, history, health)
// - stations_source_ref: målingene fra kilder med mange stasjoner kobles til stasjonene via source_ref
// - backfill_todo: neste henting bakover, i rekkefølgen jobben tar dem
const INDEXES = [
  `CREATE INDEX IF NOT EXISTS feeds_station ON feeds (station, enabled)`,
  `CREATE INDEX IF NOT EXISTS stations_source_ref ON stations (source_ref)`,
  `CREATE INDEX IF NOT EXISTS backfill_todo ON backfill (done, prio, start)`,
];

// Indekser og tabeller som er tatt bort:
// - obs_time (obs etter tid) kostet én ekstra skrevet rad per måling. Spørringene på et tidsrom går i stedet stasjon
//   for stasjon i primærnøkkelen (station, time), se OBS_SINCE i src/history.js.
// - api_tokens: de egne tokenene (wxt_…), med e-postadressen til den som lagde dem. Været lager ikke tokener lenger
//   (tokenene kommer fra Konto), og tabellen var tom i drift da den ble tatt bort (desember 2026).
const DROPPED = [`DROP INDEX IF EXISTS obs_time`, `DROP TABLE IF EXISTS api_tokens`];

// Én gang per database og isolat. Bare at skjemaet ER sjekket huskes, aldri et løfte som venter: et løfte som startes
// i ett kall (cron, RPC fra varselmodulen, en forespørsel) og deles med andre, henger for alltid hvis det første kallet
// avsluttes underveis, og da feilet alle senere kall i isolatet til neste publisering (500 på stasjonene, des. 2026).
// To kall samtidig ved kald start sjekker derfor hver for seg; alt er idempotent (IF NOT EXISTS, addColumn).
const done = new WeakSet();

// Skjemaet er en snau håndfull kall per tabell (PRAGMA, ALTER, indekser, opprydding), og kjøres derfor bare når
// definisjonen over er endret siden sist: merket i app_kv «schema» er en sjekksum av TABLES, COLUMNS, INDEXES og
// DROPPED, så ingen versjon må oppdateres for hånd (som i Flylogg). Ellers koster en kald start ett oppslag. En tom
// eller gjenopprettet database uten merket, eller med et annet, får hele skjemaet. Alt er idempotent, så to versjoner
// som publiseres samtidig, bare kjører det én gang til.
let mark = null;
export async function schemaMark() {
  if (!mark) {
    const text = [...TABLES, ...COLUMNS.map((c) => c.join(' ')), ...INDEXES, ...DROPPED].join('\n');
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    mark = [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return mark;
}

export async function ensureSchema(db) {
  if (done.has(db)) return;
  const want = await schemaMark();
  const have = await db.prepare(`SELECT v FROM app_kv WHERE k = 'schema'`).first()
    .catch((e) => { if (/no such table/i.test(String(e?.message))) return null; throw e; });
  if (have?.v !== want) {
    await db.batch(TABLES.map((s) => db.prepare(s)));
    // Én PRAGMA per tabell, ikke per kolonne
    const cols = new Map();
    for (const [table, col, def] of COLUMNS) {
      if (!cols.has(table)) cols.set(table, new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).results.map((r) => r.name)));
      if (!cols.get(table).has(col)) { await addColumn(db, table, col, def); cols.get(table).add(col); }
    }
    await db.batch(INDEXES.map((s) => db.prepare(s)));
    await db.batch(DROPPED.map((s) => db.prepare(s)));
    await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('schema', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v`).bind(want).run();
  }
  done.add(db);
}

export async function addColumn(db, table, col, def) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (results.some((r) => r.name === col)) return;
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`).run();
  } catch (e) {
    // Et annet kall la den til samtidig
    if (!/duplicate column/i.test(String(e?.message))) throw e;
  }
}

// Måleverdiene, med samme navn og enheter som i datakontrakten (docs/kontrakt.md)
export const OBS_FIELDS = ['wind_ms', 'gust_ms', 'dir_deg', 'temp_c', 'dewpoint_c', 'rh_pct', 'pressure_hpa', 'cloudbase_m',
  'wind_min_ms', 'precip_mm', 'precip_1h_mm', 'snow_cm', 'radiation_wm2', 'battery_v'];
