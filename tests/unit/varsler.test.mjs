// Varsler til Konto (src/varsler.js): varselet om favorittene for i dag og i morgen og antall enheter, bare for
// personen selv, uten adressen hos push-tjenesten, etter kontrakten. Oppdiktede personer, steder og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { alertsFor } from '../../src/varsler.js';
import { saveSub } from '../../src/webpush.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const check = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/produkt-varsler.json', import.meta.url))));
const valid = (v) => assert.ok(check(v), JSON.stringify(check.errors));

test('varselet for i morgen og enhetene, bare for personen, uten adressen', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const now = Date.UTC(2026, 11, 29, 19);
  const ep = 'https://fcm.googleapis.com/fcm/send/hemmelig-del-av-adressen';
  await saveSub(db, 'p1', ep, now);
  await saveSub(db, 'p1', 'https://updates.push.services.mozilla.com/wpush/v2/annen-enhet', now);
  await saveSub(db, 'p2', 'https://updates.push.services.mozilla.com/wpush/v2/p2', now);
  const ins = (p, date, sites) => db.prepare('INSERT INTO fit_notices (person, date, sites, at) VALUES (?1, ?2, ?3, ?4)').bind(p, date, JSON.stringify(sites), 1).run();
  await ins('p1', '2026-12-28', [{ name: 'Gammel' }]);
  await ins('p1', '2026-12-30', [{ name: 'Oppdiktet topp', windows: [{ from: 11, to: 15 }] }]);
  await ins('p2', '2026-12-30', []);
  const r = await alertsFor(db, 'p1', now);
  valid(r);
  assert.equal(r.devices, 2);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].due, '2026-12-30');
  assert.equal(r.items[0].category, 'favoritt');
  assert.match(r.items[0].title, /Oppdiktet topp kan passe i morgen/);
  assert.ok(!JSON.stringify(r).includes('hemmelig'));
  // Ingen steder som passer, eller ingen enheter: tom liste
  const p2 = await alertsFor(db, 'p2', now);
  valid(p2);
  assert.deepEqual(p2.items, []); assert.equal(p2.devices, 1);
  assert.deepEqual(await alertsFor(db, 'p3', now), { v: 1, part: 'vaeret', items: [], devices: 0 });
});
