// Administrasjonen av kilder og stasjoner: test uten lagring, av/på, sletting og feiltekst uten adresse.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectFeed, harvest, testFeed } from '../../src/harvest.js';
import { putStation, putFeed, feeds, feedForTest, setFeedEnabled, deleteFeed, deleteStation, observations, stations } from '../../src/api.js';
import { FORMATS } from '../../src/formats/index.js';
import { currentFile, memoryD1 } from './helpers.mjs';
import { collection, updateCollection } from '../../src/collection.js';
import { freshness } from '../../src/status.js';

const URL_A = 'https://stasjon.example.invalid/hemmelig/naa.txt';
const at = Date.UTC(2026, 6, 15, 12, 31, 0) / 1000;

async function setup(enabled = false) {
  const db = await memoryD1();
  await putStation(db, 'test-1', { name: 'Testfjellet', lat: 60, lon: 10, masl: 500 });
  await putFeed(db, 'test-1-naa', { station: 'test-1', format: 'fields-now', url: URL_A, enabled }, FORMATS);
  return db;
}

test('Hent nå lagrer målingen før planlagt tid, og avviser parallelle og gjentatte forsøk', async () => {
  const db = await setup(true), env = { WX_DB: db };
  const id = 'test-1-naa';
  await db.prepare('UPDATE feeds SET next_at = ?, min_s = 180').bind(at + 120).run();
  let hits = 0;
  const fetcher = async () => { hits++; return new Response(currentFile()); };
  const run = async (t) => collectFeed(env, await feedForTest(db, id), { at: t, fetcher, manual: true });
  const pair = await Promise.all([run(at), run(at)]);
  assert.equal(pair.filter((r) => r?.kind === 'new').length, 1);
  assert.equal(hits, 1);
  assert.equal((await observations(db, 'test-1', at - 3600, at, { owner: true })).length, 1);
  assert.equal((await collection(db)).rows[0].manual_at, at + 180);
  assert.equal(await run(at + 179), null);
  assert.equal((await run(at + 180)).kind, 'same');
  assert.equal(hits, 2);
});

test('Hent nå respekterer reservasjon, ventetid fra kilden, pause og avslått henting', async () => {
  const db = await setup(true), env = { WX_DB: db }, id = 'test-1-naa';
  let hits = 0;
  const run = async (t) => collectFeed(env, await feedForTest(db, id), { at: t, fetcher, manual: true });
  const fetcher = async () => {
    hits++;
    if (hits === 1) assert.equal(await run(at), null);
    return new Response(null, { status: 503, headers: { 'Retry-After': '3600' } });
  };
  await harvest(env, { at, fetcher });
  assert.equal((await collection(db)).rows[0].manual_at, at + 3600);
  assert.equal(await run(at + 3599), null);
  await updateCollection(db, { items: [{ kind: 'feeds', id }], seconds: -1 }, at);
  assert.equal(await run(at + 3600), null);
  await updateCollection(db, { items: [{ kind: 'feeds', id }], seconds: 0 }, at);
  await setFeedEnabled(db, id, false);
  assert.equal(await run(at + 3700), null);
  assert.equal(hits, 1);
});

test('valgt pause gjelder bare måleren, varer til fristen og sperrer også manuell test', async () => {
  const db = await setup(true), env = { WX_DB: db };
  const id = 'test-1-naa', items = [{ kind: 'feeds', id }];
  await db.prepare("INSERT INTO cameras (id, name, station, mode, image_url) VALUES (?, 'Test', 'test-1', 'image', ?)").bind(id, URL_A).run();
  await updateCollection(db, { items: [...items, { kind: 'cameras', id }], group: 'Testgruppe' }, at);
  await updateCollection(db, { items, seconds: 3600 }, at);
  const { rows } = await collection(db);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.fetch_group === 'Testgruppe'));
  assert.equal(rows.find((r) => r.kind === 'cameras').pause_until, 0);
  assert.ok(!JSON.stringify(rows).includes(URL_A));
  assert.deepEqual(await freshness(db, at), []);
  let hits = 0;
  const fetcher = async () => { hits++; return new Response(currentFile()); };
  await assert.rejects(testFeed(env, await feedForTest(db, id), fetcher, at), /pause/);
  await harvest(env, { fetcher, at: at + 3599 });
  assert.equal(hits, 0);
  await harvest(env, { fetcher, at: at + 3600 });
  assert.equal(hits, 1);
  await updateCollection(db, { items, seconds: -1 }, at);
  await updateCollection(db, { items, seconds: 86400 }, at);
  await harvest(env, { fetcher, at: at + 800000 });
  assert.equal(hits, 1);
  const before = (await feeds(db))[0];
  await updateCollection(db, { items, seconds: 0 }, at);
  assert.equal((await feeds(db))[0].next_at, before.next_at);
  await harvest(env, { fetcher, at: at + 800000 });
  assert.equal(hits, 2);
});

