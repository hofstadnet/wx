// Tolkningen av vinden på forsiden (public/wind.js). Oppdiktede verdier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { windLevel, gustiness, compass, sectorMatch, parseSectors, windTrend, distanceKm, matches, freshness, setSources } from '../../public/wind.js';

// Oppdiktede kilder, som fra GET /api/v1/sources: én lokal (rundt merke), én offisiell og én uten gruppe
const KILDER = [
  { id: 'kilde-a', label: 'Kilde A', tag: '', group: 'gruppe-a', group_label: 'Gruppe A', local: true },
  { id: 'kilde-b', label: 'Kilde B', tag: 'KB', group: 'gruppe-b', group_label: 'Gruppe B', local: false, credit: 'Kilde B (lisens)', credit_url: 'https://b.example.invalid/' },
  { id: 'kilde-c', label: 'Kilde C', tag: 'KC', local: false },
];
setSources(KILDER);

test('nivå: det verste av snittvind og kast', () => {
  assert.equal(windLevel(null, null), null);
  assert.equal(windLevel(1, 1.5), 'calm');
  assert.equal(windLevel(4, 6), 'ok');
  assert.equal(windLevel(4, 9), 'warn');
  assert.equal(windLevel(4, 12), 'bad');
  assert.equal(windLevel(9.5, 10), 'bad');
});

test('byighet', () => {
  assert.equal(gustiness(4, 5).key, 'steady');
  assert.equal(gustiness(4, 7).key, 'some');
  assert.equal(gustiness(4, 10).key, 'gusty');
  assert.equal(gustiness(null, 3), null);
});

test('himmelretning med 16 streker', () => {
  assert.equal(compass(0), 'N');
  assert.equal(compass(359), 'N');
  assert.equal(compass(225), 'SV');
  assert.equal(compass(100), 'Ø');
  assert.equal(compass(null), null);
});

test('sektorer: objekter, lister og over nord', () => {
  const s = [{ from: 200, to: 280, quality: 'good' }, { from: 180, to: 200, quality: 'marginal' }];
  assert.equal(sectorMatch(230, s), 'in');
  assert.equal(sectorMatch(190, s), 'marginal');
  assert.equal(sectorMatch(290, s), 'near');
  assert.equal(sectorMatch(90, s), 'out');
  assert.equal(sectorMatch(10, [[330, 20]]), 'in');
  assert.equal(sectorMatch(10, null), null);
  assert.equal(sectorMatch(null, s), null);
  assert.deepEqual(parseSectors([[1, 2, 'marginal'], 'tull', { from: 'x', to: 3 }]), [{ from: 1, to: 2, quality: 'marginal' }]);
});

test('trend siste time', () => {
  const now = Date.parse('2026-07-15T12:00:00Z');
  const rows = [];
  for (let m = 70; m >= 0; m -= 5) rows.push({ time: new Date(now - m * 60e3).toISOString(), wind_ms: m > 30 ? 2 : 5 });
  assert.equal(windTrend(rows, 60, now), 3);
  assert.equal(windTrend(rows.slice(-1), 60, now), null);
});

test('avstand og søk', () => {
  assert.ok(Math.abs(distanceKm(61, 9, 62, 9) - 111.2) < 0.5);
  assert.equal(distanceKm(61, 9, null, 9), null);
  const st = { name: 'Prøvefjell', area: 'Testdalen', credit: null };
  assert.ok(matches(st, 'prøve'));
  assert.ok(matches(st, 'TESTDAL prov'));
  assert.ok(!matches(st, 'annet'));
});

test('filter: veistasjoner av som standard, kilde, beliggenhet, område og høyde', async () => {
  const { passes, isRoad, sourceOf, siteRank, freshness } = await import('../../public/wind.js');
  const road = { kind: 'road', site: 'road', source: 'kilde-b', elevation_m: 100 };
  const top = { kind: 'official', site: 'takeoff', source: 'kilde-a', elevation_m: 800, area: 'Testdalen' };
  const base = { roads: false, sources: [], sites: [], areas: [], minElev: 0 };
  assert.ok(isRoad(road) && !isRoad(top));
  assert.equal(passes(road, base), false);
  assert.equal(passes(road, { ...base, roads: true }), true);
  assert.equal(passes(road, { ...base, sites: ['road'] }), true);
  assert.equal(passes(top, { ...base, sources: ['kilde-b'] }), false);
  assert.equal(passes(top, { ...base, areas: ['Testdalen'] }), true);
  assert.equal(passes(top, { ...base, minElev: 900 }), false);
  assert.equal(sourceOf({ source: 'kilde-a', kind: 'official' }), 'kilde-a');
  assert.equal(sourceOf({ source: 'ukjent', kind: 'official' }), 'other');
  assert.equal(sourceOf({ kind: 'private' }), 'private');
  assert.ok(siteRank(top) < siteRank({ site: null }) && siteRank({ site: null }) < siteRank(road));
  const now = Date.parse('2026-07-15T12:00:00Z');
  const at = (min) => ({ latest: { time: new Date(now - min * 60e3).toISOString() } });
  assert.equal(freshness(at(10), now), 'fresh');
  assert.equal(freshness(at(90), now), 'stale');
  assert.equal(freshness(at(300), now), 'old');
  assert.equal(freshness({ ...at(5), status: 'Batteriet er tomt' }, now), 'old');
  assert.equal(freshness({ latest: null }, now), 'old');
});

