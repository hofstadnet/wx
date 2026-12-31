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

// Codex F23 (31.12.2026): skjemaet kjøres bare når definisjonen er endret, så en kald start koster ett oppslag
test('skjemasjekken: med samme merke i app_kv blir det ett oppslag, med et annet hele skjemaet', async () => {
  const { schemaMark } = await import('../../src/schema.js');
  const db = await memoryD1();
  await ensureSchema(db);
  const row = await db.prepare(`SELECT v FROM app_kv WHERE k = 'schema'`).first();
  assert.equal(row.v, await schemaMark());
  // Et nytt isolat (nytt objekt mot samme database) med samme merke: bare oppslaget av merket
  const again = Object.create(db);
  let sql = [];
  again.prepare = (q) => { sql.push(q); return db.prepare(q); };
  again.batch = (s) => { sql.push('batch'); return db.batch(s); };
  await ensureSchema(again);
  assert.deepEqual(sql, [`SELECT v FROM app_kv WHERE k = 'schema'`]);
  // Annet merke (ny kode eller gjenopprettet database): hele skjemaet, og merket skrives på nytt
  await db.prepare(`UPDATE app_kv SET v = 'gammel' WHERE k = 'schema'`).run();
  const third = Object.create(db);
  sql = [];
  third.prepare = (q) => { sql.push(q); return db.prepare(q); };
  third.batch = (s) => { sql.push('batch'); return db.batch(s); };
  await ensureSchema(third);
  assert.ok(sql.filter((q) => q === 'batch').length >= 3);
  assert.equal((await db.prepare(`SELECT v FROM app_kv WHERE k = 'schema'`).first()).v, await schemaMark());
});
