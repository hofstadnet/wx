// Klassifisering, flere sensorer på samme sted, HTML-rapporten og indre samsvar. Oppdiktede stasjoner og verdier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestSite, sourceOf, siteOf } from '../../src/classify.js';
import { parseHtmlTable } from '../../src/formats/htmltable.js';
import { withinLimits } from '../../src/limits.js';
import { putStation, putFeed, stations } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { memoryD1 } from './helpers.mjs';
import { ensureSchema } from '../../src/schema.js';

test('beliggenheten foreslås forsiktig og kan overstyres', () => {
  assert.equal(suggestSite({ kind: 'road', masl: 700 }), 'road');
  assert.equal(suggestSite({ kind: 'official', masl: 650 }), 'mountain');
  assert.equal(suggestSite({ kind: 'official', masl: 40 }), null);
  assert.equal(suggestSite({ kind: 'official', masl: null }), null);
  assert.deepEqual(siteOf({ kind: 'official', masl: 650, site: 'takeoff', site_auto: 0 }), { site: 'takeoff', site_auto: false });
  assert.deepEqual(siteOf({ kind: 'official', masl: 650, site: null, site_auto: 1 }), { site: 'mountain', site_auto: true });
});

test('kilden er id-en fra databasen, ellers privat eller annen', () => {
  assert.equal(sourceOf({ kind: 'private', source_id: null }), 'private');
  assert.equal(sourceOf({ kind: 'official', source_id: 'kilde-a' }), 'kilde-a');
  assert.equal(sourceOf({ kind: 'private', source_id: 'kilde-lokal' }), 'kilde-lokal', 'en privat stasjon med kilde får kilden');
  assert.equal(sourceOf({ kind: 'road', source_id: null }), 'other');
  assert.equal(sourceOf({ kind: 'official', source_id: 'Ugyldig Id!' }), 'other');
});

test('stasjonene får kilden fra seg selv, fra sin egen kilde eller fra kilden med mange stasjoner i formatet', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare("INSERT INTO sources (id, label) VALUES ('kilde-a', 'Kilde A'), ('kilde-b', 'Kilde B'), ('kilde-c', 'Kilde C')").run();
  await putStation(db, 'a-1', { name: 'Med kilde', kind: 'official', source: 'kilde-c', source_ref: 'measurements:1' });
  await putStation(db, 'a-2', { name: 'Fra feed', kind: 'official', source_ref: 'measurements:2' });
  await putStation(db, 'a-3', { name: 'Egen kilde', kind: 'private' });
  await putStation(db, 'a-4', { name: 'Uten', kind: 'official' });
  await putFeed(db, 'alle', { station: '*', format: 'measurements', url: 'https://example.invalid/alle', source: 'kilde-a' }, FORMATS);
  await putFeed(db, 'a-3-naa', { station: 'a-3', format: 'fields-now', url: 'https://example.invalid/a3', source: 'kilde-b' }, FORMATS);
  const by = Object.fromEntries((await stations(db, { owner: true })).map((s) => [s.id, s.source]));
  assert.deepEqual(by, { 'a-1': 'kilde-c', 'a-2': 'kilde-a', 'a-3': 'kilde-b', 'a-4': 'other' });
  await assert.rejects(putStation(db, 'a-5', { name: 'X', source: 'finnes-ikke' }), /ukjent kilde/);
  await assert.rejects(putFeed(db, 'x', { station: 'a-4', format: 'fields-now', url: 'https://example.invalid/x', source: 'nei' }, FORMATS), /ukjent kilde/);
});

const page = (wind = 'SSW at 7.2 m/s', t = '-3.0&deg;C') => `<html><body><table>
  <tr><td>Current Weather at Testfjellet</td></tr>
  <tr><td><font>Temperature</font></td><td><b>${t}</b></td></tr>
  <tr><td>Humidity</td><td>91% </td></tr><tr><td>Dewpoint</td><td>-4.3°C</td></tr>
  <tr><td>Wind</td><td>${wind}</td></tr><tr><td>Barometer</td><td>1011.0 mb &amp; Steady</td></tr>
  <tr><td>Rain Rate</td><td>0.4 mm/hr</td></tr>
  <tr><td>High Temperature</td><td>Low Temperature</td></tr><tr><td>Temperature</td><td>9.9°C</td></tr>
</table></body></html>`;