test('freshness følger oppløsningen til stasjoner som måler sjelden', () => {
  const now = Date.parse('2030-01-01T12:00:00Z');
  const at = (min, res) => ({ latest: { time: new Date(now - min * 60e3).toISOString() }, resolution_s: res });
  assert.equal(freshness(at(49, 3600), now), 'fresh');
  assert.equal(freshness(at(49, 600), now), 'stale');
  assert.equal(freshness(at(49, null), now), 'stale');
  assert.equal(freshness(at(100, 3600), now), 'stale');
});

test('doubtful: fastlåst måler og ising gir ikke farge', async () => {
  const { doubtful } = await import('../../public/wind.js');
  assert.equal(doubtful({ alert: 'Vindmåleren ser ut til å stå fast' }), true);
  assert.equal(doubtful({ alert: 'Mulig ising: viser mye mindre vind' }), true);
  assert.equal(doubtful({ alert: 'Lavt batteri' }), false);
  assert.equal(doubtful({ alert: null }), false);
});

test('regionOf og distanceBand deler lange lister', async () => {
  const { regionOf, distanceBand } = await import('../../public/wind.js');
  assert.equal(regionOf({ area: 'Eget område', lat: 69, lon: 18 }), 'Nord-Norge');
  assert.equal(regionOf({ lat: 61.2, lon: 7.5 }), 'Vestlandet');
  assert.equal(regionOf({ lat: 69, lon: 18 }), 'Nord-Norge');
  assert.equal(regionOf({ lat: 63.4, lon: 10.4 }), 'Trøndelag');
  assert.equal(regionOf({ lat: 62.5, lon: 6.2 }), 'Vestlandet');
  assert.equal(regionOf({ lat: 60.4, lon: 5.3 }), 'Vestlandet');
  assert.equal(regionOf({ lat: 58.1, lon: 8 }), 'Sørlandet');
  assert.equal(regionOf({ lat: 59.9, lon: 10.7 }), 'Østlandet');
  assert.equal(regionOf({}), 'Uten posisjon');
  assert.equal(regionOf({ tz: 'Europe/Stockholm', lat: 68.4, lon: 18.3 }), 'Norrland');
  assert.equal(regionOf({ tz: 'Europe/Stockholm', lat: 57.7, lon: 12 }), 'Götaland');
  assert.equal(regionOf({ tz: 'Europe/Helsinki', lat: 68.4, lon: 23.6 }), 'Nord-Finland');
  assert.equal(regionOf({ tz: 'Europe/Helsinki', lat: 60.2, lon: 20 }), 'Åland');
  assert.equal(regionOf({ region: 'Testregion', tz: 'Europe/Oslo', lat: 69, lon: 18 }), 'Testregion', 'regionen fra API-et går foran');
  assert.equal(regionOf({ source: 'kilde-c', lat: 68.4, lon: 18.3 }), 'Nord-Norge', 'landet kommer bare av tidssonen');
  assert.equal(distanceBand(10), 'Innen 25 km');
  assert.equal(distanceBand(300), 'Lenger unna');
});

