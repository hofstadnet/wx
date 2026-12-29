import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runJob } from '../../fc/src/runjob.js';

test('en jobb i timesjobben som henger, logges som tidsfrist, og den neste går likevel', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (x) => lines.push(JSON.parse(x)));
  await runJob('heng', () => new Promise(() => {}), 20);
  await runJob('neste', async () => ({ ok: 1 }), 20);
  await runJob('feil', async () => { throw new Error('x'); }, 20);
  assert.deepEqual(lines, [{ job: 'heng', error: 'tidsfrist' }, { job: 'neste', ok: 1 }, { job: 'feil', error: 'feil' }]);
});
