// En ferdig HTML-rapport for gjeldende vær, slik programvare for værstasjoner skriver den: en tabell med en etikett og
// en verdi per rad. Verdiene finnes ut fra etiketten, ikke plassen i siden, så rekkefølge og pynt kan endres. Siden har
// ingen målingstid, så tiden er Last-Modified fra svaret (ctx.lastMinute), avrundet ned til hele minutter.
//
// Etiketter som leses: Temperature, Humidity, Dewpoint, Wind («S at 11.6 m/s», «Calm») og Barometer.
// Enheter: °C/°F, m/s, km/h, mph, knots, mb/hPa/inHg.

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const SPEED = { 'm/s': 1, 'km/h': 1 / 3.6, kph: 1 / 3.6, mph: 0.44704, knots: 0.514444, kts: 0.514444 };
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

// Teksten mellom taggene, som celler. Siden vises aldri og blir aldri HTML hos oss; vi leser bare tall ut av den.
function cells(html) {
  return html.split(/<[^>]*>/)
    .map((s) => s.replace(/&nbsp;/g, ' ').replace(/&deg;/g, '°').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function temp(v) {
  // Tegnsettet varierer (° kan bli «Â°» når siden er UTF-8 og leses som latin1), så tegnene før C/F overses
  const m = /^(-?\d+(?:[.,]\d+)?)\s*[^\d\sCF]{0,3}\s*([CF])\b/i.exec(v || '');
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  return r1(m[2].toUpperCase() === 'F' ? (n - 32) / 1.8 : n);
}

/** Gir én måling, eller en tom liste når siden ikke har noen av verdiene. */
export function parseHtmlTable(text, ctx = {}) {
  if (!/<html|<table|<td/i.test(text)) throw new Error('ukjent filformat');
  const c = cells(text);
  // Første forekomst av etiketten. Senere forekomster er døgnets høyeste og laveste.
  const after = (label) => { const i = c.findIndex((s) => s.toLowerCase() === label.toLowerCase()); return i >= 0 ? c[i + 1] : null; };
  const o = { time: Math.floor((ctx.lastMinute ?? NaN) / 60) * 60 };
  if (!Number.isFinite(o.time)) throw new Error('mangler tid');
  o.temp_c = temp(after('Temperature'));
  o.dewpoint_c = temp(after('Dewpoint'));
  const rh = /^(\d+(?:[.,]\d+)?)\s*%/.exec(after('Humidity') || '');
  o.rh_pct = rh ? Number(rh[1].replace(',', '.')) : null;
  const w = after('Wind') || '';
  if (/^calm/i.test(w)) { o.wind_ms = 0; o.dir_deg = null; }
  else {
    const m = /^([NSEW]{1,3})\s+at\s+(\d+(?:[.,]\d+)?)\s*(m\/s|km\/h|kph|mph|knots|kts)/i.exec(w);
    if (m) {
      const i = COMPASS.indexOf(m[1].toUpperCase());
      o.dir_deg = i >= 0 ? i * 22.5 : null;
      o.wind_ms = r1(Number(m[2].replace(',', '.')) * SPEED[m[3].toLowerCase()]);
    }
  }
  const b = /^(\d+(?:[.,]\d+)?)\s*(mb|hpa|in)/i.exec(after('Barometer') || '');
  if (b) { const n = Number(b[1].replace(',', '.')); o.pressure_hpa = r1(b[2].toLowerCase() === 'in' ? n * 33.8639 : n); }
  // Regnintensiteten («Rain Rate») leses ikke: precip_mm er nedbør siden forrige måling, og en intensitet summert per
  // time ville gitt feil timeverdier.
  const any = ['temp_c', 'wind_ms', 'rh_pct', 'pressure_hpa'].some((k) => o[k] != null);
  return any ? [o] : [];
}