test('mergePlaces og compareSensors: målere på samme mast', async () => {
  const { mergePlaces, compareSensors: cmp0, sourceKind, cadenceText } = await import('../../public/wind.js');
  // Siden setter snittet (avg_ms); her er snittet lik siste måling
  const w = (s) => ({ ...s, avg_ms: s.latest?.wind_ms });
  const compareSensors = (a, b) => cmp0(w(a), w(b));
  assert.equal(cmp0({ latest: { time: new Date().toISOString(), wind_ms: 6 } }, { latest: { time: new Date().toISOString(), wind_ms: 1 } }), null);
  const t = new Date().toISOString();
  const cup = { id: 'a', place: 'mast-x', sensor: 'cup', latest: { time: t, wind_ms: 1.4, dir_deg: 170, temp_c: -2 } };
  const sonic = { id: 'b', place: 'mast-x', sensor: 'ultrasonic', latest: { time: t, wind_ms: 6.2, dir_deg: 175 } };
  const m = mergePlaces([cup, { id: 'c' }, sonic]);
  assert.equal(m.length, 2);
  assert.equal(m[0].id, 'b');
  assert.equal(m[0].also[0].id, 'a');
  assert.match(compareSensors(sonic, cup), /iset/);
  assert.equal(compareSensors(sonic, { ...cup, latest: { ...cup.latest, temp_c: 8 } }), 'Målerne spriker');
  const old = new Date(Date.now() - 2 * 3600e3).toISOString();
  const m2 = mergePlaces([{ ...sonic, latest: { ...sonic.latest, time: old } }, cup]);
  assert.equal(m2[0].id, 'a');
  assert.equal(compareSensors(sonic, { ...cup, latest: { time: t, wind_ms: 5.8, dir_deg: 180 } }), null);
  assert.equal(sourceKind({ source: 'kilde-b', kind: 'road' }), 'road');
  assert.equal(sourceKind({ source: 'kilde-b', kind: 'official' }), 'kilde-b');
  assert.equal(cadenceText({ resolution_s: 3600 }), 'timeverdier');
  assert.equal(cadenceText({ resolution_s: 120 }), 'løpende');
});

test('placeName og sensorName for målere på samme sted', async () => {
  const { placeName, sensorName } = await import('../../public/wind.js');
  const a = { name: 'Testtoppen (Alfa)', sensor: 'ultrasonic' }, b = { name: 'Testtoppen (Beta)', sensor: 'cup' };
  assert.equal(placeName([a, b]), 'Testtoppen');
  assert.equal(sensorName(b, 'Testtoppen'), 'Beta');
  assert.equal(sensorName({ name: 'Testtoppen', sensor: 'cup' }, 'Testtoppen'), 'Kopp');
  assert.equal(placeName([{ name: 'Ab' }, { name: 'Ac' }]), 'Ab');
});

test('iset måler på samme sted regnes som tvilsom', async () => {
  const { doubtful, icedLow } = await import('../../public/wind.js');
  const t = new Date().toISOString();
  const lyd = { id: 'a', sensor: 'ultrasonic', latest: { time: t, wind_ms: 6, temp_c: -2 }, avg_ms: 6 };
  const kopp = { id: 'b', sensor: 'cup', latest: { time: t, wind_ms: 2, temp_c: -2 }, avg_ms: 2 };
  assert.equal(icedLow(lyd, kopp), kopp);
  assert.equal(doubtful({ ...kopp, also: [lyd] }), true);
  assert.equal(doubtful({ ...lyd, also: [kopp] }), false);
  const varm = { ...kopp, latest: { ...kopp.latest, temp_c: 8 } };
  assert.equal(doubtful({ ...varm, also: [{ ...lyd, latest: { ...lyd.latest, temp_c: 8 } }] }), false);
});

test('mergeRows og sinceLast henter bare det nye', async () => {
  const { mergeRows, sinceLast } = await import('../../public/lib.js');
  const r = (t, w) => ({ time: new Date(t * 1000).toISOString(), wind_ms: w });
  const old = [r(100, 1), r(160, 2)];
  assert.equal(sinceLast(old, 50), 50);
  assert.equal(sinceLast([r(5000, 1)], 50), 5000 - 1800);
  assert.equal(sinceLast([], 50), 50);
  const m = mergeRows(old, [r(160, 3), r(220, 4)], 120);
  assert.deepEqual(m.map((x) => x.wind_ms), [3, 4]);
});

test('meanWind tar snittet over vinduet', async () => {
  const { meanWind } = await import('../../public/wind.js');
  const end = Date.parse('2026-01-01T12:00:00Z');
  const r = (min, w) => ({ time: new Date(end - min * 60e3).toISOString(), wind_ms: w });
  assert.equal(meanWind([r(40, 100), r(20, 4), r(10, 6), r(0, 8)], end), 6);
  assert.equal(meanWind([], end), null);
  assert.equal(meanWind(undefined, end), null);
});

