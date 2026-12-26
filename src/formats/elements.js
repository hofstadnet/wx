// JSON med én oppføring per stasjon og referansetid (data[] med sourceId og referenceTime), hver med en liste
// observasjoner (elementId, value, unit, timeOffset, timeResolution, level). Hvilke stasjoner og elementer som hentes,
// står i adressen i feeds. Elementnavnene følger CF-konvensjonen, og enhetene er de samme som i datakontrakten:
//   wind_speed (m/s), max(wind_speed_of_gust PT10M) eller PT1H (m/s), wind_from_direction (grader),
//   air_temperature (°C), dew_point_temperature (°C), relative_humidity (%), air_pressure_at_sea_level (hPa),
//   min(wind_speed PT10M) (m/s), sum(precipitation_amount PT10M/PT1H) (mm), surface_snow_thickness (cm) og
//   mean(surface_downwelling_shortwave_flux_in_air …) (W/m²).
// Andre elementer overses, og det samme gjør observasjoner med timeOffset eller annen oppløsning enn PT1M, PT10M og PT1H.
// Formatet er «flere stasjoner»: ref er stasjonen i sourceId, uten sensornummeret.

const ELEMENTS = {
  wind_speed: 'wind_ms',
  'max(wind_speed_of_gust PT10M)': 'gust_ms',
  'max(wind_speed_of_gust PT1H)': 'gust_ms',
  wind_from_direction: 'dir_deg',
  air_temperature: 'temp_c',
  dew_point_temperature: 'dewpoint_c',
  relative_humidity: 'rh_pct',
  air_pressure_at_sea_level: 'pressure_hpa',
  'min(wind_speed PT10M)': 'wind_min_ms',
  'sum(precipitation_amount PT10M)': 'precip_mm',
  'sum(precipitation_amount PT1H)': 'precip_mm',
  surface_snow_thickness: 'snow_cm',
  'mean(surface_downwelling_shortwave_flux_in_air PT1M)': 'radiation_wm2',
  'mean(surface_downwelling_shortwave_flux_in_air PT10M)': 'radiation_wm2',
  'mean(surface_downwelling_shortwave_flux_in_air PT1H)': 'radiation_wm2',
};
// Kortere kastperiode går foran lengre når begge finnes
const PRIORITY = {
  'max(wind_speed_of_gust PT10M)': 2, 'max(wind_speed_of_gust PT1H)': 1,
  'sum(precipitation_amount PT10M)': 2, 'sum(precipitation_amount PT1H)': 1,
  'mean(surface_downwelling_shortwave_flux_in_air PT1M)': 3, 'mean(surface_downwelling_shortwave_flux_in_air PT10M)': 2,
  'mean(surface_downwelling_shortwave_flux_in_air PT1H)': 1,
};

function offsetSeconds(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(iso || 'PT0H');
  return m ? (Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60) : null;
}

/** Gir målingene i feltene fra datakontrakten, én per stasjon og tidspunkt, med ref = stasjonen. */
export function parseElements(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  const byTime = new Map();
  for (const item of doc?.data || []) {
    const base = Date.parse(item.referenceTime);
    if (!Number.isFinite(base)) continue;
    // Stasjonen, uten sensornummeret («SN18700:0» → «SN18700»). Brukes når ett svar har flere stasjoner.
    const ref = String(item.sourceId || '').split(':')[0] || null;
    for (const o of item.observations || []) {
      const field = ELEMENTS[o.elementId];
      const off = offsetSeconds(o.timeOffset);
      // null, tom tekst og sann/usann er manglende verdier, ikke 0
      const v = typeof o.value === 'number' || (typeof o.value === 'string' && o.value.trim() !== '') ? Number(o.value) : NaN;
      if (!field || off == null || !Number.isFinite(v)) continue;
      // Bare målinger for selve referansetiden, med en oppløsning vi bruker. Serier med tidsavvik (timeOffset) eller
      // grovere oppløsning (for eksempel flyplassmeldinger) ga verdier med tid fram i tid.
      if (off !== 0) continue;
      if (o.timeResolution && !['PT1M', 'PT10M', 'PT1H'].includes(o.timeResolution)) continue;
      // Bare målinger nær bakken (vind i 10 m), ikke andre høyder
      if (o.level && o.level.levelType === 'height_above_ground' && field === 'temp_c' && Number(o.level.value) > 2.5) continue;
      const time = Math.floor(base / 1000) + off;
      const key = `${ref}|${time}`;
      let row = byTime.get(key);
      if (!row) { row = { time, _p: {} }; if (ref) row.ref = ref; byTime.set(key, row); }
      const p = PRIORITY[o.elementId] || 0;
      if (row[field] == null || p > (row._p[field] || 0)) { row[field] = Math.round(v * 10) / 10; row._p[field] = p; }
    }
  }
  return [...byTime.values()].map(({ _p, ...r }) => r).sort((a, b) => a.time - b.time);
}
