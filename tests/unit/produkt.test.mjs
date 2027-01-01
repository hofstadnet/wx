// Meny, kort og søk til den samlede siden (src/produkt.js) følger kontrakten (schema/v1/produkt-*.json) og viser aldri
// mer enn Været selv: synlighet, unntak per person og grensene i nivået. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { putStation, stations } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { menu, cards, search, favList, windNow, sectorFit, stationOut, favImages, sectorsOut } from '../../src/produkt.js';
import { viewerOf } from '../../src/viewer.js';
import { osloDate } from '../../src/levels.js';
import { memoryD1 } from './helpers.mjs';

const load = (n) => JSON.parse(readFileSync(new URL(`../../schema/v1/${n}.json`, import.meta.url)));
const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
for (const n of ['produkt-meny', 'produkt-kort', 'produkt-sok']) ajv.addSchema(load(n));
const valid = (n, v) => {
  const f = ajv.getSchema(`urn:wx:schema:v1:${n}`);
  assert.ok(f(v), JSON.stringify(f.errors));
};

// Midt på dagen i juli, norsk tid 14:00
const NOW = Date.UTC(2026, 6, 15, 12, 0, 0);
const owner = { owner: true, email: 'eier@example.invalid' };
const basic = { owner: false, level: 'basic', rights: [] };
const vip = { owner: false, level: 'vip', rights: ['private', 'history:all', 'forecast:all'] };

async function setup() {
  const db = await memoryD1();
  const sec = [{ from: 180, to: 270, quality: 'good' }];
  await putStation(db, 'st-start', { name: 'Testtoppen', kind: 'official', site: 'takeoff', lat: 68.7, lon: 16.5, masl: 620, sectors: sec, visibility: 'all' });
  await putStation(db, 'st-dal', { name: 'Testdalen', kind: 'official', lat: 68.6, lon: 16.4, masl: 40, visibility: 'all' });
  await putStation(db, 'st-vip', { name: 'Testtoppen vest', kind: 'private', site: 'takeoff', lat: 68.71, lon: 16.4, masl: 600, sectors: sec, visibility: 'vip' });
  await putStation(db, 'st-eier', { name: 'Eierstasjonen', kind: 'private', lat: 68.72, lon: 16.4, visibility: 'owner' });
  await db.prepare("UPDATE stations SET number = 101, municipality = 'Testkommune' WHERE id = 'st-start'").run();
  await db.prepare("UPDATE stations SET number = 102 WHERE id = 'st-dal'").run();
  const t = NOW / 1000 - 300;
  await storeObs(db, 'st-start', [{ time: t, wind_ms: 4.2, gust_ms: 6.1, dir_deg: 225 }]);
  await storeObs(db, 'st-dal', [{ time: t, wind_ms: 10, gust_ms: 14, dir_deg: 90 }]);
  await storeObs(db, 'st-vip', [{ time: t, wind_ms: 3, gust_ms: 4, dir_deg: 200 }]);
  return db;
}
const listFor = (db, user) => stations(db, { owner: viewerOf(user) });

function outlookFor(now = NOW) {
  const day = (lead, score) => ({ date: osloDate(now + lead * 864e5), lead_d: lead, today: lead === 0, score, agree: 1, yes: [], models: 2, hours_n: 8, best: null, periods: [], wind_ms: 3, gust_max_ms: 5, dir_deg: 220, reason: null, corrected: false });
  return {
    generated: new Date(now).toISOString(), limits: {}, hours: [10, 18],
    sites: [
      { station: 'st-start', name: 'Testtoppen', lat: 68.7, lon: 16.5, elevation_m: 620, sectors: [], days: [day(0, 20), day(1, 30), day(2, 90)] },
      { station: 'st-vip', name: 'Testtoppen vest', lat: 68.71, lon: 16.4, elevation_m: 600, sectors: [], days: [day(0, 70)] },
    ],
  };
}

