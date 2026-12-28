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
  // Hvert felt har sin egen tid. En ny verdi i ett felt skal aldri gjøre en gammel verdi i et annet fersk (ny retning
  // gjør ikke gammel vindstyrke fersk, ny temperatur ikke gammel vind). Feltene som er målt innen SAME_S av
  // vindstyrken (eller kastene, eller det nyeste feltet uten vind), legges i samme måling, de andre i egne målinger.
  const tOf = (o) => { const t = Number(o?.time); return Number.isFinite(t) && t > 0 ? Math.floor(t) : null; };
  const docTime = Number.isFinite(Number(doc.time)) && Number(doc.time) > 0 ? Math.floor(Number(doc.time)) : null;
  const dir = num(wind.wind_direction);
  const fields = [
    ['wind_ms', wind.wind_speed, speed(wind.wind_speed)],
    ['gust_ms', wind.wind_gust, speed(wind.wind_gust)],
    ['dir_deg', wind.wind_direction, dir == null || dir < 0 || dir > 360 ? null : Math.round(dir) % 360],
    ['temp_c', out.temperature, temp(out.temperature)],
    ['dewpoint_c', out.dew_point, temp(out.dew_point)],
    ['rh_pct', out.humidity, r1(num(out.humidity))],
    ['pressure_hpa', pr.relative, pressure(pr.relative)],
    // «hourly» er nedbøren den siste timen, ikke siden forrige måling: den lagres for seg, og timeverdien tar den
    // siste i timen (src/history.js), så samme nedbør aldri telles flere ganger
    ['precip_1h_mm', rf.hourly, rain(rf.hourly)],
    ['radiation_wm2', d.solar_and_uvi?.solar, r1(num(d.solar_and_uvi?.solar))],
  ].map(([k, o, v]) => ({ k, v, t: tOf(o) ?? docTime })).filter((f) => f.v != null);
  if (!fields.some((f) => ['wind_ms', 'temp_c', 'rh_pct'].includes(f.k))) return [];
  if (fields.some((f) => f.t == null)) throw new Error('mangler tid');
  const main = fields.find((f) => f.k === 'wind_ms') || fields.find((f) => f.k === 'gust_ms') || fields.reduce((a, f) => (f.t > a.t ? f : a));
  const rows = new Map();
  for (const f of fields) {
    const t = Math.abs(f.t - main.t) <= SAME_S ? main.t : f.t;
    rows.set(t, { ...(rows.get(t) || { time: t }), [f.k]: f.v });
  }
  return [...rows.values()].sort((a, b) => a.time - b.time);
}
