// Modellene og adressene til leverandøren står bare i databasen (fc_kv), aldri i repoet. Uten oppsett hopper jobbene
// over, og varslene er tomme.
//
// fc_kv 'models' (JSON-liste, rekkefølgen er rekkefølgen på siden og fargene):
//   [{ id, api, label, collect, thermal }]
//   - id: kortnavnet i kontrakten (små bokstaver, tall og bindestrek), api: navnet hos leverandøren
//   - collect: med i innsamlingen (standard true), thermal: har trykkflater og kan gi sounding (standard false)
// fc_kv 'model-api' (JSON): { runs_url, forecast_url, past_url, credit, credit_url, thermal_default }
//   - runs_url: arkivet over tidligere kjøringer, forecast_url: varselet framover, past_url: arkivet over tidligere
//     varsler (soundingen bakover). credit og credit_url vises ved varslene.
//
// Oppsettet lastes med loadModels(db) i starten av hver jobb og hvert kall, og leses så uten venting.

const CONF_MS = 5 * 60e3;
const ID = /^[a-z0-9-]{2,20}$/;
const API = /^[A-Za-z0-9_.-]{2,40}$/;
const https = (u) => (typeof u === 'string' && /^https:\/\/[a-z0-9.-]+\//i.test(u) ? u : null);
const text = (s, n) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, n) : null);
const EMPTY = Object.freeze({ models: [], api: {} });
let state = { at: 0, conf: EMPTY, fixed: false };

/** Gjør oppsettet fra databasen gyldig: ukjente felt og ugyldige verdier forkastes. */
export function parseConf(models, api) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && ID.test(m.id) && API.test(m.api)).slice(0, 12)
    .map((m, i) => ({ id: m.id, api: m.api, label: text(m.label, 40) || m.id, color: i, collect: m.collect !== false, thermal: m.thermal === true }));
  const a = api && typeof api === 'object' ? api : {};
  return {
    models: list,
    api: {
      runs_url: https(a.runs_url), forecast_url: https(a.forecast_url), past_url: https(a.past_url),
      credit: text(a.credit, 120), credit_url: https(a.credit_url), thermal_default: ID.test(a.thermal_default || '') ? a.thermal_default : null,
    },
  };
}

/** Leser oppsettet fra fc_kv (bufret CONF_MS). Feil i oppsettet gir tomt oppsett, aldri en feil. */
export async function loadModels(db, now = Date.now()) {
  if (state.fixed || (now >= state.at && now - state.at < CONF_MS)) return state.conf;
  let conf = EMPTY;
  try {
    const get = async (k) => { const r = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind(k).first(); return r ? JSON.parse(r.v) : null; };
    conf = parseConf(await get('models'), await get('model-api'));
  } catch { conf = EMPTY; }
  state = { at: now, conf, fixed: false };
  return conf;
}

/** For testene: setter oppsettet direkte (rått, som i databasen), og det leses ikke fra databasen før resetModels. */
export function setModels(models, api) { state = { at: Date.now(), conf: parseConf(models, api), fixed: true }; }
export function resetModels() { state = { at: 0, conf: EMPTY, fixed: false }; }

export const modelConf = () => state.conf;
export const modelApi = () => state.conf.api;
/** Navnene hos leverandøren for modellene i innsamlingen. */
export const collectModels = () => state.conf.models.filter((m) => m.collect).map((m) => m.api);
/** Kortnavnet i kontrakten for et navn hos leverandøren. Ukjente får bindestrek for understrek. */
export const modelName = (api) => state.conf.models.find((m) => m.api === api)?.id || String(api).replace(/_/g, '-').slice(0, 20);
/** Navnet hos leverandøren for et kortnavn. */
export const modelApiId = (id) => state.conf.models.find((m) => m.id === id)?.api || id;
/** Modellene med trykkflater: { kortnavn: navn hos leverandøren }. */
export const thermalModels = () => Object.fromEntries(state.conf.models.filter((m) => m.thermal).map((m) => [m.id, m.api]));
/** Standardmodellen for soundingen: den i oppsettet, ellers den første med trykkflater. */
export function defaultThermal() {
  const t = thermalModels(), d = state.conf.api.thermal_default;
  return d && t[d] ? d : Object.keys(t)[0] || null;
}

/** Det siden får: modellene med navn, plass for fargen og kreditering. Aldri adressene eller navnene hos leverandøren. */
export function publicModels() {
  const { models, api } = state.conf;
  return {
    models: models.map((m) => ({ id: m.id, label: m.label, color: m.color, thermal: m.thermal })),
    credit: api.credit || null, credit_url: api.credit_url || null, thermal_default: defaultThermal(),
  };
}
