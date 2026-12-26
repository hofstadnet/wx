// Varslene fra leverandøren av værmodellene (adressene og modellene står i fc_kv, se src/models.js).
//
// Arkivet over tidligere kjøringer har lagret varselet for hver time slik det var 0–7 døgn før (feltet med
// _previous_day1 er varselet laget minst 24 timer før timen). Derfor kan vi hente bakover, og hente framover én gang i
// uka i stedet for hver dag: ingenting går tapt mellom hentingene.
//
// Bare koordinatene og høyden til stedet sendes, aldri hvem som spør eller hva stedet heter.

import { collectModels, modelApi } from './models.js';

export const LEADS = [0, 1, 2, 3]; // døgn før
// UTC-timene som lagres: 04–20 dekker 06–21 norsk tid både sommer og vinter
export const H0 = 4, NH = 17;
// Navnet hos leverandøren, kort navn i lagringen, desimaler og navnet i kontrakten
export const VARS = [
  ['wind_speed_10m', 'w', 1, 'wind_ms'], ['wind_gusts_10m', 'g', 1, 'gust_ms'], ['wind_direction_10m', 'd', 0, 'dir_deg'],
  ['temperature_2m', 't', 1, 'temp_c'], ['dew_point_2m', 'td', 1, 'dewpoint_c'], ['cloud_cover_low', 'c', 0, 'cloud_low_pct'],
  ['precipitation', 'p', 1, 'precip_mm'],
];
// Til læringen: bare ledetid 1 og feltene som sjekkes mot målingene (og duggpunkt og nedbør), så et kall koster lite
export const TRAIN_LEADS = [1];
export const TRAIN_VARS = VARS.filter(([, s]) => ['w', 'g', 'd', 't', 'td', 'p'].includes(s));
export const SPAN = 14; // dager per kall: lengre teller som flere kall hos leverandøren

const name = (v, lead) => (lead ? `${v}_previous_day${lead}` : v);

/** Adressen for ett sted og et tidsrom (UTC-datoer), eller null uten oppsett. */
export function requestUrl(p, from, to, models = collectModels(), { leads = LEADS, vars = VARS } = {}) {
  const q = new URLSearchParams({
    latitude: (+p.lat).toFixed(4), longitude: (+p.lon).toFixed(4),
    hourly: vars.flatMap(([v]) => leads.map((l) => name(v, l))).join(','),
    models: models.join(','), start_date: from, end_date: to, timezone: 'GMT', wind_speed_unit: 'ms',
  });
  if (Number.isFinite(p.elevation_m)) q.set('elevation', String(Math.round(p.elevation_m)));
  const base = modelApi().runs_url;
  return base ? `${base}?${q}` : null;
}

/** Hva ett kall koster i kvoten hos leverandøren: flere enn ti felt eller to uker teller som flere kall. */
export function weight(days, models = collectModels(), { leads = LEADS, vars = VARS } = {}) {
  return Math.max(1, Math.ceil((vars.length * leads.length * models.length) / 10) * Math.ceil(days / SPAN));
}

const round = (x, d) => (x == null || !Number.isFinite(+x) ? null : Math.round(+x * 10 ** d) / 10 ** d);

/**
 * Svaret fra arkivet som rader: [{ model, date, lead_d, data: { h0, w: [...], g: [...], ... } }]. Med flere modeller
 * har feltene modellnavnet bak (wind_speed_10m_previous_day1_<modell>). Rader uten vind i noen time er ikke med.
 */
export function parseRuns(j, models = collectModels(), { leads = LEADS } = {}) {
  const h = j && j.hourly, out = [];
  if (!h || !Array.isArray(h.time)) return out;
  const idx = new Map(); // dato → [indeks per time]
  h.time.forEach((t, i) => {
    const s = String(t), date = s.slice(0, 10), k = +s.slice(11, 13) - H0;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || k < 0 || k >= NH) return;
    if (!idx.has(date)) idx.set(date, new Array(NH).fill(-1));
    idx.get(date)[k] = i;
  });
  for (const m of models) for (const lead of leads) {
    const cols = VARS.map(([v]) => h[`${name(v, lead)}_${m}`] ?? (models.length === 1 ? h[name(v, lead)] : undefined));
    if (!Array.isArray(cols[0])) continue;
    for (const [date, ix] of idx) {
      const data = { h0: H0 };
      VARS.forEach(([, s, d], c) => { data[s] = ix.map((i) => (i < 0 || !Array.isArray(cols[c]) ? null : round(cols[c][i], d))); });
      if (data.w.some((x) => x != null)) out.push({ model: m, date, lead_d: lead, data });
    }
  }
  return out;
}

// ---------- Varselet framover ----------
// Det vanlige varselet for de samme modellene: i går, i dag og to døgn fram. Hentes når noen åpner en stasjon, og
// lagres i en time (fc_ahead).
export const AHEAD_PAST = 1, AHEAD_DAYS = 3;

export function aheadUrl(p, models = collectModels()) {
  const q = new URLSearchParams({
    latitude: (+p.lat).toFixed(4), longitude: (+p.lon).toFixed(4), hourly: VARS.map(([v]) => v).join(','),
    models: models.join(','), past_days: String(AHEAD_PAST), forecast_days: String(AHEAD_DAYS), timezone: 'GMT', wind_speed_unit: 'ms',
  });
  if (Number.isFinite(p.elevation_m)) q.set('elevation', String(Math.round(p.elevation_m)));
  const base = modelApi().forecast_url;
  return base ? `${base}?${q}` : null;
}

export const aheadWeight = (models = collectModels()) => Math.max(1, Math.ceil((VARS.length * models.length) / 10));

/** Svaret som { time: [ISO], models: { modell: { w: [...], ... } } }. Modeller uten vind er ikke med. */
export function parseAhead(j, models = collectModels()) {
  const h = j && j.hourly;
  if (!h || !Array.isArray(h.time)) return null;
  const out = { time: h.time.map((t) => `${String(t).slice(0, 16)}:00Z`), models: {} };
  for (const m of models) {
    const get = (v) => h[`${v}_${m}`] ?? (models.length === 1 ? h[v] : undefined);
    if (!Array.isArray(get(VARS[0][0])) || !get(VARS[0][0]).some((x) => x != null)) continue;
    const d = {};
    for (const [v, s, dec] of VARS) { const col = get(v); d[s] = out.time.map((_, i) => (Array.isArray(col) ? round(col[i], dec) : null)); }
    out.models[m] = d;
  }
  return out;
}
