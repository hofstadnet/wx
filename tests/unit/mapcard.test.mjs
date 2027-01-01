// Utvalget på kartkortet på «I dag» (public/mapcard.js): favorittene og de nærmeste rundt dem, med oppdiktede stasjoner
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('kartkortet: favorittene og de nærmeste innenfor utsnittet', async () => {
  globalThis.document ??= undefined;
  const { pickStations } = await import('../../public/mapcard.js');
  const st = (id, lat, lon) => ({ id, lat, lon });
  const list = [st('a', 68.5, 16.5), st('b', 68.55, 16.6), st('c', 68.6, 16.4), st('langt', 60, 10), st('uten', null, null), st('d', 68.52, 16.52)];
  const { favs, near } = pickStations(list, ['a', 'b', 'ukjent']);
  assert.deepEqual(favs.map((s) => s.id), ['a', 'b']);
  assert.deepEqual(near.map((s) => s.id), ['d', 'c'], 'nærmest midten først, ikke de langt unna eller uten posisjon');
  assert.deepEqual(pickStations(list, ['a'], 1).near.length, 1);
  assert.deepEqual(pickStations(list, []), { favs: [], near: [] });
});
