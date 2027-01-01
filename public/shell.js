// Det felles toppfeltet og menyen fra fellespakken i Konto (hofstadnet/account, public/shell/v1/), lastet fra siden selv
// som konto/shell/v1/shell.js over bindingen (src/konto.js). Samme mønster som Status.
//
// - Menypunktene er de samme som api/produkt/v1/meny (src/produkt.js) gir den innloggede. Uten innlogging (eller uten
//   tilgang) gir den ingen punkter. Når siden da viser den åpne forsiden (body.logged-out), får den samme toppfelt med tom
//   meny (fellespakken har sin egen «Logg inn»-knapp), som Status. Uten nett og med lagret liste vises lista med Værets eget toppfelt som før.
// - Svarer ikke Konto, får siden en tom fil (eller en mountShell som ikke gjør noe), og det gamle toppfeltet står igjen.
// - Liste og Kart står i sidemenyen (Stasjoner, Kart), så de gjentas ikke på siden. «Begge» (liste og kart ved siden av
//   hverandre, bare på PC) og oppdater-knappen flyttes fra toppfeltet til over innholdet, så de virker som før (app.js
//   finner dem på samme klasse og id).
// - Driftsprikken er Værets egen helsesjekk (health): ok eller noe som ikke virker.

import { underPath } from './lib.js';

async function getJson(url, ms = 1500) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { credentials: 'same-origin', redirect: 'manual', signal: ctl.signal, headers: { Accept: 'application/json' } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

async function health() {
  // Helsesjekken spør databasen og kan bruke litt over et sekund i drift, så den får bedre tid enn menyen
  const r = await getJson('health', 5000);
  return r == null ? undefined : r.ok ? 'ok' : 'degraded';
}

/** Byttet mellom visningene og oppdater-knappen på forsiden, flyttet ut av det gamle toppfeltet. */
function moveViews(top) {
  const old = top.querySelector('.nav');
  const main = document.querySelector('#main');
  if (!old || !main || !old.querySelector('a[data-view]')) return () => {};
  const nodes = [...old.querySelectorAll('a[data-view="both"], #refresh')];
  const both = nodes.find((n) => n.dataset.view === 'both');
  const text = both?.textContent;
  if (both) both.textContent = 'Liste og kart';
  const box = document.createElement('div');
  box.className = 'nav views';
  box.setAttribute('aria-label', 'Visning');
  box.setAttribute('role', 'navigation');
  box.append(...nodes);
  // Overskriften for lista står på samme linje som byttet, som i Flylogg og Status
  const head = document.createElement('div');
  head.className = 'page-head';
  const h1 = document.querySelector('#overview > h1');
  const h1Text = h1?.textContent;
  if (h1) { h1.textContent = 'Stasjoner'; h1.className = 'page-title'; head.append(h1); }
  head.append(box);
  main.prepend(head);
  // Tilbake i det gamle toppfeltet hvis fellespakken ikke ble lagt inn
  return () => {
    if (both) both.textContent = text;
    const map = old.querySelector('a[data-view="map"]');
    if (map) map.after(...nodes); else old.prepend(...nodes);
    if (h1) { h1.textContent = h1Text; h1.className = 'visually-hidden'; document.querySelector('#overview')?.prepend(h1); }
    head.remove();
  };
}

const OWN_ONLY = new Set(['oppsett', 'drift']);

// Uten innlogging viser fellespakken bare toppfeltet, med sin egen «Logg inn»-knapp, så menyen er tom
const LOGIN = [];

/** Venter til app.js har vist den åpne forsiden (body.logged-out), høyst ms. */
function loggedOut(ms = 5000) {
  if (document.body.classList.contains('logged-out')) return Promise.resolve(true);
  return new Promise((done) => {
    const obs = new MutationObserver(() => { if (document.body.classList.contains('logged-out')) { obs.disconnect(); done(true); } });
    obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    setTimeout(() => { obs.disconnect(); done(document.body.classList.contains('logged-out')); }, ms);
  });
}

/** Den åpne forsiden: toppfeltet der er det som vises, og menyen må stå inne i #login (alt annet er skjult). */
async function publicShell() {
  const login = document.querySelector('#login');
  const top = login?.querySelector('header');
  if (!top || !(await loggedOut())) return null;
  document.querySelector('header[data-hn-top]')?.removeAttribute('data-hn-top');
  top.setAttribute('data-hn-top', '');
  const nav = document.querySelector('nav[data-hn-nav]');
  if (nav) top.after(nav);
  return top;
}

async function start() {
  let top = document.querySelector('[data-hn-top]');
  if (!top) return;
  const menu = await getJson('api/produkt/v1/meny');
  // Under en sti er administrasjonen stengt, så de punktene vises bare på Værets egen adresse
  let items = (Array.isArray(menu?.items) ? menu.items : []).filter((i) => !(underPath() && OWN_ONLY.has(i.id)));
  if (!items.length) {
    // Forsiden viser den åpne siden selv. Undersidene (Flyvær, Termikk …) får samme toppfelt med «Logg inn» når de
    // er på nett og ikke får noen meny (ikke innlogget), så det finnes en vei inn.
    if (document.querySelector('#login')) top = await publicShell();
    else if (!navigator.onLine) top = null;
    if (!top) return;
    items = LOGIN;
  }
  let mod;
  try { mod = await import('./konto/shell/v1/shell.js'); } catch { return; }
  if (typeof mod.mountShell !== 'function') return;
  const undo = moveViews(top);
  top.classList.remove('top');
  try { await mod.mountShell({ part: 'vaeret', items, health }); } catch { /* sjekkes under */ }
  // Den tomme reserven fra src/konto.js gjør ingenting: da står det gamle toppfeltet igjen, med stilen sin
  if (!document.body.classList.contains('hn-shell')) {
    top.classList.add('top');
    undo();
    return;
  }
  const foot = document.querySelector('#app-foot') || subpageFoot();
  foot.removeAttribute('hidden');
}

/** Bunnlinja på undersidene (Flyvær, Termikk …): Kilder og lisenser og Personvern, som på forsiden. */
function subpageFoot() {
  const f = document.createElement('footer');
  f.id = 'app-foot'; f.className = 'app-foot';
  const link = (text, href) => { const a = document.createElement('a'); a.textContent = text; a.href = href; return a; };
  f.append(link('Kilder og lisenser', './#/kilder'), link('Personvern', `https://${location.hostname.replace(/^(wx|app)\./, 'app.')}/personvern/#vaeret`));
  document.body.append(f);
  return f;
}

start();
