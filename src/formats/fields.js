// Tekstfiler med verdier skilt med mellomrom, slik programvare for private værstasjoner legger dem ut for nettsider.
// Første felt er alltid 12345, og siste felt har formen «!!…!!». Vind er i knop, temperatur i °C, trykk i hPa og
// skybase i fot. -100 betyr at verdien mangler.
//
// - «fields-now»: nå-verdiene, med stasjonens lokale tid. Én måling.
// - «fields-hour»: de siste 60 minuttene, eldste først, for vind, kast, retning, temperatur, fuktighet og trykk. Filen
//   har ikke tid, så siste minutt settes til tiden filen sist ble endret (Last-Modified), avrundet ned til hele minutt.

import { localToUnix } from '../time.js';

const KN = 0.514444;
const FT = 0.3048;

function num(v) {
  if (v === undefined || v === '' || v === '---') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= -99) return null;
  return n;
}
const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

// Filene begynner med 12345 og slutter med et felt som «!!…!!». Mangler slutten, er filen avbrutt eller endret.
function fields(text) {
  const f = String(text || '').trim().split(/\s+/);
  if (f[0] !== '12345') throw new Error('ukjent filformat');
  if (!/^!!.*!!$/.test(f[f.length - 1])) throw new Error('filen er ufullstendig');
  return f;
}

/** Nå-filen. Gir én måling i feltene fra datakontrakten (docs/kontrakt.md). */
export function parseFieldsNow(text, { tz = 'Europe/Oslo' } = {}) {
  const f = fields(text);
  if (f.length < 143) throw new Error('for få felt');
  const time = localToUnix(f[141], f[36], f[35], f[29], f[30], f[31], tz);
  if (time == null) throw new Error('mangler tid');
  // Kast: øyeblikkskastet (felt 2). Det kan ligge under snittet, og da brukes snittet i stedet for å miste verdien.
  // Felt 113 er ikke brukt: det er høyeste kast over en lengre periode og står stille i mange minutter.
  const wind = num(f[1]), cb = num(f[73]);
  const g = num(f[2]);
  const gust = g == null ? null : Math.max(g, wind ?? 0);
  return [{
    time,
    wind_ms: round(wind == null ? null : wind * KN),
    gust_ms: round(gust == null ? null : gust * KN),
    dir_deg: num(f[3]),
    temp_c: num(f[4]),
    rh_pct: num(f[5]),
    pressure_hpa: num(f[6]),
    dewpoint_c: num(f[72]),
    cloudbase_m: cb == null || cb <= 0 ? null : Math.round(cb * FT),
  }];
}

/** Timefilen. lastMinute er UTC-sekunder for siste verdi. Gir opptil 60 målinger, én per minutt. */
export function parseFieldsHour(text, { lastMinute }) {
  const f = fields(text);
  if (f.length < 361) throw new Error('for få felt');
  if (!Number.isFinite(lastMinute)) throw new Error('mangler tid');
  const end = Math.floor(lastMinute / 60) * 60;
  const block = (b, i) => num(f[1 + b * 60 + i]);
  const out = [];
  for (let i = 0; i < 60; i++) {
    const wind = block(0, i), gust = block(1, i);
    out.push({
      time: end - (59 - i) * 60,
      wind_ms: round(wind == null ? null : wind * KN),
      gust_ms: round(gust == null ? null : gust * KN),
      dir_deg: block(2, i),
      temp_c: block(3, i),
      rh_pct: block(4, i),
      pressure_hpa: block(5, i),
    });
  }
  return out;
}
