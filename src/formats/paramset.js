// JSON med ett svar per parameter for alle stasjonene: parameter.key og station[] med key og value[] (date i ms, value,
// quality). Formatet er «flere stasjoner»: hver måling har ref, stasjonens nummer hos kilden, og innsamleren lagrer bare
// målingene for stasjoner med source_ref «<format>:<nummer>». Hvilke parametere som hentes, står i kildene i
// databasen. Siden hver kilde gir ett felt, slås feltene sammen per stasjon og tidspunkt når de lagres.
//
// Kvalitet: G er kontrollert og godkjent, Y er mistenkt eller samlet. Begge brukes, men ikke verdier uten kode.

const PARAMS = {
  1: ['temp_c', 1], // Lufttemperatur, momentanverdi
  3: ['dir_deg', 1], // Vindretning, middel 10 min
  4: ['wind_ms', 1], // Vindhastighet, middel 10 min
  6: ['rh_pct', 1], // Relativ fuktighet
  7: ['precip_mm', 1], // Nedbør, sum 1 time
  8: ['snow_cm', 100], // Snødybde i meter
  9: ['pressure_hpa', 1], // Lufttrykk redusert til havnivå
  11: ['radiation_wm2', 1], // Global innstråling, middel 1 time
  21: ['gust_ms', 1], // Byvind, maks
  39: ['dewpoint_c', 1], // Duggpunkt
};
const OK = new Set(['G', 'Y']);

/** Gir målingene, med ref = stasjonens nummer hos kilden. */
export function parseParamSet(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  const p = PARAMS[Number(doc?.parameter?.key)];
  if (!p || !Array.isArray(doc.station)) throw new Error('ukjent filformat');
  const [field, factor] = p;
  const out = [];
  for (const s of doc.station) {
    const ref = String(s.key ?? '').trim();
    if (!/^\d{1,9}$/.test(ref)) continue;
    for (const v of s.value || []) {
      const n = Number(v?.value);
      const time = Math.floor(Number(v?.date) / 1000);
      if (v?.value == null || v.value === '' || !Number.isFinite(n) || !Number.isFinite(time) || !OK.has(v.quality)) continue;
      out.push({ ref, time, [field]: Math.round(n * factor * 10) / 10 });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}
