// Hvem man ringer (src/contacts.js): kontrakten, og at et nummer som mangler, sies å mangle. Oppdiktede enheter og numre.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { contacts } from '../../src/contacts.js';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
const schema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/contacts.json', import.meta.url))));
const valid = (v) => assert.ok(schema(v), JSON.stringify(schema.errors));
const q = (o) => new URLSearchParams(o);

const UNIT = { icao: 'XXPR', name: 'Prøveby', type: 'TWR', phones: [{ text: '+47 00 00 00 01', tel: '+4700000001' }], extra: [{ text: '+47 00 00 00 09', tel: '+4700000009', label: 'Oppgitt til klubben' }], via: 'aip' };
const OK = { ok: true, km: 0, contactNotice: 'Numrene er fra AIP.', sources: { NO: { edition: '2026-11-26-AIRAC/html/index.html', at: 1, units: 2 } },
  contacts: [{ zone: { id: 1, name: 'PRØVEBY CTR', type: 'CTR', cls: 'D', lo: 0, hi: 762 }, inside: true, km: 0, country: 'NO', unit: UNIT },
    { zone: { name: 'UTENNUMMER TIZ', type: 'TIZ', cls: 'G' }, inside: true, km: 0, country: 'NO', unit: null }] };

test('svaret følger kontrakten, med utgaven og bare feltene der', async () => {
  let asked;
  const r = await contacts({ AIRSPACE: { contacts: async (a) => { asked = a; return OK; } } }, q({ lat: '61.40001', lon: '10.5', km: '0' }));
  assert.deepEqual(asked, { lat: 61.4, lon: 10.5, km: 0 });
  valid(r.body);
  assert.equal(r.body.edition, '2026-11-26');
  assert.deepEqual(r.body.contacts[0].unit, { name: 'Prøveby', type: 'TWR', icao: 'XXPR', phones: [{ text: '+47 00 00 00 01', tel: '+4700000001' }], extra: [{ text: '+47 00 00 00 09', tel: '+4700000009', label: 'Oppgitt til klubben' }] });
  assert.deepEqual(r.body.contacts[0].zone, { name: 'PRØVEBY CTR', type: 'CTR', cls: 'D' });
  assert.equal(r.body.contacts[1].unit, null);
});

test('nede eller uten binding: missing, og feil punkt gir 400', async () => {
  const down = await contacts({ AIRSPACE: { contacts: async () => { throw new Error('nede'); } } }, q({ lat: '61', lon: '10' }));
  valid(down.body);
  assert.deepEqual([down.body.missing, down.body.contacts.length], [true, 0]);
  assert.equal((await contacts({}, q({ lat: '61', lon: '10' }))).body.missing, true);
  assert.equal((await contacts({}, q({ lat: 'x', lon: '10' }))).status, 400);
  assert.equal((await contacts({}, q({ lat: '61', lon: '10', km: '99' }))).status, 400);
});
