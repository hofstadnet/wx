// Små rettinger etter en uavhengig gjennomgang: manglende verdier, ugyldige datoer, posisjoner og varsler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localToUnix } from '../../src/time.js';
import { FORMATS } from '../../src/formats/index.js';
import { putStation, stationsNear } from '../../src/api.js';
import { alertKey } from '../../src/notify.js';
import { memoryD1 } from './helpers.mjs';

test('formatet elements: null og tom tekst er manglende vind, ikke vindstille', () => {
  const doc = { data: [{ sourceId: 'ST1:0', referenceTime: '2026-07-15T12:00:00.000Z', observations: [
    { elementId: 'wind_speed', value: null, timeOffset: 'PT0H', timeResolution: 'PT10M' },
    { elementId: 'air_temperature', value: 4.5, timeOffset: 'PT0H', timeResolution: 'PT10M' },
  ] }] };
  const rows = FORMATS.elements.parse(JSON.stringify(doc), {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].wind_ms ?? null, null);
  assert.equal(rows[0].temp_c, 4.5);
});

test('lokal tid: 30. februar og timen som hoppes over ved sommertid gir null', () => {
  assert.equal(localToUnix(2026, 2, 30, 12, 0, 0, 'Europe/Oslo'), null);
  assert.equal(localToUnix(2026, 3, 29, 2, 30, 0, 'Europe/Oslo'), null);
  assert.equal(localToUnix(2026, 3, 29, 3, 30, 0, 'Europe/Oslo'), Date.UTC(2026, 2, 29, 1, 30) / 1000);
});

test('posisjon utenfor gyldig område stoppes, og nærhetssøk uten punkt stoppes', async () => {
  const db = await memoryD1();
  await assert.rejects(putStation(db, 'x-1', { name: 'X', kind: 'official', lat: 120, lon: 10 }), /breddegrad/);
  await assert.rejects(putStation(db, 'x-1', { name: 'X', kind: 'official', lat: 60 }), /både/);
  await assert.rejects(stationsNear(db, null, 10, 20), /ugyldig punkt/);
  await assert.rejects(stationsNear(db, '', '', 20), /ugyldig punkt/);
});

test('samme varsel med ny måleverdi er samme hendelse', () => {
  assert.equal(alertKey('Lavt batteri: 3,55 V'), alertKey('Lavt batteri: 3,54 V'));
  assert.notEqual(alertKey('Lavt batteri: 3,55 V'), alertKey('Batteriet faller raskt'));
  assert.equal(alertKey('Lavt batteri: stasjonen sender ikke'), 'Lavt batteri: stasjonen sender ikke');
});

test('svar som er for store, stoppes underveis i lesingen', async () => {
  const { readLimited } = await import('../../src/harvest.js');
  let pulled = 0;
  const body = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1000)); if (pulled > 100) c.close(); } });
  assert.equal(await readLimited(new Response(body), 5000), null);
  assert.ok(pulled < 20, `leste ${pulled} biter`);
  assert.equal((await readLimited(new Response('abc'), 5000)).byteLength, 3);
  assert.equal(await readLimited(new Response('x', { headers: { 'Content-Length': '999999' } }), 5000), null);
});

test('stasjon fra en felles kilde som stopper, får varsel selv om kilden går', async () => {
  const { healthJob } = await import('../../src/health.js');
  const { storeObs } = await import('../../src/harvest.js');
  const db = await memoryD1();
  const at = Date.UTC(2026, 6, 15, 12) / 1000;
  const { ensureSchema } = await import('../../src/schema.js');
  await ensureSchema(db);
  await db.prepare(`INSERT INTO feeds (id, station, format, url, enabled) VALUES ('alle', '*', 'measurements', 'https://example.invalid/', 1)`).run();
  for (const [id, ref] of [['h-1', 'measurements:1'], ['h-2', 'measurements:2']]) {
    await putStation(db, id, { name: id, kind: 'official', source_ref: ref });
  }
  await storeObs(db, 'h-1', [{ time: at - 600, wind_ms: 3 }]);
  await storeObs(db, 'h-2', [{ time: at - 10 * 3600, wind_ms: 3 }]);
  const r = await healthJob(db, at);
  assert.equal(r.alerts['h-2'], 'stopped');
  assert.equal(r.alerts['h-1'], undefined);
});

test('med Flylogg koblet til avgjør Flylogg alene, ALLOWED_USERS gjelder bare uten bindingen', async () => {
  const { accessFor } = await import('../../src/access.js');
  const env = { OWNER_EMAIL: 'eier@example.invalid', ALLOWED_USERS: 'gammel@example.invalid' };
  assert.ok(await accessFor('gammel@example.invalid', env));
  const flights = { hasWeatherAccess: async (e) => e === 'ny@example.invalid' };
  assert.equal(await accessFor('gammel@example.invalid', { ...env, FLIGHTS: flights }), null);
  assert.ok(await accessFor('ny@example.invalid', { ...env, FLIGHTS: flights }));
  assert.equal((await accessFor('eier@example.invalid', { ...env, FLIGHTS: flights })).owner, true);
});

test('isingsflagget regnes fra den sammenslåtte raden når temperatur og fukt kommer hver for seg, og fjernes ved retting', async () => {
  const { storeObs } = await import('../../src/harvest.js');
  const db = await memoryD1();
  await putStation(db, 'st-q', { name: 'Toppen', kind: 'official' });
  const t = Date.UTC(2026, 0, 15, 12) / 1000;
  await storeObs(db, 'st-q', [{ time: t, temp_c: -2, wind_ms: 4 }]);
  await storeObs(db, 'st-q', [{ time: t, rh_pct: 97 }]);
  assert.equal((await db.prepare('SELECT flags FROM obs WHERE time = ?').bind(t).first()).flags & 1, 1);
  await storeObs(db, 'st-q', [{ time: t, temp_c: 3 }]);
  assert.equal((await db.prepare('SELECT flags FROM obs WHERE time = ?').bind(t).first()).flags & 1, 0);
});