test('Test sender ingen forespørsel når stasjonen er på pause, men kan teste en henting som ikke er slått på', async () => {
  const db = await setup(false), env = { WX_DB: db }, id = 'test-1-naa';
  let hits = 0;
  const fetcher = async () => { hits++; return new Response(currentFile()); };
  assert.equal((await testFeed(env, await feedForTest(db, id), fetcher, at)).ok, true, 'ny henting kan testes før den slås på');
  assert.equal(hits, 1);
  await db.prepare('UPDATE feeds SET enabled = 1').run();
  for (const until of [-1, at + 3600]) {
    await db.prepare('UPDATE stations SET pause_until = ? WHERE id = ?').bind(until, 'test-1').run();
    await assert.rejects(testFeed(env, await feedForTest(db, id), fetcher, at), /Stasjonen er på pause/);
    await assert.rejects(testFeed(env, await feedForTest(db, id), fetcher, at), /Stasjonen er på pause/);
    assert.equal(await collectFeed(env, await feedForTest(db, id), { at, fetcher, manual: true }), null, 'Hent nå');
  }
  assert.equal(hits, 1);
  await db.prepare('UPDATE stations SET pause_until = ? WHERE id = ?').bind(at - 1, 'test-1').run();
  assert.equal((await testFeed(env, await feedForTest(db, id), fetcher, at)).ok, true, 'fristen er ute');
  assert.equal(hits, 2);
});

test('gruppevalg valideres før endring og kan ikke gi en avslått kilde tilgang', async () => {
  const db = await setup(false), items = [{ kind: 'feeds', id: 'test-1-naa' }];
  for (const change of [{ seconds: null }, { seconds: 12 }, { seconds: -1, group: 'Test' }, { group: 'x'.repeat(61) },
    { seconds: -1, items: [...items, { kind: 'cameras', id: 'ukjent' }] }]) {
    await assert.rejects(updateCollection(db, { items, ...change }), RangeError);
  }
  assert.equal((await feeds(db))[0].pause_until, 0);
  for (const seconds of [-1, 0]) await updateCollection(db, { items, seconds });
  assert.equal((await feeds(db))[0].enabled, 0);
});

test('testen henter én gang og lagrer ingenting', async () => {
  const db = await setup();
  const fetcher = async () => new Response(currentFile());
  const r = await testFeed({ WX_DB: db }, await feedForTest(db, 'test-1-naa'), fetcher, at);
  assert.equal(r.ok, true);
  assert.equal(r.rows, 1);
  assert.equal(r.latest.wind_ms, 5.1);
  assert.equal((await observations(db, 'test-1', at - 86400, at + 600, { owner: true })).length, 0);
  const [f] = await feeds(db);
  assert.equal(f.last_at, null);
});

test('feil lagres som kort tekst uten adressen', async () => {
  const db = await setup(true);
  await harvest({ WX_DB: db }, { fetcher: async () => new Response('nei', { status: 503 }), at });
  const [f] = await feeds(db);
  assert.equal(f.last_error, 'svar 503');
  await setFeedEnabled(db, 'test-1-naa', true);
  await harvest({ WX_DB: db }, { fetcher: async () => { throw new Error(`feil mot ${URL_A}`); }, at: at + 60 });
  const [g] = await feeds(db);
  assert.equal(g.last_error, 'feil');
  assert.ok(!String(g.last_error).includes('example.invalid'));
});

test('av og på, og sletting i riktig rekkefølge', async () => {
  const db = await setup();
  await setFeedEnabled(db, 'test-1-naa', true);
  assert.equal((await feeds(db))[0].enabled, 1);
  await assert.rejects(setFeedEnabled(db, 'finnes-ikke', true), /ukjent kilde/);
  await assert.rejects(deleteStation(db, 'test-1'), /kildene/);
  await deleteFeed(db, 'test-1-naa');
  await deleteStation(db, 'test-1');
  assert.equal((await stations(db)).length, 0);
});

