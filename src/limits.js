// Rimelige grenser for målingene, for alle formater. En verdi utenfor grensene er en feil i filen eller i stasjonen og
// lagres som null. En måling uten noen gyldige verdier lagres ikke.

export const LIMITS = {
  wind_ms: [0, 75],
  gust_ms: [0, 100],
  dir_deg: [0, 360],
  temp_c: [-60, 50],
  dewpoint_c: [-70, 40],
  rh_pct: [0, 100],
  pressure_hpa: [850, 1090],
  cloudbase_m: [0, 8000],
  wind_min_ms: [0, 75],
  precip_mm: [0, 200],
  precip_1h_mm: [0, 200],
  snow_cm: [0, 1000],
  radiation_wm2: [0, 1500],
  battery_v: [0, 30],
};

/** Målingen med verdiene utenfor grensene satt til null, eller null når ingen verdier er igjen. */
export function withinLimits(o) {
  const out = { time: o.time };
  if (o.ref != null) out.ref = o.ref;
  let any = false;
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (!(k in o)) continue;
    const v = o[k];
    out[k] = Number.isFinite(v) && v >= lo && v <= hi ? v : null;
    if (out[k] != null) any = true;
  }
  // Indre samsvar (som i WMO sin kvalitetskontroll): kast ikke under middel, minste ikke over middel, duggpunkt ikke
  // over temperaturen. Verdien som bryter, settes til null.
  if (out.gust_ms != null && out.wind_ms != null && out.gust_ms + 0.05 < out.wind_ms) out.gust_ms = null;
  if (out.wind_min_ms != null && out.wind_ms != null && out.wind_min_ms > out.wind_ms + 0.05) out.wind_min_ms = null;
  if (out.dewpoint_c != null && out.temp_c != null && out.dewpoint_c > out.temp_c + 0.5) out.dewpoint_c = null;
  return any ? out : null;
}
