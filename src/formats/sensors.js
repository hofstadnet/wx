// JSON med gjeldende vær for én stasjon: sensors[] med data_structure_type og data[] (ts i sekunder). En nøkkel legges
// på adressen først når kallet gjøres, og et secret sendes eventuelt i et hode (src/auth.js).
//
// Feltene heter litt ulikt etter type måler: noen har temp, hum, dew_point, wind_speed_last,
// wind_speed_avg_last_10_min, wind_speed_hi_last_10_min, wind_dir_scalar_avg_last_10_min og bar_sea_level, andre
// temp_out, hum_out, wind_speed, wind_speed_10_min_avg, wind_gust_10_min, wind_dir og bar. Enhetene er °F, mph og
// inHg, og regnes om her.

const F = (v) => (v == null ? null : Math.round(((v - 32) / 1.8) * 10) / 10);
const MPH = (v) => (v == null ? null : Math.round(v * 0.44704 * 10) / 10);
const INHG = (v) => (v == null ? null : Math.round(v * 33.8639 * 10) / 10);
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const first = (d, ...keys) => { for (const k of keys) { const v = num(d[k]); if (v != null) return v; } return null; };

// Datastrukturene (data_structure_type) for utesensoren: 1, 2, 6, 10 og 23. Barometeret står i 12 og 19. Andre
// sensorer (innetemperatur, luftkvalitet, jord) brukes ikke, så en innetemperatur aldri blir tatt for utetemperaturen.
const OUTDOOR = new Set([1, 2, 6, 10, 23]);
const BARO = new Set([12, 19]);
// Barometeret brukes bare når det er målt nær tiden til utesensoren
const BARO_SLACK_S = 1800;

/** Gir én måling fra utesensoren, med tiden fra den samme sensoren. */
export function parseSensors(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  if (!Array.isArray(doc?.sensors)) throw new Error('ukjent filformat');
  const latest = (types) => {
    let best = null;
    for (const s of doc.sensors) {
      if (!types.has(Number(s?.data_structure_type))) continue;
      for (const d of s.data || []) {
        const ts = num(d?.ts);
        if (ts && (!best || ts > best.ts)) best = { ts, d };
      }
    }
    return best;
  };
  const out = latest(OUTDOOR);
  if (!out) throw new Error('mangler tid');
  const d = out.d;
  const o = {
    temp_c: F(first(d, 'temp', 'temp_out')),
    dewpoint_c: F(first(d, 'dew_point', 'dew_point_out')),
    rh_pct: first(d, 'hum', 'hum_out'),
    wind_ms: MPH(first(d, 'wind_speed_avg_last_10_min', 'wind_speed_10_min_avg', 'wind_speed_last', 'wind_speed')),
    gust_ms: MPH(first(d, 'wind_speed_hi_last_10_min', 'wind_gust_10_min')),
    dir_deg: first(d, 'wind_dir_scalar_avg_last_10_min', 'wind_dir_last', 'wind_dir'),
    pressure_hpa: INHG(first(d, 'bar_sea_level', 'bar')),
  };
  if (o.pressure_hpa == null) {
    const baro = latest(BARO);
    if (baro && Math.abs(baro.ts - out.ts) <= BARO_SLACK_S) o.pressure_hpa = INHG(first(baro.d, 'bar_sea_level', 'bar'));
  }
  if (o.gust_ms != null && o.wind_ms != null && o.gust_ms < o.wind_ms) o.gust_ms = o.wind_ms;
  for (const k of Object.keys(o)) if (o[k] == null) delete o[k];
  const any = ['temp_c', 'wind_ms', 'rh_pct', 'pressure_hpa'].some((k) => o[k] != null);
  return any ? [{ time: out.ts, ...o }] : [];
}
