// Svar med ETag, så en side som spør ofte, får 304 uten kropp når ingenting er nytt.
// Svaret er ulikt for eier og vanlig bruker, så taggen har med hvem det gjelder, og
// svaret skal aldri lagres i delte mellomlagre (private, no-cache).

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-cache',
  'Vary': 'Cookie, Cf-Access-Jwt-Assertion',
  'X-Content-Type-Options': 'nosniff',
};

async function hash(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function matches(header, tag) {
  if (!header) return false;
  return header.split(',').map((s) => s.trim()).some((t) => t === '*' || t === tag || t.replace(/^W\//, '') === tag.replace(/^W\//, ''));
}

/** JSON-svar med ETag. scope skiller eier fra andre, så taggen aldri kan gjelde begge. */
export async function jsonTagged(req, data, scope) {
  const body = JSON.stringify(data);
  const tag = `W/"${scope}-${await hash(body)}"`;
  const headers = { ...HEADERS, ETag: tag };
  if (matches(req.headers.get('If-None-Match'), tag)) return new Response(null, { status: 304, headers });
  return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers });
}
