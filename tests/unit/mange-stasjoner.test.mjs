// Stasjonslista med mange stasjoner (over 2 400), og siste gode svar når databasen feiler. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stations } from '../../src/api.js';
import { ensureSchema } from '../../src/schema.js';
import { errorCode } from '../../src/errors.js';
import { memoryD1 } from './helpers.mjs';

test('2 500 stasjoner: lista har alle, med kilde og oppløsning fra kildene', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const st = [];
  for (let i = 0; i < 2500; i++) {
    st.push(db.prepare(`INSERT INTO stations (id, name, lat, lon, kind, visibility, source_ref) VALUES (?, ?, ?, ?, 'official', 'all', ?)`)
      .bind(`a-${90000 + i}`, `Test ${i}`, 60 + i / 1000, 10, `elements:ST${90000 + i}`));
    st.push(db.prepare(`INSERT INTO obs (station, time, wind_ms) VALUES (?, ?, ?)`).bind(`a-${90000 + i}`, 1784116800 + i, i % 20));
  }
  st.push(db.prepare(`INSERT INTO stations (id, name, kind, visibility) VALUES ('st-egen', 'Egen', 'official', 'all')`));
  st.push(db.prepare(`INSERT INTO feeds (id, station, format, url, enabled, period_s) VALUES ('f-1', 'st-egen', 'elements', 'https://example.invalid/x', 1, 600)`));
  st.push(db.prepare(`INSERT INTO feeds (id, station, format, url, enabled, period_s, source) VALUES ('f-2', 'st-egen', 'elements', 'https://example.invalid/y', 1, 300, 'kilde-a')`));
  st.push(db.prepare(`INSERT INTO feeds (id, station, format, url, enabled, source) VALUES ('f-alle', '*', 'elements', 'https://example.invalid/alle', 1, 'kilde-b')`));
  for (let i = 0; i < st.length; i += 500) await db.batch(st.slice(i, i + 500));
  const t0 = Date.now();
  const list = await stations(db);
  assert.equal(list.length, 2501);
  assert.ok(Date.now() - t0 < 5000);
  const egen = list.find((s) => s.id === 'st-egen');
  assert.equal(egen.resolution_s, 300);
  assert.equal(egen.source, 'kilde-a');
  assert.equal(list.find((s) => s.id === 'a-90001').source, 'kilde-b', 'fra kilden med mange stasjoner i samme format');
  assert.equal(list.find((s) => s.id === 'a-90007').latest.wind_ms, 7);
  assert.ok(JSON.stringify(list).length < 4 * 1024 * 1024);
});

test('feilkoden i loggen har bare navn og D1-kode', () => {
  assert.equal(errorCode(new Error('D1_ERROR: overloaded, adresse https://example.invalid/x')), 'Error:D1_ERROR');
  assert.equal(errorCode(new TypeError('noe med https://example.invalid')), 'TypeError');
  assert.equal(errorCode(null), 'Error');
});