test('menyen følger kontrakten, og bare eieren får administrasjonen', () => {
  for (const u of [owner, basic, vip, null]) valid('produkt-meny', menu(u));
  assert.deepEqual(menu(null).items, []);
  assert.deepEqual(menu({ unavailable: true }).items, []);
  const ids = (u) => menu(u).items.map((i) => i.id);
  // Administrasjonen står i Konto › Admin, ikke i Værets meny
  assert.ok(!ids(owner).includes('oppsett') && !ids(owner).includes('drift'));
  assert.ok(!ids(basic).includes('oppsett') && !ids(vip).includes('klaff'));
  // Tokener lages i Konto, aldri i menyen her
  for (const u of [owner, basic]) assert.ok(menu(u).items.every((i) => !/token/.test(i.href)));
  // Termikk bare med rettigheten «thermal», og adressene uten .html (Cloudflare sender .html videre)
  assert.ok(!ids({ ...basic, rights: [] }).includes('termikk'));
  assert.ok(ids({ ...basic, rights: ['thermal'] }).includes('termikk') && ids(owner).includes('termikk'));
  assert.ok(menu(owner).items.every((i) => !/\.html\b/.test(i.href)));
});

test('favorittene fra ?fav= er gyldige id-er, uten like og høyst 20', () => {
  assert.deepEqual(favList('st-a,st-a, st-b,,../x,ST,<b>'), ['st-a', 'st-b']);
  assert.equal(favList(Array.from({ length: 30 }, (_, i) => `s-${i}`).join(',')).length, 20);
  assert.deepEqual(favList(null), []);
});

test('vinden nå: tone etter styrke og sektor, flybart bare rett inn og innenfor grensene', () => {
  const s = (o, sectors = [{ from: 180, to: 270, quality: 'good' }]) => ({ id: 'x', sectors, latest: { time: new Date(NOW - 300e3).toISOString(), ...o } });
  assert.deepEqual(windNow(s({ wind_ms: 4.2, gust_ms: 6.1, dir_deg: 225 }), NOW), { value: '4 (6) m/s SV', short: '4 (6) SV', tone: 'ok', flyable: true });
  assert.equal(windNow(s({ wind_ms: 4, gust_ms: 5, dir_deg: 90 }), NOW).tone, 'bad');
  assert.equal(windNow(s({ wind_ms: 7, gust_ms: 8, dir_deg: 225 }), NOW).tone, 'warn');
  assert.equal(windNow(s({ wind_ms: 4, gust_ms: 5, dir_deg: 225, precip_mm: 0.4 }), NOW).flyable, false);
  // Uten sektorer sier tonen ingenting om retningen, og det er aldri «flybart»
  assert.deepEqual(windNow(s({ wind_ms: 3, gust_ms: 4, dir_deg: 10 }, null), NOW), { value: '3 (4) m/s N', short: '3 (4) N', tone: 'calm', flyable: false });
  // Gammel måling
  assert.equal(windNow({ id: 'x', latest: { time: new Date(NOW - 2 * 3600e3).toISOString(), wind_ms: 3 } }, NOW).tone, 'calm');
  assert.equal(sectorFit(350, [{ from: 330, to: 20, quality: 'marginal' }]), 0.5);
});

test('vinden nå: tvilsom måling, manglende kast og nedbør den siste timen gir aldri «flybart»', () => {
  const s = (o, extra = {}) => ({ id: 'x', sectors: [{ from: 180, to: 270, quality: 'good' }], ...extra, latest: { time: new Date(NOW - 300e3).toISOString(), wind_ms: 4, gust_ms: 6, dir_deg: 225, ...o } });
  assert.equal(windNow(s({}), NOW).flyable, true);
  const icing = windNow(s({}, { alert: 'Mulig ising: viser mye mindre vind enn sensoren ved siden av' }), NOW);
  assert.deepEqual(icing, { value: '4 (6) m/s SV (usikker måling)', short: '~4 (6) SV', tone: 'calm', flyable: false });
  assert.equal(windNow(s({}, { alert: 'Vindmåleren ser ut til å stå fast' }), NOW).flyable, false);
  assert.equal(windNow(s({}, { status: 'feil fra kilden' }), NOW).flyable, false);
  assert.equal(windNow(s({ quality: ['icing'] }), NOW).flyable, false);
  assert.equal(windNow(s({}, { alert: 'Lavt batteri' }), NOW).flyable, true, 'lavt batteri gjør ikke vinden usikker');
  assert.equal(windNow(s({ gust_ms: null }), NOW).flyable, false, 'uten kast vet vi ikke om kastene er innenfor');
  assert.equal(windNow(s({ precip_1h_mm: 0.6 }), NOW).flyable, false);
});

