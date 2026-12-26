// Formatene innsamleren kan lese. Hvilke kilder som bruker hvilket format, står i tabellen feeds, aldri her, og
// formatene er oppkalt etter formen på svaret, ikke etter hvem som leverer det.
// Hvert format får teksten fra kilden og gir en liste med målinger med time (UTC-sekunder) og feltene i
// datakontrakten (docs/kontrakt.md, schema/v1/observation.json): wind_ms, gust_ms, dir_deg, temp_c, dewpoint_c,
// rh_pct, pressure_hpa, cloudbase_m, wind_min_ms, precip_mm, snow_cm, radiation_wm2. Andre felt lagres ikke.
//
// Egenskapene per format:
// - parse(text, ctx): målingene. ctx har tz (stasjonens tidssone) og lastMinute (Last-Modified i UTC-sekunder).
// - multi: ett svar kan ha mange stasjoner. Kilden har station «*», og hver måling har ref, som kobles til
//   stations.source_ref «<format>:<ref>». Målinger for stasjoner som ikke er lagt inn, lagres ikke.
// - wholeRows: hvert svar har hele målingen for stasjonen, så målinger vi alt har, skrives ikke på nytt. Formater
//   der feltene kommer i hver sin fil, må slå sammen og skrive hver gang.
// - needsLastModified: filen har ikke eget tidsstempel, så tiden er Last-Modified. Uten den lagres ingenting.
// - request(url, key): for formater som ikke er en vanlig GET. Gir { endpoint, body, contentType, accept }.

import { parseFieldsNow, parseFieldsHour } from './fields.js';
import { parseElements } from './elements.js';
import { parseMeasurements } from './measurements.js';
import { parseHtmlTable } from './htmltable.js';
import { parseParamSet } from './paramset.js';
import { parseXmlQuery, xmlQueryRequest } from './xmlquery.js';
import { parseSensors } from './sensors.js';
import { parseWfsPoints } from './wfs.js';
import { parseRealtime } from './realtime.js';
import { parseLatestValues } from './latestvalues.js';

const fmt = (parse, opts = {}) => Object.freeze({ parse, multi: false, wholeRows: false, needsLastModified: false, ...opts });

export const FORMATS = Object.freeze({
  'fields-now': fmt((text, ctx) => parseFieldsNow(text, ctx)),
  'fields-hour': fmt((text, ctx) => parseFieldsHour(text, ctx), { needsLastModified: true }),
  elements: fmt((text) => parseElements(text), { multi: true }),
  measurements: fmt((text, ctx) => parseMeasurements(text, ctx), { multi: true }),
  'html-table': fmt((text, ctx) => parseHtmlTable(text, ctx), { needsLastModified: true }),
  'param-set': fmt((text) => parseParamSet(text), { multi: true }),
  'xml-query': fmt((text) => parseXmlQuery(text), {
    multi: true,
    wholeRows: true,
    request: (url, key) => ({ ...xmlQueryRequest(url, key), contentType: 'text/xml; charset=utf-8', accept: 'application/json' }),
  }),
  sensors: fmt((text) => parseSensors(text)),
  'wfs-points': fmt((text) => parseWfsPoints(text), { multi: true, wholeRows: true }),
  realtime: fmt((text) => parseRealtime(text)),
  'latest-values': fmt((text) => parseLatestValues(text), { multi: true }),
});

export const ALL_STATIONS = '*';

/**
 * Formatet for en id, eller undefined. alias er et kart fra eldre id-er til nye (app_kv 'format-alias' i databasen),
 * så kilder med en eldre id virker mens databasen byttes over.
 */
export function resolveFormat(id, alias = {}) {
  if (typeof id !== 'string') return undefined;
  if (Object.hasOwn(FORMATS, id)) return FORMATS[id];
  const to = alias && Object.hasOwn(alias, id) ? alias[id] : undefined;
  return typeof to === 'string' && Object.hasOwn(FORMATS, to) ? FORMATS[to] : undefined;
}

/** Id-ene til formatene der ett svar kan ha mange stasjoner (samme som FORMATS[id].multi). */
export const MULTI = new Set(Object.keys(FORMATS).filter((id) => FORMATS[id].multi));

/** Den gjeldende id-en for en id som kan være eldre (alias), eller undefined. */
export function formatId(id, alias = {}) {
  if (typeof id !== 'string') return undefined;
  if (Object.hasOwn(FORMATS, id)) return id;
  const to = alias && Object.hasOwn(alias, id) ? alias[id] : undefined;
  return typeof to === 'string' && Object.hasOwn(FORMATS, to) ? to : undefined;
}