test('sortRows: tomme verdier sist i begge retninger', async () => {
  const { sortRows } = await import('../../public/table.js');
  const t = new Date().toISOString();
  const s = (id, w) => ({ id, name: id, latest: w == null ? null : { time: t, wind_ms: w } });
  const list = [s('a', 3), s('b', null), s('c', 7)];
  assert.deepEqual(sortRows(list, 'wind', 'desc', {}).map((x) => x.id), ['c', 'a', 'b']);
  assert.deepEqual(sortRows(list, 'wind', 'asc', {}).map((x) => x.id), ['a', 'c', 'b']);
  assert.deepEqual(sortRows(list, 'name', 'desc', {}).map((x) => x.id), ['c', 'b', 'a']);
});

test('batteryInfo bruker station.battery og merker lavt', async () => {
  const { batteryInfo } = await import('../../public/lib.js');
  assert.equal(batteryInfo({}), null);
  const b = batteryInfo({ battery: { voltage_v: 3.49, time: null, trend_v_per_day: -0.02, level: 'sleep' } });
  assert.equal(b.low, true); assert.equal(b.sleep, true); assert.match(b.text, /3,49 V ↘/);
  assert.equal(batteryInfo({ latest: { battery_v: 12.4 } }).low, false);
});

test('siteKind følger hva stasjonen er, ikke leverandøren', async () => {
  const { siteKind, siteLabel } = await import('../../public/wind.js');
  assert.equal(siteKind({ site: 'takeoff', source: 'kilde-a' }), 'peak');
  assert.equal(siteKind({ site: 'landing', source: 'kilde-a' }), 'landing');
  assert.equal(siteKind({ site: 'valley' }), 'low');
  assert.equal(siteKind({ kind: 'road' }), 'road');
  assert.equal(siteKind({ source: 'kilde-a' }), 'other');
  assert.equal(siteLabel({}), 'Annet');
});

test('tempBand deler temperaturen i bånd', async () => {
  globalThis.window ??= { addEventListener() {} };
  const { tempBand } = await import('../../public/map.js');
  assert.equal(tempBand(null), null);
  assert.equal(tempBand(-12), 't1');
  assert.equal(tempBand(0), 't3');
  assert.equal(tempBand(25), 't7');
});

test('srcGroups og hideSrc: veistasjoner har egen bryter, og landet velges for seg', async () => {
  const { srcGroups, passes, countryOf } = await import('../../public/wind.js');
  const h = { id: 'a', source: 'kilde-a', kind: 'official', lat: 61, lon: 9 };
  const m = { id: 'b', source: 'kilde-b', kind: 'official', lat: 61, lon: 9 };
  const sv = { id: 'c', source: 'kilde-b', kind: 'road', lat: 63, lon: 13, tz: 'Europe/Stockholm' };
  assert.deepEqual(srcGroups(h), ['gruppe-a']);
  assert.deepEqual(srcGroups(m), ['gruppe-b']);
  assert.deepEqual(srcGroups(sv), []);
  assert.equal(countryOf(sv), 'SE');
  assert.equal(countryOf({ country: 'fi', tz: 'Europe/Oslo' }), 'FI', 'landet fra API-et går foran tidssonen');
  assert.equal(passes(h, { hideSrc: ['gruppe-a'] }), false);
  assert.equal(passes(m, { hideSrc: ['gruppe-a'] }), true);
  assert.equal(passes(sv, { roads: true, country: 'NO' }), false);
  assert.equal(passes(sv, { roads: true, country: 'SE' }), true);
  assert.equal(passes(sv, { roads: false, country: 'SE' }), false);
});

test('region, fylke, kommune og by/sted: valg i filteret og søk', async () => {
  const { passes, matches, placeText, regionOf, countyOf } = await import('../../public/wind.js');
  const s = { id: 'x', name: 'Testmast', source: 'kilde-a', kind: 'official', tz: 'Europe/Oslo', lat: 68.8, lon: 16.5,
    county: 'Testfylke', municipality: 'Testkommune', locality: 'Testbygda' };
  assert.equal(regionOf(s), 'Nord-Norge');
  assert.equal(countyOf(s), 'Testfylke');
  assert.equal(placeText(s), 'Testbygda, Testkommune');
  assert.equal(placeText({ municipality: 'Testby', locality: 'Testby' }), 'Testby');
  assert.equal(placeText({}), null);
  assert.equal(passes(s, { regions: ['Nord-Norge'] }), true);
  assert.equal(passes(s, { regions: ['Vestlandet'] }), false);
  assert.equal(passes(s, { counties: ['Testfylke'] }), true);
  assert.equal(passes(s, { counties: ['Annet fylke'] }), false);
  assert.equal(passes({ ...s, county: null }, { counties: [''] }), true, '«Uten fylke» kan velges');
  for (const q of ['testkommune', 'testbygda', 'testfylke', 'nord-norge', 'norge']) assert.ok(matches(s, q), q);
});

