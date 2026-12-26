// Målt temperaturfall nær et sted (src/lapse.js). Oppdiktede stasjoner, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickPair, lapseOf, airOf, lapseNear } from '../../src/lapse.js';
import { putStation } from '../../src/api.js';
import { storeObs } from '../../src/harvest.js';
import { rollupHours } from '../../src/history.js';
import { healthJob } from '../../src/health.js';
import { memoryD1 } from './helpers.mjs';

const at = Date.UTC(2026, 6, 1, 11) / 1000;

test('paret er laveste og høyeste stasjon med temperatur, nær nok og langt nok fra hverandre i høyde', () => {
  const s = (id, masl, t, km = 5) => ({ id, name: id, masl, km, t });
  const p = pickPair([s('A', 40, 15), s('B', 1000, 8), s('C', 500, null), s('D', 1500, 2, 60)]);
  assert.deepEqual([p.low.id, p.high.id], ['A', 'B']);
  assert.equal(lapseOf(p.low, p.high), 7.3);
  assert.equal(pickPair([s('A', 40, 15), s('B', 300, 13)]), null, 'for liten høydeforskjell');
  assert.equal(airOf(9.3), 'nesten tørradiabatisk');
  assert.equal(airOf(5), 'stabilt');
});

test('temperaturfallet fra stasjonene i wx, fra rå målinger eller timeverdier, uten stasjoner bare for eieren', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-dal', { name: 'Dalen', kind: 'official', lat: 68.8, lon: 16.4, masl: 50 });
  await putStation(db, 'st-topp', { name: 'Toppen', kind: 'official', lat: 68.85, lon: 16.4, masl: 1050 });
  await putStation(db, 'st-privat', { name: 'Privat', kind: 'private', lat: 68.81, lon: 16.4, masl: 1400 });
  await storeObs(db, 'st-dal', [{ time: at - 600, temp_c: 18 }]);
  await storeObs(db, 'st-topp', [{ time: at - 1200, temp_c: 10 }]);
  await storeObs(db, 'st-privat', [{ time: at - 600, temp_c: 4 }]);
  const r = await lapseNear(db, 68.8, 16.4, { at });
  assert.deepEqual([r.low.id, r.high.id, r.lapse_c_per_km, r.air], ['st-dal', 'st-topp', 8, 'middels']);
  assert.equal((await lapseNear(db, 68.8, 16.4, { at, owner: true })).high.id, 'st-privat');
  // Gamle tidspunkt: fra timeverdiene
  const old = at - 40 * 86400;
  await storeObs(db, 'st-dal', [{ time: old, temp_c: 20 }]);
  await storeObs(db, 'st-topp', [{ time: old, temp_c: 11 }]);
  await rollupHours(db, old - 3600, old + 3600);
  await db.prepare('DELETE FROM obs WHERE time < ?').bind(at - 86400).run();
  assert.equal((await lapseNear(db, 68.8, 16.4, { at: old + 3600 })).lapse_c_per_km, 9);
  // Midt i timen er den ikke over ennå: tall målt senere i timen brukes ikke
  assert.equal((await lapseNear(db, 68.8, 16.4, { at: old + 1800 })).none, true);
  assert.equal((await lapseNear(db, 60, 10, { at })).none, true);
  await assert.rejects(lapseNear(db, 'x', 10), RangeError);
});

test('nøyaktig 0,0 i noen timer er en ekte temperatur, og blir stående', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Kald', kind: 'official' });
  await storeObs(db, 'st-1', Array.from({ length: 12 }, (_, i) => ({ time: at - i * 600, wind_ms: 3, temp_c: 0 })));
  assert.deepEqual((await healthJob(db, at)).no_temp, []);
  assert.equal((await db.prepare('SELECT COUNT(temp_c) AS n FROM obs').first()).n, 12);
});