test('kortene følger kontrakten, med toppkortet bare når en favoritt er flybar nå', async () => {
  const db = await setup();
  const list = await listFor(db, basic);
  const out = cards(basic, list, { favs: ['st-start', 'st-dal'], outlook: outlookFor(), now: NOW });
  valid('produkt-kort', out);
  assert.deepEqual(out.cards.map((c) => c.id), ['flybart', 'favoritter', 'kart', 'flyvaer']);
  const [hero, fav, kart] = out.cards;
  // Kartet med favorittene (public/mapcard.js i skallet), bare id-er brukeren ser
  assert.deepEqual(kart.map, { module: 'mapcard.js', ids: ['st-start', 'st-dal'] });
  assert.equal(kart.kind, 'map');
  assert.equal(hero.hero, true);
  assert.equal(hero.value, 'Testtoppen');
  assert.equal(hero.action.href, '#/stasjon/st-start');
  assert.deepEqual(fav.rows.map((r) => [r.label, r.value, r.tone]), [['Testtoppen', '4 (6) SV', 'ok'], ['Testdalen', '10 (14) Ø', 'bad']]);
  // Om natta, eller uten favoritter, ingen toppkort
  const night = cards(basic, list, { favs: ['st-start'], now: Date.UTC(2026, 6, 15, 0, 10) });
  assert.ok(!night.cards.some((c) => c.hero));
  const none = cards(basic, list, { favs: [], now: NOW });
  valid('produkt-kort', none);
  assert.deepEqual(none.cards.map((c) => [c.id, c.kind]), [['favoritter', 'status']]);
  assert.deepEqual(cards(null, list).cards, []);
});

test('kortene viser aldri stasjoner brukeren ikke ser, eller dager utenfor nivået', async () => {
  const db = await setup();
  const favs = ['st-vip', 'st-eier', 'st-start'];
  // Klubben står ved Testtoppen, så kortet viser stedene rundt den
  const at = (await listFor(db, basic)).find((x) => x.id === 'st-start');
  const club = { lat: at.lat, lon: at.lon, name: 'Klubbstart' };
  const b = cards(basic, await listFor(db, basic), { favs, outlook: outlookFor(), now: NOW, club });
  const text = JSON.stringify(b);
  assert.ok(!text.includes('Testtoppen vest') && !text.includes('Eierstasjonen') && !text.includes('st-vip'));
  // Basic ser i dag og i morgen: beste dag for Testtoppen er i morgen (30 %: vanskelig), ikke dagen etter (90 %)
  const ol = b.cards.find((c) => c.id === 'flyvaer');
  assert.deepEqual(ol.rows.map((r) => [r.label, r.value]), [['Testtoppen', 'I morgen vanskelig']]);
  const v = cards(vip, await listFor(db, vip), { favs, outlook: outlookFor(), now: NOW, club });
  valid('produkt-kort', v);
  assert.equal(v.cards[0].value, 'Testtoppen vest');
  assert.ok(!JSON.stringify(v).includes('Eierstasjonen'));
  // Unntak per person: skjult stasjon er borte også her
  const deny = { ...vip, deny: ['station:101'] };
  const d = cards(deny, await listFor(db, deny), { favs: ['st-start'], outlook: outlookFor(), now: NOW });
  assert.ok(!JSON.stringify(d).includes('Testtoppen"'));
  assert.ok(!JSON.stringify(d).includes('st-start'));
});

