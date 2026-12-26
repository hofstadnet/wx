// JSON med vindmålinger for én eller mange stasjoner. Formatet er «flere stasjoner»: hver måling har ref, stasjonens id
// hos kilden (stationId eller ID), og innsamleren lagrer bare målingene for stasjoner med source_ref «<format>:<id>».
// Tre former leses:
//   - en liste i data[] med siste verdi per stasjon, med vinden i wind{} og enhetene i units
//   - ett objekt eller en liste med siste måling per stasjon (wind{}, speedUnit)
//   - mange målinger for én stasjon i measurements[], med vindfeltene flatt (speed, gust, min, direction)
// En nøkkel legges eventuelt på adressen av src/auth.js når kallet gjøres, aldri i databasen. Kreditering og minste
// tid mellom kallene står på kilden i databasen.

const FACTOR = { 'km/h': 1 / 3.6, 'm/s': 1, knots: 0.514444, kts: 0.514444, mph: 0.44704 };
const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : null);
const num = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : null; };

/** Tid fra svaret. Uten tidssone er den UTC (adressen skal ha parameteren utc). */
function timeOf(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  const ms = /[zZ]|[+-]\d\d:?\d\d$/.test(t) ? Date.parse(t) : Date.parse(t.replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** Gir målingene. Stasjoner med feil (tomt batteri, ingen data) står i out.statuses som [ref, kode]. */
export function parseMeasurements(text, { ref: knownRef } = {}) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  if (!doc || typeof doc !== 'object') throw new Error('ukjent filformat');
  const list = Array.isArray(doc) ? doc : doc.data || doc.measurements || (doc.stationId != null ? [doc] : null);
  if (!Array.isArray(list)) throw new Error('ukjent filformat');
  const docUnit = doc.units?.wind?.speed || doc.speedUnit;
  const out = [];
  out.statuses = [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    // Lister for én stasjon har ikke alltid id-en i svaret: da brukes den vi spurte om
    const ref = d.stationId ?? d.ID ?? doc.stationId ?? knownRef;
    if (ref == null) continue;
    if (d.error || d.errorCode) { out.statuses.push([String(ref), String(d.errorCode || 'error')]); continue; }
    const time = timeOf(d.dateTime);
    if (time == null) continue;
    // Siste verdi har vinden i wind{}, lister med mange målinger har feltene flatt (speed, gust, min, direction)
    const w = d.wind || { speed: d.speed, gust: d.gust, min: d.min, direction: d.direction };
    const f = FACTOR[w.unit || d.speedUnit || docUnit || 'km/h'] ?? FACTOR['km/h'];
    const sp = num(w.speed), gu = num(w.gust), mi = num(w.speedMin ?? w.min);
    out.push({
      ref: String(ref),
      time,
      wind_ms: r1(sp == null ? null : sp * f),
      gust_ms: r1(gu == null ? null : gu * f),
      wind_min_ms: r1(mi == null ? null : mi * f),
      dir_deg: num(w.direction),
      temp_c: num(d.temperature),
      rh_pct: num(d.humidity),
      pressure_hpa: num(d.pressure),
      precip_mm: num(d.rain),
      radiation_wm2: num(d.solarRadiation ?? d.solar_radiation ?? d.solar),
      // Batterispenningen, der svaret har den. Navnet i svaret er ikke dokumentert, så flere navn godtas.
      battery_v: num(d.battery ?? d.batteryVoltage ?? d.batt),
    });
  }
  return out;
}
