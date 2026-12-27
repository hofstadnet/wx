// Den felles kontoen (hofstadnet/account, Worker hofstadnet-account) over service binding ACCOUNT, som i Status.
//
// /konto/ er Konto-siden (bare filer, åpne som resten av public/). /api/konto/ står bak Access som resten av /api/, og
// Workeren sjekker JWT-en selv før kallet går videre med e-postadressen og siden («vaeret»). Konto avgjør hva personen
// får se og gjøre. Svarer ikke Konto, eller mangler bindingen, får man en feil, aldri tilgang.
// Hva personen får se i resten av Været, avgjøres i src/access.js.

import { accessEmail } from './access.js';

export const SITE = 'vaeret';
export const isKontoPath = (p) => p === '/konto' || p.startsWith('/konto/') || p.startsWith('/api/konto/');

const json = (body, status) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

// Toppfeltet laster konto/shell/*.js og *.css på alle sidene. Mangler Konto (lokalt, i testene eller ved feil), får
// siden tomme filer, så resten av toppfeltet virker som før og nettleseren ikke melder feil.
const SHELL = /^\/konto\/shell\/[a-z0-9-]{1,40}\.(js|css)$/;
function emptyShell(path) {
  const js = path.endsWith('.js');
  return new Response(js ? 'export {};\n' : '', { headers: { 'Content-Type': js ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export async function konto(req, env, fetcher = fetch) {
  const path = new URL(req.url).pathname;
  if (!env.ACCOUNT) return SHELL.test(path) ? emptyShell(path) : json({ ok: false, error: 'Konto er ikke koblet til' }, 503);
  if (!path.startsWith('/api/')) {
    if (!SHELL.test(path)) return env.ACCOUNT.handle(req, { site: SITE });
    try { const r = await env.ACCOUNT.handle(req, { site: SITE }); return r.ok ? r : emptyShell(path); } catch { return emptyShell(path); }
  }
  let email = await accessEmail(req, env, fetcher);
  // Bare lokalt (wrangler dev): testbruker fra .dev.vars, som i src/access.js
  if (!email && env.DEV_USER && new URL(req.url).hostname === 'localhost') email = String(env.DEV_USER).toLowerCase();
  if (!email) return json({ ok: false, error: 'Ikke innlogget' }, 401);
  try {
    return await env.ACCOUNT.handle(req, { email, site: SITE });
  } catch {
    return json({ ok: false, error: 'Konto svarer ikke' }, 503);
  }
}