test('søket følger kontrakten og finner bare det brukeren ser', async () => {
  const db = await setup();
  const b = search(basic, await listFor(db, basic), 'testtop');
  valid('produkt-sok', b);
  assert.deepEqual(b.hits.map((h) => h.label), ['Testtoppen']);
  assert.equal(b.hits[0].sub, 'Startsted · 620 moh · Testkommune');
  assert.equal(b.hits[0].href, '#/stasjon/st-start');
  assert.deepEqual(search(vip, await listFor(db, vip), 'testtop').hits.map((h) => h.label), ['Testtoppen', 'Testtoppen vest']);
  assert.deepEqual(search(basic, await listFor(db, basic), '102').hits.map((h) => h.label), ['Testdalen']);
  assert.deepEqual(search(basic, await listFor(db, basic), 'testkom').hits.map((h) => h.label), ['Testtoppen']);
  assert.deepEqual(search(basic, await listFor(db, basic), 'e').hits, []);
  assert.deepEqual(search(owner, await listFor(db, owner), 'eierst').hits.map((h) => h.label), ['Eierstasjonen']);
  assert.deepEqual(search(null, [], 'test').hits, []);
});

test('endepunktene gjennom Workeren: privat mellomlagring, ukjent del 404, Konto nede gir 503', async () => {
  const { register } = await import('node:module');
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    if (s === 'cloudflare:workers') return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(s, c);
  }`));
  const { default: worker } = await import('../../src/index.js');
  const { clearKontoCache } = await import('../../src/access.js');
  clearKontoCache();
  const db = await setup();
  let fcCalls = 0;
  const env = {
    WX_DB: db, OWNER_EMAIL: 'eier@example.invalid', DEV_USER: 'pilot@example.invalid',
    ACCOUNT: { access: async () => ({ ok: true, allowed: true, level: { id: 'basic' }, rights: [], deny: [] }) },
    FC: { outlook: async () => { fcCalls++; throw new Error('nede'); } },
  };
  const get = (p) => worker.fetch(new Request(`http://localhost/api/produkt/v1/${p}`), env);
  const m = await get('meny');
  assert.equal(m.headers.get('Cache-Control'), 'private, max-age=60');
  valid('produkt-meny', await m.json());
  // Favorittene hentes alltid fra Konto. ?fav (det som lå i nettleseren, kanskje en annen pilot sitt) brukes ikke.
  const asked = [];
  let favs = ['st-start', '<x>'];
  env.ACCOUNT.handle = async (req, who) => { asked.push([new URL(req.url).pathname, who.site]); return new Response(JSON.stringify({ ok: true, prefs: { favorites: { v: favs, at: 1 } } })); };
  const k = await get('kort?fav=st-start,st-vip');
  assert.equal(k.status, 200);
  const kort = await k.json();
  valid('produkt-kort', kort);
  assert.equal(fcCalls, 1);
  assert.ok(!kort.cards.some((c) => c.id === 'flyvaer'), 'uten varselmodulen kommer kortene uten flyværet');
  assert.ok(!JSON.stringify(kort).includes('st-vip'));
  assert.deepEqual(asked, [['/api/konto/prefs', 'vaeret']]);
  assert.ok(kort.cards.some((c) => c.id === 'favoritter' && c.kind === 'list'), JSON.stringify(kort.cards));
  favs = [];
  const other = await (await get('kort?fav=st-start')).json();
  assert.ok(other.cards.some((c) => c.id === 'favoritter' && c.kind === 'status'), 'favorittene i nettleseren brukes ikke');
  env.ACCOUNT.handle = async () => { throw new Error('nede'); };
  assert.equal((await get('kort')).status, 200);
  delete env.ACCOUNT.handle;
  const s = await (await get('sok?q=testd')).json();
  valid('produkt-sok', s);
  assert.deepEqual(s.hits.map((h) => h.label), ['Testdalen']);
  assert.equal((await get('annet')).status, 404);
  clearKontoCache();
  const down = { ...env, ACCOUNT: { access: async () => { throw new Error('nede'); } } };
  const r = await worker.fetch(new Request('http://localhost/api/produkt/v1/kort'), down);
  assert.ok(r.status === 503 || (await r.json()).cards?.length === 0);
});

