// Heldekkende varselkart (src/fields.js). Oppdiktet karttjeneste, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldsConf, fieldsInfo, fieldTile, tileBbox, resetFieldsConf } from '../../src/fields.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const CONF = { name: 'Testinstituttet', url: 'https://kart.example.invalid/', model: 'Testmodell', wms: 'https://kart.example.invalid/wms',
  layers: [{ id: 'vind', label: 'Vind', layer: 'wind_test', style: 'raster/test', range: [0, 14], bands: 7, unit: 'm/s', legend: [{ color: '#1A9850', label: '0–2' }] },
    { id: 'ugyldig', label: 'X', layer: 'a b', range: [0, 1] }] };
async function db(conf = CONF) {
  const d = await memoryD1(); await ensureSchema(d);
  if (conf) await d.prepare("INSERT INTO app_kv (k, v) VALUES ('fields', ?)").bind(JSON.stringify(conf)).run();
  resetFieldsConf();
  return d;
}
const NOW = Date.UTC(2026, 6, 1, 10, 20);

test('oppsettet: bare gyldige lag, og av uten oppsett', async () => {
  const c = await fieldsConf(await db(), NOW);
  assert.deepEqual(c.layers.map((l) => l.id), ['vind']);
  assert.equal(c.layers[0].legend[0].color, '#1a9850');
  assert.deepEqual(await fieldsInfo({ WX_DB: await db(null) }, { now: NOW }), { enabled: false, layers: [] });
  const i = await fieldsInfo({ WX_DB: await db() }, { now: NOW });
  assert.equal(i.from, '2026-07-01T10:00:00Z');
  assert.equal(i.to, '2026-07-03T16:00:00Z');
  assert.equal(i.layers[0].layer, undefined, 'lagnavnet hos kilden sendes ikke ut');
});

test('flisen hentes gjennom Workeren med utsnittet, tiden og fargeskalaen, med hurtiglager', async () => {
  const env = { WX_DB: await db(), USER_AGENT: 'wx-test' };
  const asked = [];
  const fetcher = async (u, o) => { asked.push({ u: new URL(u), o }); return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }); };
  const r = await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2026-07-01T14' }, { fetcher, now: NOW });
  assert.equal(r.headers.get('Content-Type'), 'image/png');
  const q = asked[0].u.searchParams;
  assert.equal(q.get('layers'), 'wind_test');
  assert.equal(q.get('time'), '2026-07-01T14:00:00Z');
  assert.equal(q.get('colorscalerange'), '0,14');
  assert.equal(q.get('bbox'), tileBbox(6, 34, 14).join(','));
  assert.ok(asked[0].o.cf.cacheTtl > 0);
  assert.equal(asked[0].o.headers['User-Agent'], 'wx-test');
  assert.equal(q.get('width'), '256');
  await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 512 }, { fetcher, now: NOW });
  assert.equal(asked[1].u.searchParams.get('width'), '512');
  assert.equal(asked[1].u.searchParams.get('height'), '512');
  assert.equal(await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 300 }, { fetcher, now: NOW }), null, 'bare 256 og 512');
  assert.equal(await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2027-01-01T14' }, { fetcher, now: NOW }), null, 'for langt fram');
  assert.equal(await fieldTile(env, { id: 'finnes-ikke', z: 6, x: 34, y: 14, t: '2026-07-01T14' }, { fetcher, now: NOW }), null);
  assert.equal(await fieldTile(env, { id: 'vind', z: 20, x: 34, y: 14, t: '2026-07-01T14' }, { fetcher, now: NOW }), null);
  const bad = await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2026-07-01T14' }, { fetcher: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }), now: NOW });
  assert.equal(bad.status, 404);
});

test('vindretningen til pilene: små fliser med retningen som gråtone, bare når den er satt opp', async () => {
  const asked = [];
  const fetcher = async (u) => { asked.push(new URL(u)); return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } }); };
  const off = { WX_DB: await db() };
  assert.equal((await fieldsInfo(off, { now: NOW })).arrows, false);
  assert.equal(await fieldTile(off, { id: 'retning', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 64 }, { fetcher, now: NOW }), null, 'uten oppsett');
  const env = { WX_DB: await db({ ...CONF, arrows: { layer: 'dir_test', style: 'raster/grey', range: [0, 360] } }) };
  assert.equal((await fieldsInfo(env, { now: NOW })).arrows, true);
  const r = await fieldTile(env, { id: 'retning', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 64 }, { fetcher, now: NOW });
  assert.equal(r.headers.get('Content-Type'), 'image/png');
  const q = asked[0].searchParams;
  assert.equal(q.get('layers'), 'dir_test');
  assert.equal(q.get('styles'), 'raster/grey');
  assert.equal(q.get('colorscalerange'), '0,360');
  assert.equal(q.get('numcolorbands'), '250');
  assert.equal(q.get('width'), '64');
  assert.equal(await fieldTile(env, { id: 'retning', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 512 }, { fetcher, now: NOW }), null, 'bare små fliser');
  assert.equal(await fieldTile(env, { id: 'vind', z: 6, x: 34, y: 14, t: '2026-07-01T14', size: 64 }, { fetcher, now: NOW }), null, 'fargekartet bare 256 og 512');
});

test('flisens utsnitt i EPSG:3857', () => {
  assert.deepEqual(tileBbox(0, 0, 0), [-20037508.34, -20037508.34, 20037508.34, 20037508.34]);
});

test('svaret følger skjemaet', async () => {
  const { default: Ajv } = await import('ajv/dist/2020.js');
  const { readFileSync } = await import('node:fs');
  const ajv = new Ajv({ strict: false });
  const v = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/fields.json', import.meta.url))));
  for (const d of [await fieldsInfo({ WX_DB: await db() }, { now: NOW }), await fieldsInfo({ WX_DB: await db(null) }, { now: NOW })]) assert.ok(v(d), JSON.stringify(v.errors));
});