test('HTML-rapporten leses ut fra etikettene, med tiden fra svaret', () => {
  const at = Date.UTC(2026, 6, 15, 12, 30, 41) / 1000;
  const [o] = parseHtmlTable(page(), { lastMinute: at });
  assert.deepEqual(o, { time: at - 41, temp_c: -3, dewpoint_c: -4.3, rh_pct: 91, dir_deg: 202.5, wind_ms: 7.2, pressure_hpa: 1011 });
  assert.equal(parseHtmlTable(page('Calm'), { lastMinute: at })[0].wind_ms, 0);
  assert.equal(parseHtmlTable(page('NE at 18 km/h', '50.0°F'), { lastMinute: at })[0].wind_ms, 5);
  assert.equal(parseHtmlTable(page('NE at 18 km/h', '50.0°F'), { lastMinute: at })[0].temp_c, 10);
  // Tegnsettet: ° lest som latin1 fra UTF-8
  assert.equal(parseHtmlTable(page('N at 1 m/s', '-0.5Â°C'), { lastMinute: at })[0].temp_c, -0.5);
  assert.throws(() => parseHtmlTable('{"a":1}', { lastMinute: at }), /ukjent filformat/);
  assert.throws(() => parseHtmlTable(page(), {}), /mangler tid/);
  assert.deepEqual(parseHtmlTable('<html><td>Ingenting</td></html>', { lastMinute: at }), []);
});

test('indre samsvar: kast under middel, minste over middel og duggpunkt over temperatur blir null', () => {
  const o = withinLimits({ time: 1, wind_ms: 6, gust_ms: 4, wind_min_ms: 7, temp_c: 1, dewpoint_c: 3 });
  assert.deepEqual([o.wind_ms, o.gust_ms, o.wind_min_ms, o.temp_c, o.dewpoint_c], [6, null, null, 1, null]);
  assert.equal(withinLimits({ time: 1, wind_ms: 0, gust_ms: 0 }).gust_ms, 0, 'null vind er en måling, ikke en mangel');
  assert.equal(withinLimits({ time: 1, radiation_wm2: 2000, snow_cm: 40 }).radiation_wm2, null);
});

test('to sensorer på samme sted, med beliggenhet satt av eieren og ekstra lenke', async () => {
  const db = await memoryD1();
  await putStation(db, 'pws-u', { name: 'Testfjellet ultralyd', kind: 'private', masl: 600, place: 'testfjellet', sensor: 'ultrasonic' });
  await putStation(db, 'pws-c', { name: 'Testfjellet skål', kind: 'private', masl: 600, place: 'testfjellet', sensor: 'cup', site: 'takeoff', info_url: 'https://example.invalid/side' });
  await putFeed(db, 'pws-c-naa', { station: 'pws-c', format: 'html-table', url: 'https://example.invalid/c.htm' }, FORMATS);
  const list = await stations(db, { owner: true });
  const u = list.find((s) => s.id === 'pws-u'), c = list.find((s) => s.id === 'pws-c');
  assert.deepEqual([u.place, u.sensor, u.site, u.site_auto, u.source], ['testfjellet', 'ultrasonic', 'mountain', true, 'private']);
  assert.deepEqual([c.place, c.sensor, c.site, c.site_auto, c.info_url], ['testfjellet', 'cup', 'takeoff', false, 'https://example.invalid/side']);
  assert.equal((await stations(db)).length, 0, 'private stasjoner er bare for eieren');
  await assert.rejects(putStation(db, 'x', { name: 'X', site: 'tak' }), RangeError);
  await assert.rejects(putStation(db, 'x', { name: 'X', info_url: 'javascript:alert(1)' }), RangeError);
});

test('endring av en stasjon beholder feltene som ikke er med', async () => {
  const db = await memoryD1();
  await putStation(db, 'hf-1', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001', place: 'sted-1', sensor: 'cup',
    info_url: 'https://example.invalid/i', tz: 'Europe/Oslo', masl: 600, sectors: '200-280', site: 'takeoff' });
  await putStation(db, 'hf-1', { name: 'Nytt navn', area: 'Testdalen' });
  let [s] = await stations(db);
  assert.deepEqual([s.name, s.area, s.place, s.sensor, s.info_url, s.site, s.site_auto, s.elevation_m],
    ['Nytt navn', 'Testdalen', 'sted-1', 'cup', 'https://example.invalid/i', 'takeoff', false, 600]);
  assert.deepEqual(s.sectors, [{ from: 200, to: 280, quality: 'good' }]);
  assert.equal((await db.prepare('SELECT source_ref FROM stations').first()).source_ref, 'measurements:9001');
  // Tom tekst fjerner, tom beliggenhet betyr «foreslå selv», og site_auto kan ikke settes direkte
  await putStation(db, 'hf-1', { sensor: '', site: '', site_auto: 0, sectors: '' });
  [s] = await stations(db);
  assert.deepEqual([s.sensor, s.site, s.site_auto, s.sectors], [null, 'mountain', true, null]);
  await assert.rejects(putStation(db, 'ny-1', { area: 'X' }), /mangler navn/);
});
