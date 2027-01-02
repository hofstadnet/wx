// Datakontrakten, versjon 1 (docs/kontrakt.md, schema/v1/). Alt som går ut av tjenesten, til siden eller til
// Flylogg, lages her. Formatene skriver de samme feltnavnene til databasen, så det er bare tid og kvalitet som
// gjøres om.

import { OBS_FIELDS } from './schema.js';
import { flagNames } from './quality.js';
import { sourceOf, siteOf } from './classify.js';
import { HOUR_FIELDS } from './history.js';

export const VERSION = 1;
// Meny, kort, søk og eksport til den samlede siden har egen versjon (v i svaret) og egne skjemaer: src/produkt.js,
// src/eksport.js, schema/v1/produkt-*.json
export { PRODUKT_VERSION } from './produkt.js';
export const STATION_KINDS = ['private', 'official', 'road'];
export const VISIBILITY = ['owner', 'vip', 'all'];

const sectorsOf = (v) => { try { const s = v ? JSON.parse(v) : null; return Array.isArray(s) && s.length ? s : null; } catch { return null; } };
const iso = (t) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');

/** En rad fra obs til en måling i kontrakten. */
export function toObservation(station, row) {
  const o = { station, time: iso(row.time) };
  for (const c of OBS_FIELDS) o[c] = row[c] ?? null;
  o.quality = flagNames(row.flags || 0);
  return o;
}

/** En rad fra obs_hour til en timeverdi i kontrakten (schema/v1/observation-hour.json). time er timens start. */
export function toHour(station, row) {
  const o = { station, time: iso(row.hour) };
  for (const c of HOUR_FIELDS) o[c] = row[c] ?? null;
  o.n = row.n ?? 0;
  o.quality = flagNames(row.flags || 0);
  return o;
}

/** Grensene for batteriet (Li-ion: fullt ca. 4,1 V, dvale under 3,45 V). Se src/health.js. */
export const BATTERY = { warn_v: 3.6, sleep_v: 3.45 };

function batteryOf(row) {
  // Kolonnene heter batt_* i spørringen, fordi siste måling ved siden av har sin egen battery_v
  if (row.batt_v == null || !row.batt_at) return null;
  const v = row.batt_v;
  return { voltage_v: Math.round(v * 100) / 100, time: new Date(row.batt_at * 1000).toISOString(),
    trend_v_per_day: row.batt_trend == null ? null : Math.round(row.batt_trend * 1000) / 1000,
    level: v < BATTERY.sleep_v ? 'sleep' : v < BATTERY.warn_v ? 'low' : 'ok' };
}

/** En rad fra stations (med siste måling ved siden av, se api.js) til en stasjon i kontrakten. */
export function toStation(row) {
  return {
    id: row.id,
    number: row.number ?? null,
    name: row.name,
    kind: row.kind,
    lat: row.lat ?? null,
    lon: row.lon ?? null,
    elevation_m: row.masl ?? null,
    credit: row.credit ?? null,
    credit_url: row.credit_url ?? null,
    visibility: row.visibility === 'all' || row.visibility === 'vip' ? row.visibility : 'owner',
    // Bare med når brukeren ikke kan dele bilder av stasjonen (share i D1)
    ...(row.share_ok === false ? { share: false } : {}),
    area: row.area ?? null,
    country: row.country ?? null,
    region: row.region ?? null,
    county: row.county ?? null,
    municipality: row.municipality ?? null,
    locality: row.locality ?? null,
    sectors: sectorsOf(row.sectors),
    // Startretningene fra startstedet i Flylogg (src/takeoffsectors.js), ikke lagt inn for stasjonen
    ...(row.sectors_from_takeoff && sectorsOf(row.sectors) ? { sectors_auto: true } : {}),
    status: row.source_status ?? null,
    source: sourceOf(row),
    // Kildens egen id for stasjonen, bare for stasjoner som ikke er private
    source_station_id: row.kind !== 'private' && row.visibility === 'all' && row.source_ref ? String(row.source_ref).split(':').slice(1).join(':') || null : null,
    ...siteOf(row),
    place: row.place ?? null,
    sensor: row.sensor ?? null,
    info_url: row.info_url ?? null,
    resolution_s: row.resolution_s ?? null,
    alert: row.alert ?? null,
    owner: row.owner_name ? { name: row.owner_name, url: row.owner_url ?? null } : null,
    battery: batteryOf(row),
    latest: row.time == null ? null : toObservation(row.id, row),
    // Bare når stasjonen har webkamera (src/cameras.js)
    ...(row.cameras?.length ? { cameras: row.cameras } : {}),
  };
}
