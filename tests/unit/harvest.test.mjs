import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harvest } from '../../src/harvest.js';
import { putStation, putFeed, stations, observations } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { currentFile, memoryD1 } from './helpers.mjs';

const URL_A = 'https://stasjon.example.invalid/naa.txt';

async function setup({ enabled = true } = {}) {
  const db = await memoryD1();
  await putStation(db, 'test-1', { name: 'Testfjellet', lat: 60, lon: 10, masl: 500 });
  await putFeed(db, 'test-1-naa', { station: 'test-1', format: 'fields-now', url: URL_A, enabled }, FORMATS);
  return db;
}

const at = Date.UTC(2026, 6, 15, 12, 31, 0) / 1000;

test('henter, lagrer og planlegger neste henting', async () => {
  const db = await setup();
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return new Response(currentFile(), { headers: { ETag: '"a1"', 'Last-Modified': new Date(at * 1000).toUTCString() } });
  };
  const [r] = await harvest({ WX_DB: db, USER_AGENT: 'wx-test' }, { fetcher, at });
  assert.equal(r.kind, 'new');
  assert.equal(calls[0].url, URL_A);
  assert.equal(calls[0].headers['User-Agent'], 'wx-test');
  const [s] = await stations(db, { owner: true });
  assert.equal(s.latest.wind_ms, 5.1);
  assert.ok(r.next_at > at);
  assert.equal((await observations(db, 'test-1', at - 3600, at, { owner: true })).length, 1);

  // Neste gang sendes ETag, og 304 gir ingen nye rader
  const fetch2 = async (_u, init) => { assert.equal(init.headers['If-None-Match'], '"a1"'); return new Response(null, { status: 304 }); };
  const [r2] = await harvest({ WX_DB: db }, { fetcher: fetch2, at: r.next_at });
  assert.equal(r2.kind, 'same');
});

test('kilder som ikke er slått på, hentes ikke', async () => {
  const db = await setup({ enabled: false });
  const out = await harvest({ WX_DB: db }, { fetcher: async () => { throw new Error('skal ikke hentes'); }, at });
  assert.equal(out.length, 0);
});

test('feil fra kilden gir lengre pause', async () => {
  const db = await setup();
  const [r] = await harvest({ WX_DB: db }, { fetcher: async () => new Response('nei', { status: 503 }), at });
  assert.equal(r.kind, 'error');
  assert.equal(r.next_at, at + 60);
});

test('ugyldig stasjon og tidsrom avvises', async () => {
  const db = await setup();
  await assert.rejects(observations(db, "x'; DROP", 0, 1), RangeError);
  await assert.rejects(observations(db, 'test-1', 0, 40 * 86400, { owner: true }), RangeError);
});
