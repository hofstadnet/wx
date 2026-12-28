// OGC WFS 2.0 med en lagret spørring som gir punktdekning (multipointcoverage) for et område (bbox) og parametere i
// adressen i feeds. Svaret har stasjonene som punkter (gml:Point med id «point-<nummer>»), posisjon og tid per rad
// (gmlcov:positions) og verdiene i samme rekkefølge som parameterne (gml:doubleOrNilReasonTupleList, NaN er
// manglende). Parameternavnene som leses, står i FIELDS. Formatet er «flere stasjoner»: ref = punktets nummer, og
// stasjonene legges inn automatisk (se registerStations i src/harvest.js). Svaret dekker gjerne flere timer bakover.
// Bare de siste KEEP_S sekundene brukes, så samme måling ikke skrives på nytt hver gang.

const FIELDS = {
  t2m: 'temp_c', ws_10min: 'wind_ms', wg_10min: 'gust_ms', wd_10min: 'dir_deg', rh: 'rh_pct', td: 'dewpoint_c',
  p_sea: 'pressure_hpa', r_1h: 'precip_1h_mm', snow_aws: 'snow_cm',
};
export const KEEP_S = 3 * 3600;

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const key = (lat, lon) => `${Number(lat).toFixed(4)} ${Number(lon).toFixed(4)}`;

/** Gir målingene (ref = punktets nummer), og stasjonene i svaret i .stations: [{ ref, name, lat, lon }]. */
export function parseWfsPoints(text) {
  if (typeof text !== 'string' || !/<wfs:FeatureCollection/.test(text)) {
    if (/ExceptionReport/.test(text || '')) throw new Error('feil fra kilden');
    throw new Error('ukjent filformat');
  }
  const stations = [];
  const byPos = new Map();
  for (const m of text.matchAll(/<gml:Point gml:id="point-(\d{1,9})"[^>]*>\s*<gml:name>([^<]{0,200})<\/gml:name>\s*<gml:pos>\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*<\/gml:pos>/g)) {
    const [, ref, name, lat, lon] = m;
    const s = { ref, name: unxml(name).trim().slice(0, 80) || ref, lat: Number(lat), lon: Number(lon) };
    stations.push(s);
    byPos.set(key(lat, lon), ref);
  }
  const fields = [...text.matchAll(/<swe:field name="([^"]+)"/g)].map((m) => m[1]);
  const pos = /<gmlcov:positions>([\s\S]*?)<\/gmlcov:positions>/.exec(text)?.[1];
  const vals = /<gml:doubleOrNilReasonTupleList>([\s\S]*?)<\/gml:doubleOrNilReasonTupleList>/.exec(text)?.[1];
  if (!pos || !vals) return Object.assign([], { stations });
  const p = pos.trim().split(/\s+/), v = vals.trim().split(/\n/).map((l) => l.trim().split(/\s+/));
  const rows = [];
  for (let i = 0; i * 3 + 2 < p.length && i < v.length; i++) {
    const ref = byPos.get(key(p[i * 3], p[i * 3 + 1]));
    const time = Number(p[i * 3 + 2]);
    if (!ref || !Number.isFinite(time)) continue;
    const row = { ref, time };
    let any = false;
    fields.forEach((f, j) => {
      const c = FIELDS[f];
      const n = Number(v[i][j]);
      if (!c || !Number.isFinite(n)) return;
      if (c === 'snow_cm' && n < 0) return; // -1 betyr ingen snø målt
      row[c] = Math.round(n * 10) / 10;
      any = true;
    });
    if (any) rows.push(row);
  }
  const newest = rows.reduce((m, o) => Math.max(m, o.time), 0);
  const out = rows.filter((o) => o.time > newest - KEEP_S).sort((a, b) => a.time - b.time);
  return Object.assign(out, { stations });
}