test('menyen er gruppert, og hvert punkt har ikon', () => {
  for (const u of [owner, basic]) {
    const items = menu(u).items;
    assert.ok(items.length <= 12);
    assert.ok(items.every((i) => i.icon && i.group), JSON.stringify(items));
  }
  assert.deepEqual([...new Set(menu(owner).items.map((i) => i.group))], ['Nå', 'Varsel']);
  assert.deepEqual([...new Set(menu(basic).items.map((i) => i.group))], ['Nå', 'Varsel']);
  // Kilder og lisenser står nederst på sidene, ikke i menyen
  assert.ok(!menu(owner).items.some((i) => i.id === 'kilder'));
});

test('startstedene ved en stasjon: fra Flylogg innen 5 km, renset, og bare for den som ser stasjonen', async () => {
  const { takeoffsFor, cleanTakeoffs, clearTakeoffCache } = await import('../../src/takeoffs.js');
  const db = await setup();
  const asked = [];
  const env = { WX_DB: db, FLIGHTS: { launchesNear: async (lat, lon, km, ele) => { asked.push([lat, lon, km, ele]); if (km === 5) return [
    { id: 'teststart', name: 'Teststarten', elevation_m: 612, distance_km: 0.123 }, { id: 'nabo', name: 'Nabostarten', elevation_m: 300, distance_km: 2.44 }]; return [
    { id: 'teststart', name: 'Teststarten', lat: 68.7, lon: 16.5, elevation_m: 612.4, distance_km: 0.123 },
    { id: 'langt', name: 'For langt', distance_km: 0.9 }, { id: '<x>', name: 'Ugyldig', distance_km: 1 }] } } };
  clearTakeoffCache();
  const r = await takeoffsFor(env, 'st-start', { owner: viewerOf(basic) });
  const ajv2 = new Ajv({ strict: true }); const v = ajv2.compile(load('takeoffs'));
  assert.ok(v(r), JSON.stringify(v.errors));
  assert.deepEqual(r.takeoffs, [{ id: 'teststart', name: 'Teststarten', elevation_m: 612, distance_km: 0.12 }]);
  assert.deepEqual(asked, [[68.7, 16.5, 0.5, 620], [68.7, 16.5, 5, undefined]], 'på starten: innen 500 m med høyden; i nærheten: 5 km');
  assert.deepEqual(r.nearby, [{ id: 'nabo', name: 'Nabostarten', elevation_m: 300, distance_km: 2.44 }], 'uten den stasjonen står på');
  await takeoffsFor(env, 'st-start', { owner: viewerOf(basic) });
  assert.equal(asked.length, 2, 'hurtiglageret');
  assert.equal(await takeoffsFor(env, 'st-vip', { owner: viewerOf(basic) }), null);
  assert.equal(await takeoffsFor(env, '../x', { owner: viewerOf(owner) }), null);
  clearTakeoffCache();
  const down = await takeoffsFor({ WX_DB: db, FLIGHTS: { launchesNear: async () => { throw new Error('nede'); } } }, 'st-start', { owner: viewerOf(basic) });
  assert.deepEqual(down, { available: false, km: 0.5, takeoffs: [], nearby_km: 5, nearby: [] });
  assert.equal((await takeoffsFor({ WX_DB: db }, 'st-start', { owner: viewerOf(basic) })).available, false);
  assert.deepEqual(cleanTakeoffs('x'), []);
});

