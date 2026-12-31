// Favoritter og Flyvær-valget mellom enheter (public/sync.js), mot en oppdiktet Konto i minnet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSync, merge, clean } from '../../public/sync.js';

const memStore = (init = {}) => {
  const m = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), json: (k) => (m.has(k) ? JSON.parse(m.get(k)) : null) };
};
/** Konto i minnet: én person om gangen (who.id), egen klokke. down: svarer ikke. */
function fakeKonto() {
  const k = { who: 'p1', data: {}, clock: 1000, down: false, status: 200 };
  k.fetch = async (path, init = {}) => {
    if (k.down) throw new TypeError('ingen forbindelse');
    if (k.status !== 200) return { ok: false, status: k.status, type: 'basic', json: async () => ({}) };
    const prefs = (k.data[k.who] ||= {});
    const res = (body) => ({ ok: true, status: 200, type: 'basic', json: async () => body });
    if (init.method === 'GET') return res({ ok: true, id: k.who, prefs: structuredClone(prefs) });
    const key = path.split('/').pop(), v = JSON.parse(init.body).v;
    k.clock += 1;
    if (v == null) delete prefs[key]; else prefs[key] = { v, at: k.clock };
    return res({ ok: true, at: k.clock });
  };
  return k;
}
const device = (konto, init) => { const storage = memStore(init); const seen = []; const s = createSync({ storage, fetcher: (...a) => konto.fetch(...a), onChange: (keys) => seen.push(...keys) }); return { storage, s, seen }; };

test('første gang slås favorittene sammen, så ingenting forsvinner', async () => {
  const konto = fakeKonto();
  const pc = device(konto, { 'wx.favorites': ['a', 'b'] });
  await pc.s.pull({ force: true });
  assert.deepEqual(konto.data.p1.favorites.v, ['a', 'b']);
  const mobil = device(konto, { 'wx.favorites': ['c', 'a'], 'wx.flyvaerArea': { kind: 'county', name: 'Troms' } });
  await mobil.s.pull({ force: true });
  assert.deepEqual(mobil.storage.json('wx.favorites'), ['c', 'a', 'b']);
  assert.deepEqual(konto.data.p1.favorites.v, ['c', 'a', 'b']);
  assert.deepEqual(konto.data.p1.flyvaerArea.v, { kind: 'county', name: 'Troms' });
  assert.ok(mobil.seen.includes('favorites'));
  // PC-en får det nye ved neste henting
  await pc.s.pull({ force: true });
  assert.deepEqual(pc.storage.json('wx.favorites'), ['c', 'a', 'b']);
  assert.deepEqual(pc.storage.json('wx.flyvaerArea'), { kind: 'county', name: 'Troms' });
});

test('etter første gang gjelder siste endring, også fjerning', async () => {
  const konto = fakeKonto();
  const pc = device(konto, { 'wx.favorites': ['a', 'b'], 'wx.flyvaerArea': { kind: 'all' } });
  const mobil = device(konto);
  await pc.s.pull({ force: true }); await mobil.s.pull({ force: true });
  mobil.storage.setItem('wx.favorites', JSON.stringify(['b']));
  await mobil.s.changed('favorites');
  mobil.storage.removeItem('wx.flyvaerArea');
  await mobil.s.changed('flyvaerArea');
  await pc.s.pull({ force: true });
  assert.deepEqual(pc.storage.json('wx.favorites'), ['b'], 'fjernet favoritt kommer ikke tilbake');
  assert.equal(pc.storage.json('wx.flyvaerArea'), null);
});

test('uten nett og når Konto er nede gjelder kopien, og endringen sendes senere', async () => {
  const konto = fakeKonto();
  const pc = device(konto, { 'wx.favorites': ['a'] });
  await pc.s.pull({ force: true });
  konto.down = true;
  pc.storage.setItem('wx.favorites', JSON.stringify(['a', 'x']));
  await pc.s.changed('favorites');
  await pc.s.pull({ force: true });
  assert.deepEqual(pc.storage.json('wx.favorites'), ['a', 'x']);
  konto.down = false; konto.status = 503;
  await pc.s.pull({ force: true });
  assert.deepEqual(pc.storage.json('wx.favorites'), ['a', 'x']);
  konto.status = 200;
  await pc.s.pull({ force: true });
  assert.deepEqual(konto.data.p1.favorites.v, ['a', 'x']);
});

