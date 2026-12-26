// Tid: lokal tid fra stasjonene gjøres om til UTC (sekunder siden 1970).

const fmts = new Map();
function fmt(tz) {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmts.set(tz, f);
  }
  return f;
}

/** Hvor mange millisekunder tidssonen ligger foran UTC ved tidspunktet ms. */
export function tzOffsetMs(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Lokal tid i tidssonen tz til UTC-sekunder. Gir null for ugyldige verdier. */
export function localToUnix(y, mo, d, h, mi, s, tz) {
  const vals = [y, mo, d, h, mi, s].map(Number);
  if (vals.some((v) => !Number.isInteger(v))) return null;
  const [Y, M, D, H, I, S] = vals;
  if (Y < 2000 || M < 1 || M > 12 || D < 1 || D > 31 || H > 23 || I > 59 || S > 59) return null;
  const guess = Date.UTC(Y, M - 1, D, H, I, S);
  let ms = guess - tzOffsetMs(guess, tz);
  // Andre runde fanger skiftet mellom sommer- og vintertid
  ms = guess - tzOffsetMs(ms, tz);
  // Datoen må finnes (ikke 30. februar), og klokkeslettet må finnes i tidssonen (ikke i timen som hoppes over når
  // sommertiden begynner): regnet tilbake til lokal tid skal det bli det samme.
  const back = new Date(ms + tzOffsetMs(ms, tz));
  if (back.getUTCFullYear() !== Y || back.getUTCMonth() !== M - 1 || back.getUTCDate() !== D || back.getUTCHours() !== H || back.getUTCMinutes() !== I) return null;
  return Math.round(ms / 1000);
}
