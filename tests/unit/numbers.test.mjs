// Faste stasjonsnumre: fra 10001, i rekkefølge, og aldri gjenbrukt etter sletting. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberJob } from '../../src/numbers.js';
import { putStation, stations } from '../../src/api.js';
import { memoryD1 } from './helpers.mjs';

test('numrene deles ut én gang, og et slettet nummer brukes ikke igjen', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-b', { name: 'B', kind: 'official', visibility: 'all', source_ref: 'kilde:820' });
  await putStation(db, 'st-a', { name: 'A', kind: 'private', visibility: 'all', source_ref: 'kilde:77' });
  assert.deepEqual(await numberJob({ WX_DB: db }), { numbered: 2 });
  let s = Object.fromEntries((await stations(db, { owner: true })).map((x) => [x.id, x]));
  assert.deepEqual([s['st-a'].number, s['st-b'].number], [10001, 10002]);
  assert.equal(s['st-b'].source_station_id, '820');
  assert.equal(s['st-a'].source_station_id, null);
  await db.prepare('DELETE FROM stations WHERE id = ?').bind('st-b').run();
  await putStation(db, 'st-c', { name: 'C', kind: 'official', visibility: 'all' });
  await numberJob({ WX_DB: db });
  s = Object.fromEntries((await stations(db, { owner: true })).map((x) => [x.id, x]));
  assert.equal(s['st-c'].number, 10003);
  assert.equal(s['st-c'].source_station_id, null);
  assert.deepEqual(await numberJob({ WX_DB: db }), { numbered: 0 });
});