test('en annen person på samme enhet får sine egne, ikke de forrige', async () => {
  const konto = fakeKonto();
  const pc = device(konto, { 'wx.favorites': ['a'] });
  await pc.s.pull({ force: true });
  konto.who = 'p2'; konto.data.p2 = { favorites: { v: ['z'], at: 5 } };
  await pc.s.pull({ force: true });
  assert.deepEqual(pc.storage.json('wx.favorites'), ['z']);
  assert.deepEqual(konto.data.p2.favorites.v, ['z']);
  assert.deepEqual(konto.data.p1.favorites.v, ['a']);
});

test('ikke innlogget: ingenting endres, og ingen flere kall', async () => {
  const konto = fakeKonto(); konto.status = 401;
  let calls = 0; const f = konto.fetch; konto.fetch = (...a) => { calls++; return f(...a); };
  const pc = device(konto, { 'wx.favorites': ['a'] });
  await pc.s.pull({ force: true }); await pc.s.pull({ force: true });
  assert.equal(calls, 1);
  assert.deepEqual(pc.storage.json('wx.favorites'), ['a']);
});

test('bare gyldige verdier lagres og slås sammen', () => {
  assert.deepEqual(clean('favorites', ['a', 'a', 5, '<b>', 'ok.1']), ['a', 'ok.1']);
  assert.equal(clean('flyvaerArea', ['x']), null);
  assert.deepEqual(merge('flyvaerArea', null, { kind: 'all' }), { kind: 'all' });
  assert.deepEqual(merge('flyvaerArea', { kind: 'near', km: 30 }, { kind: 'all' }), { kind: 'near', km: 30 });
});

test('to raske endringer: sendes i rekkefølge, og den siste står igjen i Konto', async () => {
  const konto = fakeKonto();
  const pc = device(konto, { 'wx.favorites': ['a'] });
  await pc.s.pull({ force: true });
  // Første sending er treg: uten kø ville den komme fram etter den andre og skrive over
  const fast = konto.fetch;
  let first = true;
  konto.fetch = async (path, init) => {
    if (init?.method === 'PUT' && first) { first = false; await new Promise((ok) => setTimeout(ok, 30)); }
    return fast(path, init);
  };
  pc.storage.setItem('wx.favorites', JSON.stringify(['a', 'b']));
  const one = pc.s.changed('favorites');
  pc.storage.setItem('wx.favorites', JSON.stringify(['a', 'b', 'c']));
  const two = pc.s.changed('favorites');
  await Promise.all([one, two]);
  assert.deepEqual(konto.data.p1.favorites.v, ['a', 'b', 'c']);
  assert.equal(pc.storage.json('wx.sync').keys.favorites.dirty, false);
  // En endring mens sendingen pågår, regnes ikke som sendt
  konto.fetch = async (path, init) => { const r = await fast(path, init); if (init?.method === 'PUT') pc.storage.setItem('wx.favorites', JSON.stringify(['z'])); return r; };
  await pc.s.changed('favorites');
  assert.equal(pc.storage.json('wx.sync').keys.favorites.dirty, true);
  konto.fetch = fast;
  await pc.s.pull({ force: true });
  assert.deepEqual(konto.data.p1.favorites.v, ['z']);
});

test('det som er om personen, er meldt til den felles utloggingen', async () => {
  const { registerLocal, LOCAL_REGISTRY, PERSONAL } = await import('../../public/sync.js');
  const m = new Map();
  registerLocal({ setItem: (k, v) => m.set(k, v) });
  const reg = JSON.parse(m.get(LOCAL_REGISTRY));
  assert.equal(LOCAL_REGISTRY, 'hn.lokalt.vaeret');
  assert.deepEqual(reg.ls, PERSONAL);
  for (const k of ['wx.favorites', 'wx.flyvaerArea', 'wx.fitAlert', 'wx.sync', 'wx.stations']) assert.ok(reg.ls.includes(k), k);
  // Temaet og visningen er ikke om personen og blir stående
  assert.ok(!reg.ls.includes('wx.theme') && !reg.ls.includes('wx.layout'));
});