test('stasjon uten temperaturmåler: 0,0 lagres som manglende og merket, eldre målinger røres ikke, og slås av igjen', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Uten måler', kind: 'official' });
  const oldTime = at - 3 * 86400;
  await storeObs(db, 'st-1', [{ time: oldTime, wind_ms: 3, temp_c: 0 }]);
  await storeObs(db, 'st-1', Array.from({ length: 26 }, (_, i) => ({ time: at - i * 3500, wind_ms: 3, temp_c: 0 })));
  const r = await healthJob(db, at);
  assert.deepEqual(r.no_temp, ['st-1']);
  assert.equal((await db.prepare('SELECT temp_c FROM obs WHERE time = ?').bind(oldTime).first()).temp_c, 0, 'eldre 0,0 blir stående');
  const m = await db.prepare('SELECT COUNT(*) AS n, COUNT(temp_c) AS t FROM obs WHERE temp_masked = 1').first();
  assert.ok(m.n >= 24 && m.t === 0);
  await storeObs(db, 'st-1', [{ time: at + 60, wind_ms: 3, temp_c: 0 }]);
  const row = await db.prepare('SELECT temp_c, temp_masked FROM obs WHERE time = ?').bind(at + 60).first();
  assert.deepEqual([row.temp_c, row.temp_masked], [null, 1]);
  await storeObs(db, 'st-1', [{ time: at + 120, wind_ms: 3, temp_c: 2.5 }]);
  await healthJob(db, at + 180);
  assert.equal((await db.prepare(`SELECT no_temp FROM stations WHERE id = 'st-1'`).first()).no_temp, 0);
});

test('skybasen fra en lav stasjon med duggpunkt som ikke er veistasjon, med middelet over timen', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-vei', { name: 'Veien', kind: 'road', lat: 61.2, lon: 10.3, masl: 150 });
  await putStation(db, 'st-dal', { name: 'Dalen', kind: 'official', lat: 61.21, lon: 10.3, masl: 200 });
  await putStation(db, 'st-topp', { name: 'Toppen', kind: 'official', lat: 61.25, lon: 10.3, masl: 1000 });
  await storeObs(db, 'st-vei', [{ time: at - 300, temp_c: 22, dewpoint_c: 2 }]);
  await storeObs(db, 'st-dal', [{ time: at - 3000, temp_c: 17, dewpoint_c: 7 }, { time: at - 300, temp_c: 19, dewpoint_c: 7 }]);
  await storeObs(db, 'st-topp', [{ time: at - 300, temp_c: 11 }]);
  const r = await lapseNear(db, 61.2, 10.3, { at });
  assert.equal(r.base_station.id, 'st-dal');
  assert.equal(r.base_m, 200 + 125 * 11);
  assert.equal(r.low.id, 'st-vei', 'veistasjonen kan fortsatt brukes til temperaturfallet');
  assert.equal(r.low.dewpoint_c, 2);
  assert.equal('road' in r.low, false);
  // Bare én stasjon: skybase uten temperaturfall
  await db.prepare(`DELETE FROM obs WHERE station <> 'st-dal'`).run();
  const one = await lapseNear(db, 61.2, 10.3, { at });
  assert.equal(one.none, undefined);
  assert.equal(one.lapse_c_per_km, undefined);
  assert.equal(one.base_m, 1575);
});

test('tiden til RPC-en kan være sekunder, millisekunder eller ISO-tid', async () => {
  const { toSeconds } = await import('../../src/lapse.js');
  assert.equal(toSeconds(at), at);
  assert.equal(toSeconds(at * 1000), at);
  assert.equal(toSeconds(new Date(at * 1000).toISOString()), at);
  assert.equal(toSeconds(undefined), undefined);
  assert.throws(() => toSeconds('i går'), RangeError);
});

test('skybase fra én stasjon alene', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-ene', { name: 'Ene', kind: 'official', lat: 69.5, lon: 18.0, masl: 100 });
  await storeObs(db, 'st-ene', [{ time: at - 600, temp_c: 12, dewpoint_c: 8 }]);
  const r = await lapseNear(db, 69.5, 18.0, { at });
  assert.equal(r.none, undefined);
  assert.equal(r.base_m, 600);
  assert.equal(r.lapse_c_per_km, undefined);
});
