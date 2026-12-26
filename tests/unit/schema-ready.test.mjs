import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

// Feil fra drift (des. 2026): et løfte for skjemaet som ble startet i ett kall og hang, ble delt med alle senere kall i
// isolatet, så stasjonene svarte 500 til neste publisering. Et kall som henger, skal aldri stoppe de neste.
test('skjemasjekken: et kall som henger, stopper ikke de neste', async () => {
  const db = await memoryD1();
  let hang = true;
  const real = db.batch;
  db.batch = (stmts) => (hang ? new Promise(() => {}) : real(stmts));
  ensureSchema(db); // henger, som et kall som ble avsluttet underveis
  hang = false;
  const second = await Promise.race([ensureSchema(db).then(() => 'ok'), new Promise((r) => setTimeout(() => r('henger'), 2000))]);
  assert.equal(second, 'ok');
  // Etter en vellykket sjekk spør den ikke databasen igjen
  let calls = 0;
  db.prepare = ((p) => (sql) => { calls++; return p(sql); })(db.prepare);
  await ensureSchema(db);
  assert.equal(calls, 0);
});

test('skjemasjekken: to samtidige kall ved kald start legger ikke til samme kolonne to ganger', async () => {
  const db = await memoryD1();
  await Promise.all([ensureSchema(db), ensureSchema(db)]);
  const cols = (await db.prepare('PRAGMA table_info(stations)').all()).results.map((r) => r.name);
  assert.ok(cols.includes('visibility'));
});
