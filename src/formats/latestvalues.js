// JSON med siste gyldige verdi per parameter for alle stasjonene i ett kall: stations[] med slug, name, latitude,
// longitude, elevation og values{} (time med sone, value, unit). Enhetene sjekkes. Har vindmåleren stått på null lenge
// (windSensorStuck), er den trolig frosset fast, og vinden lagres ikke. Formatet er «flere stasjoner»: ref = slug, og
// stasjonene legges inn automatisk (se registerStations i src/harvest.js).

const VALUES = {
  temperature: ['temp_c', ['°C']],
  humidity: ['rh_pct', ['%']],
  wind_speed: ['wind_ms', ['m/s']],
  wind_gust: ['gust_ms', ['m/s']],
  wind_direction: ['dir_deg', ['°']],
  snow_depth: ['snow_cm', ['cm']],
  battery_voltage: ['battery_v', ['V']],
};
const WIND = ['wind_ms', 'gust_ms', 'dir_deg'];

export function parseLatestValues(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  if (!doc || !Array.isArray(doc.stations)) throw new Error('ukjent filformat');
  const stations = [], rows = [];
  for (const s of doc.stations) {
    const ref = typeof s?.slug === 'string' && /^[a-z0-9-]{1,40}$/.test(s.slug) ? s.slug : null;
    const lat = Number(s?.latitude), lon = Number(s?.longitude);
    if (!ref || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const masl = Number(s.elevation);
    stations.push({ ref, name: String(s.name || ref).slice(0, 80), lat, lon, masl: Number.isFinite(masl) ? masl : null });
    // Verdiene kan ha ulik tid. Målingen får den nyeste tiden, og verdier som er mer enn ett intervall eldre, tas ikke med.
    const vals = Object.entries(VALUES).map(([k, [field, units]]) => {
      const v = s.values?.[k];
      const t = Date.parse(v?.time);
      const n = typeof v?.value === 'number' ? v.value : NaN;
      return v && units.includes(v.unit) && Number.isFinite(t) && Number.isFinite(n) ? { field, t, n } : null;
    }).filter(Boolean);
    if (!vals.length) continue;
    const t = Math.max(...vals.map((v) => v.t));
    const row = { ref, time: Math.floor(t / 1000) };
    for (const v of vals) {
      if (v.t < t - 10 * 60000) continue;
      if (s.windSensorStuck === true && WIND.includes(v.field)) continue;
      row[v.field] = v.field === 'dir_deg' ? Math.round(v.n) % 360 : Math.round(v.n * 10) / 10;
    }
    if (['temp_c', 'wind_ms', 'rh_pct'].some((k) => row[k] != null)) rows.push(row);
  }
  return Object.assign(rows, { stations });
}
