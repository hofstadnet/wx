// Feil som er funnet i drift eller i vurderingene, så de ikke kommer tilbake. Bare oppdiktede data (fixtures.mjs).
import { test, expect, stations, thermal, AIRSPACE } from './fixtures.mjs';

/** Zoomer inn til luftrommet er tegnet, og venter til det står stille. Kartet tegner sonene på nytt 250 ms etter at det
 *  har stoppet (moveend), og kan hente igjen, så et omriss målt for tidlig kan være byttet ut når testen trykker. */
// Luftrommet og NOTAM hentes fra zoom 7 (AS_MIN_ZOOM i public/map.js). Kartet skriver zoomnivået i data-zoom når en
// zoom er ferdig. Testene zoomer ett trinn om gangen og venter på det nivået, aldri på tid: på en treg maskin kom
// sonene etter neste klikk, kartet havnet for langt inne, og trykket i sonen traff utenfor eller under en boks.
const AS_MIN_ZOOM = 7;
// Venter til kartet står stille: samme zoom to ganger på rad og ingen zoom i gang (den første tilpasningen etter
// stasjonene kan fortsatt være i gang når merkene vises). Med falsk klokke (clock) går tiden fram mellom hver sjekk.
async function mapSettled(page, { clock = false } = {}) {
  const map = page.locator('#map');
  let last = null;
  await expect.poll(async () => {
    if (clock) await page.clock.runFor(300);
    const k = await map.evaluate((e) => (e.classList.contains('leaflet-zoom-anim') ? null : e.dataset.zoom));
    const same = k != null && k === last;
    last = k;
    return same;
  }, { intervals: [300], timeout: 15000 }).toBe(true);
  return Number(last);
}
/** Zoomer ett trinn (inn eller ut) og venter til kartet er på det nye nivået. */
async function zoomStep(page, dir, { clock = false } = {}) {
  const z = await mapSettled(page, { clock });
  await page.getByRole('button', { name: dir > 0 ? 'Zoom inn' : 'Zoom ut' }).click();
  await expect.poll(async () => {
    if (clock) await page.clock.runFor(100);
    return Number(await page.locator('#map').getAttribute('data-zoom'));
  }, { timeout: 15000 }).toBe(z + dir);
  return mapSettled(page, { clock });
}
/** Zoomer inn til luftrommet hentes (zoom 7), og ikke lenger. */
async function zoomToAirspace(page, opts = {}) {
  let z = await mapSettled(page, opts);
  while (z < AS_MIN_ZOOM) z = await zoomStep(page, 1, opts);
  return z;
}
/** Venter til henting av det større området i bakgrunnen er gjort: det siste kallet dekker det forrige. */
async function airspaceWideDone(page, api, { clock = false } = {}) {
  await expect.poll(async () => {
    if (clock) await page.clock.runFor(300);
    const a = api.state.airspaceAsked.slice(-2).map((k) => k.split(',').map(Number));
    return a.length === 2 && a[1][0] < a[0][0] && a[1][2] > a[0][2];
  }, { intervals: [300], timeout: 15000 }).toBe(true);
}
async function zoomToZones(page) {
  await zoomToAirspace(page);
  await expect(page.locator('path.as-zone').first()).toBeAttached();
  let last = null;
  await expect.poll(async () => {
    const b = await page.locator('path.as-zone').first().boundingBox(), k = JSON.stringify(b), same = !!b && k === last;
    last = k;
    return same;
  }, { intervals: [400], timeout: 10000 }).toBe(true);
}

/** Fremover: områdevalget og varselet ligger bak hver sin knapp øverst. Åpner boksen når den er lukket. */
async function openBox(page, btn) {
  const b = page.locator(btn);
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
}

test('mørk visning er standard fra første maling, og bryteren husker lys', async ({ page, api }) => {
  let first = null;
  page.on('domcontentloaded', async () => { first = await page.evaluate(() => document.documentElement.dataset.theme).catch(() => null); });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(first).toBe('dark');
  await page.locator('header.top:not(.pub-top) .mode').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('alderen teller uten nett: en måling blir gammel etter to timer', async ({ page, api }) => {
  await page.clock.install();
  await page.goto('/#/stasjon/testfjell');
  await page.clock.runFor(3000);
  const card = page.locator('#detail .card').first();
  await expect(card).toBeVisible();
  await expect(card).not.toHaveClass(/stale/);
  api.set({ offline: true });
  await page.clock.runFor(2 * 3600e3);
  await expect(card).toHaveClass(/stale/);
});

test('503 ved bytte av stasjon: grafene tømmes og feilen sies som feil, ikke som manglende dekning', async ({ page, api }) => {
  api.set({ fail: ['feilstasjon'] });
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#charts .chart-box').first()).toBeVisible();
  await page.evaluate(() => { location.hash = '#/stasjon/feilstasjon'; });
  await expect(page.locator('#charts .chart-box')).toHaveCount(0);
  await expect(page.locator('#detail-status')).toContainText('kunne ikke hentes');
  await expect(page.locator('#detail-status')).not.toContainText('dekning');
});

test('delt enhet: private stasjoner lagres aldri, og en gammel lagret liste renses også uten nett', async ({ page, api }) => {
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wx.stations')));
  expect(saved.stations.some((s) => s.visibility === 'owner')).toBe(false);
  // En eldre versjon lagret private stasjoner. Åpnes siden uten nett, vises de ikke, og lageret renses straks.
  await page.evaluate((list) => localStorage.setItem('wx.stations', JSON.stringify({ at: Date.now(), stations: list })), stations());
  api.set({ offline: true });
  await page.reload();
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#groups')).not.toContainText('Privat testmast');
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem('wx.stations')));
  expect(after.stations.some((s) => s.visibility === 'owner')).toBe(false);
});

test('utlogget: forsiden vises og ingen lagrede målinger blir liggende', async ({ page, api }) => {
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  api.set({ me: 401 });
  await page.reload();
  await expect(page.locator('#login')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('wx.stations'))).toBe('null');
});

test('bakgrunnen velges i «Lag og filtre»: Kart eller Flyfoto, som i Flylogg, og valget huskes', async ({ page, api }) => {
  await page.goto('/#/kart');
  await page.locator('#lp-btn').click();
  const bg = page.locator('#lp-bg');
  await expect(bg).toBeVisible();
  await expect(bg.locator('[data-bg="map"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.map-credit')).toContainText('Testkart');
  await bg.locator('[data-bg="photo"]').click();
  await expect(bg.locator('[data-bg="photo"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#map .photo-tiles img').first()).toHaveAttribute('src', /api\/v1\/basemap\/photo\/\d+\/\d+\/\d+\.png$/);
  await expect(page.locator('#map .topo-tiles')).toHaveCount(0);
  await expect(page.locator('.map-credit')).toContainText('Testfoto');
  await expect(page.locator('.map-credit')).not.toContainText('Testkart');
  await page.reload();
  await expect(page.locator('#map .photo-tiles')).toHaveCount(1);
  await page.locator('#lp-btn').click();
  await page.locator('#lp-bg [data-bg="map"]').click();
  await expect(page.locator('#map .topo-tiles')).toHaveCount(1);
  await expect(page.locator('#map .photo-tiles')).toHaveCount(0);
});

test('uten flyfoto i oppsettet vises ikke valget av bakgrunn', async ({ page, api }) => {
  await page.route('**/api/v1/basemap', (r) => r.fulfill({ json: { layers: [{ credit: 'Testkart', credit_url: null, min_zoom: 0, max_zoom: 17 }] } }));
  await page.goto('/#/kart');
  await page.locator('#lp-btn').click();
  await expect(page.locator('#lp-country')).toBeVisible();
  await expect(page.locator('#lp-bg')).toBeHidden();
});