test('landet kommer av tidssonen, og gruppene, merkene og formen av kildene fra API-et', async () => {
  const { srcGroups, passes, regionOf, sourceOf, sourceKind, SOURCE_TAG, SRC_GROUPS, REGION_ORDER, isLocal, mapTag, officialGroup, sourceCredits } = await import('../../public/wind.js');
  const fi = { id: 'f', source: 'kilde-c', kind: 'official', lat: 68.4, lon: 23.6, tz: 'Europe/Helsinki' };
  const lokal = { id: 'e', source: 'kilde-a', kind: 'private', lat: 61, lon: 9 };
  assert.equal(regionOf(fi), 'Nord-Finland');
  assert.ok(REGION_ORDER.includes('Nord-Finland'));
  assert.deepEqual(srcGroups(fi), ['other']);
  assert.equal(SOURCE_TAG[sourceKind(fi)], 'Kilde C');
  assert.equal(passes(fi, { country: 'FI' }), true);
  assert.equal(passes(fi, { country: 'SE', hideSrc: ['gruppe-b'] }), false);
  // En kilde med eget merke vinner over typen privat
  assert.equal(sourceOf(lokal), 'kilde-a');
  assert.deepEqual(srcGroups(lokal), ['gruppe-a']);
  assert.equal(isLocal(lokal), true);
  assert.equal(isLocal({ source: 'kilde-b', kind: 'official' }), false);
  assert.equal(isLocal({ kind: 'private' }), true, 'egne stasjoner er lokale');
  assert.equal(mapTag({ source: 'kilde-b', kind: 'official' }), 'KB');
  assert.equal(mapTag({ source: 'kilde-b', kind: 'road' }), 'VEI');
  assert.equal(mapTag(lokal), '');
  assert.equal(officialGroup(), 'gruppe-b');
  assert.deepEqual(Object.keys(SRC_GROUPS), ['gruppe-a', 'gruppe-b', 'own', 'other']);
  assert.deepEqual(sourceCredits().map((x) => x.credit_url), ['https://b.example.invalid/']);
  assert.deepEqual(srcGroups({ source: 'kilde-c', kind: 'official', lat: 61, lon: 9 }), ['other'], 'uten gruppe: andre');
});

test('uten kilder fra API-et finnes bare egne og andre', async () => {
  const { setSources: set, SRC_GROUPS, sourceOf, SOURCES } = await import('../../public/wind.js');
  set([{ id: 'private', label: 'Overstyrt' }, { id: '' }, null]);
  assert.equal(SOURCES.private, 'Egen stasjon', 'de innebygde kan ikke overstyres');
  assert.deepEqual(Object.keys(SRC_GROUPS), ['own', 'other']);
  assert.equal(sourceOf({ source: 'kilde-a', kind: 'official' }), 'other');
  set(KILDER);
});

test('stasjonsnummeret vises og står i adressen; kildens id bare for åpne kilder, og den interne id-en aldri', async () => {
  const { stationNo, shownId, sourceStationId, stationHref } = await import('../../public/wind.js');
  assert.equal(stationNo({ id: 'x-1', number: 10001 }), '10001');
  assert.equal(stationHref({ id: 'x-1', number: 10001 }), '#/stasjon/10001');
  assert.equal(stationNo({ id: 'x-1' }), null);
  assert.equal(shownId({ id: 'x-1' }), 'x-1', 'uten nummer: id i adressen');
  assert.equal(sourceStationId({ kind: 'official', source_station_id: 820 }), '820');
  assert.equal(sourceStationId({ kind: 'private', source_station_id: '42' }), null);
});

test('NOTAM «i dag» slutter ved neste lokale midnatt, også når sommertida slutter', async () => {
  const { notamWindow } = await import('../../public/map.js');
  const prev = process.env.TZ;
  // Norsk tid for testen (Node leser TZ på nytt når den endres)
  process.env.TZ = 'Europe/Oslo';
  const now = new Date(2026, 9, 25, 1, 30).getTime(); // natta vintertida begynner (i Norge)
  const [, end] = notamWindow({ kind: 'today' }, now);
  const e = new Date(end);
  assert.deepEqual([e.getDate(), e.getHours(), e.getMinutes()], [26, 0, 0]);
  if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev;
});
