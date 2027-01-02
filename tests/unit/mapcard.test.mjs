// Utvalget på kartkortet på «I dag» (public/mapcard.js): favorittene først, så alle de andre som på kartet i Været,
// med oppdiktede stasjoner
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('kartkortet: favorittene først, så alle de andre med posisjon i rekkefølgen fra kartet', async () => {
  globalThis.document ??= undefined;
  const { orderStations } = await import('../../public/mapcard.js');
  const st = (id, lat, lon, r = 0) => ({ id, lat, lon, r });
  const list = [st('a', 68.5, 16.5), st('b', 68.55, 16.6), st('c', 68.6, 16.4, 3), st('langt', 60, 10, 1), st('uten', null, null), st('d', 68.52, 16.52, 2)];
  const { favs, rest } = orderStations(list, ['b', 'a', 'ukjent'], (s) => s.r);
  assert.deepEqual(favs.map((s) => s.id), ['b', 'a'], 'favorittene i sin rekkefølge');
  assert.deepEqual(rest.map((s) => s.id), ['langt', 'd', 'c'], 'alle de andre, også langt unna, ikke de uten posisjon');
  assert.deepEqual(orderStations(list, [], (s) => s.r).favs, []);
  assert.equal(orderStations(list, [], (s) => s.r).rest.length, 5);
});

test('kartkortet: starter der du er bare når du er langt fra alle favorittene', async () => {
  const { farFrom } = await import('../../public/mapcard.js');
  const favs = [{ lat: 68.5, lon: 16.5 }, { lat: 68.8, lon: 16.6 }];
  assert.equal(farFrom({ lat: 68.52, lon: 16.55 }, favs), false, 'hjemme');
  assert.equal(farFrom({ lat: 59.9, lon: 10.7 }, favs), true, 'på ferie i sør');
  assert.equal(farFrom(null, favs), false);
  assert.equal(farFrom({ lat: 59.9, lon: 10.7 }, []), false, 'uten favoritter styrer ikke posisjonen');
});

test('kartkortet: målere på samme sted er ett merke, og favoritt når en av dem er det', async () => {
  const { orderStations } = await import('../../public/mapcard.js');
  const now = new Date().toISOString();
  const m = (id, extra) => ({ id, lat: 68.5, lon: 16.5, place: 'sted-1', name: `Fjellet ${id}`, latest: { time: now, wind_ms: 3, gust_ms: 5 }, ...extra });
  const list = [m('ultra'), m('cup'), { id: 'annen', lat: 68.6, lon: 16.6 }];
  const { favs, rest } = orderStations(list, ['cup'], () => 0);
  assert.equal(favs.length, 1, 'ett merke for stedet');
  assert.deepEqual([favs[0].id, ...favs[0].also.map((o) => o.id)].sort(), ['cup', 'ultra']);
  assert.deepEqual(rest.map((s) => s.id), ['annen']);
});