test('kortet Flyvær: med klubb bare startstedene rundt hovedstarten', async () => {
  const { outlookCard } = await import('../../src/produkt.js');
  const now = Date.parse('2026-07-15T10:00:00Z');
  const d = new Date(now).toISOString().slice(0, 10);
  const site = (station, lat) => ({ station, name: station, lat, lon: 10, days: [{ date: d, score: 70 }] });
  const ol = { sites: [site('nær', 60.1), site('langt', 65)] };
  const lim = { historyAll: true, forecastAll: true };
  const c = outlookCard(ol, { visible: new Set(['nær', 'langt']), favs: [], lim, now, club: { lat: 60, lon: 10, name: 'Klubbstart' } });
  assert.equal(c.title, 'Flyvær rundt Klubbstart');
  assert.deepEqual(c.rows.map((r) => r.label), ['nær']);
  // Uten klubb: fylket der flest favoritter står, og uten favoritter ingen steder langt unna
  const countyOf = (id) => ({ nær: 'Sørfylket', langt: 'Nordfylket' })[id];
  const f = outlookCard(ol, { visible: new Set(['nær', 'langt']), favs: ['langt'], lim, now, countyOf });
  assert.equal(f.title, 'Flyvær i Nordfylket');
  assert.deepEqual(f.rows.map((r) => r.label), ['langt']);
  const none = outlookCard(ol, { visible: new Set(['nær', 'langt']), favs: [], lim, now, countyOf });
  assert.equal(none.kind, 'status');
  assert.match(none.note, /Velg området ditt på Flyvær/);
});

test('radiusen rundt klubben er den samme på kortet og på Flyvær', async () => {
  const { NEAR_KM } = await import('../../src/outlookarea.js');
  const src = (await import('node:fs')).readFileSync(new URL('../../src/produkt.js', import.meta.url), 'utf8');
  assert.match(src, new RegExp(`CLUB_RADIUS_KM = ${NEAR_KM.default};`));
});

test('kortet Flyvær: sier fra når ingen startsteder er innen avstanden fra klubben', async () => {
  const { outlookCard } = await import('../../src/produkt.js');
  const now = Date.parse('2026-07-15T10:00:00Z');
  const ol = { sites: [{ station: 'langt', name: 'Langt', lat: 65, lon: 10, days: [{ date: '2026-07-15', score: 70 }] }] };
  const c = outlookCard(ol, { visible: new Set(['langt']), favs: [], lim: { historyAll: true, forecastAll: true }, now, club: { lat: 60, lon: 10, name: 'Klubbstart' } });
  assert.equal(c.kind, 'status');
  assert.match(c.note, /innen 50 km fra Klubbstart/);
});

test('kortet Flyvær: sier fra om mørketid i stedet for at startstedene mangler', async () => {
  const { outlookCard } = await import('../../src/produkt.js');
  const now = Date.parse('2026-12-28T10:00:00Z');
  const lim = { historyAll: true, forecastAll: true };
  const club = { lat: 60, lon: 10, name: 'Klubbstart' };
  const dark = (date) => ({ date, score: null, reason: 'dark' });
  const ol = { sites: [
    { station: 'to-a', kind: 'takeoff', name: 'A', lat: 60.01, lon: 10, days: [dark('2026-12-28'), dark('2026-12-29')] },
    { station: 'to-b', kind: 'takeoff', name: 'B', lat: 60.02, lon: 10, days: [dark('2026-12-28')] },
  ] };
  const c = outlookCard(ol, { visible: new Set(), favs: [], lim, now, club });
  assert.equal(c.kind, 'status');
  assert.equal(c.note, 'Mørketid: for lite lys til å fly de neste dagene ved de 2 startstedene innen 50 km fra Klubbstart.');
  ol.sites[0].days.push({ date: '2026-12-30', score: 0 });
  assert.equal(outlookCard(ol, { visible: new Set(), favs: [], lim, now, club }).note,
    'Ingen dager innenfor grensene de neste dagene ved de 2 startstedene innen 50 km fra Klubbstart.');
});

