// Favorittene, valget i Flyvær og e-posten kvelden før (bare eieren) følger personen mellom enheter og adresser (wx.hofstad.net og app.hofstad.net).
//
// Konto lagrer dem per person (api/konto/prefs, hofstadnet/account). Nettleseren har alltid en kopi i localStorage,
// så siden virker som før uten nett og når Konto er nede. Endringer sendes straks, og på nytt når nettet er tilbake.
// - Første gang en enhet logger inn, slås lista i nettleseren sammen med den i Konto, så ingen favoritter forsvinner.
// - Etter det gjelder siste endring (klokka hos Konto). Sendingene går én om gangen per nøkkel, så rekkefølgen holder.
// - Logger en annen person inn på samme enhet, tar enheten den personens valg og slår ikke sammen.
// Posisjonen lagres aldri: «Nær meg» i Flyvær er bare valget og avstanden (public/flyvaer.js).

export const KEYS = { favorites: 'wx.favorites', flyvaerArea: 'wx.flyvaerArea', fitAlert: 'wx.fitAlert' };
const META = 'wx.sync';
const URL_BASE = 'api/konto/prefs';
const MAX_FAV = 200;
const PULL_GAP_MS = 60e3;

const okId = (x) => typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(x);

/** Gyldig verdi for nøkkelen, ellers null. */
export function clean(key, v) {
  if (key === 'favorites') return Array.isArray(v) ? [...new Set(v.filter(okId))].slice(0, MAX_FAV) : null;
  if (key === 'flyvaerArea') return v && typeof v === 'object' && !Array.isArray(v) && typeof v.kind === 'string' ? v : null;
  // Varselet kvelden før om favorittene (src/fitalert.js): på eller av, og egne grenser for vind og kast (heltall i m/s)
  if (key === 'fitAlert') {
    if (!v || typeof v !== 'object' || typeof v.on !== 'boolean') return null;
    const lim = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : undefined);
    return JSON.parse(JSON.stringify({ on: v.on, wind: lim(v.wind, 2, 5), gust: lim(v.gust, 4, 9) }));
  }
  return null;
}

