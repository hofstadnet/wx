// Dagskvotene i varselmodulen (fc/src/quota.js): samtidige kall kan ikke gå over grensen. Ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spend, usage } from '../../fc/src/quota.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const now = Date.UTC(2026, 6, 15, 12);

test('samtidige reservasjoner går aldri over grensen, og et nytt døgn begynner på 0', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  const ok = await Promise.all(Array.from({ length: 8 }, () => spend(db, 'quota-ahead', 3, 10, now)));
  assert.equal(ok.filter(Boolean).length, 3);
  assert.deepEqual(await usage(db, 'quota-ahead', now), { day: '2026-07-15', used: 9 });
  assert.equal(await spend(db, 'quota-ahead', 2, 10, now), false, 'ingen delvis reservasjon');
  assert.equal(await spend(db, 'quota-ahead', 1, 10, now), true);
  assert.equal(await spend(db, 'quota-ahead', 11, 10, now + 86400e3), false, 'større enn grensen');
  assert.equal(await spend(db, 'quota-ahead', 4, 10, now + 86400e3), true);
  assert.deepEqual(await usage(db, 'quota-ahead', now + 86400e3), { day: '2026-07-16', used: 4 });
  assert.equal((await usage(db, 'quota-thermal', now)).used, 0, 'kvotene er hver for seg');
  // Samme form som før, så eldre rader og avlesninger virker
  assert.deepEqual(JSON.parse((await db.prepare("SELECT v FROM fc_kv WHERE k = 'quota-ahead'").first()).v), { day: '2026-07-16', used: 4 });
});

test('en eldre rad fra i går nullstilles ved første reservasjon i dag', async () => {
  const db = await memoryD1();
  await ensureSchema(db);
  await db.prepare("INSERT INTO fc_kv (k, v) VALUES ('quota-thermal', ?)").bind(JSON.stringify({ day: '2026-07-14', used: 1499 })).run();
  assert.equal(await spend(db, 'quota-thermal', 5, 1500, now), true);
  assert.deepEqual(await usage(db, 'quota-thermal', now), { day: '2026-07-15', used: 5 });
});
