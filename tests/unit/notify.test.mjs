// Varsel på e-post per stasjon (src/notify.js). Oppdiktede stasjoner og adresser på example.invalid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notifyJob } from '../../src/notify.js';
import { putStation, stations } from '../../src/api.js';
import { memoryD1 } from './helpers.mjs';

test('av som standard, én e-post per endring, og ikke samme varsel to ganger', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testtoppen', kind: 'official' });
  await putStation(db, 'st-2', { name: 'Testdalen', kind: 'official' });
  await db.prepare(`UPDATE stations SET alert = 'Har stoppet'`).run();
  const sent = [];
  const env = { WX_DB: db, EMAIL: { send: async (m) => { sent.push(m); return { messageId: 'x' }; } }, ALERT_FROM: 'vaer@example.invalid', ALERT_TO: 'eier@example.invalid' };
  assert.deepEqual(await notifyJob({ WX_DB: db }), { skipped: 'ikke satt opp' });
  assert.deepEqual(await notifyJob(env), { sent: 0 }, 'ingen stasjon har valgt varsel');
  await putStation(db, 'st-1', { notify: true, name: 'Testtoppen' });
  assert.equal((await stations(db, { owner: true })).find((s) => s.id === 'st-1').notify, true);
  assert.equal('notify' in (await stations(db)).find((s) => s.id === 'st-1'), false, 'bare eieren ser valget');
  assert.deepEqual(await notifyJob(env), { sent: 1 });
  assert.equal(sent[0].to, 'eier@example.invalid');
  assert.match(sent[0].subject, /Testtoppen: Har stoppet/);
  assert.deepEqual(await notifyJob(env), { sent: 0 }, 'samme varsel sendes ikke igjen');
  await db.prepare(`UPDATE stations SET alert = NULL WHERE id = 'st-1'`).run();
  assert.deepEqual(await notifyJob(env), { sent: 0 }, 'i orden først etter to kjøringer uten varsel');
  assert.deepEqual(await notifyJob(env), { sent: 1 });
  assert.match(sent[1].text, /i orden igjen/);
  // Feil ved sending: varselet regnes ikke som sendt
  await db.prepare(`UPDATE stations SET alert = 'Lavt batteri' WHERE id = 'st-1'`).run();
  await assert.rejects(notifyJob({ ...env, EMAIL: { send: async () => { throw new Error('nede'); } } }), /nede/);
  assert.deepEqual(await notifyJob(env), { sent: 1 });
});

test('testvarsel sendes én gang når det er bestilt', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testtoppen', kind: 'official' });
  const sent = [];
  const env = { WX_DB: db, EMAIL: { send: async (m) => { sent.push(m); } }, ALERT_FROM: 'vaer@example.invalid', ALERT_TO: 'eier@example.invalid' };
  await db.prepare(`INSERT INTO app_kv (k, v) VALUES ('notify:test', '1')`).run();
  assert.deepEqual(await notifyJob(env), { sent: 0, test: true });
  assert.match(sent[0].subject, /TESTVARSEL/);
  assert.deepEqual(await notifyJob(env), { sent: 0 });
  assert.equal(sent.length, 1);
});

test('varsel som slår av og på, gir ikke ny e-post hver kjøring', async () => {
  const db = await memoryD1();
  await putStation(db, 'st-1', { name: 'Testtoppen', kind: 'official', notify: true });
  const sent = [];
  const env = { WX_DB: db, EMAIL: { send: async (m) => { sent.push(m); } }, ALERT_FROM: 'vaer@example.invalid', ALERT_TO: 'eier@example.invalid' };
  const set = (a) => db.prepare('UPDATE stations SET alert = ? WHERE id = ?').bind(a, 'st-1').run();
  for (let i = 0; i < 10; i++) { await set(i % 2 ? null : 'Mulig ising'); await notifyJob(env); }
  assert.equal(sent.length, 1, 'bare det første varselet');
  // Borte i to kjøringer: i orden. Kommer straks tilbake: holdes til det har gått seks timer
  await set(null); await notifyJob(env); await notifyJob(env);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /i orden igjen/);
  await set('Mulig ising'); await notifyJob(env);
  assert.equal(sent.length, 2, 'samme varsel igjen innen seks timer sendes ikke');
  await db.prepare('UPDATE stations SET notify_at = notify_at - 6 * 3600 WHERE id = ?').bind('st-1').run();
  await notifyJob(env);
  assert.equal(sent.length, 3);
  // Et annet varsel sendes med en gang
  await set('Lavt batteri'); await notifyJob(env);
  assert.equal(sent.length, 4);
});