test('kildene og landet kan velges på kartet, og valget gjelder også lista', async ({ page, api }) => {
  await page.goto('/#/kart');
  await page.locator('#lp-btn').click();
  const chips = page.locator('#map-country .chip-btn');
  await expect(chips.filter({ hasText: 'Sverige' })).toBeVisible();
  // Fem oppdiktede stasjoner, alle med posisjon. Landet velges ett om gangen, og valget gjelder også lista.
  await expect(page.locator('.mk')).toHaveCount(5);
  await chips.filter({ hasText: 'Norge' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#map-filter')).toContainText('Bare: Norge');
  await expect(page.locator('#lp-on')).toContainText('Norge');
  await expect(page.locator('.mk')).toHaveCount(4);
  await page.evaluate(() => { location.hash = '#/'; });
  await expect(page.locator('#groups')).not.toContainText('Gränsfjäll');
});

test('varselet: modellene stiplet oppå målt vind, og ingen varsel fra en annen stasjon når varslene svarer 503', async ({ page, api }) => {
  api.set({ fail: ['feilstasjon'] });
  await page.goto('/#/stasjon/testfjell');
  const box = page.locator('#fc-box');
  await expect(box).toBeVisible();
  await expect(box.locator('polyline.fc')).toHaveCount(3);
  await expect(box.locator('polyline.fc-own')).toHaveCount(1);
  // Navnene, fargene og krediteringen kommer fra API-et (oppdiktede modeller)
  await expect(box.locator('polyline.fc-1')).toHaveCount(1);
  await expect(box.locator('.fc-credit a')).toHaveText('Kilde A');
  await expect(box.locator('.fc-blend')).toContainText('vår egen modell');
  // Treffsikkerheten: best markert, for få timer grått, retning i grader, og valgene henter på nytt
  const acc = box.locator('.acc');
  await expect(acc.locator('.acc-verdict')).toHaveText('Best her: Modell B.');
  await expect(acc.locator('tbody tr')).toHaveCount(3);
  await expect(acc.locator('tbody tr.acc-best')).toContainText('Modell B');
  await expect(acc.locator('tbody tr.acc-best')).toContainText('22°');
  await expect(acc.locator('tbody tr.acc-best')).toContainText('340');
  await expect(acc.locator('tbody tr.acc-few')).toContainText('Modell C');
  await acc.getByRole('button', { name: 'Hele året' }).click();
  await expect(acc.locator('tbody tr.acc-best')).toContainText('1,8 m/s');
  await acc.getByRole('button', { name: 'Samme dag' }).click();
  await expect.poll(() => api.state.accAsked.at(-1)).toBe('/api/v1/stations/testfjell/verify-site?lead=0&season=all');
  await expect(acc.getByRole('button', { name: 'Samme dag' })).toHaveAttribute('aria-pressed', 'true');
  await expect(box).toContainText('Modell, ikke måling');
  await page.evaluate(() => { location.hash = '#/stasjon/feilstasjon'; });
  await expect(box).toBeHidden();
});

test('mange stasjoner: tabellen viser 200 rader med «Vis flere», og lukkede grupper har ingen rader', async ({ page, api }) => {
  const base = stations()[0];
  api.set({ list: Array.from({ length: 450 }, (_, i) => ({ ...base, id: `t-${i}`, name: `Teststasjon ${i}`, lat: 58 + (i % 30) * 0.3, lon: 6 + Math.floor(i / 30) * 0.4, latest: { ...base.latest, station: `t-${i}` } })) });
  await page.goto('/');
  await expect(page.locator('#groups details.fold-group').first()).toBeVisible();
  expect(await page.locator('#groups details.fold-group:not([open]) .row').count()).toBe(0);
  await page.locator('#list-view button[data-list="table"]').click();
  await expect(page.locator('.st-table tbody tr')).toHaveCount(200);
  await page.getByRole('button', { name: /Vis flere \(250 til\)/ }).click();
  await expect(page.locator('.st-table tbody tr')).toHaveCount(400);
  await page.locator('#list-view button[data-list="cards"]').click();
  await page.fill('#search', 'Teststasjon');
  await expect(page.locator('#groups')).toContainText('Viser 60 av 450 treff');
});

// Fra testen før produksjon (W-07): én stor gruppe tegnet alle radene (2 500 rader tok 2,4 s på PC)
test('mange stasjoner i én gruppe: 200 rader om gangen med «Vis flere», og valget står seg ved oppdatering', async ({ page, api }) => {
  const base = stations()[0];
  api.set({ list: Array.from({ length: 450 }, (_, i) => ({ ...base, id: `t-${i}`, name: `Teststasjon ${i}`, latest: { ...base.latest, station: `t-${i}` } })) });
  await page.goto('/');
  const rows = page.locator('#groups .row');
  await expect(rows).toHaveCount(200);
  await page.getByRole('button', { name: 'Vis flere (250 til)' }).click();
  await expect(rows).toHaveCount(400);
  await expect(page.getByRole('button', { name: 'Vis flere (50 til)' })).toBeFocused();
  await page.locator('#refresh').click();
  await expect(page.locator('#refresh')).toBeEnabled();
  await expect(rows).toHaveCount(400);
});

test('flyværet står i menyen', async ({ page, api }) => {
  await page.goto('/');
  await expect(page.locator('a[href="flyvaer.html"]')).toHaveCount(1);
});

// Felles innlogging (public/sso.js): hintet fra en annen side på domenet gir én tur innom /api/login, aldri en løkke
const hint = (context) => context.addCookies([{ name: 'hn_innlogget', value: '1', domain: 'localhost', path: '/' }]);
const hasHint = async (context) => (await context.cookies()).some((c) => c.name === 'hn_innlogget');

test('innlogget på en annen side: siden logger inn selv, uten et trykk, og husker hvor man var', async ({ page, context, api }) => {
  await hint(context);
  api.set({ me: 401, loginGives: 200 });
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#detail .card').first()).toBeVisible();
  await expect(page.locator('#login')).toBeHidden();
  expect(api.state.logins).toBe(1);
  expect(await hasHint(context)).toBe(true);
});

test('hintet gir ingen økt: forsiden etter ett forsøk, hintet fjernes, og det blir ingen løkke', async ({ page, context, api }) => {
  await hint(context);
  api.set({ me: 401 });
  await page.goto('/');
  await expect(page.locator('#login')).toBeVisible();
  expect(api.state.logins).toBe(1);
  expect(await hasHint(context)).toBe(false);
  await page.reload();
  await expect(page.locator('#login')).toBeVisible();
  expect(api.state.logins).toBe(1);
});

test('uten nett og uten tilgang: ingen omdirigering, og hintet blir stående for de andre sidene', async ({ page, context, api }) => {
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  expect(await hasHint(context)).toBe(true);
  api.set({ offline: true });
  await page.context().setOffline(true);
  await page.reload().catch(() => {});
  await page.context().setOffline(false);
  expect(api.state.logins).toBe(0);
  api.set({ offline: false, me: 403 });
  await page.goto('/');
  await expect(page.locator('#login-denied')).toBeVisible();
  expect(api.state.logins).toBe(0);
  expect(await hasHint(context)).toBe(true);
});

test('logg ut fjerner hintet før Access logger ut', async ({ page, context, api }) => {
  await page.route('**/cdn-cgi/access/logout', (r) => r.fulfill({ body: 'logget ut' }));
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  expect(await hasHint(context)).toBe(true);
  await page.locator('header.top:not(.pub-top) details.menu summary').click();
  await page.locator('.menu-panel a[href="/cdn-cgi/access/logout"]').click();
  await expect(page.locator('body')).toHaveText('logget ut');
  expect(await hasHint(context)).toBe(false);
});

test('menyen: statussiden og «Status og drift» har hver sin lenke', async ({ page, api }) => {
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#status-link')).toHaveAttribute('href', 'status.html');
  await expect(page.locator('[id="status-link"]')).toHaveCount(1);
});

// Fra testen før produksjon (W-04): fra en lenke uten lagret liste ventet målingene på hele stasjonslista (og kildene)
test('stasjonssiden fra en lenke: målingene hentes samtidig med stasjonslista', async ({ page, api }) => {
  const at = {};
  page.on('request', (r) => {
    const p = new URL(r.url()).pathname;
    if (p === '/api/v1/stations') at.list ??= Date.now();
    if (p === '/api/v1/stations/testfjell/observations') at.obs ??= Date.now();
  });
  // Lista svarer tregt (2 s): målingene skal være spurt etter før den er kommet
  await page.route('**/api/v1/stations?*', async (r) => { await new Promise((ok) => setTimeout(ok, 2000)); await r.fallback(); });
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#detail-status')).toContainText('målinger fra');
  expect(at.obs).toBeDefined();
  expect(at.obs - at.list).toBeLessThan(1000);
  await expect(page.locator('#detail .detail-card')).toContainText('Testfjellet');
});

test('flyværet: andel timer, nøytral farge, hvilke modeller, og ingen poeng uten dagslys', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  const rows = page.locator('#ol-list .ol-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Testfjellet');
  await expect(rows.first()).toContainText('80 %');
  await expect(rows.first()).toContainText('innenfor grensene kl. 11–14');
  await expect(rows.first()).toContainText('4 timer med lys vurdert');
  await expect(rows.first()).toContainText('(Modell D, Modell B, Modell A, Modell E)');
  await expect(rows.first()).toContainText('kast opptil 7,0 i minst én modell');
  // Stasjonen står på et startsted i Flylogg, og raden lenker dit
  await expect(rows.first().locator('.ol-takeoff a')).toHaveAttribute('href', /#\/flysted\/testfjell-start\?fane=info$/);
  await expect(rows.nth(1).locator('.ol-takeoff')).toHaveCount(0);
  await expect(rows.nth(1)).toContainText('modellene er uenige');
  await expect(rows.nth(2)).toContainText('mørkt: sola står mer enn 6° under horisonten hele dagen');
  await expect(page.locator('.ol-row.ol-good, .ol-row.ol-mid, .ol-row.ol-low')).toHaveCount(0);
  await expect(page.locator('#ol-foot')).toContainText('ikke med');
  await page.locator('.ol-days button', { hasText: 'I morgen' }).click();
  await expect(rows.first()).toContainText('Feilfjellet');
  await expect(rows.first()).toContainText('innenfor grensene kl. 09–12 og 14–18 (timer utenfor grensene mellom)');
});

// Fremover (1.1.2027): «blir det bra de neste dagene» skal kunne leses raskt. Sammendrag, rutenett startsteder × dager
// med samme ord som «Kan det passe nå?», og timene for dagen og stedet som ble valgt.
test('fremover: sammendrag, rutenett og timene for stedet som velges', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  await expect(page.locator('.wx-tabs a[aria-current="page"]')).toHaveText('Fremover');
  await expect(page.locator('.ol-sum-best')).toHaveText('Best: i morgen, Feilfjellet kl. 11–14');
  await expect(page.locator('.ol-sum-days')).toContainText('I dag: 1 av 2 kan passe');
  const rows = page.locator('#ol-grid tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator('th')).toHaveText('Feilfjellet');
  await expect(rows.first().locator('.ol-cell').first()).toContainText('Vanskelig');
  await expect(rows.first().locator('.ol-cell').nth(1)).toContainText('Kan passekl. 11–14');
  await expect(rows.nth(2).locator('.ol-cell').first()).toContainText('Mørkt');
  // Ruta velger dagen og stedet: lista viser den dagen, stedet er markert, og timene står som en stripe
  await rows.first().locator('.ol-cell').nth(1).click();
  await expect(page.locator('.ol-days button[aria-pressed="true"]')).toHaveText('I morgen');
  await expect(page.locator('#ol-day-title')).toHaveText('I morgen');
  const on = page.locator('#ol-list .ol-row.on');
  await expect(on).toContainText('Feilfjellet');
  await expect(on.locator('.ol-state')).toHaveText('Kan passe kl. 11–14');
  await expect(on.locator('.ol-h')).toHaveCount(9);
  await expect(on.locator('.ol-h.h-yes')).toHaveCount(3);
  await expect(on.locator('.ol-h.h-yes').first()).toHaveAttribute('title', /11–12: kan passe, 3,0 m\/s fra SV/);
  // Rutenettet får plass uten sideveis rulling på mobil (i drift ga en negativ marg en rullefelt under rutene)
  expect(await page.locator('.ol-grid-wrap').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  // Områdevalget og varselet er lukket til de trengs
  await expect(page.locator('#ol-area-box')).toBeHidden();
  await expect(page.locator('#ol-alert')).toBeHidden();
});

test('fremover: fanene «Nå» og «Fremover» bytter mellom målingene og flyværet', async ({ page, api }) => {
  await page.goto('/');
  await page.locator('.wx-tabs a', { hasText: 'Fremover' }).click();
  await expect(page).toHaveURL(/flyvaer(\.html)?$/);
  await page.locator('.wx-tabs a', { hasText: 'Nå' }).click();
  await expect(page.locator('#overview .wx-tabs a[aria-current="page"]')).toHaveText('Nå');
});

// Fra testen før produksjon (W-08): første besøk med Konto skrev en tom favorittliste, og flyværet ble hentet to ganger
test('flyværet: hentes én gang ved åpning, også når Konto svarer', async ({ page, api }) => {
  api.state.prefs = {};
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await expect.poll(() => api.state.prefsPut.length, { timeout: 1500 }).toBe(0).catch(() => {});
  await page.waitForLoadState('networkidle');
  expect(api.state.outlookAsked).toEqual(['?area=auto']);
  expect(api.state.prefsPut).toEqual([]);
});

test('flyværet: hvor godt modellene har truffet, hentet først når det åpnes', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  const rows = page.locator('#ol-list .ol-row');
  await expect(rows).toHaveCount(3);
  expect(api.state.accAsked).toEqual([]);
  const fold = rows.first().locator('.ol-acc');
  await fold.locator('summary').click();
  await expect(fold.locator('.acc-verdict')).toHaveText('Best her: Modell B.');
  await expect(fold.locator('tbody tr')).toHaveCount(3);
  expect(api.state.accAsked).toEqual(['/api/v1/stations/testfjell/verify-site?lead=1&season=summer']);
});

test('flyværet: varsel kvelden før for alle, abonnement på denne enheten, og valget går til Konto', async ({ page, api }) => {
  // Push-tjenesten finnes ikke i testene: abonnementet er oppdiktet, og lov til varsler er gitt
  await page.context().grantPermissions(['notifications']);
  await page.addInitScript(() => {
    let sub = null;
    const fake = (ep) => ({ endpoint: ep, options: { applicationServerKey: null }, unsubscribe: async () => { sub = null; return true; } });
    // Den hodeløse nettleseren i CI sier «denied» selv når lov er gitt, så lovet er også oppdiktet
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = async () => 'granted';
    PushManager.prototype.getSubscription = async function () { return sub; };
    PushManager.prototype.subscribe = async function () { sub = fake('https://fcm.googleapis.com/fcm/send/oppdiktet'); return sub; };
  });
  api.state.prefs = {};
  api.set({ meBody: { owner: false } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  // Varselet ligger bak bjella
  await expect(page.locator('#ol-alert')).toBeHidden();
  await openBox(page, '#ol-alert-btn');
  const box = page.locator('#ol-alert-on');
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await expect(page.locator('#ol-alert-note')).toContainText('Kl. 18');
  await box.check();
  await expect.poll(() => api.state.prefsPut.find((x) => x.key === 'fitAlert')?.v).toEqual({ on: true });
  await expect.poll(() => api.state.pushSent.find((x) => x.method === 'PUT')?.endpoint, { timeout: 10e3 }).toBe('https://fcm.googleapis.com/fcm/send/oppdiktet');
  await expect(page.locator('#ol-alert-note')).toContainText('Denne enheten får varsel');
  await expect(page.locator('#ol-alert-note')).not.toContainText('e-post');
  // Egne grenser: strengere enn regelen, og de går til Konto sammen med valget
  await expect(page.locator('#ol-alert-limits')).toBeVisible();
  await expect(page.locator('#ol-alert-wind')).toHaveValue('');
  await page.locator('#ol-alert-gust').selectOption('7');
  await expect.poll(() => api.state.prefsPut.filter((x) => x.key === 'fitAlert').at(-1)?.v).toEqual({ on: true, gust: 7 });
  await page.locator('#ol-alert-gust').selectOption('');
  await expect.poll(() => api.state.prefsPut.filter((x) => x.key === 'fitAlert').at(-1)?.v).toEqual({ on: true });
  // Av igjen: valget i Konto og abonnementet på enheten fjernes
  await box.uncheck();
  await expect.poll(() => api.state.prefsPut.filter((x) => x.key === 'fitAlert').at(-1)?.v).toEqual({ on: false });
  await expect.poll(() => api.state.pushSent.some((x) => x.method === 'DELETE')).toBe(true);
  // Eieren får vite at e-posten også kommer
  api.set({ meBody: { owner: true } });
  await page.reload();
  await openBox(page, '#ol-alert-btn');
  await page.locator('#ol-alert-on').check();
  await expect(page.locator('#ol-alert-note')).toContainText('Du får også e-post');
});

test('flyværet: «Dagen forklart» vises merket som KI når den finnes, og ikke uten tilgang', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await expect(page.locator('#ol-daytext')).toBeHidden();
  await page.locator('.ol-days button', { hasText: 'I morgen' }).click();
  await expect(page.locator('#ol-list .ol-row').first()).toContainText('Feilfjellet');
  expect(api.state.daytextAsked).toHaveLength(1);
  api.state.daytext = { text: { tittel: 'Dagen ser bra ut', tekst: 'Testfjellet har 80 % av timene innenfor grensene.', ai: true, konklusjon: 'bra' } };
  await page.reload();
  const box = page.locator('#ol-daytext');
  await expect(box).toBeVisible();
  await expect(box.locator('.ol-dt-title')).toHaveText('Dagen ser bra ut');
  await expect(box.locator('.ol-dt-note')).toContainText('Skrevet av KI');
  expect(api.state.daytextAsked.at(-1)).toMatch(/date=\d{4}-\d{2}-\d{2}$/);
  api.state.daytext = { text: { tittel: 'Blandet dag', tekst: 'Kast over grensen.', ai: false, konklusjon: 'blandet' } };
  await page.locator('.ol-days button', { hasText: 'I morgen' }).click();
  await expect(box.locator('.ol-dt-note')).toHaveText('Laget fra varseltallene for området. Vurder selv.');
});

test('flyværet: «i dag» regnes ved visning, og en dag som har vært, vises som historikk med dato', async ({ page, api }) => {
  await page.clock.install({ time: Date.now() + 864e5 });
  await page.goto('/flyvaer.html');
  await expect(page.locator('.ol-days button[aria-pressed="true"]')).toHaveText('I dag');
  await expect(page.locator('.ol-days button').first()).toContainText('(har vært)');
  await page.locator('.ol-days button').first().click();
  await expect(page.locator('#ol-status')).toContainText('Dagen har vært');
  await expect(page.locator('#ol-status')).toContainText('historikk');
});

test('termikken: sounding per time, bytte av modell og time, og lenke fra flyværet og stasjonen', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  const first = page.locator('#ol-list .ol-row').first();
  await expect(first).toContainText('Termikk til ca. 1 650 moh. (850 m over start) kl. 15');
  await first.getByRole('link', { name: 'Sounding ›' }).click();
  await expect(page).toHaveURL(/\/termikk(\.html)?#testfjell$/);
  await expect(page.locator('#snd-title')).toHaveText('Termikk ved Testfjellet');
  await expect(page.locator('#snd-chart svg.snd')).toBeVisible();
  await expect(page.locator('#snd-chart .snd-t')).toHaveCount(1);
  await expect(page.locator('#snd-chart .snd-arrow').first()).toBeVisible();
  await expect(page.locator('#snd-verify')).toContainText('+120 m');
  await expect(page.locator('#snd-ext')).toHaveAttribute('href', 'https://kart.example.invalid/?lat=61.2&lon=9.5');
  await expect(page.locator('#snd-ext')).toHaveText('Testkartet');
  // Dagen i morgen, kl. 16: cumulus og fare for byger
  await page.locator('#snd-days button').nth(1).click();
  await page.locator('.snd-hour', { hasText: '16' }).click();
  await expect(page.locator('#snd-sum')).toContainText('cumulus med skybase 1 400 m');
  await expect(page.locator('#snd-sum')).toContainText('fare for byger');
  await expect(page.locator('#snd-chart .snd-base')).toHaveCount(1);
  await page.locator('#snd-models button', { hasText: 'Modell C' }).click();
  await expect(page).toHaveURL(/modell=modell-c/);
  await expect(page.locator('#snd-models button[aria-pressed="true"]')).toHaveText('Modell C');
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('a.fc-thermal')).toHaveAttribute('href', 'termikk.html#testfjell');
});

test('uten termikk i nivået (Basic): ingen lenke til termikken ved stasjonen, og termikksiden sier hvorfor med en gang', async ({ page, api }) => {
  api.set({ meBody: { owner: false, level: 'basic', thermal: false, limits: { history_days: 7, forecast_until: null } } });
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#fc-box')).toContainText('Varsel fra værmodellene');
  await expect(page.locator('a.fc-thermal')).toHaveCount(0);
  await page.goto('/termikk.html');
  await expect(page.locator('#snd-status')).toHaveText('Termikk er med fra nivået Premium. Spør eieren om du vil ha det.');
});

test('dager som kan klaffe: prøve, hvor ofte det har truffet, at ukjent ikke er dårlig, og lenke bare for eieren', async ({ page, api }) => {
  await page.goto('/flyvaer.html');
  await expect(page.locator('#klaff-link')).toBeVisible();
  await page.locator('#klaff-link a').click();
  await expect(page).toHaveURL(/\/klaff(\.html)?$/);
  await expect(page.locator('h1')).toContainText('prøve');
  await expect(page.locator('main')).toContainText('En dag ingen fløy, er ukjent, ikke en dårlig dag');
  const site = page.locator('#kl-list > .ol-row').first();
  await expect(site).toContainText('Testfjellet');
  await expect(site.locator('.kl-day').first()).toContainText('88');
  await expect(site).toContainText('I prøven ble 9 av 40 dager med 80 poeng eller mer gode (23 %)');
  await expect(site).toContainText('trekker opp: vind i høyden');
  await expect(site).toContainText('lengste 61 km');
  await expect(site).toContainText('Blant dagene noen fløy, skiller den bare 0,57');
  await expect(page.locator('#kl-list > .ol-row').nth(1)).toContainText('Ingen poeng ennå: for lite historikk');
  await expect(page.locator('#kl-foot')).toContainText('Testmodellen');
});

test('dager som kan klaffe: lenken vises ikke for andre enn eieren', async ({ page }) => {
  await page.route('**/api/**', (r) => r.fulfill({ json: new URL(r.request().url()).pathname === '/api/me' ? { owner: false } : [] }));
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-status')).not.toHaveText('Henter …');
  await expect(page.locator('#klaff-link')).toBeHidden();
});

test('varsel på kartet: modell, dag og time, merkene viser varslet vind, og bare stasjoner med varsel', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="fc"]').click();
  await expect(page.locator('#map-fc')).toBeVisible();
  await expect(page.locator('#fc-models button')).toHaveCount(4);
  await expect(page.locator('#fc-note')).toContainText('modell, ikke måling');
  await expect(page.locator('.mk')).toHaveCount(1);
  await expect(page.locator('.mk').first()).toContainText('3');
  await page.locator('#fc-models button', { hasText: 'Modell B' }).click();
  await expect(page.locator('#fc-models button[aria-pressed="true"]')).toHaveText('Modell B');
  await expect(page.locator('.mk').first()).toContainText('11');
  expect(api.state.fcAsked).toContain('modell-b');
  // Ved bytte av dag beholdes timen hvis den finnes den dagen, ellers timen nærmest kl. 14 (uavhengig av klokka testen kjører)
  const hourBefore = Number(await page.locator('#fc-hour-out').textContent());
  await page.locator('#fc-days button').nth(1).click();
  await expect(page.locator('#fc-days button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  const r = page.locator('#fc-hour');
  const [min, max] = [Number(await r.getAttribute('min')), Number(await r.getAttribute('max'))];
  const want = hourBefore >= min && hourBefore <= max ? hourBefore : Math.min(Math.max(14, min), max);
  await expect(page.locator('#fc-hour-out')).toHaveText(String(want).padStart(2, '0'));
  // Modell B har kart fra modellfilene: rutenettet for timen hentes og farges her, uten fliser fra karttjenesten
  await expect.poll(() => api.state.gridAsked.length).toBeGreaterThan(0);
  // Kjøringen står i adressen (?r=), så en ny kjøring aldri vises med et gammelt rutenett fra hurtiglageret
  expect(api.state.gridAsked.at(-1)).toMatch(/^\/api\/v1\/overlay\/grid\/modell-b\/\d{4}-\d{2}-\d{2}T\d{2}:00:00Z\.bin\?r=\d{4}-\d{2}-\d{2}T\d{2}%3A00%3A00Z$/);
  await expect(page.locator('img.grid-layer')).toHaveCount(1);
  await expect(page.locator('.leaflet-container')).toHaveClass(/fc-on/);
  await expect(page.locator('.fd-layer')).toHaveCount(0);
  await page.locator('#fc-fields button', { hasText: 'Temperatur' }).click();
  await expect(page.locator('#fc-map-note')).toHaveText('Modell B har ikke dette kartet.');
  await expect(page.locator('img.grid-layer')).toHaveCount(0);
  await page.locator('#fc-fields button', { hasText: 'Vind' }).click();
  // Modell C har ikke egne kart: kartet fra karttjenesten, med beskjed om hvilken modell det er
  await page.locator('#fc-models button', { hasText: 'Modell C' }).click();
  await expect(page.locator('#fc-map-note')).toHaveText('Kartet er fra Testmodell.');
  await expect(page.locator('img.grid-layer')).toHaveCount(0);
  await page.locator('#fc-models button', { hasText: 'Modell A' }).click();
  await expect(page.locator('#fc-map-note')).toHaveText('');
  // Heldekkende varselkart: lag, fargeskala, timen i UTC til flisene og gråtonet bakgrunn
  await expect(page.locator('#fc-fields button:not(.fc-arrows)[aria-pressed="true"]')).toHaveText('Vind');
  await expect(page.locator('#fc-legend .ov-lg:not(.ov-lg-arrow)')).toHaveCount(2);
  await expect.poll(() => api.state.fieldTiles.length).toBeGreaterThan(0);
  const colorTiles = api.state.fieldTiles.filter((u) => !u.includes('/fields/retning/'));
  expect(colorTiles.every((u) => /^\/api\/v1\/overlay\/fields\/vind\/\d+\/\d+\/\d+\.png\?t=\d{4}-\d{2}-\d{2}T\d{2}&s=512$/.test(u))).toBe(true);
  // Pilene fra karttjenesten: små fliser med retningen for samme time
  await expect.poll(() => api.state.fieldTiles.filter((u) => /^\/api\/v1\/overlay\/fields\/retning\/\d+\/\d+\/\d+\.png\?t=\d{4}-\d{2}-\d{2}T\d{2}&s=64$/.test(u)).length).toBeGreaterThan(0);
  await expect(page.locator('.leaflet-container')).toHaveClass(/fc-on/);
  await page.locator('#fc-fields button', { hasText: 'Uten kart' }).click();
  await expect(page.locator('.leaflet-container')).not.toHaveClass(/fc-on/);
  await page.locator('#map-mode button[data-mode="wind"]').click();
  await expect(page.locator('#map-fc')).toBeHidden();
  await expect.poll(() => page.locator('.mk').count()).toBeGreaterThan(1);
});

test('varselkartet: dagene heter etter datoen, så «I morgen» aldri står to ganger når dagens timer er over', async ({ page, api }) => {
  void api;
  // Første dag med timer (kl. 06–21 norsk tid) i det oppdiktede varselet, og klokka i siden sent kvelden før
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const loc = (ms) => { const q = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((y) => [y.type, y.value])); return { day: `${q.year}-${q.month}-${q.day}`, hour: +q.hour }; };
  let ms = Math.floor(Date.now() / 3600e3) * 3600e3;
  while (loc(ms).hour < 6 || loc(ms).hour > 21) ms += 3600e3;
  await page.clock.setFixedTime(new Date(Date.parse(`${loc(ms).day}T12:00:00Z`) - 864e5 + 8.5 * 3600e3));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="fc"]').click();
  await expect(page.locator('#fc-days button').first()).toHaveText('I morgen');
  const labels = await page.locator('#fc-days button').allTextContents();
  expect(labels.filter((x) => x === 'I morgen')).toHaveLength(1);
  expect(labels).not.toContain('I dag');
});