test('kortet Flyvær: et valgt område på Flyvær går foran klubben og favorittene', async () => {
  const { outlookCard } = await import('../../src/produkt.js');
  const { outlookForArea, areaFromChoice } = await import('../../src/outlookarea.js');
  const now = Date.parse('2026-07-15T10:00:00Z');
  const d = new Date(now).toISOString().slice(0, 10);
  const site = (station, lat) => ({ station, name: station, lat, lon: 10, days: [{ date: d, score: 70 }] });
  const ol = { sites: [site('naer', 60.1), site('langt', 65)] };
  const meta = new Map([['naer', { county: 'Sørfylket', lat: 60.1, lon: 10 }], ['langt', { county: 'Nordfylket', lat: 65, lon: 10 }]]);
  const lim = { historyAll: true, forecastAll: true };
  const visible = new Set(['naer', 'langt']);
  const pick = (choice) => { const { area } = areaFromChoice(choice); const r = outlookForArea(ol, meta, area, { lim, now }); return outlookCard(r, { visible, favs: [], lim, now, picked: r.area }); };
  const c = pick({ kind: 'county', name: 'Nordfylket', v: 2 });
  assert.equal(c.title, 'Flyvær i Nordfylket');
  assert.deepEqual(c.rows.map((r) => r.label), ['langt']);
  const p = pick({ kind: 'place', station: 'naer', km: 30, v: 2 });
  assert.equal(p.title, 'Flyvær rundt naer');
  assert.deepEqual(p.rows.map((r) => r.label), ['naer']);
  assert.deepEqual(pick({ kind: 'all', v: 2 }).rows.map((r) => r.label).sort(), ['langt', 'naer']);
  // Standarden, «Nær meg» (trenger posisjonen) og gamle valg gir ikke noe område her
  assert.equal(areaFromChoice({ kind: 'near', km: 50, v: 2 }).area, null);
  assert.equal(areaFromChoice({ kind: 'county', name: 'Nordfylket' }).area, null);
  assert.equal(areaFromChoice(null).area, null);
  assert.equal(areaFromChoice({ kind: 'place', station: '<x>', v: 2 }).area, null);
  // Klubben med egen avstand
  assert.equal(areaFromChoice({ kind: 'club', km: 100, v: 2 }).clubKm, 100);
  assert.equal(areaFromChoice({ kind: 'club', km: 5000, v: 2 }).clubKm, 50);
  const wide = outlookCard(ol, { visible, favs: [], lim, now, club: { lat: 60, lon: 10, name: 'Klubbstart' }, clubKm: 600 });
  assert.deepEqual(wide.rows.map((r) => r.label).sort(), ['langt', 'naer']);
});

test('«Kom i gang»: område og favoritter, ferdige når de er valgt eller klubben gir området', async () => {
  const db = await setup();
  const list = await listFor(db, basic);
  const ny = cards(basic, list, { favs: [], now: NOW });
  valid('produkt-kort', ny);
  assert.deepEqual(ny.steps.map((s) => [s.id, s.done]), [['omrade', false], ['favoritter', false]]);
  const valgt = cards(basic, list, { favs: ['st-start'], areaChosen: true, now: NOW });
  assert.deepEqual(valgt.steps.map((s) => s.done), [true, true]);
  const klubb = cards(basic, list, { favs: [], club: { lat: 60, lon: 10, name: 'Prøvestart' }, now: NOW });
  valid('produkt-kort', klubb);
  assert.equal(klubb.steps[0].done, true);
  assert.match(klubb.steps[0].note, /Prøvestart/);
  assert.equal(cards(null, list).steps, undefined, 'ingen steg uten tilgang');
});

