// Tabellene i varseldatabasen (D1 «wx-fc», binding FC_DB). Lages ved første bruk. Nye kolonner legges til med addColumn.
//
// - fc_points: stedene det hentes varsel for. Nå de åpne stasjonene fra wx (id = stasjonens id), senere startsteder.
//   done_to: siste dag hentet framover. back_to: første dag hentet bakover (arkivet går til START i src/collect.js).
// - fc_day: varselet slik det var lead_d døgn før, per sted, modell og UTC-dag. data er timene i det korte formatet
//   (src/modelapi.js). Raden skrives bare én gang, så et gammelt varsel aldri blir rettet i ettertid.
// - fc_verify: treffsikkerheten per sted, modell, ledetid, felt og måned som summer, så månedene kan legges sammen.
// - fc_ahead: varselet framover per sted, lagret i en time (src/ahead.js).
// - fc_kv: små tilstander for jobbene (kvoten for døgnet).
// - fc_sounding: soundingen per sted og modell (src/sounding.js), kind 'ahead' for de neste døgnene (byttes ut) eller
//   en dato fra arkivet (skrives én gang).
// - fc_thermal: termikken per sted, modell, time og ledetid som korte rader, skrevet én gang, og skybasen målt ved
//   stasjonene når timen er over (checked 1 målt, 2 ingen måling, 3 utenfor dagslys).
// - fc_kv: små tilstander for jobbene (kvoten for døgnet, modellene for dager som kan klaffe).
// - fc_klaff_*: dager som kan klaffe (src/klaff.js): startstedene og sammendraget per dag fra Flylogg (uten navn),
//   været fra kilden per sted, dag og ledetid (data er null når kjøringen mangler), og poenget slik det var varslet.

const TABLES = [
  `CREATE TABLE IF NOT EXISTS fc_points (
    id TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL, elevation_m REAL, kind TEXT NOT NULL DEFAULT 'station',
    active INTEGER NOT NULL DEFAULT 1, done_to TEXT NOT NULL, back_to TEXT NOT NULL, fails INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fc_day (
    point TEXT NOT NULL, model TEXT NOT NULL, date TEXT NOT NULL, lead_d INTEGER NOT NULL, data TEXT NOT NULL,
    at INTEGER NOT NULL, verified INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (point, model, date, lead_d)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS fc_day_todo ON fc_day (verified, date)`,
  `CREATE TABLE IF NOT EXISTS fc_verify (
    point TEXT NOT NULL, model TEXT NOT NULL, lead_d INTEGER NOT NULL, var TEXT NOT NULL, month TEXT NOT NULL,
    n INTEGER NOT NULL DEFAULT 0, se REAL NOT NULL DEFAULT 0, sae REAL NOT NULL DEFAULT 0, sse REAL NOT NULL DEFAULT 0,
    hit INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (point, model, lead_d, var, month)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fc_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS fc_ahead (point TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS fc_sounding (
    point TEXT NOT NULL, model TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (point, model, kind)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fc_thermal (
    point TEXT NOT NULL, model TEXT NOT NULL, valid TEXT NOT NULL, lead_d INTEGER NOT NULL, at INTEGER NOT NULL,
    top_m REAL, base_m REAL, ceiling_m REAL, cu INTEGER, wstar_ms REAL, lapse_c_km REAL, bl_m REAL, wind_ms REAL,
    dir_deg REAL, cape_jkg REAL, temp_c REAL, dewpoint_c REAL,
    checked INTEGER NOT NULL DEFAULT 0, obs_base_m REAL, obs_lapse REAL,
    PRIMARY KEY (point, model, valid, lead_d)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS fc_thermal_todo ON fc_thermal (checked, valid)`,
  `CREATE TABLE IF NOT EXISTS fc_klaff_sites (
    id TEXT PRIMARY KEY, name TEXT, lat REAL NOT NULL, lon REAL NOT NULL, takeoff_m REAL, j INTEGER, i INTEGER, z0 REAL,
    active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fc_klaff_days (
    site TEXT NOT NULL, date TEXT NOT NULL, pilots INTEGER NOT NULL, km REAL, top_m REAL, PRIMARY KEY (site, date)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fc_klaff_wx (
    site TEXT NOT NULL, date TEXT NOT NULL, lead INTEGER NOT NULL, run TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (site, date, lead)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fc_klaff_log (
    site TEXT NOT NULL, date TEXT NOT NULL, lead INTEGER NOT NULL, score INTEGER NOT NULL, at INTEGER NOT NULL,
    PRIMARY KEY (site, date, lead)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fc_fit_log (
    takeoff TEXT NOT NULL, date TEXT NOT NULL, lead INTEGER NOT NULL, state TEXT, reason TEXT, yes_h INTEGER, hours INTEGER,
    at INTEGER NOT NULL, checked INTEGER NOT NULL DEFAULT 0, obs_wind REAL, obs_gust REAL,
    PRIMARY KEY (takeoff, date, lead)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS fc_fit_log_todo ON fc_fit_log (checked, date)`,
  `CREATE TABLE IF NOT EXISTS fc_fit_days (
    takeoff TEXT NOT NULL, date TEXT NOT NULL, pilots INTEGER NOT NULL, PRIMARY KEY (takeoff, date)
  ) WITHOUT ROWID`,
];
const COLUMNS = [
  // Fra stasjonslista i wx, til flyværet (src/outlook.js): navn, beliggenhet og flybare sektorer
  ['fc_points', 'name', 'TEXT'],
  ['fc_points', 'site', 'TEXT'],
  ['fc_points', 'sectors', 'TEXT'],
  // Startstedet i Flylogg stasjonen står på (fc/src/collect.js onTakeoff), og navnet på det
  ['fc_points', 'takeoff', 'TEXT'],
  ['fc_points', 'takeoff_name', 'TEXT'],
  // Fylke, kommune osv. for punktene til startsteder uten stasjon (JSON fra wx), så flyværet kan velges per område
  ['fc_points', 'place', 'TEXT'],
  // Læringen (src/collect.js, TRAIN): om wx har målinger ved stedet i sommerhalvåret (1/0, null ukjent), og neste dag
  // som skal hentes bakover ('done' når alle periodene er hentet)
  ['fc_points', 'train_obs', 'INTEGER'],
  ['fc_points', 'train_next', 'TEXT'],
];

// Bare at skjemaet ER sjekket huskes, aldri et løfte som venter: et løfte som startes i ett kall og deles, henger for
// alltid hvis det første kallet avsluttes underveis (samme feil som i src/schema.js, des. 2026).
const done = new WeakSet();

export async function ensureSchema(db) {
  if (done.has(db)) return;
  await db.batch(TABLES.map((s) => db.prepare(s)));
  const have = new Map();
  for (const [table, col, def] of COLUMNS) {
    if (!have.has(table)) have.set(table, new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).results.map((r) => r.name)));
    if (!have.get(table).has(col)) { await addColumn(db, table, col, def); have.get(table).add(col); }
  }
  done.add(db);
}

export async function addColumn(db, table, col, def) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  if (results.some((r) => r.name === col)) return;
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`).run();
  } catch (e) {
    if (!/duplicate column/i.test(String(e?.message))) throw e;
  }
}
