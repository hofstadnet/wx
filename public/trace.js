// Sporings-ID (W3C Trace Context) for kall fra nettleseren. Hvert kall får en ny, tilfeldig traceparent, så ID-en følger
// handlingen og ikke personen. Ingenting lagres. Ved feil svarer Workeren med «code» (de 8 første tegnene), som vises
// på siden og kan slås opp i Avansert på statussiden. Kopi av public/trace.js i hofstadnet/status.
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Ny traceparent for ett kall: versjon 00, trace-id, span-id og flagget «sampled». */
export function traceparent() {
  return `00-${hex(16)}-${hex(8)}-01`;
}

/** Feilkoden fra et feilsvar, eller de 8 første tegnene av trace-id-en som ble sendt. */
export function errorCode(body, sent) {
  if (body && typeof body.code === 'string' && /^[0-9a-f]{8}$/.test(body.code)) return body.code;
  const m = typeof sent === 'string' ? /^00-([0-9a-f]{8})/.exec(sent) : null;
  return m ? m[1] : null;
}