test('favorittene som på stasjonskortet, og siste bilde fra kameraene ved dem', async () => {
  const db = await setup();
  const list = await listFor(db, basic);
  const out = cards(basic, list, { favs: ['st-start', 'st-dal'], now: NOW });
  valid('produkt-kort', out);
  const fav = out.cards.find((c) => c.id === 'favoritter');
  assert.equal(fav.stations.length, fav.rows.length, 'rows står der likevel for eldre skall');
  const [top] = fav.stations;
  assert.deepEqual([top.label, top.wind, top.gust, top.dir, top.fit, top.age, top.href], ['Testtoppen', 4.2, 6.1, 225, 'Rett inn', '5 min siden', '#/stasjon/st-start']);
  assert.ok(top.sectors.length >= 1);
  // Gamle målinger gir bare navn og alder, ingen tall som kan leses som nå
  const s = { id: 'x', name: 'X', sectors: [[180, 270], [270, 300, 'marginal']], latest: { time: new Date(NOW - 5 * 3600e3).toISOString(), wind_ms: 4, gust_ms: 6, dir_deg: 225 } };
  assert.deepEqual(stationOut(s, windNow(s, NOW), NOW), { id: 'x', label: 'X', href: '#/stasjon/x', tone: 'calm', sectors: [{ from: 180, to: 270, q: 'good' }, { from: 270, to: 300, q: 'marginal' }], age: '5 t siden', flag: 'Gammel måling' });
  const doubt = { ...s, alert: 'Mulig ising', latest: { ...s.latest, time: new Date(NOW - 60e3).toISOString(), temp_c: -2.34 } };
  const d = stationOut(doubt, windNow(doubt, NOW), NOW);
  assert.deepEqual([d.flag, d.fit, d.temp, d.age], ['Mulig ising', undefined, -2.3, '1 min siden']);
  // Grunnen står kort: varselet fra kontrollen, feilen hos kilden, eller kvalitetsflagget
  const fresh = { ...s, latest: { ...s.latest, time: new Date(NOW - 60e3).toISOString() } };
  const flagOf = (x) => stationOut(x, windNow(x, NOW), NOW).flag;
  assert.equal(flagOf({ ...fresh, alert: 'Mulig ising: viser mye mindre vind enn sensoren ved siden av' }), 'Mulig ising');
  assert.equal(flagOf({ ...fresh, latest: { ...fresh.latest, quality: ['icing'] } }), 'Mulig ising');
  assert.equal(flagOf({ ...fresh, alert: 'Vindmåleren ser ut til å stå fast' }), 'Vindmåleren ser ut til å stå fast');
  assert.equal(flagOf({ ...fresh, alert: 'Lavt batteri' }), undefined, 'lavt batteri gjør ikke vinden usikker');
  assert.equal(flagOf({ id: 'y', name: 'Y', status: 'Lavt batteri: stasjonen sender ikke', latest: null }), 'Lavt batteri');
  assert.deepEqual(sectorsOut([{ from: -10, to: 370, quality: 'yellow' }, ['x', 2]]), [{ from: 350, to: 10, q: 'marginal' }]);
  // Bildene: bare stasjonens egne kameraer som vises hos oss, ett av hvert, høyst tre
  const cam = (id, extra = {}) => ({ id, name: `Kamera ${id}`, mode: 'image', image: `/api/v1/cameras/${id}/image`, ...extra });
  const imgs = favImages([
    { id: 'a', cameras: [cam('k1'), cam('k2'), cam('n1', { near_m: 3000 }), { id: 'l1', mode: 'link', image: null }] },
    { id: 'b', cameras: [cam('k1'), cam('k3'), cam('k4')] },
    { id: 'c', cameras: [cam('x', { image: 'https://example.invalid/x.jpg' })] },
  ]);
  assert.deepEqual(imgs, [
    { id: 'k1', src: 'api/v1/cameras/k1/image', label: 'Kamera k1', href: '#/stasjon/a', station: 'a' },
    { id: 'k2', src: 'api/v1/cameras/k2/image', label: 'Kamera k2', href: '#/stasjon/a', station: 'a' },
    { id: 'k3', src: 'api/v1/cameras/k3/image', label: 'Kamera k3', href: '#/stasjon/b', station: 'b' },
  ]);
  const withCams = cards(basic, list.map((x) => (x.id === 'st-start' ? { ...x, cameras: [cam('k1')] } : x)), { favs: ['st-start'], now: NOW });
  valid('produkt-kort', withCams);
  const wf = withCams.cards.find((c) => c.id === 'favoritter');
  assert.deepEqual(wf.images.map((i) => i.src), ['api/v1/cameras/k1/image']);
  assert.equal(wf.viewer, 'overlay.js');
  assert.equal(favImages([{ id: 'a', cameras: [cam('k9', { shots: '/api/v1/cameras/k9/shots' })] }])[0].timeline, true);
});
