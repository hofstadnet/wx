// Det felles toppfeltet og menyen fra fellespakken i Konto (hofstadnet/account, public/shell/v1/), lastet fra siden selv
// som konto/shell/v1/shell.js over bindingen (src/konto.js). Samme mønster som Status.
//
// - Menypunktene er de samme som api/produkt/v1/meny (src/produkt.js) gir den innloggede. Uten innlogging (eller uten
//   tilgang) gir den ingen punkter, og da står Værets eget toppfelt og innloggingsboksen som før.
// - Svarer ikke Konto, får siden en tom fil (eller en mountShell som ikke gjør noe), og det gamle toppfeltet står igjen.
// - På forsiden flyttes byttet mellom Liste, Kart og Begge og oppdater-knappen fra toppfeltet til over innholdet, så
//   de virker som før (app.js finner dem på samme klasse og id).
// - Driftsprikken er Værets egen helsesjekk (health): ok eller noe som ikke virker.

async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 1500);
  try {
    const r = await fetch(url, { credentials: 'same-origin', redirect: 'manual', signal: ctl.signal, headers: { Accept: 'application/json' } });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

async function health() {
  const r = await getJson('health');
  return r == null ? undefined : r.ok ? 'ok' : 'degraded';
}

/** Byttet mellom visningene og oppdater-knappen på forsiden, flyttet ut av det gamle toppfeltet. */
function moveViews(top) {
  const old = top.querySelector('.nav');
  const main = document.querySelector('#main');
  if (!old || !main || !old.querySelector('a[data-view]')) return () => {};
  const nodes = [...old.querySelectorAll('a[data-view], #refresh')];
  const box = document.createElement('div');
  box.className = 'nav views';
  box.setAttribute('aria-label', 'Visning');
  box.setAttribute('role', 'navigation');
  box.append(...nodes);
  main.prepend(box);
  // Tilbake i det gamle toppfeltet hvis fellespakken ikke ble lagt inn
  return () => { old.prepend(...nodes); box.remove(); };
}

async function start() {
  const top = document.querySelector('[data-hn-top]');
  if (!top) return;
  const menu = await getJson('api/produkt/v1/meny');
  const items = Array.isArray(menu?.items) ? menu.items : [];
  if (!items.length) return;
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
  document.querySelector('#app-foot')?.removeAttribute('hidden');
}

start();
