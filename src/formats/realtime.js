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

export function parseRealtime(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('ikke JSON'); }
  if (doc?.code !== 0 && doc?.code !== '0') throw new Error(doc?.code == null ? 'ukjent filformat' : 'feil fra kilden');
  const d = doc.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return [];
  const out = d.outdoor || {}, wind = d.wind || {}, pr = d.pressure || {}, rf = d.rainfall || d.rainfall_piezo || {};
  const times = [out.temperature, wind.wind_speed, out.humidity].map((o) => Number(o?.time)).filter((t) => Number.isFinite(t) && t > 0);
  const time = times.length ? Math.max(...times) : Number(doc.time);
  if (!Number.isFinite(time) || time <= 0) throw new Error('mangler tid');
  const dir = num(wind.wind_direction);
  const row = {
    time: Math.floor(time),
    temp_c: temp(out.temperature),
    dewpoint_c: temp(out.dew_point),
    rh_pct: r1(num(out.humidity)),
    wind_ms: speed(wind.wind_speed),
    gust_ms: speed(wind.wind_gust),
    dir_deg: dir == null || dir < 0 || dir > 360 ? null : Math.round(dir) % 360,
    pressure_hpa: pressure(pr.relative),
    precip_mm: rain(rf.hourly),
    radiation_wm2: r1(num(d.solar_and_uvi?.solar)),
  };
  return ['temp_c', 'wind_ms', 'rh_pct'].some((k) => row[k] != null) ? [row] : [];
}
