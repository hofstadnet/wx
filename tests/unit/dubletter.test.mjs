// Samme måler fra to kilder: stasjonen med duplicate_of vises ikke i lista, men målingene kan fortsatt hentes.
// Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putStation, stations, observations } from '../../src/api.js';
import { memoryD1 } from './helpers.mjs';

test('stasjonen med duplicate_of er borte fra lista, og historikken er urørt', async () => {
  const db = await memoryD1();
  await putStation(db, 'kilde-a-1', { name: 'Testfjell', kind: 'official', visibility: 'all' });
  await putStation(db, 'kilde-b-1', { name: 'Testfjell', kind: 'official', visibility: 'all' });
  await db.prepare('INSERT INTO obs (station, time, temp_c) VALUES (?, ?, ?)').bind('kilde-b-1', 1784116800, -3).run();
  await db.prepare('UPDATE stations SET duplicate_of = ? WHERE id = ?').bind('kilde-a-1', 'kilde-b-1').run();
  for (const owner of [false, true]) assert.deepEqual((await stations(db, { owner })).map((s) => s.id), ['kilde-a-1']);
  const o = await observations(db, 'kilde-b-1', 1784116800 - 60, 1784116800 + 60, { owner: true });
  assert.equal(o[0].temp_c, -3);
});