test('slettet privat stasjon: timeverdier og historikk går også, så en ny stasjon med samme id ikke arver dem', async () => {
  const db = await memoryD1();
  await putStation(db, 'pr-x', { name: 'Privat', kind: 'private' });
  await db.prepare(`INSERT INTO obs_hour (station, hour, wind_ms, n) VALUES ('pr-x', 3600, 7, 1)`).run();
  await db.prepare(`INSERT INTO obs (station, time, wind_ms) VALUES ('pr-x', 3600, 7)`).run();
  await db.prepare(`INSERT INTO backfill (station, start, stop) VALUES ('pr-x', '2026-04-01', '2026-09-30')`).run();
  await deleteStation(db, 'pr-x');
  for (const t of ['obs', 'obs_hour', 'backfill']) {
    assert.equal((await db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE station = 'pr-x'`).first()).n, 0, t);
  }
  await putStation(db, 'pr-x', { name: 'Ny åpen', kind: 'official' });
  assert.equal((await observations(db, 'pr-x', 0, 7200)).length, 0);
});

test('en fil med bare urimelige verdier gir feilen «ingen gyldige verdier», ikke «ingenting nytt»', async () => {
  const db = await setup();
  const fetcher = async () => new Response(currentFile({ kn: 900, gustKn: 900, dir: 999, t: 99, rh: 500, p: 10, td: 99, cbFt: 99999 }));
  const r = await testFeed({ WX_DB: db }, await feedForTest(db, 'test-1-naa'), fetcher, at);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'ingen gyldige verdier');
  const cut = async () => new Response(currentFile().slice(0, 300));
  assert.equal((await testFeed({ WX_DB: db }, await feedForTest(db, 'test-1-naa'), cut, at)).error, 'filen er ufullstendig');
});

test('eieren av stasjonen er skilt fra kilden, og bare med når den er lagt inn', async () => {
  const { memoryD1 } = await import('./helpers.mjs');
  const { putStation, stations } = await import('../../src/api.js');
  const db = await memoryD1();
  await putStation(db, 'st-eid', { name: 'Testtoppen', kind: 'official', credit: 'Testleverandør', owner_name: 'Testklubben', owner_url: 'https://example.invalid/klubb' });
  await putStation(db, 'st-uten', { name: 'Testdalen', kind: 'official' });
  const list = await stations(db);
  assert.deepEqual(list.find((s) => s.id === 'st-eid').owner, { name: 'Testklubben', url: 'https://example.invalid/klubb' });
  assert.equal(list.find((s) => s.id === 'st-eid').credit, 'Testleverandør');
  assert.equal(list.find((s) => s.id === 'st-uten').owner, null);
  await assert.rejects(putStation(db, 'st-eid', { name: 'Testtoppen', owner_url: 'javascript:alert(1)' }), /ugyldig lenke/);
});

test('to kjøringer samtidig henter ikke samme kilde to ganger', async () => {
  const db = await setup();
  await setFeedEnabled(db, 'test-1-naa', true);
  let calls = 0;
  const at = Math.floor(Date.now() / 1000);
  const slow = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return new Response(currentFile({ kn: 5 })); };
  await Promise.all([harvest({ WX_DB: db }, { at, fetcher: slow }), harvest({ WX_DB: db }, { at, fetcher: slow })]);
  assert.equal(calls, 1);
});

test('timefil uten Last-Modified lagres ikke, så en gammel fil aldri ser fersk ut', async () => {
  const { hourFile } = await import('./helpers.mjs');
  const db = await memoryD1();
  await putStation(db, 'test-2', { name: 'Testtoppen', kind: 'private' });
  await putFeed(db, 'test-2-time', { station: 'test-2', format: 'fields-hour', url: 'https://example.invalid/time.txt', enabled: true }, FORMATS);
  const [r] = await harvest({ WX_DB: db }, { fetcher: async () => new Response(hourFile()) });
  assert.equal(r.kind, 'error');
  assert.equal(r.error, 'mangler tid');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM obs').first()).n, 0);
});