test('varselkartet: vindpiler fra samme kart og time, kan slås av, og et forsinket svar setter aldri kartet tilbake til en annen time', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="fc"]').click();
  await page.locator('#fc-models button', { hasText: 'Modell B' }).click();
  await expect(page.locator('img.grid-layer')).toHaveCount(1);
  // Pilene fra rutenettet: samme modell, kjøring og time som fargene, og forklart i fargeskalaen
  const arrows = page.locator('.ar-layer:not(.ov-wait)');
  await expect(arrows).toHaveCount(1);
  const gridKey = await page.locator('img.grid-layer').getAttribute('data-key');
  expect(gridKey.startsWith(await arrows.getAttribute('data-key'))).toBe(true);
  await expect(page.locator('#fc-legend')).toContainText('dit vinden blåser');
  await expect(page.locator('#fc-map-note')).toContainText(/Kjøring kl\. \d{2}.* · \d+ t gammel/);
  const toggle = page.locator('#fc-fields button.fc-arrows');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(page.locator('.ar-layer')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(arrows).toHaveCount(1);
  // Temperatur har ingen piler
  await page.locator('#fc-fields button', { hasText: 'Temperatur' }).click();
  await expect(page.locator('#fc-fields button.fc-arrows')).toHaveCount(0);
  await expect(page.locator('.ar-layer')).toHaveCount(0);
  await page.locator('#fc-fields button', { hasText: 'Vind' }).click();
  await expect(page.locator('img.grid-layer')).toHaveCount(1);
  // Et tregt svar for én time kommer etter at en senere time er valgt og tegnet: kartet skal bli stående på den senere.
  // I morgen, så dagen har alle timene uansett når testen kjører
  await page.locator('#fc-days button').nth(1).click();
  await expect(page.locator('#fc-days button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => page.locator('img.grid-layer').last().getAttribute('data-key')).not.toBe(gridKey);
  await expect(page.locator('img.grid-layer')).toHaveCount(1);
  const dayKey = await page.locator('img.grid-layer').getAttribute('data-key');
  const r = page.locator('#fc-hour'), h = Number(await r.inputValue());
  const [min, max] = [Number(await r.getAttribute('min')), Number(await r.getAttribute('max'))];
  const cand = [];
  for (let x = min; x <= max; x++) if (x !== h && x !== h + 1) cand.push(x);
  const a = cand[0], b = cand.find((x) => x >= a + 2);
  // UTC-tiden for timen a samme dag som kartet nå (dagen leses av nøkkelen: modell|kjøring|tid|lag)
  const slow = await page.evaluate(([valid, hour]) => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
    const loc = (ms) => { const q = Object.fromEntries(p.formatToParts(new Date(ms)).map((y) => [y.type, y.value])); return { day: `${q.year}-${q.month}-${q.day}`, hour: +q.hour }; };
    const day = loc(Date.parse(valid)).day;
    for (let ms = Date.parse(valid) - 30 * 3600e3; ms < Date.parse(valid) + 30 * 3600e3; ms += 3600e3) {
      const x = loc(ms);
      if (x.day === day && x.hour === hour) return new Date(ms).toISOString().replace('.000Z', 'Z');
    }
    return null;
  }, [dayKey.split('|')[2], a]);
  expect(slow).not.toBeNull();
  api.set({ gridDelay: (path) => (path.endsWith(`/${slow}.bin`) ? 2500 : 0) });
  const pick = (x) => page.evaluate((v) => { const el = document.querySelector('#fc-hour'); el.value = String(v); el.dispatchEvent(new Event('input')); }, x);
  await pick(a);
  await expect.poll(() => api.state.gridAsked.some((u) => u.includes(`/${slow}.bin`))).toBe(true);
  await pick(b);
  await expect(page.locator('#fc-hour-out')).toHaveText(String(b).padStart(2, '0'));
  await expect.poll(async () => (await page.locator('img.grid-layer').last().getAttribute('data-key')).split('|')[2]).not.toBe(dayKey.split('|')[2]);
  const keyB = await page.locator('img.grid-layer').last().getAttribute('data-key');
  expect(keyB.split('|')[2]).not.toBe(slow);
  // Det trege svaret kommer nå: kartet, pilene og timen står fortsatt på b
  await page.waitForTimeout(3000);
  await expect(page.locator('#fc-hour-out')).toHaveText(String(b).padStart(2, '0'));
  await expect(page.locator('img.grid-layer')).toHaveCount(1);
  await expect(page.locator('img.grid-layer')).toHaveAttribute('data-key', keyB);
  await expect(page.locator('.ar-layer:not(.ov-wait)')).toHaveAttribute('data-key', keyB.split('|').slice(0, 3).join('|'));
});

test('fritt punkt: langt trykk på kartet gir skew-T med inversjon, vindskjær, timevelger og delbar lenke', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  // Langt trykk på telefonen kommer som contextmenu (høyreklikk gir ikke det i den emulerte telefonen)
  await page.evaluate(() => document.querySelector('.leaflet-container').dispatchEvent(new MouseEvent('contextmenu', { clientX: 200, clientY: 500, bubbles: true, cancelable: true })));
  const link = page.locator('.map-point a');
  await expect(link).toHaveText('Termikk og sounding her ›');
  await expect(link).toHaveAttribute('href', /^termikk\.html\?lat=-?\d+\.\d{3}&lon=-?\d+\.\d{3}$/);
  await page.goto('/termikk.html?lat=68.8035&lon=16.3687');
  await expect(page).toHaveURL(/\/termikk(\.html)?\?lat=68\.80\d&lon=16\.369$/);
  await expect(page.locator('#snd-title')).toHaveText('Termikk ved 68,80° N 16,40° Ø');
  await expect(page.locator('#snd-point-text')).toContainText('650 m');
  await expect(page.locator('#snd-past-box')).toBeHidden();
  await expect(page.locator('#snd-verify')).toBeEmpty();
  await expect(page.locator('#snd-chart .snd-iso').first()).toBeAttached();
  await expect(page.locator('#snd-chart .snd-moist').first()).toBeAttached();
  await expect(page.locator('#snd-chart .snd-mix').first()).toBeAttached();
  await expect(page.locator('#snd-chart .snd-inv').first()).toBeAttached();
  await expect(page.locator('#snd-chart .snd-shear').first()).toBeAttached();
  await expect(page.locator('#snd-layers')).toContainText('Inversjon 1 500–2 000 m');
  await expect(page.locator('#snd-layers')).toContainText('vindskjær 2 000–3 050 m');
  // ±1 time, også over til neste dag
  const when = await page.locator('#snd-when').textContent();
  await page.locator('#snd-next').click();
  await expect(page.locator('#snd-when')).not.toHaveText(when);
  await page.locator('#snd-prev').click();
  await expect(page.locator('#snd-when')).toHaveText(when);
  await page.locator('#snd-models button', { hasText: 'Modell B' }).click();
  await expect(page).toHaveURL(/lat=68\.80\d&lon=16\.369&modell=modell-b$/);
  await page.goto('/termikk.html?lat=40&lon=10');
  await expect(page.locator('#snd-status')).toContainText('utenfor området');
});

