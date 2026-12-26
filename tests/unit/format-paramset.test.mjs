// Formatet «param-set»: ett svar per parameter med mange stasjoner. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseParamSet } from '../../src/formats/paramset.js';
import { FORMATS } from '../../src/formats/index.js';

const t = Date.UTC(2026, 6, 15, 12) * 1;
const paramSetDoc = (key, values) => JSON.stringify({ parameter: { key: String(key) }, station: values.map(([k, v, q = 'G']) => ({
  key: k, name: 'Test', value: v == null ? null : [{ date: t, value: v, quality: q }] })) });

test('parametrene blir felt i kontrakten, med omregning og bare godkjente verdier', () => {
  assert.equal(FORMATS['param-set'].multi, true);
  assert.equal(FORMATS['param-set'].wholeRows, false, 'feltene kommer i hver sin fil og må slås sammen');
  assert.deepEqual(parseParamSet(paramSetDoc(4, [['900001', '4.8'], ['900002', '3', 'R'], ['900003', null]])),
    [{ ref: '900001', time: t / 1000, wind_ms: 4.8 }]);
  assert.deepEqual(parseParamSet(paramSetDoc(8, [['900001', '0.35']]))[0].snow_cm, 35);
  assert.deepEqual(parseParamSet(paramSetDoc(39, [['900001', '-2.1', 'Y']]))[0].dewpoint_c, -2.1);
  assert.throws(() => parseParamSet(paramSetDoc(999, [])), /ukjent filformat/);
  assert.throws(() => parseParamSet('<html>'), /ikke JSON/);
});