/** Sammenslåing første gang: favorittene i nettleseren først, så de som bare finnes i Konto. Ellers vinner valget her. */
export function merge(key, local, remote) {
  const l = clean(key, local), r = clean(key, remote);
  // Ingen favoritter noe sted er ingenting (ikke en tom liste), så første besøk ikke skriver, sender og tegner på nytt
  if (key === 'favorites') return l || r ? clean(key, [...(l || []), ...(r || [])]) : null;
  return l ?? r;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Lager synkroniseringen. Alt utenfra kan byttes i testene. onChange(keys) kalles når verdier fra Konto er lagt inn.
 */
export function createSync({ storage = globalThis.localStorage, fetcher = (...a) => globalThis.fetch(...a), now = () => Date.now(), onChange = () => {} } = {}) {
  const read = (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } };
  const write = (k, v) => { try { if (v == null) storage.removeItem(k); else storage.setItem(k, JSON.stringify(v)); } catch { /* full eller av */ } };
  const meta = () => { const m = read(META); return m && typeof m === 'object' ? { id: m.id ?? null, keys: m.keys || {} } : { id: null, keys: {} }; };
  const saveMeta = (m) => write(META, m);
  let off = false; // ikke innlogget eller ingen tilgang: prøver igjen først ved neste sideinnlasting
  let busy = null, lastPull = 0;

  async function call(method, path, body) {
    const init = { method, credentials: 'same-origin', cache: 'no-store', redirect: 'manual', headers: {} };
    if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const r = await fetcher(path, init);
    if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) { off = true; return null; }
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }

  // Én sending om gangen per nøkkel, i rekkefølge, så en eldre verdi aldri kommer fram etter en nyere. Verdien leses
  // når det er dens tur, og nøkkelen regnes som sendt bare når det som står i nettleseren fortsatt er det som ble sendt.
  const queue = {};
  function push(key) {
    const job = (queue[key] || Promise.resolve()).then(async () => {
      const v = clean(key, read(KEYS[key]));
      const got = await call('PUT', `${URL_BASE}/${key}`, { v });
      if (!got?.ok) return false;
      const m = meta();
      m.keys[key] = { at: got.at, dirty: !same(clean(key, read(KEYS[key])), v) };
      saveMeta(m);
      return true;
    }).catch(() => false);
    queue[key] = job;
    return job;
  }

  async function run() {
    if (off) return;
    const got = await call('GET', URL_BASE);
    if (!got?.ok) return;
    const m = meta();
    const other = m.id && got.id && m.id !== got.id; // en annen person enn sist på denne enheten
    const fresh = !m.id || other;
    if (other) m.keys = {};
    m.id = got.id || m.id;
    const changed = [], send = [];
    for (const key of Object.keys(KEYS)) {
      const remote = got.prefs?.[key];
      const local = read(KEYS[key]);
      const st = m.keys[key];
      if (other) {
        // Den forrige personens valg skal ikke følge med til den nye
        const v = clean(key, remote?.v);
        if (!same(v, local)) { write(KEYS[key], v); changed.push(key); }
        m.keys[key] = { at: remote?.at || 0, dirty: false };
      } else if (fresh || !st) {
        const v = merge(key, local, remote?.v);
        if (!same(v, clean(key, local))) { write(KEYS[key], v); changed.push(key); }
        if (!same(v, clean(key, remote?.v))) { m.keys[key] = { at: 0, dirty: true }; send.push(key); } else m.keys[key] = { at: remote?.at || 0, dirty: false };
      } else if (st.dirty) {
        send.push(key);
      } else if (remote && remote.at > (st.at || 0)) {
        const v = clean(key, remote.v);
        if (!same(v, local)) { write(KEYS[key], v); changed.push(key); }
        m.keys[key] = { at: remote.at, dirty: false };
      } else if (!remote && st.at) {
        // Fjernet på en annen enhet
        if (local != null) { write(KEYS[key], null); changed.push(key); }
        m.keys[key] = { at: 0, dirty: false };
      }
    }
    saveMeta(m);
    await Promise.all(send.map((k) => push(k)));
    if (changed.length) onChange(changed);
  }

  /** Henter fra Konto og sender det som står igjen. Feiler stille: kopien i nettleseren gjelder da. */
  function pull({ force = false } = {}) {
    if (busy) return busy;
    if (!force && now() - lastPull < PULL_GAP_MS) return Promise.resolve();
    lastPull = now();
    busy = run().catch(() => {}).finally(() => { busy = null; });
    return busy;
  }

  /** Kalles etter at siden har skrevet en ny verdi i localStorage. */
  async function changed(key) {
    if (!KEYS[key]) return;
    const m = meta();
    m.keys[key] = { ...(m.keys[key] || { at: 0 }), dirty: true };
    saveMeta(m);
    if (off || !m.id) { pull({ force: true }); return; }
    await push(key); // feiler den, står nøkkelen som ikke sendt og sendes ved neste henting
  }

  return { pull, changed };
}

let shared = null;
/** Én synkronisering per side. Hentes ved start, når nettet er tilbake og når siden vises igjen. */
// Det som er om personen i nettleseren, meldt til den felles utloggingen (shell/v1/local.js i hofstadnet/account):
// «Logg ut» på app.hofstad.net og i Konto sletter det før Access logger ut, så neste person på en delt PC ikke ser
// favorittene, valgene eller den siste lista. Tema, visning og filtre er ikke om personen og blir stående.
export const LOCAL_REGISTRY = 'hn.lokalt.vaeret';
export const PERSONAL = [...Object.values(KEYS), META, 'wx.stations'];
export function registerLocal(storage = globalThis.localStorage) {
  try { storage.setItem(LOCAL_REGISTRY, JSON.stringify({ ls: PERSONAL, caches: [], idb: [] })); } catch { /* lagring av */ }
}

export function startSync(onChange) {
  if (shared || typeof window === 'undefined') return shared;
  registerLocal();
  shared = createSync({ onChange });
  shared.pull({ force: true });
  window.addEventListener('online', () => shared.pull({ force: true }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') shared.pull(); });
  // Endringer fra en annen fane på samme adresse
  window.addEventListener('storage', (e) => { if (Object.values(KEYS).includes(e.key)) onChange([Object.keys(KEYS).find((k) => KEYS[k] === e.key)]); });
  return shared;
}

/** For sidene: si fra at en verdi er endret her. Gjør ingenting før startSync er kalt. */
export const prefChanged = (key) => shared?.changed(key);
