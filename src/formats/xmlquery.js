// Et API som tar en POST med en XML-forespørsel (REQUEST med LOGIN og QUERY) og svarer med JSON i RESPONSE.RESULT[]:
// siste observasjon per målepunkt. Nøkkelen legges inn i forespørselen først når kallet gjøres (src/auth.js), aldri i
// databasen. Adressen i feeds er endepunktet med objekttypen og området som parametere:
//   …/data.json?type=<objekttype>&lat=<grader>&lon=<grader>&km=<radius>[&schema=<versjon>]
// eller alle målepunktene i ett kall (færre kall til kilden enn mange områder):
//   …/data.json?type=<objekttype>&all=1[&schema=<versjon>]
// Formatet er «flere stasjoner»: hver måling har ref = målepunktets Id. Stasjonene i svaret legges inn automatisk (se
// registerStations i src/harvest.js).

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const DEFAULT_SCHEMA = '2.1';
// Høyst så mange målepunkter per svar. Områdene i feeds velges så de har godt under dette.
export const LIMIT = 2000;

/** Endepunktet og XML-kroppen for kallet. Kaster når objekttypen eller området i adressen er ugyldig. */
export function xmlQueryRequest(url, key) {
  const u = new URL(url);
  const type = u.searchParams.get('type') || '';
  if (!/^[A-Za-z][\w.]{0,60}$/.test(type)) throw new Error('ugyldig type');
  const all = u.searchParams.get('all') === '1';
  const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon')), km = Number(u.searchParams.get('km') || 50);
  if (!all && (!Number.isFinite(lat) || !Number.isFinite(lon) || !(km > 0 && km <= 300))) throw new Error('ugyldig område');
  const schema = /^\d+(\.\d+){0,2}$/.test(u.searchParams.get('schema') || '') ? u.searchParams.get('schema') : DEFAULT_SCHEMA;
  const endpoint = `${u.origin}${u.pathname}`;
  const body = `<REQUEST><LOGIN authenticationkey="${xml(key)}"/>`
    + `<QUERY objecttype="${xml(type)}" schemaversion="${schema}" limit="${LIMIT}">`
    + (all ? '' : `<FILTER><WITHIN name="Geometry.WGS84" shape="center" value="${lon} ${lat}" radius="${Math.round(km * 1000)}m"/></FILTER>`)
    + `</QUERY></REQUEST>`;
  return { endpoint, body };
}

// Tall fra et felt som enten er et tall eller { Value: tall }
function val(o, ...path) {
  let v = o;
  for (const k of path) { v = v?.[k]; if (v == null) return null; }
  if (typeof v === 'object') v = v.Value;
  const n = Number(v);
  return v == null || v === '' || !Number.isFinite(n) ? null : n;
}
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

function point(wkt) {
  const m = /POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/i.exec(wkt || '');
  return m ? { lon: Number(m[1]), lat: Number(m[2]) } : null;
}

/** Gir målingene (ref = målepunktets Id), og stasjonene i svaret i .stations: [{ ref, name, lat, lon }]. */
export function parseXmlQuery(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  const result = doc?.RESPONSE?.RESULT;
  if (!Array.isArray(result)) throw new Error('ukjent filformat');
  if (result[0]?.ERROR) throw new Error('feil fra kilden');
  // Svaret har målepunktene under navnet på objekttypen: den første lista i resultatet
  const points = Object.values(result[0] || {}).find((v) => Array.isArray(v)) || [];
  const out = [], stations = [];
  for (const p of points) {
    const ref = String(p?.Id ?? '').trim();
    if (!/^[\w.-]{1,40}$/.test(ref) || p.Deleted) continue;
    const pos = point(p.Geometry?.WGS84);
    if (pos) stations.push({ ref, name: String(p.Name || ref).slice(0, 80), ...pos });
    const o = p.Observation;
    const time = Math.floor(Date.parse(o?.Sample) / 1000);
    if (!o || !Number.isFinite(time)) continue;
    const w10 = o.Aggregated10minutes?.Wind;
    // Fart og retning i Wind er snitt over ti minutter. Har stasjonen målere i flere høyder, brukes måleren i samme høyde
    // som snittet i Aggregated10minutes, ellers den høyeste.
    const winds = (Array.isArray(o.Wind) ? o.Wind : o.Wind ? [o.Wind] : []).filter((w) => w && typeof w === 'object');
    const wind = winds.find((w) => w.Height != null && w.Height === w10?.Height)
      || winds.slice().sort((a, b) => (Number(b.Height) || 0) - (Number(a.Height) || 0))[0];
    const row = {
      ref, time,
      temp_c: r1(val(o, 'Air', 'Temperature')),
      dewpoint_c: r1(val(o, 'Air', 'Dewpoint')),
      rh_pct: r1(val(o, 'Air', 'RelativeHumidity')),
      wind_ms: r1(val(w10, 'SpeedAverage') ?? val(wind, 'Speed')),
      gust_ms: r1(val(w10, 'SpeedMax')),
      dir_deg: val(wind, 'Direction'),
      precip_mm: r1(val(o.Aggregated10minutes, 'Precipitation', 'TotalWaterEquivalent')),
    };
    if (['temp_c', 'wind_ms', 'rh_pct', 'dewpoint_c'].some((k) => row[k] != null)) out.push(row);
  }
  return Object.assign(out, { stations });
}
