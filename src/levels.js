// Hva nivået fra den felles kontoen gir i tid: hvor langt bakover historikken går, og hvor mange dager varselet viser.
// Håndheves her på serveren for alle stiene som gir målinger eller varsler, så siden bare viser det brukeren har.
//
// - Rettigheten «history:all» (Premium, VIP, Admin): all historikk. Uten den: de siste 7 døgnene.
// - Rettigheten «forecast:all» (Premium, VIP, Admin): varsel, «samlet» og termikk alle dager. Uten den: i dag og i
//   morgen, norsk tid.
// - Rettigheten «thermal» (Premium, VIP, Admin): termikk og sounding (hasRight). Uten den: 403 med code «level».
// - Eieren, og kall mellom tjenestene (seer gitt som true/false), har ingen grenser.

export const BASIC_HISTORY_DAYS = 7;
const TZ = 'Europe/Oslo';

/** Grensene for en bruker fra userFor/accessFor, eller for true/false (kall mellom tjenestene). */
export function limitsOf(u) {
  if (typeof u !== 'object' || !u || u.owner) return { historyAll: true, forecastAll: true };
  const rights = Array.isArray(u.rights) ? u.rights : [];
  return { historyAll: rights.includes('history:all'), forecastAll: rights.includes('forecast:all') };
}

/** Om brukeren har en rettighet fra Konto (for eksempel «thermal»). Eieren og kall mellom tjenestene har alle. */
export function hasRight(u, right) {
  if (typeof u !== 'object' || !u || u.owner) return true;
  return Array.isArray(u.rights) && u.rights.includes(right);
}

/** Tidligste tid (unix-sekunder) brukeren kan be om, eller null uten grense. */
export const historyFrom = (lim, nowSec = Math.floor(Date.now() / 1000)) => (lim.historyAll ? null : nowSec - BASIC_HISTORY_DAYS * 86400);

/** Gir fra-tiden innenfor grensen. */
export const clampFrom = (lim, from, nowSec) => { const min = historyFrom(lim, nowSec); return min == null ? from : Math.max(from, min); };

/** Datoen (ÅÅÅÅ-MM-DD) i norsk tid. */
export const osloDate = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

/** Kalenderdagen n dager etter (eller før) en dato. Ikke + n × 24 timer: døgnene ved sommertid er 23 og 25 timer. */
export const addDays = (date, n) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };

/** Midnatt norsk tid ved starten av dagen etter i morgen (ms), eller null uten grense. Varsler fra og med den er ute. */
export function forecastUntil(lim, now = Date.now()) {
  if (lim.forecastAll) return null;
  const [y, m, d] = osloDate(now).split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d + 2);
  // Forskjellen mellom norsk tid og UTC ved den midnatten (1 eller 2 timer)
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return guess - (local - guess);
}

/** Tar bort timer (objekter med «valid») fra og med until, i alle lister i svaret. Endrer ikke originalen. */
export function trimAhead(data, until) {
  if (until == null) return data;
  const walk = (v) => {
    if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === 'object' && typeof x.valid === 'string' && Date.parse(x.valid) >= until)).map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(data);
}

/** Sann når en dag (ÅÅÅÅ-MM-DD) er innenfor det brukeren kan se, bakover og framover. */
export function dateAllowed(lim, date, now = Date.now()) {
  const t = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(t)) return false;
  const today = osloDate(now);
  if (!lim.historyAll && date < addDays(today, -BASIC_HISTORY_DAYS)) return false;
  if (!lim.forecastAll && date > addDays(today, 1)) return false;
  return true;
}

/** Det siden får vite om grensene (GET /api/me), så den ikke tilbyr det brukeren ikke har. */
export const limitsOut = (lim, now = Date.now()) => ({
  history_days: lim.historyAll ? null : BASIC_HISTORY_DAYS,
  forecast_until: lim.forecastAll ? null : new Date(forecastUntil(lim, now)).toISOString(),
});
