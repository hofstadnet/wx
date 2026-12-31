// «Last ned alt ditt» fra Været (src/eksport.js): varslene i nettleseren, uten adressen hos push-tjenesten.
// Oppdiktede personer og adresser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFor } from '../../src/eksport.js';
import { saveSub } from '../../src/webpush.js';
import { memoryD1 } from './helpers.mjs';
import { ensureSchema } from '../../src/schema.js';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const check = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/produkt-eksport.json', import.meta.url))));
const valid = (v) => assert.ok(check(v), JSON.stringify(check.errors));

test('eksporten har enhetene og varslene til personen, ikke adressen hos push-tjenesten eller andres data (F08)', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const ep = 'https://fcm.googleapis.com/fcm/send/hemmelig-del-av-adressen';
  await saveSub(db, 'p1', ep, Date.UTC(2026, 11, 29, 17));
  await saveSub(db, 'p2', 'https://updates.push.services.mozilla.com/wpush/v2/annen', Date.UTC(2026, 11, 29, 17));
  await db.prepare('INSERT INTO fit_notices (person, date, sites, at, pushed) VALUES (?1, ?2, ?3, ?4, ?5)').bind('p1', '2026-12-30', JSON.stringify([{ name: 'Oppdiktet', windows: [] }]), Math.floor(Date.UTC(2026, 11, 29, 17, 30) / 1000), 1).run();
  await db.prepare('INSERT INTO fit_notices (person, date, sites, at) VALUES (?1, ?2, ?3, ?4)').bind('p2', '2026-12-30', '[]', 1).run();
  const r = await exportFor(db, 'p1');
  valid(r);
  valid(await exportFor(db, 'p3'));
  assert.equal(r.part, 'vaeret');
  assert.equal(r.files.length, 1);
  const { enheter, varsler } = r.files[0].json;
  assert.deepEqual(enheter, [{ tjeneste: 'fcm.googleapis.com', lagt_til: '2026-12-29T17:00:00.000Z', sist_tatt_imot: null, feil_paa_rad: 0 }]);
  assert.deepEqual(varsler, [{ dato: '2026-12-30', steder: [{ name: 'Oppdiktet', windows: [] }], laget: '2026-12-29T17:30:00.000Z', enheter_som_tok_imot: 1 }]);
  assert.ok(!JSON.stringify(r).includes('hemmelig'), 'adressen hos push-tjenesten er ikke med');
  assert.ok(!JSON.stringify(r).includes('mozilla'), 'ingenting fra andre');
  assert.deepEqual((await exportFor(db, 'p3')).files, [], 'uten data: ingen filer');
  assert.deepEqual((await exportFor(db, null)).files, []);
});
