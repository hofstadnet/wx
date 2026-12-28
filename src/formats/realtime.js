// JSON med siste måling for én stasjon, med eierens nøkler (src/auth.js). Adressen i feeds har stasjonens id og
// enhetene, aldri nøklene. Svaret har code (0 = ok), og data med gruppene outdoor, wind, pressure, rainfall eller
// rainfall_piezo og solar_and_uvi, der hver verdi er { time, unit, value } (tekst). Enhetene sjekkes, og °F, mph,
// inHg og in regnes om, så en adresse uten enhetene ikke gir feil tall. code ulik 0 er feil fra kilden.

const num = (o) => { const n = Number(o?.value); return o?.value == null || o.value === '' || !Number.isFinite(n) ? null : n; };
const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

function temp(o) {
  const v = num(o);
  if (v == null) return null;
  return /F/i.test(o.unit || '') ? r1((v - 32) * 5 / 9) : r1(v);
}
function speed(o) {
  const v = num(o);
  if (v == null) return null;
  const u = String(o.unit || '').toLowerCase();
  if (u.includes('mph')) return r1(v * 0.44704);
  if (u.includes('km')) return r1(v / 3.6);
  if (u.includes('knot') || u === 'kn' || u === 'kt') return r1(v * 0.514444);
  return r1(v);
}
function pressure(o) {
  const v = num(o);
  if (v == null) return null;
  const u = String(o.unit || '').toLowerCase();
  if (u.includes('inhg')) return r1(v * 33.8639);
  if (u.includes('mmhg')) return r1(v * 1.33322);
  return r1(v);
}
function rain(o) {
  const v = num(o);
  if (v == null) return null;
  return /^in/i.test(o.unit || '') ? r1(v * 25.4) : r1(v);
}

// Grupper målt så nær hverandre regnes som samme måling
export const SAME_S = 600;

export function parseRealtime(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  if (doc?.code !== 0 && doc?.code !== '0') throw new Error(doc?.code == null ? 'ukjent filformat' : 'feil fra kilden');
  const d = doc.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return [];
  const out = d.outdoor || {}, wind = d.wind || {}, pr = d.pressure || {}, rf = d.rainfall || d.rainfall_piezo || {};
  // Hver gruppe har sin egen tid. En ny temperatur skal ikke gjøre en gammel vind fersk: gruppene som er målt innen
  // SAME_S av vinden (eller den nyeste gruppen uten vind), legges i samme måling, de andre i egne målinger med sin tid.
  const tOf = (...os) => { const t = os.map((o) => Number(o?.time)).filter((x) => Number.isFinite(x) && x > 0); return t.length ? Math.floor(Math.max(...t)) : null; };
  const docTime = Number.isFinite(Number(doc.time)) && Number(doc.time) > 0 ? Math.floor(Number(doc.time)) : null;
  const dir = num(wind.wind_direction);
  const groups = [
    { t: tOf(wind.wind_speed, wind.wind_gust, wind.wind_direction), v: { wind_ms: speed(wind.wind_speed), gust_ms: speed(wind.wind_gust), dir_deg: dir == null || dir < 0 || dir > 360 ? null : Math.round(dir) % 360 } },
    { t: tOf(out.temperature, out.humidity, out.dew_point), v: { temp_c: temp(out.temperature), dewpoint_c: temp(out.dew_point), rh_pct: r1(num(out.humidity)) } },
    { t: tOf(pr.relative), v: { pressure_hpa: pressure(pr.relative) } },
    // «hourly» er nedbøren den siste timen, ikke siden forrige måling: den lagres for seg, og timeverdien tar den
    // siste i timen (src/history.js), så samme nedbør aldri telles flere ganger
    { t: tOf(rf.hourly), v: { precip_1h_mm: rain(rf.hourly) } },
    { t: tOf(d.solar_and_uvi?.solar), v: { radiation_wm2: r1(num(d.solar_and_uvi?.solar)) } },
  ].map((g) => ({ ...g, t: g.t ?? docTime })).filter((g) => Object.values(g.v).some((x) => x != null));
  if (!groups.some((g) => ['wind_ms', 'temp_c', 'rh_pct'].some((k) => g.v[k] != null))) return [];
  if (groups.some((g) => g.t == null)) throw new Error('mangler tid');
  const main = groups.filter((g) => 'wind_ms' in g.v && (g.v.wind_ms != null || g.v.gust_ms != null))[0] || groups.reduce((a, g) => (g.t > a.t ? g : a));
  const rows = new Map();
  for (const g of groups) {
    const t = Math.abs(g.t - main.t) <= SAME_S ? main.t : g.t;
    rows.set(t, { ...(rows.get(t) || { time: t }), ...g.v });
  }
  return [...rows.values()].sort((a, b) => a.time - b.time);
}
