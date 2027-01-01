// Jobbene i varselmodulen til Status: utfallet lagres (fc/src/runjob.js), og Været sender dem i detail.jobs
// (fcJobs og sendStatus i src/status.js). Oppdiktede jobber, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runJob, saveJob, jobsState, FC_JOBS } from '../../fc/src/runjob.js';
import { fcJobs, sendStatus } from '../../src/status.js';
import { ensureSchema as fcSchema } from '../../fc/src/schema.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const H = 3600e3;
const NOW = Date.UTC(2027, 0, 10, 12);

test('utfallet av jobbene lagres, og en jobb som ikke har gått, er sen eller aldri kjørt', async (t) => {
  t.mock.method(console, 'log', () => {});
  const db = await memoryD1(); await fcSchema(db);
  await runJob('fc-collect', async () => ({ n: 2 }), 50, db);
  await runJob('fc-verify', async () => { throw new Error('hemmelig.example.invalid svarte ikke'); }, 50, db);
  const list = await jobsState(db);
  const by = Object.fromEntries(list.map((j) => [j.id, j]));
  assert.equal(list.length, Object.keys(FC_JOBS).length);
  assert.equal(by['fc-collect'].state, 'ok'); assert.equal(by['fc-collect'].every_h, 1);
  assert.equal(by['fc-verify'].state, 'failed'); assert.equal(by['fc-verify'].error, 'feil');
  assert.equal(by['fc-klaff'].state, 'never');
  assert.ok(!JSON.stringify(list).includes('example.invalid'), 'feilteksten fra jobben lagres ikke');
  // Siste vellykkede blir stående når neste kjøring feiler
  await saveJob(db, 'fc-grid', null, NOW - 3 * H);
  await saveJob(db, 'fc-grid', 'tidsfrist', NOW - 2 * H);
  const grid = (await jobsState(db, NOW)).find((j) => j.id === 'fc-grid');
  assert.deepEqual([grid.state, grid.ok_at, grid.last_at], ['failed', new Date(NOW - 3 * H).toISOString(), new Date(NOW - 2 * H).toISOString()]);
  await saveJob(db, 'fc-grid', null, NOW - 2 * H);
  assert.equal((await jobsState(db, NOW)).find((j) => j.id === 'fc-grid').state, 'late');
});

test('Været sender jobbene i varselmodulen i detail.jobs, uten å endre sin egen tilstand', async () => {
  assert.deepEqual(fcJobs(null), []);
  const clean = fcJobs([{ id: 'fc-collect', state: 'failed', last_at: '2027-01-10T11:23:00Z', ok_at: null, every_h: 1, error: 'noe annet' }, { id: 'harvest', state: 'ok' }, { id: 'fc-x', state: 'rar' }]);
  assert.deepEqual(clean, [{ id: 'fc-collect', state: 'failed', last_at: '2027-01-10T11:23:00.000Z', ok_at: null, ms: null, n: null, every_h: 1, error: null, fetch: true, label: 'Værvarsler' }]);
  const db = await memoryD1(); await ensureSchema(db);
  const got = [];
  const at = Math.floor(NOW / 1000);
  const FC = { jobs: async () => [{ id: 'fc-collect', state: 'failed', last_at: new Date(NOW).toISOString(), every_h: 1, error: 'feil' }] };
  await sendStatus({ WX_DB: db, FC, STATUS: { report: async (s) => { got.push(s); return { ok: true }; } } }, { at });
  assert.ok(got[0].detail.jobs.some((j) => j.id === 'fc-collect' && j.state === 'failed'));
  assert.equal(got[0].jobs['fc-collect'], undefined, 'ikke i jobs, så tilstanden til Været er den samme');
  assert.ok(got[0].detail.jobs.find((j) => j.id === 'harvest').every_h > 0, 'jobbene i Været har takten');
  // Hentingene er merket med et kort navn til «Henter nå» på statussiden, de andre jobbene ikke
  assert.deepEqual([got[0].detail.jobs.find((j) => j.id === 'harvest').fetch, got[0].detail.jobs.find((j) => j.id === 'harvest').label], [true, 'Målinger']);
  assert.equal(got[0].detail.jobs.find((j) => j.id === 'backup')?.fetch, undefined);
  // Svarer ikke varselmodulen, går rapporten uten dem
  const slow = { jobs: () => new Promise(() => {}) };
  const t0 = Date.now();
  await sendStatus({ WX_DB: db, FC: slow, STATUS: { report: async (s) => { got.push(s); return { ok: true }; } } }, { at });
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(!got[1].detail.jobs.some((j) => j.id.startsWith('fc-')));
});
