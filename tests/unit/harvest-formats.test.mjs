// Innsamlingen med formatene for mange stasjoner: kobling til stasjonene som er lagt inn, status per stasjon, egen
// kilde for én stasjon og sammenslåing av felt fra flere kilder. Oppdiktede kilder, stasjoner og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harvest } from '../../src/harvest.js';
import { putStation, putFeed, stations, observations, parseSectors } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { memoryD1 } from './helpers.mjs';

const at = Date.UTC(2026, 6, 15, 12, 20) / 1000;
const open = JSON.stringify({ units: { wind: { speed: 'km/h' } }, data: [
  { stationId: 9001, dateTime: '2026-07-15T12:15:00+00:00', wind: { speed: 18, gust: 36, speedMin: 0, direction: 270 }, temperature: 12.5, humidity: 60 },
  { stationId: 9002, error: 'Battery empty!', errorCode: 'low_batt' },
  { stationId: 9003, dateTime: '2026-07-15T12:15:00+00:00', wind: { speed: 5, gust: 7, direction: 90 }, temperature: 3 },
] });

test('ett svar for mange stasjoner lagrer bare stasjonene som er lagt inn, og viser status', async () => {
  const db = await memoryD1();
  await putStation(db, 'ka-1', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001', sectors: '200-280, 180-200:marginal', area: 'Testdalen' });
  await putStation(db, 'ka-2', { name: 'Testbakken', kind: 'official', source_ref: 'measurements:9002' });
  await putFeed(db, 'ka-alle', { station: '*', format: 'measurements', url: 'https://kilde.example.invalid/?s=all', enabled: true, min_s: 300 }, FORMATS);
  await harvest({ WX_DB: db }, { fetcher: async () => new Response(open), at });
  assert.equal((await observations(db, 'ka-1', at - 3600, at)).length, 1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 1, '9003 er ikke lagt inn og lagres ikke');
  const list = await stations(db);
  const s1 = list.find((s) => s.id === 'ka-1'), s2 = list.find((s) => s.id === 'ka-2');
  assert.deepEqual(s1.sectors, [{ from: 200, to: 280, quality: 'good' }, { from: 180, to: 200, quality: 'marginal' }]);
  assert.equal(s1.area, 'Testdalen');
  assert.equal(s1.status, null);
  assert.equal(s2.status, 'Lavt batteri: stasjonen sender ikke');
});

test('stasjon * bare for formater med mange stasjoner, og sektorene sjekkes', async () => {
  const db = await memoryD1();
  await assert.rejects(putFeed(db, 'x', { station: '*', format: 'fields-now', url: 'https://example.invalid/a' }, FORMATS), RangeError);
  assert.throws(() => parseSectors('200-400'), RangeError);
  assert.throws(() => parseSectors([{ from: 1, to: 2, quality: 'bra' }]), RangeError);
  assert.deepEqual(parseSectors('330-20'), [{ from: 330, to: 20, quality: 'good' }]);
  assert.equal(parseSectors(''), null);
  await assert.rejects(putStation(db, 'x-1', { name: 'X', source_ref: 'measurements 1' }), RangeError);
});

test('en stasjon med egen kilde hentes bare derfra, og får status fra den', async () => {
  const db = await memoryD1();
  await putStation(db, 'ka-1', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001' });
  await putFeed(db, 'ka-alle', { station: '*', format: 'measurements', url: 'https://kilde.example.invalid/?s=all', enabled: true }, FORMATS);
  await putFeed(db, 'ka-1-live', { station: 'ka-1', format: 'measurements', url: 'https://kilde.example.invalid/live/?s=9001', enabled: true }, FORMATS);
  const env = { WX_DB: db };
  const seen = [];
  const live = JSON.stringify({ stationId: 9001, dateTime: '2026-07-15 12:19:00', wind: { speed: 4.2, gust: 6.1, unit: 'm/s', direction: 265 } });
  await harvest(env, { at, fetcher: async (u) => { seen.push(new URL(u).pathname); return new Response(new URL(u).pathname === '/live/' ? live : open); } });
  assert.deepEqual(seen.sort(), ['/', '/live/']);
  const rows = await observations(db, 'ka-1', at - 3600, at);
  assert.deepEqual(rows.map((r) => r.wind_ms), [4.2], 'bare målingen fra den egne kilden');
  await db.prepare('UPDATE feeds SET next_at = 0').run();
  await harvest(env, { at: at + 120, fetcher: async (u) => new Response(new URL(u).pathname === '/live/'
    ? JSON.stringify({ stationId: 9001, error: 'Battery empty!', errorCode: 'low_batt' }) : open) });
  assert.equal((await stations(db)).find((s) => s.id === 'ka-1').status, 'Lavt batteri: stasjonen sender ikke');
});

test('flere parametere slås sammen til én måling per stasjon og time, og bare stasjonene som er lagt inn lagres', async () => {
  const t = Date.UTC(2026, 6, 15, 12) * 1;
  const doc = (key, values) => JSON.stringify({ parameter: { key: String(key) }, station: values.map(([k, v]) => ({
    key: k, name: 'Test', value: [{ date: t, value: v, quality: 'G' }] })) });
  const db = await memoryD1();
  await putStation(db, 'kb-900001', { name: 'Testfjellet', kind: 'official', source_ref: 'param-set:900001', masl: 900 });
  for (const p of [1, 4]) {
    await putFeed(db, `kb-${p}`, { station: '*', format: 'param-set', url: `https://kilde.example.invalid/parameter/${p}/data.json`, enabled: true, min_s: 1800 }, FORMATS);
  }
  await harvest({ WX_DB: db }, { at, fetcher: async (u) => new Response(
    /parameter\/1\//.test(u) ? doc(1, [['900001', '11.5'], ['900009', '3']]) : doc(4, [['900001', '6.2']]),
    { headers: { 'Content-Type': 'application/json' } }) });
  const o = await observations(db, 'kb-900001', at - 3600, at);
  assert.equal(o.length, 1);
  assert.deepEqual([o[0].temp_c, o[0].wind_ms], [11.5, 6.2]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 1);
});

test('én stasjon på pause: felles henting lagrer de andre, egen kilde hentes ikke, og alt går igjen etterpå', async () => {
  const { updateCollection, collection } = await import('../../src/collection.js');
  const { healthJob } = await import('../../src/health.js');
  const db = await memoryD1();
  await putStation(db, 'ka-1', { name: 'Testtoppen', kind: 'official', source_ref: 'measurements:9001' });
  await putStation(db, 'ka-3', { name: 'Testdalen', kind: 'official', source_ref: 'measurements:9003' });
  await putFeed(db, 'ka-alle', { station: '*', format: 'measurements', url: 'https://kilde.example.invalid/?s=all', enabled: true }, FORMATS);
  await putFeed(db, 'ka-3-live', { station: 'ka-3', format: 'measurements', url: 'https://kilde.example.invalid/live/?s=9003', enabled: true }, FORMATS);
  const env = { WX_DB: db };
  await updateCollection(db, { items: [{ kind: 'stations', id: 'ka-1' }, { kind: 'stations', id: 'ka-3' }], seconds: -1 }, at);
  const seen = [];
  await harvest(env, { at, fetcher: async (u) => { seen.push(new URL(u).pathname); return new Response(open); } });
  assert.deepEqual(seen, ['/'], 'den egne kilden til stasjonen på pause hentes ikke');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 0, 'ingenting for stasjonene på pause');
  await db.prepare("UPDATE feeds SET fails = 3 WHERE id = 'ka-3-live'").run();
  const health = await healthJob(db, at + 7 * 3600);
  assert.ok(!JSON.stringify(health).includes('ka-3-live'), 'kontrollen varsler ikke om en stasjon på pause');
  const view = await collection(db);
  assert.equal(view.stations.find((s) => s.id === 'ka-1').pause_until, -1);
  assert.ok(!JSON.stringify(view).includes('example.invalid'), 'ingen adresser i oversikten');
  await assert.rejects(updateCollection(db, { items: [{ kind: 'stations', id: 'ka-1' }], group: 'X' }, at), RangeError);
  await updateCollection(db, { items: [{ kind: 'stations', id: 'ka-1' }], seconds: 0 }, at);
  await db.prepare('UPDATE feeds SET next_at = 0').run();
  await harvest(env, { at: at + 60, fetcher: async () => new Response(open) });
  assert.equal((await observations(db, 'ka-1', at - 3600, at + 60)).length, 1, 'ka-1 får målinger igjen');
  assert.equal((await observations(db, 'ka-3', at - 3600, at + 60)).length, 0, 'ka-3 er fortsatt på pause');
});
