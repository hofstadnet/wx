import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiUsage } from '../../src/aiusage.js';

// En liten falsk database: app_kv med oppsettet og tabellene for forbruket
function fakeDb(kv, tables) {
  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async first() {
          const k = /FROM app_kv/.test(sql) ? args[0] ?? (sql.match(/k = '([a-z_]+)'/) || [])[1] : null;
          return k && kv[k] ? { v: JSON.stringify(kv[k]), value: JSON.stringify(kv[k]) } : null;
        },
        async all() {
          const t = (sql.match(/FROM ([a-z_]+)/) || [])[1];
          return { results: (tables[t] || []).filter((r) => args.includes(r.month)) };
        },
        async run() { return {}; },
      };
      return stmt;
    },
  };
}

test('kall og tokens per funksjon denne og forrige måned, og tokens uten deling for seg', async () => {
  const conf = { url: 'https://api.example.invalid/v1', auth: 'TEST_KEY', max_month: 50 };
  const db = fakeDb(
    { daytext: { ...conf, models: ['model-a-1', 'model-b-1'] }, vision: { ...conf, model: 'model-a-1', max_month: 600 } },
    {
      daytext_usage: [{ month: '2027-01', done: 2, failed: 1, tokens: 1500, in_tok: 1000, out_tok: 300 }],
      vision_usage: [{ month: '2026-12', done: 84, failed: 0, tokens: 352247, in_tok: 0, out_tok: 0 }, { month: '2026-10', done: 1, failed: 0, tokens: 9 }],
    });
  const got = await aiUsage(db, Date.parse('2027-01-05T12:00:00Z'));
  assert.deepEqual(got, [
    { id: 'daytext', month: '2027-01', model: 'model-a-1', calls: 2, failed: 1, in_tok: 1000, out_tok: 300, tokens: 200, cap: 50 },
    { id: 'vision', month: '2026-12', model: 'model-a-1', calls: 84, failed: 0, in_tok: 0, out_tok: 0, tokens: 352247, cap: null },
  ]);
});

test('tom liste når tabellene mangler', async () => {
  const db = { prepare: () => ({ bind() { return this; }, first: async () => { throw new Error('no such table'); }, all: async () => { throw new Error('no such table'); } }) };
  assert.deepEqual(await aiUsage(db), []);
});