test('termikkartet: eget valg på kartet med dag, time og kilde, og flisene fra egen opprinnelse', async ({ page, api }) => {
  const tiles = [];
  page.on('request', (r) => { if (r.url().includes('/api/v1/overlay/')) tiles.push(r.url()); });
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="thermal"]').click();
  await expect(page.locator('#map-ov')).toBeVisible();
  // Kilden til termikkartet står bare under «Kilder» nede til høyre
  await expect(page.locator('#map-ov')).not.toContainText('Testkartet');
  await page.locator('.map-credit .mc-btn').click();
  await expect(page.locator('#mc-panel')).toContainText('Termikk Testkartet');
  await page.keyboard.press('Escape');
  await expect(page.locator('#mc-panel')).toBeHidden();
  await expect(page.locator('#ov-hour-out')).toHaveText('14');
  await expect.poll(() => tiles.length).toBeGreaterThan(0);
  // Timen som vises (14), og neste time (15) hentet på forhånd når laget er lastet
  expect(tiles.every((u) => new URL(u).origin === new URL(page.url()).origin && /\/1[45]\.png\?g=1000$/.test(u))).toBe(true);
  await expect.poll(() => tiles.some((u) => /\/15\.png\?g=1000$/.test(u))).toBe(true);
  await expect(page.locator('.ov-layer:not(.ov-wait)')).toHaveCount(1);
  await page.locator('#ov-days button', { hasText: 'I morgen' }).click();
  await expect.poll(() => tiles.some((u) => /\/api\/v1\/overlay\/1\//.test(u) && u.endsWith('g=1001'))).toBe(true);
  // Grått bakgrunnskart, fargeskala fra oppsettet, ingen zoom forbi kildens fliser, og avspilling av timene
  await expect(page.locator('.leaflet-container')).toHaveClass(/fc-on/);
  await expect(page.locator('#ov-title')).toHaveText('Teststyrke');
  await expect(page.locator('#ov-legend .ov-lg')).toHaveCount(4);
  await expect(page.locator('#ov-ticks span.on')).toHaveText('14');
  for (let i = 0; i < 12; i++) await page.getByRole('button', { name: 'Zoom inn' }).click();
  await expect.poll(() => tiles.filter((u) => /\/overlay\/\d\/(9|1\d)\//.test(u)).length).toBe(0);
  await page.locator('#ov-play').click();
  await expect(page.locator('#ov-hour-out')).toHaveText('15', { timeout: 4000 });
  await page.locator('#ov-play').click();
  await expect(page.locator('#ov-play')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#map-mode button[data-mode="wind"]').click();
  await expect(page.locator('#map-ov')).toBeHidden();
  await expect(page.locator('.leaflet-container')).not.toHaveClass(/fc-on/);
});

// Fra drift 29.12.2026: flisene for en ny time kom én og én oppå den gamle, og avspillingen hoppet videre før timen var lastet
test('termikkartet: ny time byttes inn i ett når flisene er lastet, og avspillingen venter på dem', async ({ page, api }) => {
  let release;
  const held = new Promise((ok) => { release = ok; });
  const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.route(/\/api\/v1\/overlay\/\d\/\d+\/\d+\/\d+\/16\.png/, async (r) => { await held; await r.fulfill({ contentType: 'image/png', body: PNG1 }); });
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="thermal"]').click();
  await expect(page.locator('.ov-layer:not(.ov-wait)')).toHaveCount(1);
  await page.locator('#ov-hour').fill('16');
  // Timen 16 laster: den står skjult, og kl. 14 vises til den er ferdig
  await expect(page.locator('.ov-layer.ov-wait')).toHaveCount(1);
  await expect(page.locator('.ov-layer:not(.ov-wait)')).toHaveCount(1);
  await expect(page.locator('.ov-layer:not(.ov-wait) img').first()).toHaveAttribute('src', /\/14\.png/);
  // Avspillingen står på kl. 16 så lenge flisene ikke er kommet (klokka i siden styres av testen)
  await page.clock.install();
  await page.locator('#ov-play').click();
  await page.clock.runFor(4000);
  await expect(page.locator('#ov-hour-out')).toHaveText('16');
  release();
  await expect(page.locator('.ov-layer.ov-wait')).toHaveCount(0);
  await expect(page.locator('.ov-layer:not(.ov-wait) img').first()).toHaveAttribute('src', /\/16\.png/);
  await page.clock.runFor(1600);
  await expect(page.locator('#ov-hour-out')).toHaveText('17');
  await page.locator('#ov-play').click();
});

test('termikkartet: knappen heter som i oppsettet, ellers Termikk, og hjelpeteksten sier at det er termikk', async ({ page, api }) => {
  await page.goto('/#/kart');
  const b = page.locator('#map-mode button[data-mode="thermal"]');
  await expect(b).toHaveText('Termikk');
  await expect(b).toHaveAttribute('title', 'Termikkvarsel');
  api.state.overlayLabel = 'Testlag';
  await page.reload();
  await expect(b).toHaveText('Testlag');
  await expect(b).toHaveAttribute('title', 'Termikkvarsel fra Testlag');
  await b.click();
  await expect(page.locator('#ov-title')).toHaveText('Teststyrke');
});

// Fra testen før produksjon (W-05): var kilden til termikklaget nede, forsvant knappen uten beskjed
test('termikkartet: kilden nede gir knappen «ikke tilgjengelig nå» og en beskjed, og et nytt trykk prøver igjen', async ({ page, api }) => {
  const b = page.locator('#map-mode button[data-mode="thermal"]');
  for (const down of ['days', 'error']) {
    api.state.overlayDown = down;
    await page.goto('/#/kart');
    await expect(page.locator('.mk').first()).toBeVisible();
    await expect(b).toBeVisible({ timeout: 3000 });
    await expect(b).toHaveClass(/\bna\b/);
    await expect(b).toHaveAttribute('title', 'Termikkvarselet er ikke tilgjengelig nå');
    await b.click();
    await expect(page.locator('#map-ov')).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#ov-time')).toHaveText('Termikkvarselet er ikke tilgjengelig nå. Vinden vises i stedet. Prøv igjen om litt.');
    await expect(page.locator('#ov-hour')).toBeHidden();
    await expect(page.locator('.leaflet-container')).not.toHaveClass(/fc-on/);
    await page.locator('#map-mode button[data-mode="wind"]').click();
    await expect(page.locator('#map-ov')).toBeHidden({ timeout: 3000 });
  }
  // Kilden er tilbake: et nytt trykk på Termikk henter laget med en gang
  api.state.overlayDown = null;
  await b.click();
  await expect(b).not.toHaveClass(/\bna\b/, { timeout: 3000 });
  await expect(page.locator('#ov-title')).toHaveText('Teststyrke');
  await expect(page.locator('#ov-hour')).toBeVisible();
});

test('tegnforklaringen på kartet åpnes, følger vind eller temperatur, og lukkes med Escape', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.getByRole('button', { name: 'Tegnforklaring' }).click();
  const box = page.locator('#lg-box');
  await expect(box).toBeVisible();
  await expect(box).toContainText('Passe: 2–6 m/s');
  await expect(box.locator('.lg-item .mk').first()).toBeVisible();
  await page.locator('#map-mode button[data-mode="temp"]').click();
  await expect(box).toContainText('Under −10 °C');
  await expect(box).not.toContainText('Passe: 2–6 m/s');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  await expect(page.getByRole('button', { name: 'Tegnforklaring' })).toHaveAttribute('aria-expanded', 'false');
});

test('liste, kart og begge: lista er uten kart, «Begge» bare på bred skjerm, og valget huskes', async ({ page, api }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#map-view')).toBeHidden();
  await page.getByRole('link', { name: 'Begge' }).click();
  await expect(page.locator('#map-view')).toBeVisible();
  await expect(page.locator('#overview')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Begge' })).toHaveAttribute('aria-current', 'page');
  await page.goto('/');
  await expect(page.locator('#map-view')).toBeVisible();
  await page.getByRole('link', { name: 'Liste' }).click();
  await expect(page.locator('#map-view')).toBeHidden();
  await page.goto('/');
  await expect(page.locator('#map-view')).toBeHidden();
  // Smal skjerm: ingen «Begge», og lista vises alene
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/begge');
  await expect(page.getByRole('link', { name: 'Begge' })).toBeHidden();
  await expect(page.locator('#map-view')).toBeHidden();
  await expect(page.locator('#overview')).toBeVisible();
});

test('oversikten ved fokus på en markør: verdiene og alle målerne, ett kall per måler, og trykk på mobil gir arket', async ({ page, api }) => {
  const calls = [];
  page.on('request', (r) => { if (r.url().includes('/observations')) calls.push(r.url()); });
  await page.goto('/#/kart');
  const mk = page.locator('.leaflet-marker-icon').first();
  await expect(mk).toBeVisible();
  const before = calls.length;
  await mk.focus();
  const peekBox = page.locator('#map-peek');
  await expect(peekBox).toBeVisible();
  await expect(peekBox.locator('.peek-one').first()).toContainText('m/s');
  await expect(peekBox.locator('.peek-one').first()).toContainText(/moh|Målt|Gammel/);
  const members = await peekBox.locator('.peek-one').count();
  // Fokus bort og tilbake henter ikke på nytt
  await page.locator('#lg-btn').focus();
  await expect(peekBox).toBeHidden();
  await mk.focus();
  await expect(peekBox).toBeVisible();
  await page.waitForTimeout(300);
  expect(calls.length - before).toBeLessThanOrEqual(members);
  // Boksen ligger innenfor kartet og ikke over markøren
  const [b, m, map] = await Promise.all([peekBox.boundingBox(), mk.boundingBox(), page.locator('#map').boundingBox()]);
  const cx = m.x + m.width / 2, cy = m.y + m.height / 2;
  expect(cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height).toBe(false);
  expect(b.x).toBeGreaterThanOrEqual(map.x - 1);
  expect(b.x + b.width).toBeLessThanOrEqual(map.x + map.width + 1);
  // Trykk på mobil åpner arket som før, uten oversikten
  await page.locator('#lg-btn').focus();
  await mk.tap();
  await expect(page.locator('#map-sheet')).toBeVisible();
  await expect(peekBox).toBeHidden();
});

test('toppfeltet har værlogoen og «Været», som Flylogg, og Hofstad.NET står i menyen', async ({ page, api }) => {
  await page.goto('/');
  const brand = page.locator('header.top:not(.pub-top) .brand');
  await expect(brand).toContainText('Været');
  await expect(brand.locator('.logo svg')).toBeVisible();
  await expect(brand.locator('img')).toHaveCount(0);
  await expect(page.locator('#home-link')).toHaveText(/Hofstad\.NET/);
  await expect(page.locator('#privacy-link')).toHaveText(/Personvern/);
});

test('kartmerkene: lokale runde, offisielle grå med kildens merke, og gammel måling hul uten hakk', async ({ page, api }) => {
  await page.goto('/#/kart');
  const lokal = page.locator('.mk', { has: page.locator('text=4,2 (6,1)') }).first();
  await expect(page.locator('.mk.mk-club').first()).toBeVisible();
  // Offisielle: grå firkant med det korte merket fra API-et i etiketten
  const off = page.locator('.mk.mk-off', { hasText: 'KB' });
  await expect(off).toHaveCount(1);
  await expect(off.locator('rect.mk-bg')).toHaveCount(1);
  await expect(page.locator('.mk.mk-off', { hasText: 'KC' })).toHaveCount(1);
  // Fersk måling: hakk og avrundet tall i skiva, snitt (kast) ved siden av
  await expect(lokal.locator('.mk-notch')).toHaveCount(1);
  await expect(lokal.locator('.mk-n')).toHaveText('4');
  // Gammel måling: hul og stiplet, uten hakk, og ikke den grå fyllfargen til de offisielle
  await page.clock.install();
  api.set({ offline: true });
  await page.clock.runFor(3 * 3600e3);
  await page.evaluate(() => { location.hash = '#/'; });
  await page.evaluate(() => { location.hash = '#/kart'; });
  const old = page.locator('.mk.stale').first();
  await expect(old).toBeVisible();
  await expect(old.locator('.mk-notch')).toHaveCount(0);
  const fill = await old.locator('.mk-bg').evaluate((n) => getComputedStyle(n).fill);
  expect(fill).not.toBe('rgb(86, 99, 107)');
  expect(await old.locator('.mk-bg').evaluate((n) => getComputedStyle(n).strokeDasharray)).not.toBe('none');
});

test('valget av visning deles med de andre sidene på domenet (hn_visning)', async ({ page, context, api }) => {
  await page.goto('/');
  await page.locator('header.top:not(.pub-top) .mode').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const c = (await context.cookies()).find((x) => x.name === 'hn_visning');
  expect(c?.value).toBe('light');
  // Valget fra en annen side går foran det som er lagret her
  await context.addCookies([{ name: 'hn_visning', value: 'dark', url: page.url() }]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await context.addCookies([{ name: 'hn_visning', value: 'auto', url: page.url() }]);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('oppdateringen hvert minutt henter bare endrede stasjoner og fletter dem inn i lista', async ({ page, api }) => {
  const seen = [];
  const now = Date.now();
  await page.route('**/api/v1/stations?*', (r) => {
    const since = Number(new URL(r.request().url()).searchParams.get('since'));
    seen.push(since);
    if (!since) return r.fulfill({ json: { built: 1000, full: true, stations: stations(now) } });
    const changed = stations(now).filter((s) => s.id === 'off-1').map((s) => ({ ...s, latest: { ...s.latest, time: new Date(now).toISOString(), temp_c: -12.5 } }));
    return r.fulfill({ json: { built: 2000, full: false, stations: changed } });
  });
  await page.goto('/#/liste');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await page.locator('#refresh').click();
  await expect.poll(() => seen).toEqual([0, 1000]);
  await page.evaluate(() => { location.hash = '#/stasjon/off-1'; });
  await expect(page.locator('#detail')).toContainText('−12,5');
  // De andre stasjonene er der fortsatt
  await page.evaluate(() => { location.hash = '#/liste'; });
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#updated')).toContainText('av 5 stasjoner');
});

test('kildene, krediteringen og bakgrunnskartet kommer fra API-et, og kartet laster bare fra egen opprinnelse', async ({ page, api }) => {
  const outside = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== 'localhost') outside.push(u.hostname); });
  await page.goto('/');
  // Krediteringen under lista er fra kildene som har den
  await expect(page.locator('#source-note')).toContainText('Målinger fra Kilde B.');
  await expect(page.locator('#source-note a').first()).toHaveAttribute('href', 'https://b.example.invalid/');
  await page.goto('/#/kart');
  await expect(page.locator('.map-credit')).toContainText('© Testkart · © Reservekart');
  await expect(page.locator('.map-credit a')).toHaveAttribute('href', 'https://kart.example.invalid/');
  // Gruppene i filteret er de fra API-et, og veibryteren finnes bare med veistasjoner
  await page.locator('#lp-btn').click();
  const chips = page.locator('#map-src .chip-btn');
  await expect(chips.filter({ hasText: 'Gruppe A' })).toBeVisible();
  await expect(chips.filter({ hasText: 'Gruppe B' })).toBeVisible();
  await expect.poll(() => api.state.tiles.length).toBeGreaterThan(0);
  expect(api.state.tiles.every((t) => /^\/api\/v1\/basemap\/[01]\/\d+\/\d+\/\d+\.png$/.test(t))).toBe(true);
  expect(outside).toEqual([]);
});

// Prodklar-testen 31.12. (W-01): uten lagret liste og med feil fra tjenesten sto bare stripen øverst og en tom overskrift
test('stasjonslista feiler uten lagret liste: beskjed med «Prøv igjen» der lista skulle stått, og ingen tom overskrift', async ({ page, api }) => {
  api.set({ stationsFail: true });
  await page.goto('/');
  await expect(page.locator('#status')).toContainText('Stasjonene kunne ikke hentes nå.');
  await expect(page.locator('#groups h2')).toHaveCount(0);
  api.set({ stationsFail: false });
  await page.locator('#status').getByRole('button', { name: 'Prøv igjen' }).click();
  await expect(page.locator('[data-id="testfjell"]').first()).toBeVisible();
  await expect(page.locator('#status button')).toHaveCount(0);
});

test('stasjonssiden rett fra en lenke når lista feiler: beskjed med «Prøv igjen», ikke «Henter …» for alltid', async ({ page, api }) => {
  api.set({ stationsFail: true });
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#detail .detail-card')).toContainText('Stasjonen kunne ikke hentes nå.');
  api.set({ stationsFail: false });
  await page.locator('#detail .detail-card').getByRole('button', { name: 'Prøv igjen' }).click();
  await expect(page.locator('#charts .chart-box').first()).toBeVisible();
});

test('uten svar fra kildene vises stasjonene likevel, som «annen»', async ({ page, api }) => {
  api.set({ sources: [] });
  await page.goto('/');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#source-note')).toHaveText('Krediteringen står ved tallene.');
});

test('kildene: én kort linje under lista med bare kilder som har stasjoner, og egen side med kreditering og lisens', async ({ page, api }) => {
  api.set({ sources: [...api.state.sources,
    { id: 'kilde-d', label: 'Kilde D', tag: '', group: null, group_label: null, local: true, credit: 'Kilde D uten stasjoner', credit_url: 'https://d.example.invalid/' },
    { id: 'kilde-e', label: 'Kilde E', tag: '', group: null, group_label: null, local: true, credit: 'Kilde E', credit_url: null, description: 'Oppdiktet beskrivelse', license: 'Testlisens 1.0', license_url: 'https://lisens.example.invalid/' }],
    list: [...api.state.list, { ...api.state.list[0], id: 'e-1', name: 'Testmast E', source: 'kilde-e', lat: 61.5, lon: 9.9 }] });
  await page.goto('/');
  const note = page.locator('#source-note');
  await expect(note).toContainText('Kilde B');
  await expect(note).toContainText('Kilde E');
  await expect(note).not.toContainText('Kilde D');
  await note.getByRole('link', { name: 'Kilder og lisenser' }).click();
  await expect(page).toHaveURL(/#\/kilder$/);
  const body = page.locator('#src-body');
  await expect(body.locator('ul').first().locator('li')).toHaveCount(2);
  await expect(body).toContainText('Oppdiktet beskrivelse');
  await expect(body.getByRole('link', { name: 'Testlisens 1.0' })).toHaveAttribute('href', 'https://lisens.example.invalid/');
  await expect(body).toContainText('Kilde B (testlisens)');
  await expect(body).toContainText('1 stasjon');
  await expect(body.getByRole('link', { name: 'Kilde B (testlisens)' })).toHaveAttribute('href', 'https://b.example.invalid/');
  await expect(body).not.toContainText('Kilde D');
  // Andre data (stedsnavn og grenser) vises uten stasjoner
  await expect(body).toContainText('Andre data');
  await expect(body.getByRole('link', { name: 'Teststeder, testlisens' })).toHaveAttribute('href', 'https://steder.example.invalid/');
  await expect(body).toContainText('Stedsnavn og grenser (oppdiktet)');
});

test('luftrommet: av som standard, fra zoom 7, med kreditering, merknad og hva den andre kilden sier', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await expect(page.locator('#as-btn')).toHaveAttribute('aria-pressed', 'false');
  expect(api.state.airspaceAsked).toHaveLength(0);
  await page.locator('#lp-btn').click();
  await page.locator('#as-btn').click();
  await page.locator('#lp-close').click();
  await expect(page.locator('#as-note')).toBeVisible();
  await zoomToZones(page);
  await expect(page.locator('path.as-zone')).toHaveCount(5);
  await expect(page.locator('path.as-zone.as-notam')).toHaveCount(2);
  await expect(page.locator('path.as-zone.as-unconfirmed')).toHaveCount(1);
  await expect(page.locator('#as-note')).toContainText('Luftrom hentet 26. des.');
  // Kilden og lisensen står bare under «Kilder» nede til høyre
  await expect(page.locator('#as-note')).not.toContainText('Prøvekilden');
  await page.locator('.map-credit .mc-btn').click();
  await expect(page.locator('#mc-panel')).toContainText('Luftrom Prøvekilden, CC BY-NC 4.0');
  await expect(page.locator('#mc-panel')).toContainText('Ubekreftede soner Kontrollkilden');
  await expect(page.locator('#mc-panel').getByRole('link', { name: 'Prøvekilden', exact: true })).toHaveAttribute('href', 'https://kilde.example.invalid/');
  await page.keyboard.press('Escape');
  await expect(page.locator('#as-note')).toContainText('AIP og NOTAM gjelder alltid.');
  // Klikk inne i fareområdet, som ligger under TMA-en: begge sonene vises, lavest gulv øverst, med meter
  // Et punkt i sonen der ingen stasjon ligger over kartet
  const spot = async (sel) => {
    const b = await page.locator(sel).boundingBox();
    return page.evaluate(([x, y, w, h]) => {
      for (let fx = 0.1; fx < 0.95; fx += 0.1) for (let fy = 0.1; fy < 0.95; fy += 0.1) {
        const px = x + w * fx, py = y + h * fy;
        if (px < 5 || py < 60 || px > innerWidth - 5 || py > innerHeight - 60) continue;
        const e = document.elementFromPoint(px, py);
        if (e && e.closest('.leaflet-container') && !e.closest('[class*="mk"], .leaflet-marker-icon, .leaflet-control, .map-peek, .chips, header')) return [px, py];
      }
      return [x + w / 2, y + h / 2];
    }, [b.x, b.y, b.width, b.height]);
  };
  // Stasjonene ligger over sonene i testdataene: skjul dem, så klikket treffer kartet
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"]')) e.style.display = 'none'; });
  const pt = await spot('path.as-zone.as-notam:not(.as-active)');
  await page.mouse.click(...pt);
  await page.waitForTimeout(300);
  const pop = page.locator('.as-list');
  await expect(pop).toContainText('2 soner her, lavest gulv øverst');
  await expect(pop.locator('li').nth(0)).toContainText('Prøvefelt D');
  await expect(pop.locator('li').nth(0)).toContainText('bakken – 3000 ft (910 m)');
  await expect(pop.locator('li').nth(1)).toContainText('Prøveby TMA');
  await expect(pop.locator('li').nth(1)).toContainText('4500 ft (1370 m) – FL105 (ca. 3200 m)');
  await expect(pop.locator('li').nth(1)).toContainText('Den andre kilden sier klasse C. Sjekk AIP.');
  await expect(pop.locator('li').nth(0)).toContainText('Rettet etter AIP: øvre grense.');
  await expect(page.locator('path.as-hl')).toHaveCount(1);
  await pop.locator('li').nth(1).click();
  await expect(page.locator('path.as-hl')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.mouse.click(...(await spot('path.as-zone.as-unconfirmed')));
  await expect(page.locator('.as-list li', { hasText: 'Prøvefelt U' })).toContainText('Ubekreftet: finnes bare i den andre kilden. Sjekk AIP.');
  await expect(page.locator('.as-list li', { hasText: 'Prøvefelt U' })).toContainText('havet – 2000 ft (610 m)');
  // Valget huskes
  await page.reload();
  await expect(page.locator('#as-btn')).toHaveAttribute('aria-pressed', 'true');
  // Slått på står som et lite merke på kartet, og ett trykk slår det av
  await page.locator('#lp-on').getByRole('button', { name: 'Luftrom: slå av' }).click();
  await expect(page.locator('#as-btn')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('path.as-zone')).toHaveCount(0);
  await expect(page.locator('#as-note')).toBeHidden();
});

test('luftrommet: soner, øvingsområder og NOTAM hver for seg, NOTAM på kartet med merkelapp, og aktiverte soner', async ({ page, api }) => {
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToZones(page);
  const layers = page.locator('#as-layers');
  await expect(layers).toBeHidden();
  // Valgene for luftrommet ligger i panelet «Lag og filtre»
  await page.locator('#lp-btn').click();
  await expect(layers).toBeVisible();
  // NOTAM med sirkel tegnes med merkelapp. Den om drivstoff (Q-kode F) står bare i lista, under «Vis alle».
  await expect(page.locator('path.as-ntm')).toHaveCount(2);
  await expect(page.locator('.as-ntm-tag')).toHaveCount(2);
  await expect(page.locator('.as-ntm-tag').first()).toHaveText('NOTAM');
  await expect(page.locator('.notam-list > summary')).toContainText('2 NOTAM om luftrom, aktivitet og hindre neste 48 timer');
  await expect(page.locator('.notam-list .as-tag-now').first()).toHaveText('Aktiv nå');
  // Tidsrommet: det som starter om fem dager, står under «Utenfor tidsrommet» og tegnes ikke før det er valgt
  await expect(page.locator('.notam-rest > summary').first()).toHaveText('Utenfor tidsrommet: 1 til');
  await page.locator('#notam-when').selectOption('7d');
  await expect(page.locator('path.as-ntm')).toHaveCount(3);
  await expect(page.locator('.notam-list > summary')).toContainText('3 NOTAM om luftrom, aktivitet og hindre neste 7 dager');
  await page.locator('#notam-when').selectOption('date');
  const later = await page.evaluate(() => { const d = new Date(Date.now() + 5.5 * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await page.locator('#notam-date').fill(later);
  await page.locator('#notam-date').dispatchEvent('change');
  await expect(page.locator('.notam-list')).toContainText('OPPDIKTET SENERE ØVELSE');
  await page.locator('#notam-when').selectOption('48h');
  await expect(page.locator('#notam-date')).toBeHidden();
  await expect(page.locator('.notam-rest > summary').last()).toHaveText('Vis alle: 1 til om flyplass, lys, navigasjon o.l.');
  // Sonen som NOTAM-en nevner ved betegnelsen, er aktivert
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(1);
  await expect(page.locator('path.as-zone.as-m')).toHaveCount(1);
  // Bare NOTAM: sonene og øvingsområdene skjules, og det står tydelig
  await layers.getByRole('button', { name: 'Soner' }).click();
  await layers.getByRole('button', { name: 'Øvingsområder' }).click();
  await expect(layers.getByRole('button', { name: 'Soner' })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('path.as-zone')).toHaveCount(0);
  await expect(page.locator('path.as-ntm')).toHaveCount(2);
  await expect(page.locator('#as-note .as-off')).toHaveText('Du har skjult sonene og øvingsområdene. Det kan være luftrom her som ikke vises.');
  // Trykk i en NOTAM-sirkel viser NOTAM-en med merkelapp
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"]')) e.style.display = 'none'; });
  const b = await page.locator('path.as-ntm').nth(1).boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.7);
  await expect(page.locator('.as-list')).toContainText('1 NOTAM her');
  await expect(page.locator('.as-list .as-tag-notam')).toHaveText('NOTAM');
  await expect(page.locator('.as-list')).toContainText('XX-D901 PRØVEFELT A ACT');
  await expect(page.locator('.as-list a.as-src')).toHaveText('notam.example.invalid');
  // Valget huskes, og sonene kommer tilbake med NOTAM-merket på den aktiverte
  await page.reload();
  await expect(page.locator('#as-layers button[data-layer="zones"]')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#lp-btn').click();
  await page.locator('#as-layers button[data-layer="zones"]').click();
  await page.locator('#as-layers button[data-layer="notam"]').click();
  await page.keyboard.press('Escape');
  await zoomToZones(page);
  await expect(page.locator('path.as-ntm')).toHaveCount(0);
  await expect(page.locator('#as-note .notam-part')).toHaveCount(0);
  await expect(page.locator('#as-note .as-off')).toContainText('øvingsområdene og NOTAM');
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"]')) e.style.display = 'none'; });
  const a = await page.locator('path.as-zone.as-active').boundingBox();
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
  const li = page.locator('.as-list li', { hasText: 'XX-D901 PRØVEFELT A' });
  await expect(li.locator('.as-tag').first()).toHaveText('D');
  await expect(li.locator('.as-tag-notam')).toHaveText('NOTAM');
  await expect(li).toContainText('Aktivert ved NOTAM A0002/26');
  await expect(li.locator('a.as-src')).toHaveText('kilde.example.invalid');
});

// Funnet av eieren (sammenlignet med den offisielle briefingen): en NOTAM ga nye grenser for et fareområde, men vi tegnet
// det gamle omrisset og NOTAM-en som sirkel. Nå tegnes NOTAM med hjørner som område, og sonen får de nye grensene.
test('NOTAM med nye grenser: området tegnes fra teksten, sonen følger det, og fargen sier hva NOTAM-en gjelder', async ({ page, api }) => {
  const zone = { ...api.state.airspace.zones.find((z) => z.id === 'z4'), id: 'z6', name: 'XX-D902 PRØVEFELT B', byNotam: false, poly: [[9.6, 61.0], [9.9, 61.0], [9.9, 61.15], [9.6, 61.15]] };
  const area = [[9.62, 61.0], [9.75, 61.0], [9.75, 61.3], [9.62, 61.3]];
  const chg = { ...api.state.notams.notams[0], id: 'n6', number: 'A0006/26', qcode: 'QRDCH', text: 'CHANGE XXD902 PRØVEFELT B LATERAL LIMITS TO READ ...', circle: { lat: 61.15, lon: 9.7, nm: 9 }, area };
  api.set({ airspace: { ...api.state.airspace, zones: [zone] }, notams: { ...api.state.notams, notams: [chg] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToZones(page);
  // NOTAM-en er tegnet som område (ikke sirkel) i fargen for luftrom
  await expect(page.locator('path.as-ntm.as-ntm-r')).toHaveCount(1);
  await expect(page.locator('.as-ntm-tag.as-ntm-r')).toHaveCount(1);
  const nb = await page.locator('path.as-ntm').boundingBox(), zb = await page.locator('path.as-zone').boundingBox();
  expect(nb.height).toBeGreaterThan(nb.width);
  // Sonen har fått omrisset fra NOTAM-en, ikke det gamle
  expect(Math.abs(zb.width - nb.width)).toBeLessThan(3);
  expect(Math.abs(zb.height - nb.height)).toBeLessThan(3);
  // Trykk i sonen sier at grensene er nye, ikke at den er aktivert
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"]')) e.style.display = 'none'; });
  await page.mouse.click(zb.x + zb.width / 2, zb.y + zb.height * 0.2);
  await expect(page.locator('.as-list')).toContainText('Nye grenser ved NOTAM A0006/26');
  await expect(page.locator('.as-list')).not.toContainText('Aktivert ved NOTAM');
});

// Uavhengig gjennomgang 27.12. (F03): en aktivering for i morgen markerte sonen som aktiv nå, og en NOTAM med tidsplan
// ble kalt «Aktiv nå» utenfor tidene. Lista, kartet og infoboksen bruker nå samme tidsvurdering (public/notamtime.js).
test('NOTAM: kart, liste og infoboks er enige om når en aktivering gjelder', async ({ page, api }) => {
  const iso = (t) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
  const base = api.state.notams.notams.find((n) => n.id === 'n2');
  const tomorrow = { ...base, starts: iso(Date.now() + 30 * 3600e3), ends: iso(Date.now() + 40 * 3600e3) };
  const zones = api.state.airspace.zones.filter((z) => z.id === 'z4');
  api.set({ airspace: { ...api.state.airspace, zones }, notams: { ...api.state.notams, notams: [tomorrow] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToZones(page);
  await page.locator('#lp-btn').click();
  // Neste 48 timer: står i lista uten «Aktiv nå», og sonen er ikke markert som aktiv
  await expect(page.locator('.notam-list > summary')).toContainText('1 NOTAM');
  await expect(page.locator('.notam-list .as-tag-now')).toHaveCount(0);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(0);
  // «Nå»: ikke i lista, og heller ikke på kartet
  await page.locator('#notam-when').selectOption('now');
  await expect(page.locator('path.as-ntm')).toHaveCount(0);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(0);
  await page.locator('#notam-when').selectOption('48h');
  await page.keyboard.press('Escape');
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"], path.as-ntm')) e.style.display = 'none'; });
  await expect(page.locator('path.as-zone')).toBeVisible();
  // Kartet kan fortsatt bevege seg etter zoom og panelet: vent til omrisset står stille før trykket
  await expect.poll(async () => { const a = await page.locator('path.as-zone').boundingBox(); await page.waitForTimeout(150); const b = await page.locator('path.as-zone').boundingBox(); return !!a && !!b && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1; }).toBe(true);
  const zb = await page.locator('path.as-zone').boundingBox();
  await page.mouse.click(zb.x + zb.width / 2, zb.y + zb.height / 2);
  const li = page.locator('.as-list li:not(.notam)', { hasText: 'XX-D901 PRØVEFELT A' });
  await expect(li).toContainText('Aktiveres ved NOTAM A0002/26 fra');
  // NOTAM-en i samme punkt står uten «Aktiv nå»
  await expect(page.locator('.as-list li.notam .as-tag-now')).toHaveCount(0);
  await expect(li).not.toContainText('Aktivert ved NOTAM');

  // Tidsplan som ikke kan leses sikkert (ukedager): gjelder hele perioden, merket «Sjekk tidsplanen»
  api.set({ notams: { ...api.state.notams, notams: [{ ...base, schedule: 'MON-FRI 0800-1600' }] } });
  await page.reload();
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToZones(page);
  await page.locator('#lp-btn').click();
  await expect(page.locator('.notam-list .as-tag-check')).toHaveText('Sjekk tidsplanen');
  await expect(page.locator('.notam-list .as-tag-now')).toHaveCount(0);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(1);
});

// Uavhengig gjennomgang 28.12. (F06): kartet tegnet ikke på nytt når en aktivering begynte, så lenge utsnittet og det
// som var hentet, var det samme. Nå tegnes det på nytt når tiden endrer hva som gjelder, uten å hente.
test('NOTAM: en aktivering som begynner mens kartet står i ro, markerer sonen uten ny henting', async ({ page, api }) => {
  const t0 = Date.UTC(2026, 6, 15, 11, 58);
  await page.clock.install({ time: t0 });
  const base = api.state.notams.notams.find((n) => n.id === 'n2');
  const day = new Date(t0).toISOString().slice(0, 10);
  const act = { ...base, starts: `${day}T06:00:00Z`, ends: `${day}T20:00:00Z`, schedule: '1200-1600' };
  const zones = api.state.airspace.zones.filter((z) => z.id === 'z4');
  api.set({ airspace: { ...api.state.airspace, zones }, notams: { ...api.state.notams, notams: [act] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page, { clock: true });
  await expect(page.locator('path.as-zone')).toHaveCount(1);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(0);
  // Det større området hentes i bakgrunnen etter at sonen er tegnet: tell først når det kallet er gjort
  await airspaceWideDone(page, api, { clock: true });
  await page.clock.runFor(1000);
  const asked = api.state.airspaceAsked.length;
  // Kl. 12.01 UTC: aktiveringen har begynt, og kartet viser det uten at noe hentes på nytt
  await page.clock.runFor(3.5 * 60e3);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(1);
  expect(api.state.airspaceAsked.length).toBe(asked);
  // Kl. 16.01: over igjen. Hopp fram i tid i stedet for å kjøre fire timer med tidtakere (hver halve minutt hentes
  // stasjonene på nytt, og det tok over 20 sekunder på en treg maskin), så la tidtakeren for ny tegning gå én gang.
  await page.clock.fastForward(4 * 3600e3);
  await page.clock.runFor(31e3);
  await expect(page.locator('path.as-zone.as-active')).toHaveCount(0);
});

// Funnet av eieren: på stor skjerm ble bare midten av kartet vist. Nå hentes hele utsnittet, og et større område i bakgrunnen.
test('luftrommet dekker hele utsnittet på stor skjerm, og mer hentes i bakgrunnen', async ({ page, api }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page);
  await expect(page.locator('path.as-zone')).toHaveCount(5);
  const view = await page.evaluate(() => { const r = document.querySelector('#map').getBoundingClientRect(); return r.width; });
  expect(view).toBeGreaterThan(1500);
  // Hvert trykk på zoom kan starte et nytt par kall (først utsnittet, så et større i bakgrunnen). Vent til det siste
  // kallet er det større, så paret under er fra samme zoomnivå og ikke det store fra forrige nivå og det første fra neste.
  const pair = () => api.state.airspaceAsked.slice(-2).map((k) => k.split(',').map(Number));
  // Kartet kan få full bredde først etter det første kallet (et smalt utsnitt på 8 grader). Da hentes det på nytt når
  // størrelsen endres, så vent på paret der også det første kallet dekker den store skjermen.
  // Feiler den, står kallene i meldingen, så årsaken kan leses av loggen i CI
  await expect(() => {
    const p = pair();
    expect(p.length === 2 && p[0][2] - p[0][0] > 8 && p[1][2] - p[1][0] > p[0][2] - p[0][0], `kallene: ${JSON.stringify(api.state.airspaceAsked)}`).toBe(true);
  }).toPass({ timeout: 10000 });
  // Det første kallet dekker hele bredden, ikke bare 8 grader rundt midten, og det neste er større
  const [first, wide] = pair();
  expect(first[2] - first[0]).toBeGreaterThan(8);
  expect(wide[2] - wide[0]).toBeGreaterThan(first[2] - first[0]);
  expect(wide[0]).toBeLessThan(first[0]);
  await expect(page.locator('#as-note')).not.toContainText('svært stort');
  // Flyttes kartet litt, hentes ingenting på nytt (når det store området er kommet)
  await page.waitForTimeout(500);
  const n = api.state.airspaceAsked.length;
  await page.locator('#map').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(700);
  expect(api.state.airspaceAsked.length).toBe(n);
  await expect(page.locator('path.as-zone')).toHaveCount(5);
});

// Codex-vurderingen 30.12. (F02): lyktes utsnittet og feilet det større området i bakgrunnen, ble kartet stående med det
// første svaret så lenge det sto i ro. Nå hentes det på nytt etter 10 minutter, og feiler det, vises det forrige med
// tidspunktet det ble hentet.
test('luftrommet fornyes når kartet står i ro, også etter at det større området feilet', async ({ page, api }) => {
  await page.clock.install({ time: Date.UTC(2026, 6, 15, 10, 0) });
  // Bare kallet for det større området feiler: det dekker kallet før
  const wider = (asked) => {
    const a = asked.slice(-2).map((k) => k.split(',').map(Number));
    return a.length === 2 && a[1][0] < a[0][0] && a[1][2] > a[0][2];
  };
  api.set({ airspaceDown: wider });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page, { clock: true });
  await airspaceWideDone(page, api, { clock: true });
  await expect(page.locator('path.as-zone').first()).toBeAttached();
  // Klokka flyttes i små steg (5 s) til notatet viser det som ventes, med litt ekte tid mellom stegene så svaret
  // rekker fram: et stort hopp mens et kall går, utløser tidsavbruddet i get() (12 s) og ser ut som en feil hos tjenesten
  const note = page.locator('#as-note');
  const until = async (ok, max) => {
    for (let t = 0; t < max && !(await ok()); t += 5e3) {
      await page.clock.runFor(5e3);
      await page.waitForTimeout(150);
    }
  };
  const n = api.state.airspaceAsked.length;
  await page.clock.runFor(8 * 60e3);
  expect(api.state.airspaceAsked.length).toBe(n);
  await until(async () => api.state.airspaceAsked.length > n && /Oppdatert kl\./.test(await note.textContent()), 3 * 60e3);
  expect(api.state.airspaceAsked.length).toBeGreaterThan(n);
  await expect(note).toContainText('Oppdatert kl.');
  // Feiler tjenesten helt, står det som er tegnet, med tidspunktet, og det prøves igjen
  api.set({ airspaceDown: true });
  await until(async () => /Kunne ikke oppdatere nå/.test(await note.textContent()), 11 * 60e3);
  await expect(note).toContainText('Kunne ikke oppdatere nå');
  await expect(page.locator('path.as-zone').first()).toBeAttached();
  api.set({ airspaceDown: false });
  await until(async () => !/Kunne ikke oppdatere/.test(await note.textContent()), 2 * 60e3);
  await expect(note).not.toContainText('Kunne ikke oppdatere');
  await expect(page.locator('#as-note')).toContainText('Oppdatert kl.');
});

test('luftrommet mangler: siden sier at det mangler, aldri at det ikke finnes noe', async ({ page, api }) => {
  api.set({ airspace: { at: null, stale: false, missing: true, coverage: 'unknown', truncated: false, old: false, credit: null, control_credit: null, notice: null, zones: [] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page);
  await expect(page.locator('#as-note .as-note-text')).toHaveText('Luftrommet mangler nå: tjenesten svarer ikke. AIP og NOTAM gjelder.');
});

test('NOTAM mangler eller er gamle: siden sier det, aldri at det ikke finnes noen', async ({ page, api }) => {
  api.set({ notams: { available: false, missing: false, reason: 'NOTAM vises ikke ennå', updated_at: null, stale: true, credit: null, notice: null, truncated: false, notams: [] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page);
  await expect(page.locator('.notam-part')).toContainText('NOTAM vises ikke her ennå.');
  await expect(page.locator('.notam-part')).toContainText('Sjekk alltid offisielle NOTAM før flyging.');
  await expect(page.locator('.notam-part')).not.toContainText('ingen NOTAM');
  api.set({ notams: { ...api.state.notams, available: true, stale: true, updated_at: '2026-12-26T10:00:00Z', notams: [] } });
  // Det som er hentet, huskes i 10 minutter, så siden lastes på nytt
  await page.reload();
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page);
  await expect(page.locator('.notam-part')).toContainText(/NOTAM kan være utdatert \(oppdatert kl\. \d\d:\d\d\)\./);
  await expect(page.locator('.notam-part')).toContainText('Fant ingen NOTAM i utsnittet i våre data, men de kan mangle.');
});

// Funn fra en uavhengig gjennomgang: ukjent dekning så ut som «ingen soner», og et område som feilet ble ikke spurt
// om igjen.
test('luftrommet: ukjent dekning sies fra om, og et område som feilet, spørres om igjen', async ({ page, api }) => {
  api.set({ airspace: { ...api.state.airspace, coverage: 'unknown', zones: [] } });
  await page.addInitScript(() => localStorage.setItem('wx.airspace', 'true'));
  // Tjenesten er nede til testen slipper den opp. Bare den første forespørselen feilet før, og hentingen av det større
  // området i bakgrunnen kunne da komme før eller etter den, så meldingen avhang av rekkefølgen.
  let down = true;
  await page.route('**/api/v1/airspace?*', (r) => (down ? r.fulfill({ status: 503, json: { error: 'nede' } }) : r.fallback()));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await zoomToAirspace(page);
  await expect(page.locator('#as-note')).toContainText('Luftrommet mangler nå');
  // Tjenesten er tilbake: samme utsnitt igjen etter at kartet er flyttet litt fram og tilbake spørres på nytt
  down = false;
  await zoomStep(page, -1);
  await zoomStep(page, 1);
  await expect(page.locator('#as-note')).toContainText('Dekningen er ukjent her, så soner kan mangle.');
});

test('webkamera: knappen ved stjerna viser bildene rett under raden, sveipbare, og stasjonssiden har dem åpne', async ({ page, api }) => {
  await page.goto('/');
  const btn = page.locator('li.row[data-id="testfjell"] .cam-btn, article[data-id="testfjell"] .cam-btn').first();
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-id="off-1"] .cam-btn')).toHaveCount(0);
  expect(api.state.camImages).toEqual([]);
  // Ett trykk: bildene under, med tid fra kilden og kreditering. Et nytt trykk lukker.
  await btn.click();
  const strip = page.locator('[data-id="testfjell"] > .cam-inline').first();
  await expect(strip.locator('.cam-shot')).toHaveCount(2);
  await expect(strip.locator('img.cam-img').first()).toHaveJSProperty('complete', true);
  expect(await strip.locator('img.cam-img').first().getAttribute('src')).toMatch(/^blob:/);
  await expect(strip.locator('.cam-when').first()).toContainText(/kl\. \d\d:\d\d \(7 min siden\)/);
  await expect(strip).toContainText('Foto: Testkameraeieren');
  expect([...new Set(api.state.camImages)].sort()).toEqual(['kam-a', 'kam-b']);
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await btn.click();
  await expect(page.locator('[data-id="testfjell"] > .cam-inline')).toHaveCount(0);
  // Stasjonssiden: åpne, bildene brukes igjen fra minnet, og et trykk åpner bildet stort
  const n = api.state.camImages.length;
  await page.goto('/#/stasjon/testfjell');
  const big = page.locator('.cam-strip .cam-inline.big');
  await expect(big.locator('.cam-shot')).toHaveCount(2);
  await expect(big.locator('a.cam-near')).toHaveAttribute('href', 'https://kamerakart.example.invalid/?61.2,9.5,11');
  await big.locator('.cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  await expect(dlg.locator('img.cam-img')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  expect(api.state.camImages.length).toBe(n, 'bildene brukes igjen fra minnet, også når det åpnes stort');
  // Kameraer som bare lenker: rader til kilden i ny fane, ingen bilder hentes
  const before = api.state.camImages.length;
  await page.goto('/#/stasjon/privat-1');
  const rows = page.locator('.cam-strip a.cam-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute('href', 'http://privatkamera.example.invalid/side');
  await expect(rows.first()).toHaveAttribute('target', '_blank');
  await expect(page.locator('.cam-strip')).toContainText('Bildene vises hos kilden');
  expect(api.state.camImages.length).toBe(before);
});

test('webkamera: tidslinja i det store bildet spoler, blar og spiller av bildene siste døgn', async ({ page, api }) => {
  await page.goto('/#/stasjon/testfjell');
  const big = page.locator('.cam-strip .cam-inline.big');
  await expect(big.locator('.cam-shot').first().locator('.cam-tl-tag')).toHaveText('◷ 24 t');
  await expect(big.locator('.cam-shot').nth(1).locator('.cam-tl-tag')).toHaveCount(0);
  expect(api.state.camShots).toEqual([]);
  await big.locator('.cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  const range = dlg.locator('input.cam-range');
  await expect(range).toBeEnabled();
  await expect(range).toHaveAttribute('max', '3');
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  const live = await dlg.locator('img.cam-img').getAttribute('src');
  // Forrige: det nyeste lagrede bildet, med klokkeslett
  await dlg.getByRole('button', { name: 'Forrige bilde' }).click();
  // Rett etter midnatt er det nyeste bildet fra i går, og da står «i går» foran klokkeslettet
  await expect(dlg.locator('.cam-tl-when')).toHaveText(/^(i går )?kl\. \d\d:\d\d/);
  await expect.poll(() => dlg.locator('img.cam-img').getAttribute('src')).not.toBe(live);
  expect(api.state.camShots.length).toBeGreaterThan(0);
  // Glidebryteren med tastatur helt til starten, så avspilling fram til nå
  await range.focus();
  await page.keyboard.press('Home');
  await expect(range).toHaveValue('0');
  await expect(dlg.getByRole('button', { name: 'Forrige bilde' })).toBeDisabled();
  await dlg.getByRole('button', { name: 'Spill av' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå', { timeout: 5000 });
  await expect(dlg.getByRole('button', { name: 'Spill av' })).toBeVisible();
  expect(await dlg.locator('img.cam-img').getAttribute('src')).toBe(live);
  expect(new Set(api.state.camShots).size).toBe(3);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
});

test('webkamera: kameraene på samme sted byttes i det store bildet, og tidspunktet i tidslinja beholdes', async ({ page, api }) => {
  // Begge kameraene har lagring her
  const cams = api.state.list.find((x) => x.id === 'testfjell').cameras;
  Object.assign(cams[1], { shots: '/api/v1/cameras/kam-b/shots', archive_h: 24 });
  await page.goto('/#/stasjon/testfjell');
  await page.locator('.cam-strip .cam-inline.big .cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  const sw = dlg.getByRole('group', { name: 'Bytt kamera' });
  await expect(sw.getByRole('button')).toHaveText(['Vest', 'Øst']);
  await expect(sw.getByRole('button', { name: 'Vest' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg.locator('input.cam-range')).toBeEnabled();
  // Ett bilde tilbake (det nyeste lagrede), så bytt kamera: samme klokkeslett i det andre kameraet
  await dlg.getByRole('button', { name: 'Forrige bilde' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText(/kl\. \d\d:\d\d$/);
  const t = await dlg.locator('.cam-tl-when').textContent();
  await sw.getByRole('button', { name: 'Øst' }).click();
  await expect(sw.getByRole('button', { name: 'Øst' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dlg.locator('figcaption .cam-name')).toHaveText('Mot øst');
  await expect(dlg.locator('.cam-tl-when')).toHaveText(t);
  await expect(dlg.locator('input.cam-range')).toHaveValue('2');
  expect(api.state.camShots.length).toBeGreaterThan(0);
  // Bare én tidslinje om gangen, og arket er fortsatt åpent
  await expect(dlg.locator('.cam-tl')).toHaveCount(1);
  // Tilbake til nå i det andre kameraet, og så bytte: da vises bildet nå
  await dlg.getByRole('button', { name: 'Neste bilde' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  await sw.getByRole('button', { name: 'Vest' }).click();
  await expect(dlg.locator('figcaption .cam-name')).toHaveText('Mot vest');
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
});

test('webkamera: det store bildet blir bredere på stor skjerm', async ({ page, api }) => {
  expect(api.state).toBeTruthy();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/#/stasjon/testfjell');
  await page.locator('.cam-strip .cam-shot').first().click();
  await expect(page.locator('dialog.cam-dialog input.cam-range')).toBeEnabled();
  const box = await page.locator('dialog.cam-dialog').boundingBox();
  expect(box.width).toBeGreaterThan(1300);
  expect(box.width).toBeLessThanOrEqual(1600);
  expect(box.height).toBeLessThanOrEqual(1080);
});

test('webkamera: et kamera som hører til et annet sted, står som «I nærheten» med avstanden', async ({ page, api }) => {
  api.state.list.find((x) => x.id === 'off-1').cameras = [
    { id: 'kam-b', name: 'Mot øst', mode: 'image', image: '/api/v1/cameras/kam-b/image', page_url: null, credit: 'Testkameraeieren', credit_url: null, refresh_s: 600, near_m: 4700 },
  ];
  await page.goto('/#/stasjon/off-1');
  await expect(page.locator('.cam-strip-h')).toHaveText('Webkamera i nærheten');
  await expect(page.locator('.cam-strip .cam-near-tag')).toHaveText('I nærheten · 4,7 km');
  await page.locator('.cam-strip .cam-shot').first().click();
  await expect(page.locator('dialog.cam-dialog figcaption .cam-near-tag')).toHaveText('I nærheten · 4,7 km');
  // Ved stasjonens egne kameraer står det ikke
  await page.keyboard.press('Escape');
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('.cam-strip-h')).toHaveText('Webkameraer');
  await expect(page.locator('.cam-strip .cam-near-tag')).toHaveCount(0);
});

test('webkamera: et lagret bilde som mangler, gir en tydelig feil og lar det forrige bildet stå uten ny tid', async ({ page, api }) => {
  api.state.shotFail = true;
  await page.goto('/#/stasjon/testfjell');
  await page.locator('.cam-strip .cam-inline.big .cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  await expect(dlg.locator('input.cam-range')).toBeEnabled();
  const live = await dlg.locator('img.cam-img').getAttribute('src');
  const liveWhen = await dlg.locator('figcaption .cam-when').textContent();
  await dlg.getByRole('button', { name: 'Forrige bilde' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText(/fikk ikke hentet bildet$/);
  await expect(dlg.locator('.cam-frame')).toHaveClass(/stale/);
  expect(await dlg.locator('img.cam-img').getAttribute('src')).toBe(live);
  expect(await dlg.locator('figcaption .cam-when').textContent()).toBe(liveWhen);
  // Tilbake til nå: alt som før
  await dlg.getByRole('button', { name: 'Neste bilde' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  await expect(dlg.locator('.cam-frame')).not.toHaveClass(/stale/);
});

test('webkamera: ingen vannrett rulling, ett bilde om gangen på mobil med knapper for retningene, alle side om side på PC', async ({ page, api }) => {
  const noSideScroll = () => page.evaluate(() => [...document.querySelectorAll('.cam-inline, .cam-track')].every((e) => e.scrollWidth <= e.clientWidth + 1));
  await page.goto('/#/stasjon/testfjell');
  const strip = page.locator('.cam-strip .cam-inline.big');
  await expect(strip.locator('.cam-shot')).toHaveCount(2);
  await expect(strip.locator('.cam-shot').first()).toBeVisible();
  await expect(strip.locator('.cam-shot').nth(1)).toBeHidden();
  const pick = strip.locator('.cam-pick-btn');
  await expect(pick).toHaveText(['Vest', 'Øst']);
  await pick.nth(1).click();
  await expect(strip.locator('.cam-shot').nth(1)).toBeVisible();
  await expect(strip.locator('.cam-shot').first()).toBeHidden();
  await expect(pick.nth(1)).toHaveAttribute('aria-pressed', 'true');
  expect(await noSideScroll()).toBe(true);
  // Valget huskes når siden tegnes på nytt (uten ny lasting)
  await page.evaluate(() => { location.hash = '#/'; });
  await page.evaluate(() => { location.hash = '#/stasjon/testfjell'; });
  await expect(page.locator('.cam-strip .cam-inline.big .cam-shot').nth(1)).toBeVisible();
  // Under raden i lista
  const btn = page.locator('li.row[data-id="testfjell"] .cam-btn, article[data-id="testfjell"] .cam-btn').first();
  await page.goto('/');
  await btn.click();
  expect(await noSideScroll()).toBe(true);
  // Bred skjerm: begge ved siden av hverandre, uten knapper
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#/stasjon/testfjell');
  const wide = page.locator('.cam-strip .cam-inline.big');
  await expect(wide.locator('.cam-shot').nth(0)).toBeVisible();
  await expect(wide.locator('.cam-shot').nth(1)).toBeVisible();
  await expect(wide.locator('.cam-pick')).toBeHidden();
  const [a, b] = await wide.locator('.cam-shot').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(Math.abs(a - b)).toBeLessThan(2);
  expect(await noSideScroll()).toBe(true);
});

test('webkamera: med 30 dagers lagring kan perioden byttes mellom 24 t, 7 d og 30 d', async ({ page, api }) => {
  api.state.longShots = true;
  await page.goto('/#/stasjon/testfjell');
  await page.locator('.cam-strip .cam-inline.big .cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  const range = dlg.locator('input.cam-range');
  await expect(range).toHaveAttribute('max', '3');
  const chips = dlg.locator('.cam-tl-chip');
  await expect(chips).toHaveText(['24 t', '7 d', '30 d']);
  await expect(chips.first()).toHaveAttribute('aria-pressed', 'true');
  await chips.nth(1).click();
  await expect(range).toHaveAttribute('max', '4');
  await chips.nth(2).click();
  await expect(range).toHaveAttribute('max', '5');
  await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await range.focus();
  await page.keyboard.press('Home');
  await expect(dlg.locator('.cam-tl-when')).toHaveText(/^\d+\.\d+\. kl\. \d\d:\d\d$/);
});

test('webkamera: bildene hentes relativt, så siden virker under en sti (som /vaeret/)', async ({ page, api }) => {
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('.cam-strip img.cam-img').first()).toHaveJSProperty('complete', true);
  const r = await page.evaluate(async () => {
    const { apiPath } = await import('/camera.js');
    return [apiPath('/api/v1/cameras/k/image'), new URL(apiPath('/api/v1/cameras/k/image'), 'https://example.invalid/vaeret/').pathname, apiPath('https://x.example.invalid/a')];
  });
  expect(r).toEqual(['api/v1/cameras/k/image', '/vaeret/api/v1/cameras/k/image', 'https://x.example.invalid/a']);
  const used = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((p) => p.includes('/cameras/')));
  expect(used.length).toBeGreaterThan(0);
});

test('webkamera: tiden i tidslinja sier i dag, i går eller dato', async ({ page, api }) => {
  await page.goto('/');
  const r = await page.evaluate(async () => {
    const { shotTime } = await import('/camera.js');
    const now = new Date(2026, 0, 10, 12, 0).getTime();
    return [shotTime(now - 3600e3, now), shotTime(now - 20 * 3600e3, now), shotTime(now - 3 * 86400e3, now)];
  });
  expect(r[0]).toMatch(/^kl\. 11:00$/);
  expect(r[1]).toMatch(/^i går kl\. 16:00$/);
  expect(r[2]).toMatch(/^7\.1\. kl\. 12:00$/);
});

test('webkamera: uten egne kameraer bare lenken til kamerakartet, og ingenting når det ikke er satt opp', async ({ page, api }) => {
  await page.goto('/#/stasjon/off-1');
  await expect(page.locator('.detail-card .cam-btn')).toHaveCount(0);
  await expect(page.locator('.cam-only-near a.cam-near')).toBeVisible();
  api.set({ cameraMap: { enabled: false } });
  await page.reload();
  await expect(page.locator('.detail-card .card')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('.cam-only-near')).toHaveCount(0);
});

test('Konto svarer ikke: siden sier at innloggingen ikke kan sjekkes, med «Prøv igjen», ikke at brukeren mangler tilgang', async ({ page, api }) => {
  const down = { status: 503, json: { error: 'Får ikke sjekket innloggingen akkurat nå. Prøv igjen om litt', code: 'access_unavailable' } };
  await page.route('**/api/me', (r) => r.fulfill(down));
  await page.route('**/api/v1/stations*', (r) => r.fulfill(down));
  await page.goto('/');
  await expect(page.locator('body')).toContainText('Får ikke sjekket innloggingen akkurat nå');
  // Samme tekst og «Prøv igjen» som på I dag og i Konto (docs/like-funksjoner.md i account)
  await expect(page.locator('#offline').getByRole('button', { name: 'Prøv igjen' })).toBeVisible();
  await expect(page.locator('#login-denied')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('hn_ingen_tilgang'))).toBeNull();
});

test('land, region og fylke kan velges, kommune og stasjonsnummer kan søkes på, og nummeret står i adressen', async ({ page, api }) => {
  const list = api.state.list.map((s) => (s.id === 'testfjell'
    ? { ...s, number: 10001, source_station_id: '820', county: 'Testfylke', municipality: 'Testkommune', locality: 'Testbygda' } : s));
  api.set({ list });
  await page.goto('/#/liste');
  const country = page.locator('#country');
  await expect(country.getByRole('button', { name: /Sverige/ })).toBeVisible();
  await country.getByRole('button', { name: /Sverige/ }).click();
  await expect(page.locator('#groups')).toContainText('Gränsfjäll');
  await expect(page.locator('#groups')).not.toContainText('Testfjellet');
  await country.getByRole('button', { name: 'Alle land' }).click();
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await page.reload();
  await expect(country.getByRole('button', { name: 'Alle land' })).toHaveAttribute('aria-pressed', 'true');
  // Region og fylke i filteret
  await page.locator('#filter-btn').click();
  await expect(page.locator('#filters')).toContainText('Region');
  await page.locator('#filters').getByRole('button', { name: /Testfylke/ }).click();
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await expect(page.locator('#groups')).not.toContainText('Feilfjellet');
  await page.locator('#filters').getByRole('button', { name: 'Nullstill filteret' }).click();
  // Søk på kommune og ID
  await page.locator('#search').fill('testkommune');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await page.locator('#search').fill('10001');
  await expect(page.locator('#groups')).toContainText('Testfjellet');
  await page.locator('#groups').getByRole('link', { name: /Testfjellet/ }).first().click();
  await expect(page).toHaveURL(/#\/stasjon\/10001$/);
  await expect(page.locator('#detail')).toContainText('Stasjon 10001');
  await expect(page.locator('#detail')).toContainText('Kildens id 820');
  await expect(page.locator('#detail')).not.toContainText('testfjell');
  await expect(page.locator('#detail')).toContainText('Testbygda, Testkommune, Testfylke');
  // Gamle lenker med id virker fortsatt
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#detail h1')).toHaveText('Testfjellet');
});

test('kartet: feilstripen skyver ikke knappene ut av bildet, og krediteringen er én linje', async ({ page, api }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/kart');
  await expect(page.locator('.leaflet-container')).toBeVisible();
  const credit = page.locator('.map-credit');
  await expect(credit).toContainText('© Testkart');
  // Én linje: ikke en løs © og ikke lenkene under hverandre
  expect((await credit.boundingBox()).height).toBeLessThan(26);
  await expect(credit.locator('.mc-btn')).toHaveText('Kilder');
  expect(await credit.locator('.mc-list').innerText()).toBe('© Testkart · © Reservekart');
  api.set({ stationsFail: true });
  await page.locator('#refresh').click();
  await expect(page.locator('#offline')).toContainText('(500)');
  await expect(page.locator('#offline')).toContainText('Feilkode: ab12cd34');
  // Kartet krymper med stripen: ingen rulling, og knappene nederst er inne i bildet
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  const mode = await page.locator('#map-mode').boundingBox();
  expect(mode.y + mode.height).toBeLessThanOrEqual(800);
  const box = await credit.boundingBox();
  expect(box.y + box.height).toBeLessThanOrEqual(800);
});

test('kartet på mobil: bare «Kilder» nede til høyre, og panelet har kartet og lenken til alle kildene', async ({ page, api }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/kart');
  const btn = page.locator('.map-credit .mc-btn');
  await expect(btn).toHaveText('Kilder');
  await expect(page.locator('.map-credit .mc-list')).toBeHidden();
  await btn.click();
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('#mc-panel');
  await expect(panel).toContainText('Kart Testkart · Reservekart');
  await expect(panel.locator('a').first()).toHaveAttribute('href', 'https://kart.example.invalid/');
  await expect(panel.locator('.mc-all')).toHaveAttribute('href', '#/kilder');
  // Trykk utenfor lukker panelet
  await page.locator('#map').click({ position: { x: 100, y: 300 } });
  await expect(panel).toBeHidden();
});

test('lag og filtre: valgene ligger i ett panel, linja med antall forsvinner av seg selv, men blir stående når kartet er tomt', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk')).toHaveCount(5);
  // Bare knappen står på kartet; valgene er i panelet
  await expect(page.locator('#map-src')).toBeHidden();
  await expect(page.locator('#lp-count')).toBeHidden();
  await page.locator('#lp-btn').click();
  await expect(page.locator('#lp-box')).toBeVisible();
  const src = page.locator('#map-src .chip-btn');
  const n = await src.count();
  expect(n).toBeGreaterThan(1);
  await src.nth(0).click();
  await expect(page.locator('#lp-count')).toHaveText('1');
  await page.keyboard.press('Escape');
  await expect(page.locator('#lp-box')).toBeHidden();
  await expect(page.locator('#lp-on')).toContainText('Skjult');
  // Linja kommer når filteret endres, og forsvinner etter noen sekunder
  await expect(page.locator('#map-filter')).toBeVisible();
  await expect(page.locator('#map-filter')).toBeHidden({ timeout: 8000 });
  // Skjules alle kildene, blir linja stående, så kartet ikke ser ut som en feil
  await page.locator('#lp-btn').click();
  for (let i = 1; i < n; i++) if ((await src.nth(i).getAttribute('aria-pressed')) === 'true') await src.nth(i).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mk')).toHaveCount(0);
  await page.waitForTimeout(5600);
  await expect(page.locator('#map-filter')).toContainText('Ingen stasjoner vises');
  // Ett trykk på merket viser alt igjen
  await page.locator('#lp-on .lp-pill').first().click();
  await expect(page.locator('.mk')).toHaveCount(5);
  await expect(page.locator('#lp-count')).toBeHidden();
});

test('to målere på samme sted: begge finnes i søket, og den andre kan få stjerne også når den første er favoritt', async ({ page, api }) => {
  const base = { ...api.state.list[0], kind: 'private', source: null, credit: null, credit_url: null, place: 'sted-9', cameras: [] };
  api.set({ list: [...api.state.list, { ...base, id: 'privat-7', name: 'Toppmast (nord)', sensor: 'ultrasonic' }, { ...base, id: 'privat-8', name: 'Toppmast (sør)', sensor: 'cup' }] });
  await page.goto('/');
  await page.locator('#search').fill('Toppmast');
  const hits = page.locator('#groups .place-group .row');
  await expect(hits).toHaveCount(2);
  await page.getByRole('button', { name: 'Legg Toppmast (nord) til favoritter' }).first().click();
  await page.locator('#search').fill('');
  // Stedet står nå i et kort øverst, og vises ikke igjen lenger ned: den andre måleren har egen stjerne i kortet
  const other = page.locator('.also-line').filter({ hasText: 'sør' }).getByRole('button', { name: 'Legg Toppmast (sør) til favoritter' });
  await expect(other.first()).toBeVisible();
  await other.first().click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wx.favorites')))).toEqual(expect.arrayContaining(['privat-7', 'privat-8']));
});

test('kartet: favorittene vises selv når kildene er skjult, det står, og de kan skjules også', async ({ page, api }) => {
  await page.addInitScript(() => localStorage.setItem('wx.favorites', JSON.stringify(['testfjell'])));
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#lp-btn').click();
  const src = page.locator('#map-src .chip-btn');
  await expect(src.first()).toContainText('Favoritter');
  // Skjul alle kildene: favoritten står igjen, og linja sier det og blir stående
  const n = await src.count();
  for (let i = 1; i < n; i++) if ((await src.nth(i).getAttribute('aria-pressed')) === 'true' && !/Vei/.test(await src.nth(i).innerText())) await src.nth(i).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mk')).toHaveCount(1);
  await page.waitForTimeout(5600);
  await expect(page.locator('#map-filter')).toContainText('Bare favorittene vises (1)');
  // Favorittene kan også skjules
  await page.locator('#lp-btn').click();
  await src.first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.mk')).toHaveCount(0);
  await expect(page.locator('#lp-on')).toContainText('Uten favoritter');
  await expect(page.locator('#map-filter')).toContainText('Ingen stasjoner vises');
});

test('kartet er mørkt i mørk visning og som før i lys, og kilden sier at fargene er snudd', async ({ page, api }) => {
  await page.goto('/#/kart');
  const tiles = page.locator('.leaflet-tile-pane > .topo-tiles');
  await expect(tiles).toHaveCount(1);
  await expect.poll(() => tiles.evaluate((e) => getComputedStyle(e).filter)).toContain('invert(1)');
  // Termikklaget og markørene ligger utenfor bakgrunnskartet og får ikke filteret
  await expect(page.locator('.leaflet-tile-pane > .ov-layer')).toHaveCount(0);
  await page.locator('.map-credit .mc-btn').click();
  await expect(page.locator('#mc-panel .mc-dark')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('header.top:not(.pub-top) .mode').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => tiles.evaluate((e) => getComputedStyle(e).filter)).toBe('none');
  await page.locator('.map-credit .mc-btn').click();
  await expect(page.locator('#mc-panel .mc-dark')).toBeHidden();
});

test('fellespakken: svarer ikke Konto, står Værets eget toppfelt igjen med Liste, Kart og oppdater', async ({ page, api }) => {
  await page.route('**/api/produkt/v1/meny', (r) => r.fulfill({ json: { v: 1, items: [{ id: 'stasjoner', label: 'Stasjoner', href: '#/liste' }] } }));
  await page.goto('/');
  await expect(page.locator('#overview')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('body.hn-shell')).toHaveCount(0);
  await expect(page.locator('header[data-hn-top].top a[data-view="list"]')).toHaveCount(1);
  await expect(page.locator('header[data-hn-top] #refresh')).toHaveCount(1);
  await expect(page.locator('.nav.views')).toHaveCount(0);
  await expect(page.locator('.page-head')).toHaveCount(0);
  await expect(page.locator('#overview > h1.visually-hidden')).toHaveCount(1);
});

test('stasjonssiden: startstedet innen 5 km står øverst med lenke til stedssiden i Flylogg', async ({ page, api }) => {
  await page.route('**/api/v1/stations/testfjell/takeoffs', (r) => r.fulfill({ json: { available: true, km: 0.5, takeoffs: [{ id: 'teststart', name: 'Teststarten', elevation_m: 640, distance_km: 0.4 }], nearby_km: 5, nearby: [{ id: 'nabostart', name: 'Nabostarten', elevation_m: 300, distance_km: 2.4 }] } }));
  await page.route('**/api/v1/stations/feilstasjon/takeoffs', (r) => r.fulfill({ status: 503, json: { error: 'nede' } }));
  await page.goto('/#/stasjon/testfjell');
  const a = page.locator('#takeoffs a.takeoff');
  await expect(a).toHaveCount(1);
  await expect(a).toContainText('Teststarten');
  await expect(a).toContainText('400 m · 640 moh');
  await expect(a).toHaveAttribute('href', /\/#\/flysted\/teststart\?fane=info$/);
  // Står på startstedet og startsteder i nærheten er to adskilte linjer
  await expect(page.locator('#takeoffs .takeoffs-on')).toContainText('Står på startstedet');
  const near = page.locator('#takeoffs .takeoffs-near a');
  await expect(near).toHaveText('Nabostarten (2,4 km)');
  await expect(page.locator('#takeoffs .takeoffs-near')).toContainText('Andre startsteder i nærheten');
  // Svarer ikke Flylogg, vises ingenting
  await page.goto('/#/stasjon/feilstasjon');
  await expect(page.locator('#takeoffs')).toBeHidden();
});

test('dager som kan klaffe: startstedet lenker til stedssiden i Flylogg', async ({ page, api }) => {
  await page.goto('/klaff.html');
  const a = page.locator('#kl-list a.ol-name').first();
  await expect(a).toHaveText('Testfjellet');
  await expect(a).toHaveAttribute('href', /\/#\/flysted\/fl-9001\?fane=info$/);
});

test('stasjonssiden: bytte til en ukjent stasjon tar bort grafer, varsel og tittel fra den forrige', async ({ page, api }) => {
  await page.route('**/api/v1/stations/*/takeoffs', (r) => r.fulfill({ json: { available: true, km: 5, takeoffs: [{ id: 'teststart', name: 'Teststarten', elevation_m: 640, distance_km: 0.4 }] } }));
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#charts svg').first()).toBeVisible();
  await page.evaluate(() => { location.hash = '#/stasjon/finnes-ikke'; });
  await expect(page.locator('#detail .detail-card')).toContainText('Fant ikke stasjonen');
  await expect(page.locator('#charts')).toBeHidden();
  await expect(page.locator('#fc-box')).toBeHidden();
  await expect(page.locator('#takeoffs')).toBeHidden();
  await expect(page).toHaveTitle('Vær');
});

test('under en sti (/vaeret/): siden og API-et nås relativt, og lenker fra undersidene blir under stien', async ({ page, api }) => {
  // Som den samlede siden: /vaeret/… sendes til Været uten stien. Et kall fra roten ville gått til skallet (404).
  const fromRoot = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.host === 'localhost:4342' && !u.pathname.startsWith('/vaeret/') && !u.pathname.startsWith('/cdn-cgi/')) fromRoot.push(u.pathname);
  });
  await page.route('**/vaeret/**', (r) => r.fallback({ url: r.request().url().replace('/vaeret/', '/') }));
  await page.goto('/vaeret/');
  await expect(page.locator('#overview .row').first()).toBeVisible();
  await page.goto('/vaeret/#/stasjon/testfjell');
  await expect(page.locator('#charts svg').first()).toBeVisible();
  await page.goto('/vaeret/flyvaer');
  const site = page.locator('#ol-list a[href*="#/stasjon/"]').first();
  await expect(site).toBeVisible();
  expect(new URL(await site.evaluate((a) => a.href)).pathname).toBe('/vaeret/');
  // Oppsettet og driften er stengt under stien: siden lenker til Værets egen adresse
  await page.goto('/vaeret/status');
  await expect(page.locator('#denied a')).toHaveAttribute('href', /^http:\/\/localhost:4342\/status$/);
  expect(fromRoot).toEqual([]);
});

// Reglene fra fellespakken (account public/shell/v1/shell.css): margen for sidemenyen bare med hn-has-side
const PUB_CSS = ':root { --hn-side-w: 248px; } .hn-pub { min-height: 100vh; display: flex; flex-direction: column; } .hn-pub-main { flex: 1; min-width: 0; max-width: 100%; width: min(1100px, 100%); box-sizing: border-box; margin: 0 auto; padding: 20px; } @media (min-width: 861px) { body.hn-has-side main { margin-left: var(--hn-side-w); } }';

for (const [w, h] of [[390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
  test(`den åpne forsiden med fellespakken ved ${w} px: ingen rulling sidelengs, og overskriften har plass`, async ({ page, api }) => {
    await page.route('**/konto/shell/v1/shell.css', (r) => r.fulfill({ contentType: 'text/css', body: PUB_CSS }));
    api.set({ me: 401 });
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    await expect(page.locator('body.logged-out')).toBeVisible();
    await page.evaluate(() => document.body.classList.add('hn-shell'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    const h1 = await page.locator('.hn-hero h1').evaluate((e) => e.getBoundingClientRect().width);
    expect(h1).toBeGreaterThanOrEqual(Math.min(300, w - 90));
  });
}

test('kartet kan settes i fullskjerm og fyller da hele vinduet, også uten fullskjerm i nettleseren (iPhone)', async ({ page, api }) => {
  // Som på iPhone: ingen fullskjerm for andre elementer enn video
  await page.addInitScript(() => { Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false }); });
  await page.goto('/#/kart');
  const btn = page.locator('#map-view .map-fs');
  await expect(btn).toHaveAttribute('aria-label', 'Fullskjerm');
  await btn.click();
  await expect(page.locator('#map-view')).toHaveClass(/map-full/);
  await expect(btn).toHaveAttribute('aria-label', 'Avslutt fullskjerm');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  const vp = page.viewportSize();
  const box = await page.locator('#map').boundingBox();
  expect(Math.round(box.width)).toBe(vp.width);
  expect(Math.round(box.height)).toBe(vp.height);
  await page.keyboard.press('Escape');
  await expect(page.locator('#map-view')).not.toHaveClass(/map-full/);
  await btn.click();
  await btn.click();
  await expect(page.locator('#map-view')).not.toHaveClass(/map-full/);
});

// Områdevalget på Flyvær: siden henter bare området, starter i fylket med flest favoritter, og ber om posisjon
// først ved trykk på «Nær meg». Valget huskes, posisjonen ikke.
const AREAS = new Map([
  ['feilstasjon', { county: 'Sørfylket', region: 'Sør', municipality: 'Feilby' }],
  ['testfjell', { county: 'Nordfylket', region: 'Nord', municipality: 'Testby' }],
  ['nordfjell', { county: 'Nordfylket', region: 'Nord', municipality: 'Mørkby' }],
]);

test('flyværet: uten valg og favoritter bes brukeren velge område, og bare området hentes', async ({ page, api }) => {
  api.set({ areas: AREAS });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-status')).toContainText('Velg området');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(0);
  await page.locator('#ol-area-pick').selectOption('county:Nordfylket');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(2);
  await expect(page.locator('#ol-list')).not.toContainText('Feilfjellet');
  await page.reload();
  await expect(page.locator('#ol-area-pick')).toHaveValue('county:Nordfylket');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(2);
  expect(api.state.outlookAsked.at(-1)).toContain('area=county%3ANordfylket');
  await expect(page.locator('#ol-area-label')).toHaveText('Nordfylket');
  await openBox(page, '#ol-area-btn');
  await page.locator('#ol-area-pick').selectOption('all');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
});

test('flyværet: starter i fylket der favorittene står', async ({ page, api }) => {
  api.set({ areas: AREAS });
  await page.addInitScript(() => localStorage.setItem('wx.favorites', JSON.stringify(['feilstasjon'])));
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-area-pick')).toHaveValue('county:Sørfylket');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(1);
  await expect(page.locator('#ol-list')).toContainText('Feilfjellet');
});

test('flyværet: «Nær meg» spør først ved trykk, sender avrundet posisjon og lagrer den ikke', async ({ page, api, context }) => {
  api.set({ areas: AREAS });
  let asked = 0;
  await page.exposeFunction('countAsk', () => { asked++; });
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (ok) => { window.countAsk(); ok({ coords: { latitude: 61.21234, longitude: 9.51234 } }); };
  });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-status')).toContainText('Velg området');
  expect(asked).toBe(0);
  await page.locator('#ol-near').click();
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await expect(page.locator('#ol-list .ol-row').first()).toContainText('1 km');
  await expect(page.locator('#ol-km')).toBeVisible();
  expect(api.state.outlookAsked.at(-1)).toContain('near=61.21%2C9.51');
  const saved = await page.evaluate(() => localStorage.getItem('wx.flyvaerArea'));
  expect(saved).toBe('{"kind":"near","km":50,"v":2}');
});

test('API og MCP: tokenene lages i Konto, siden lager ingen og spør ikke etter dem', async ({ page }) => {
  const asked = [];
  await page.route('**/api/**', (r) => { asked.push(new URL(r.request().url()).pathname); return r.fulfill({ json: {} }); });
  await page.goto('/tokener.html');
  await expect(page.locator('#konto-tokener')).toHaveAttribute('href', 'konto/tokener');
  await expect(page.locator('#mcp-example')).toContainText('Bearer hn_');
  await expect(page.locator('form')).toHaveCount(0);
  expect(asked.filter((p) => p.includes('tokens'))).toEqual([]);
});

// iOS zoomer inn på felt med skrift under 16 px. På berøringsskjerm har alle felt minst 16 px, og zoom er ikke sperret.
test('ingen innzooming i felt på mobil: minst 16 px, og zoom er ikke sperret', async ({ page, api }) => {
  const small = () => page.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]), select, textarea')]
    .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id || e.name || e.tagName));
  for (const path of ['/', '/flyvaer.html', '/termikk.html']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    expect(await small(), path).toEqual([]);
    expect(await page.getAttribute('meta[name=viewport]', 'content'), path).not.toMatch(/maximum-scale|user-scalable/);
  }
});

test('flyværet: starter rundt klubbens hovedstart, og et fast sted huskes og går foran', async ({ page, api }) => {
  api.set({ areas: AREAS, club: { lat: 61.2, lon: 9.5, name: 'Klubbstarten' } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-area-pick option:checked')).toHaveText('Rundt klubben (Klubbstarten)');
  await expect(page.locator('#ol-area-label')).toHaveText('Rundt klubben · 50 km');
  await openBox(page, '#ol-area-btn');
  await expect(page.locator('#ol-km')).toBeVisible();
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await page.locator('#ol-km').selectOption('25');
  await expect.poll(() => api.state.outlookAsked.at(-1)).toContain('km=25');
  await page.locator('#ol-area-pick').selectOption('place:testfjell');
  await expect(page.locator('#ol-list .ol-row').first()).toContainText('Testfjellet');
  await page.reload();
  await expect(page.locator('#ol-area-pick')).toHaveValue('place:testfjell');
  expect(api.state.outlookAsked.at(-1)).toContain('area=place%3Atestfjell');
  expect(await page.evaluate(() => localStorage.getItem('wx.flyvaerArea'))).toBe('{"kind":"place","station":"testfjell","km":25,"v":2}');
});

// Favorittene følger personen mellom enheter (public/sync.js): en ny enhet får favorittene fra Konto, og de som alt
// lå i nettleseren, blir med. Uten Konto virker stjerna som før.
test('favoritter mellom enheter: slås sammen første gang, og en ny stjerne sendes til Konto', async ({ page, api }) => {
  api.state.prefs = { favorites: { v: ['off-1'], at: 1 } };
  await page.addInitScript(() => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('wx.favorites', JSON.stringify(['testfjell'])); } });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('wx.favorites')))).toEqual(['testfjell', 'off-1']);
  await expect.poll(() => api.state.prefs.favorites.v).toEqual(['testfjell', 'off-1']);
  await expect(page.getByRole('button', { name: 'Fjern Målestasjon Øst fra favoritter' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Legg Feilfjellet til favoritter' }).first().click();
  await expect.poll(() => api.state.prefs.favorites.v).toEqual(['testfjell', 'off-1', 'feilstasjon']);
});

test('favoritter uten Konto: stjerna virker og huskes i nettleseren', async ({ page, api }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Legg Feilfjellet til favoritter' }).first().click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wx.favorites')))).toEqual(['feilstasjon']);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Fjern Feilfjellet fra favoritter' }).first()).toBeVisible();
  expect(api.state.prefsPut).toEqual([]);
});

test('flyværet: et valg fra før standarden ble klubben, går ikke foran klubben, og siden sier hvilket område som vises', async ({ page, api }) => {
  api.set({ areas: AREAS, club: { lat: 61.2, lon: 9.5, name: 'Klubbstarten' } });
  await page.addInitScript(() => { if (!sessionStorage.getItem('satt')) { localStorage.setItem('wx.flyvaerArea', JSON.stringify({ kind: 'all' })); sessionStorage.setItem('satt', '1'); } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-area-pick option:checked')).toHaveText('Rundt klubben (Klubbstarten)');
  await expect(page.locator('#ol-area-note')).toHaveText('Viser startstedene innen 50 km fra Klubbstarten, der klubben din oftest flyr fra.');
  // Ingen steder innenfor avstanden: siden sier det, og viser ikke steder lenger unna
  api.set({ club: { lat: 70, lon: 25, name: 'Langt nord' } });
  await page.reload();
  await expect(page.locator('#ol-status')).toContainText('Ingen startsteder med flyvær innenfor avstanden');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(0);
});

test('kilder og lisenser står i bunnlinja på forsiden og undersidene', async ({ page, api }) => {
  await page.goto('/');
  await expect(page.locator('#app-foot a[href="#/kilder"]')).toHaveCount(1);
  await expect(page.locator('.hn-foot a[href="#/kilder"]')).toHaveCount(1);
});

test('flyværet: velg på kart, med startstedene som merker, et fast sted som huskes og et punkt som ikke huskes', async ({ page, api }) => {
  api.set({ areas: AREAS, club: { lat: 61.2, lon: 9.5, name: 'Klubbstarten' } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await openBox(page, '#ol-area-btn');
  await page.getByRole('button', { name: 'Velg på kart' }).click();
  await expect(page.locator('#ol-map-box')).toBeVisible();
  await expect(page.locator('.ol-pin')).toHaveCount(3);
  await page.locator('.leaflet-marker-icon[title^="Testfjellet"]').click({ force: true });
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('wx.flyvaerArea'))?.station)).toBe('testfjell');
  await expect(page.locator('.ol-ring')).toHaveCount(1);
  await expect(page.locator('.ol-pin.on')).toHaveCount(1);
  // Et punkt på kartet: near= med to desimaler, og valget i nettleseren er det samme som før
  const box = await page.locator('.ol-map').boundingBox();
  await page.mouse.click(box.x + 30, box.y + box.height - 40);
  await expect.poll(() => api.state.outlookAsked.at(-1)).toMatch(/near=-?\d+\.\d{1,2}%2C-?\d+\.\d{1,2}/);
  await expect(page.locator('#ol-area-note')).toContainText('punktet du valgte på kartet');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('wx.flyvaerArea'))?.station)).toBe('testfjell');
});

// GIF-en: antall bilder er antall «graphic control»-blokker (0x21 0xF9 0x04)
// Antall bilder i en GIF, ved å gå gjennom blokkene. Å lete etter bytene for et bildehode kan også treffe inne i de
// komprimerte bildedataene, og da teller man for mange.
const gifFrames = (b) => {
  const skipSub = (i) => { while (b[i]) i += b[i] + 1; return i + 1; };
  let i = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0), n = 0;
  while (i < b.length && b[i] !== 0x3b) {
    if (b[i] === 0x21) i = skipSub(i + 2);
    else if (b[i] === 0x2c) { n++; const f = b[i + 9]; i += 10 + (f & 0x80 ? 3 * 2 ** ((f & 7) + 1) : 0) + 1; i = skipSub(i); }
    else throw new Error(`ukjent blokk ${b[i]} ved ${i}`);
  }
  return n;
};
const readDownload = async (d) => { const chunks = []; for await (const c of await d.createReadStream()) chunks.push(c); return Buffer.concat(chunks); };

test('del bilde: kartet som PNG med kopi og nedlasting, uten private stasjoner, og GIF gjennom timene i termikkartet', async ({ page, context, api }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  // Den private stasjonen er merket, så den ikke kommer med i bildet
  await expect(page.locator('.leaflet-marker-icon[aria-label^="Privat testmast"]')).toHaveAttribute('data-snap-skip', '1');
  await expect(page.locator('.leaflet-marker-icon[aria-label^="Testfjellet"]')).not.toHaveAttribute('data-snap-skip', /./);
  await page.locator('#snap-btn').click();
  await expect(page.locator('#snap-box')).toBeVisible();
  await expect(page.locator('#snap-box .snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  // Bare vind nå: ingen GIF, fordi det ikke er noe tidsforløp
  await expect(page.locator('#snap-box').getByRole('button', { name: 'Lag GIF av timene' })).toHaveCount(0);
  await page.locator('#snap-box').getByRole('button', { name: 'Kopier bilde' }).click();
  await expect(page.locator('#snap-box .snap-status')).toContainText('kopiert');
  const types = await page.evaluate(async () => (await navigator.clipboard.read())[0].types);
  expect(types).toContain('image/png');
  const [png] = await Promise.all([page.waitForEvent('download'), page.locator('#snap-box').getByRole('button', { name: 'Last ned bilde' }).click()]);
  expect(png.suggestedFilename()).toMatch(/^vaeret-kart-\d{4}-\d{2}-\d{2}-\d{4}\.png$/);
  const pb = await readDownload(png);
  expect(pb.subarray(1, 4).toString()).toBe('PNG');
  // Bare kartet: tittel, tegnforklaring og kilder står lite oppå, uten felt over og under og uten adressen
  const box = await page.locator('#map').boundingBox();
  expect(Math.abs(pb.readUInt32BE(20) / pb.readUInt32BE(16) - box.height / box.width)).toBeLessThan(0.01);
  await page.keyboard.press('Escape');
  await expect(page.locator('#snap-box')).toBeHidden();

  // Termikkartet: GIF med ett bilde per time, og timen i panelet er den samme etterpå
  await page.locator('#map-mode button[data-mode="thermal"]').click();
  await expect(page.locator('#ov-hour-out')).toHaveText('14');
  const hours = await page.locator('#ov-ticks span').count();
  await page.locator('#snap-btn').click();
  await expect(page.locator('#snap-box .snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  await page.locator('#snap-box').getByRole('button', { name: 'Lag GIF av timene' }).click();
  await expect(page.locator('#snap-box .snap-status')).toContainText('GIF-en er klar', { timeout: 60000 });
  await expect(page.locator('#ov-hour-out')).toHaveText('14');
  const [gif] = await Promise.all([page.waitForEvent('download'), page.locator('#snap-box').getByRole('button', { name: 'Last ned GIF' }).click()]);
  expect(gif.suggestedFilename()).toMatch(/\.gif$/);
  const gb = await readDownload(gif);
  expect(gb.subarray(0, 6).toString()).toBe('GIF89a');
  expect(gifFrames(gb)).toBe(hours);
});

test('del bilde: soundingen som PNG og som GIF gjennom timene den dagen', async ({ page, api }) => {
  await page.goto('/termikk.html#testfjell');
  await expect(page.locator('#snd-chart svg.snd')).toBeVisible();
  // Neste dag har alltid timene 06–21. I dag kan ha bare én time igjen om kvelden, og da finnes ingen GIF av timene
  await page.locator('#snd-days button').nth(1).click();
  await expect(page.locator('#snd-days button').nth(1)).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#snd-img').click();
  await expect(page.locator('#snd-snap .snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  const [png] = await Promise.all([page.waitForEvent('download'), page.locator('#snd-snap').getByRole('button', { name: 'Last ned bilde' }).click()]);
  expect(png.suggestedFilename()).toMatch(/^vaeret-termikk-.*\.png$/);
  expect((await readDownload(png)).subarray(1, 4).toString()).toBe('PNG');
  const hours = await page.locator('.snd-hour').count();
  await page.locator('#snd-snap').getByRole('button', { name: 'Lag GIF av timene' }).click();
  await expect(page.locator('#snd-snap .snap-status')).toContainText('GIF-en er klar', { timeout: 60000 });
  const [gif] = await Promise.all([page.waitForEvent('download'), page.locator('#snd-snap').getByRole('button', { name: 'Last ned GIF' }).click()]);
  expect(gifFrames(await readDownload(gif))).toBe(hours);
});

test('del bilde: termikken for en stasjon som ikke skal deles, har ikke knappen for bilde', async ({ page, api }) => {
  await page.goto('/termikk.html#testfjell');
  await expect(page.locator('#snd-chart svg.snd')).toBeVisible();
  await expect(page.locator('#snd-img')).toBeVisible();
  // Samme side, men API-et sier at stasjonen ikke skal deles (bare eieren ser den, eller stations.share sier nei)
  await page.route(/\/api\/v1\/stations\/[^/]+\/thermal(\?|$)/, (r) => r.fulfill({ json: { ...thermal('testfjell', 'modell-a'), share: false } }));
  await page.reload();
  await expect(page.locator('#snd-chart svg.snd')).toBeVisible();
  await expect(page.locator('#snd-img')).toBeHidden();
  await expect(page.locator('#snd-snap')).toBeHidden();
});

test('webkamera: bildet kan kopieres, lastes ned og bli GIF av perioden, bare der kameraet kan deles', async ({ page, context, api }) => {
  test.setTimeout(90e3);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#/stasjon/testfjell');
  const big = page.locator('.cam-strip .cam-inline.big');
  await expect(big.locator('.cam-shot')).toHaveCount(2);
  await big.locator('.cam-shot').first().click();
  const dlg = page.locator('dialog.cam-dialog');
  await expect(dlg.locator('.cam-share-btn')).toHaveCount(1);
  // Mot øst (kam-b) har ikke share i API-et: ingen deling
  await dlg.locator('.cam-switch-btn', { hasText: 'øst' }).click();
  await expect(dlg.locator('.cam-share-btn')).toHaveCount(0);
  await dlg.locator('.cam-switch-btn', { hasText: 'vest' }).click();
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  await dlg.locator('.cam-share-btn').click();
  const panel = dlg.locator('.cam-share-panel');
  await expect(panel.locator('.snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  await panel.getByRole('button', { name: 'Kopier bilde' }).click();
  await expect(panel.locator('.snap-status')).toContainText('kopiert');
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toContain('image/png');
  const [png] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Last ned bilde' }).click()]);
  expect(png.suggestedFilename()).toMatch(/^vaeret-webkamera-kam-a-.*\.png$/);
  expect((await readDownload(png)).subarray(1, 4).toString()).toBe('PNG');
  await panel.getByRole('button', { name: 'Lag GIF av perioden' }).click();
  await expect(panel.locator('.snap-status')).toContainText('GIF-en er klar', { timeout: 60000 });
  await expect(panel.locator('.snap-status')).toContainText('GIF kan ikke kopieres');
  const [gif] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Last ned GIF' }).click()]);
  const gb = await readDownload(gif);
  expect(gb.subarray(0, 6).toString()).toBe('GIF89a');
  expect(gifFrames(gb)).toBeGreaterThan(1);
});

test('webkamera oppå I dag: samme vindu som i Været, med kreditering, kilde og «Del bilde» der kameraet kan deles', async ({ page, api }) => {
  await page.goto('/#/liste');
  // Skallet på den samlede siden laster overlay.js fra delen og sender bare id-ene fra kortet
  const ok = await page.evaluate(async () => (await import('/overlay.js')).open({ kind: 'images', title: 'Webkamera', index: 0,
    items: [{ id: 'kam-a', label: 'Kamera', station: 'testfjell', timeline: true }, { id: 'kam-b', label: 'Kamera', station: 'testfjell' }] }));
  expect(ok).toBe(true);
  const dlg = page.locator('dialog.cam-dialog');
  await expect(dlg.locator('.cam-name')).toHaveText('Mot vest');
  await expect(dlg.locator('.cam-note')).toContainText('Foto: Testkameraeieren');
  await expect(dlg.locator('.cam-share-btn')).toHaveText('Del bilde');
  await expect(dlg.locator('.cam-tl-when')).toHaveText('Nå');
  // Mot øst har ikke share i API-et: ingen deling, som i Været
  await dlg.locator('.cam-switch-btn', { hasText: 'øst' }).click();
  await expect(dlg.locator('.cam-share-btn')).toHaveCount(0);
  await expect(dlg.locator('.cam-note')).toContainText('Foto: Testkameraeieren');
});

test('webkamera oppå I dag uten svar fra Været: bildet vises uten deling, med «Prøv igjen», og et kamera som er borte, sies fra om', async ({ page, api }) => {
  await page.goto('/#/liste');
  let down = true;
  await page.route('**/api/v1/stations?ids=*', (route) => (down ? route.fulfill({ status: 503, json: { error: 'nede' } }) : route.fallback()));
  const open = (items, index = 0) => page.evaluate(async ([items, index]) => (await import('/overlay.js')).open({ kind: 'images', title: 'Webkamera', index, items }), [items, index]);
  const items = [{ id: 'kam-a', label: 'Kamera', station: 'testfjell', timeline: true }, { id: 'kam-b', label: 'Kamera', station: 'testfjell' }];
  expect(await open(items, 1)).toBe(true);
  const dlg = page.locator('dialog.cam-dialog');
  await expect(dlg.locator('.cam-share-btn')).toHaveCount(0);
  await expect(dlg.locator('.cam-foot')).toContainText('Deling og kreditering er ikke tilgjengelig akkurat nå.');
  await expect(dlg.locator('.cam-switch-btn[aria-pressed="true"]')).toHaveCount(1);
  down = false;
  await dlg.getByRole('button', { name: 'Prøv igjen' }).click();
  // Samme kamera (det andre i lista) med alt fra Været
  await expect(page.locator('dialog.cam-dialog .cam-name')).toHaveText('Mot øst');
  await expect(page.locator('dialog.cam-dialog .cam-foot')).toContainText('Foto: Testkameraeieren');
  await expect(page.locator('dialog.cam-dialog .cam-foot')).not.toContainText('ikke tilgjengelig');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.cam-dialog')).toHaveCount(0);
  // Det valgte kameraet finnes ikke (lenger): det står over bildet, og et annet vises
  expect(await open([{ id: 'kam-borte', label: 'Kamera', station: 'testfjell' }, items[0]], 0)).toBe(true);
  await expect(page.locator('dialog.cam-dialog > .cam-note')).toHaveText('Kameraet du valgte, er ikke tilgjengelig lenger. Viser Mot vest.');
  await expect(page.locator('dialog.cam-dialog .cam-name')).toHaveText('Mot vest');
});

test('del bilde: grafene på stasjonssiden kan kopieres og lastes ned, ikke for private stasjoner', async ({ page, context, api }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#/stasjon/testfjell');
  const fig = page.locator('#charts figure.chart-box').first();
  await expect(fig.locator('svg.chart polyline').first()).toBeVisible();
  await fig.locator('.chart-share').click();
  const panel = fig.locator('.chart-share-panel');
  await expect(panel.locator('.snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  await panel.getByRole('button', { name: 'Kopier bilde' }).click();
  expect(await page.evaluate(async () => (await navigator.clipboard.read())[0].types)).toContain('image/png');
  const [png] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Last ned bilde' }).click()]);
  expect(png.suggestedFilename()).toMatch(/^vaeret-graf-testfjell-.*\.png$/);
  const b = await readDownload(png);
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  // Dobbel oppløsning og plass til tittel og kilde: høyere enn grafen
  expect(b.readUInt32BE(20)).toBeGreaterThan((await fig.locator('svg.chart').boundingBox()).height * 2);
  await fig.locator('.chart-share').click();
  await expect(panel).toBeHidden();
  // Den private stasjonen har ingen deleknapp
  await page.goto('/#/stasjon/privat-1');
  await expect(page.locator('#charts figure.chart-box').first()).toBeVisible();
  await expect(page.locator('#charts .chart-share')).toHaveCount(0);
});

test('del bilde: kartet i Flyvær med startstedene som PNG', async ({ page, api }) => {
  api.set({ areas: AREAS, club: { lat: 61.2, lon: 9.5, name: 'Klubbstarten' } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row')).toHaveCount(3);
  await openBox(page, '#ol-area-btn');
  await page.locator('#ol-map-btn').click();
  await expect(page.locator('#ol-map-box .ol-pin').first()).toBeVisible();
  await page.locator('#ol-snap-btn').click();
  const panel = page.locator('#ol-snap');
  await expect(panel.locator('.snap-status')).toHaveText('Bildet er klart.', { timeout: 15000 });
  const [png] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Last ned bilde' }).click()]);
  expect(png.suggestedFilename()).toMatch(/^vaeret-flyvaer-.*\.png$/);
  expect((await readDownload(png)).subarray(1, 4).toString()).toBe('PNG');
  // Lukkes kartet, lukkes delingen også
  await page.locator('#ol-map-btn').click();
  await expect(panel).toBeHidden();
});

test('lenkene til Kunnskap vises bare for dem som har tilgang dit', async ({ page, api }) => {
  api.set({ meBody: { owner: false, learn: false } });
  await page.goto('/flyvaer.html');
  await expect(page.locator('#ol-list .ol-row').first()).toBeVisible();
  await expect(page.locator('a.learn:visible')).toHaveCount(0);
  api.set({ meBody: { owner: false, learn: true } });
  await page.goto('/flyvaer.html');
  // Lenkene står i forklaringen bak «Slik leses det»
  await openBox(page, '#ol-learn-btn');
  const link = page.getByRole('link', { name: 'Slik leser du varslene' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', '../kunnskap/#/leksjon/varsel');
  await page.goto('/termikk.html');
  await expect(page.getByRole('link', { name: 'Lær å lese soundingen' })).toHaveAttribute('href', '../kunnskap/#/leksjon/sounding');
});

// Like valg virker likt på alle sidene (docs/like-funksjoner.md i account): tidsrommet står i adressen, som perioden i
// Flylogg og Status, og brødsmulene står over kortet som på stedssiden i Flylogg.
test('tidsrommet på stasjonssiden står i adressen og huskes etter ny lasting, med brødsmuler over kortet', async ({ page, api }) => {
  void api;
  await page.goto('/#/stasjon/testfjell');
  await expect(page.locator('#detail-crumbs a')).toHaveText('Stasjoner');
  await expect(page.locator('#detail .ranges [data-h="24"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#detail .ranges [data-h="72"]').click();
  await expect(page).toHaveURL(/#\/stasjon\/testfjell\?t=72$/);
  await page.reload();
  await expect(page.locator('#detail .ranges [data-h="72"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#detail .ranges [data-h="24"]').click();
  await expect(page).toHaveURL(/#\/stasjon\/testfjell$/);
});

// Feil som et nytt forsøk kan rette, har «Prøv igjen» på alle sidene i Været, som stasjonslista og I dag
test('Flyvær som ikke kan hentes, sier det med «Prøv igjen», og knappen henter på nytt', async ({ page, api }) => {
  void api;
  let fail = true;
  await page.route('**/api/v1/outlook*', (r) => (fail ? r.fulfill({ status: 500, json: { error: 'nede' } }) : r.fallback()));
  await page.goto('/flyvaer.html');
  const status = page.locator('#ol-status');
  await expect(status).toContainText('Flyværet kunne ikke hentes nå.');
  fail = false;
  await status.getByRole('button', { name: 'Prøv igjen' }).click();
  await expect(status).not.toContainText('kunne ikke hentes');
  await expect(page.locator('#ol-list > *').first()).toBeVisible();
});

test('luftrommet: trykk på en TIZ viser hvem man ringer, med nummeret fra AIP og et som ikke står der', async ({ page, api }) => {
  api.state.airspace = { ...AIRSPACE, zones: [...AIRSPACE.zones, { id: 'z6', name: 'Prøveby TIZ', type: 'TIZ', typeLabel: 'Trafikkinformasjonssone', cls: 'G', lower: { value: 0, unit: 'FT', ref: 'GND' }, upper: { value: 1500, unit: 'FT', ref: 'MSL' },
    lo: 0, hi: 457, loGnd: true, hiGnd: false, byNotam: false, onRequest: false, activity: null, unconfirmed: false, check: null, aip: null, poly: [[8.8, 60.7], [9.1, 60.7], [9.1, 60.9], [8.8, 60.9]] }] };
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('#lp-btn').click();
  await page.locator('#as-btn').click();
  await page.locator('#lp-close').click();
  await zoomToZones(page);
  await page.evaluate(() => { for (const e of document.querySelectorAll('.leaflet-marker-pane, .leaflet-tooltip-pane, [class*="mk"]')) e.style.display = 'none'; });
  const b = await page.locator('path.as-zone.as-i').boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  const call = page.locator('.as-list .as-call');
  await expect(call).toContainText('Ring før du flyr inn');
  await expect(call).toContainText('Prøveby AFIS');
  await expect(call.locator('a.as-tel').first()).toHaveAttribute('href', 'tel:+4700000001');
  await expect(call.locator('a.as-tel-x')).toContainText('Oppgitt til klubben');
  await expect(call).toContainText('utgaven fra 2026-11-26');
  expect(api.state.contactsAsked[0]).toMatch(/^\?lat=-?\d+\.\d{4}&lon=-?\d+\.\d{4}&km=0$/);
  // Svarer ikke telefonlista, står det
  api.state.contacts = { missing: true, edition: null, notice: null, contacts: [] };
  await page.keyboard.press('Escape');
  await expect(page.locator('.as-list')).toHaveCount(0);
  await page.waitForTimeout(400);
  const b2 = await page.locator('path.as-zone.as-i').boundingBox();
  await page.mouse.click(b2.x + b2.width / 2, b2.y + b2.height / 2);
  await expect(page.locator('.as-list .as-call')).toContainText('Telefonlista svarer ikke nå');
});

test('kartet: et sted med to målere viser ett kort om gangen, sveip og faner bytter måler, og krysset lukker', async ({ page, api }) => {
  const base = { ...api.state.list[0], kind: 'private', source: null, credit: null, credit_url: null, place: 'sted-9', cameras: [] };
  api.set({ list: [...api.state.list, { ...base, id: 'privat-7', name: 'Toppmast (nord)', sensor: 'ultrasonic', lat: 60.5, lon: 8.5 }, { ...base, id: 'privat-8', name: 'Toppmast (sør)', sensor: 'cup', lat: 60.5, lon: 8.5 }] });
  await page.goto('/#/kart');
  const mk = page.locator('.leaflet-marker-icon[aria-label^="Toppmast"]');
  await expect(mk).toHaveCount(1);
  await mk.click();
  const sheet = page.locator('#map-sheet');
  await expect(sheet).toBeVisible();
  const row = sheet.locator('.sheet-cards');
  const cards = row.locator('.card');
  await expect(cards).toHaveCount(2);
  // Bare ett kort synes om gangen, og tabellen med den andre måleren står ikke i kortet (den er fanene)
  const inView = () => cards.evaluateAll((cs) => cs.map((c) => { const r = c.getBoundingClientRect(), p = c.parentElement.getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; }));
  await expect.poll(inView).toEqual([true, false]);
  await expect(cards.locator('.also-line')).toHaveCount(0);
  const tabs = sheet.getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await tabs.nth(1).click();
  await expect.poll(inView).toEqual([false, true]);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  // Sveip tilbake: fanen følger kortet
  await row.evaluate((r) => r.scrollTo({ left: 0, behavior: 'instant' }));
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  // Hver måler har fortsatt egen stjerne
  await expect(cards.nth(0).getByRole('button', { name: /Toppmast \(nord\)/ })).toHaveCount(1);
  await expect(cards.nth(1).getByRole('button', { name: /Toppmast \(sør\)/ })).toHaveCount(1);
  // Arket holder seg innenfor kartet, så siden ikke må rulles
  const [b, m] = await Promise.all([sheet.boundingBox(), page.locator('#map').boundingBox()]);
  expect(b.y).toBeGreaterThanOrEqual(m.y - 1);
  expect(b.y + b.height).toBeLessThanOrEqual(m.y + m.height + 1);
  await page.screenshot({ path: 'test-results/ark-to-malere.png' });
  await sheet.getByRole('button', { name: 'Lukk kortet' }).click();
  await expect(sheet).toBeHidden();
});

test('kartet på mobil i skallet: siden rulles ikke, og hjelpen og kildene nås fra «Kilder» på kartet', async ({ page, api }) => {
  await page.goto('/#/kart');
  await expect(page.locator('.mk').first()).toBeVisible();
  await page.locator('.map-credit .mc-btn').click();
  await expect(page.locator('#mc-panel .mc-help')).toHaveAttribute('href', '#/om');
  await expect(page.locator('#mc-panel .mc-all')).toHaveAttribute('href', '#/kilder');
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.body.classList.add('hn-shell'));
  await expect(page.locator('#app-foot')).toBeHidden();
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
