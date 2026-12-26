// Sporings-ID etter W3C Trace Context. Nettleseren lager en ny traceparent for hvert kall (public/trace.js, samme fil som på statussiden), og Workeren
// tar trace_id med i loggene for kallet og i feilsvaret. ID-en er tilfeldig og følger handlingen, ikke personen: den
// lagres ikke i nettleseren og kobles aldri til bruker, IP eller nettleserinfo.

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Gir { trace_id, span_id } fra traceparent, eller en ny når den mangler eller er ugyldig (også bare nuller). */
export function traceFrom(header) {
  const m = typeof header === 'string' ? TRACEPARENT.exec(header.trim()) : null;
  if (m && !/^0+$/.test(m[1]) && !/^0+$/.test(m[2])) return { trace_id: m[1], span_id: hex(8), parent_span_id: m[2] };
  return { trace_id: hex(16), span_id: hex(8) };
}

/** Feltene som skal i loggen (OTel-navnene for logger). */
export const traceFields = (t) => ({ trace_id: t.trace_id, span_id: t.span_id });

/** Feilkoden som vises på siden: de 8 første tegnene. */
export const shortId = (traceId) => traceId.slice(0, 8);
