// Bakgrunnskartet gjennom Workeren (src/basemap.js). Oppdiktede kart, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basemapConf, basemapInfo, basemapTile, resetBasemapConf } from '../../src/basemap.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const CONF = { layers: [
  { tile: 'https://a.example.invalid/{z}/{y}/{x}.png', credit: 'Kart A', credit_url: 'https://a.example.invalid/', max_zoom: 17 },
  { tile: 'https://b.example.invalid/{z}/{x}/{y}.png', credit: 'Kart B', credit_url: 'javascript:alert(1)', min_zoom: 2, max_zoom: 15 },
  { tile: 'http://c.example.invalid/{z}/{x}/{y}.png', credit: 'Usikker' },
] };

async function db(conf = CONF) {
  const d = await memoryD1(); await ensureSchema(d);
  if (conf) await d.prepare("INSERT INTO app_kv (k, v) VALUES ('basemap', ?)").bind(JSON.stringify(conf)).run();
  resetBasemapConf();
  return d;
}

test('uten oppsett er det ingen lag', async () => {
  const env = { WX_DB: await db(null) };
  assert.deepEqual(await basemapInfo(env), { layers: [] });
  assert.equal((await basemapTile(env, { layer: 0, z: 5, x: 1, y: 1 }, { fetcher: async () => { throw new Error('skal ikke hentes'); } })).status, 404);
});

test('siden får krediteringen og zoomgrensene, aldri adressene, og bare https-lag', async () => {
  const env = { WX_DB: await db() };
  const i = await basemapInfo(env);
  assert.deepEqual(i, { layers: [
    { credit: 'Kart A', credit_url: 'https://a.example.invalid/', min_zoom: 0, max_zoom: 17 },
    { credit: 'Kart B', credit_url: null, min_zoom: 2, max_zoom: 15 },
  ] });
  assert.ok(!JSON.stringify(i).includes('{z}'));
  assert.equal((await basemapConf(env.WX_DB)).length, 2);
});

test('flisene hentes gjennom Workeren med hurtiglager, uten noe fra brukeren', async () => {
  const env = { WX_DB: await db(), USER_AGENT: 'wx-test' };
  const asked = [];
  const fetcher = async (u, o) => { asked.push({ u, o }); return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }); };
  const r = await basemapTile(env, { layer: 0, z: 5, x: 3, y: 7 }, { fetcher });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Content-Type'), 'image/png');
  assert.equal(asked[0].u, 'https://a.example.invalid/5/7/3.png');
  assert.equal(asked[0].o.headers['User-Agent'], 'wx-test');
  assert.ok(asked[0].o.cf.cacheEverything);
  assert.equal(Object.keys(asked[0].o.headers).sort().join(','), 'Accept,User-Agent');
  // Utenfor zoomgrensene, ukjent lag og ugyldige koordinater
  assert.equal((await basemapTile(env, { layer: 1, z: 1, x: 0, y: 0 }, { fetcher })).status, 404);
  assert.equal((await basemapTile(env, { layer: 2, z: 5, x: 0, y: 0 }, { fetcher })).status, 404);
  assert.equal(await basemapTile(env, { layer: 0, z: 2, x: 4, y: 0 }, { fetcher }), null);
  assert.equal(asked.length, 1);
});

test('svar som ikke er bilder, sendes ikke videre', async () => {
  const env = { WX_DB: await db() };
  const r = await basemapTile(env, { layer: 0, z: 3, x: 1, y: 1 }, { fetcher: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
  assert.equal(r.status, 404);
});

test('flyfoto er valgfritt: bare krediteringen går ut, og flisene hentes uten hurtiglager', async () => {
  const photo = { tile: 'https://foto.example.invalid/{z}/{y}/{x}', credit: 'Foto A', credit_url: 'https://foto.example.invalid/', max_zoom: 19 };
  const env = { WX_DB: await db({ ...CONF, photo }) };
  const i = await basemapInfo(env);
  assert.deepEqual(i.photo, { credit: 'Foto A', credit_url: 'https://foto.example.invalid/', max_zoom: 19 });
  assert.ok(!JSON.stringify(i).includes('{z}'), 'aldri adressene');
  const asked = [];
  const r = await basemapTile(env, { layer: 'photo', z: 10, x: 551, y: 279 }, { fetcher: async (u, o) => { asked.push([u, o]); return new Response(new Uint8Array([255, 216]), { headers: { 'Content-Type': 'image/jpeg' } }); } });
  assert.equal(r.status, 200);
  assert.equal(asked[0][0], 'https://foto.example.invalid/10/279/551');
  assert.equal(asked[0][1].cache, 'no-store');
  assert.equal(asked[0][1].cf, undefined, 'ikke i hurtiglageret');
  assert.equal((await basemapTile(env, { layer: 'photo', z: 20, x: 1, y: 1 })).status, 404, 'over største zoom');
  assert.equal((await basemapInfo({ WX_DB: await db({ ...CONF, photo: { ...photo, tile: 'http://foto.example.invalid/{z}/{y}/{x}' } }) })).photo, undefined);
  assert.equal((await basemapInfo({ WX_DB: await db({ ...CONF, photo: { tile: 'https://foto.example.invalid/fast.jpg' } }) })).photo, undefined);
  const none = { WX_DB: await db() };
  assert.equal((await basemapInfo(none)).photo, undefined);
  assert.equal((await basemapTile(none, { layer: 'photo', z: 3, x: 1, y: 1 })).status, 404);
});
