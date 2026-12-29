// Kartlaget med termikk fra en ekstern kilde (src/overlay.js). Oppdiktet kilde, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlayConf, overlayInfo, overlayTile, parseInfo, resetOverlayConf } from '../../src/overlay.js';
import { ensureSchema } from '../../src/schema.js';
import { memoryD1 } from './helpers.mjs';

const CONF = { name: 'Testkartet', url: 'https://kart.example.invalid/', info: 'https://kart.example.invalid/d/{day}.txt',
  tile: 'https://kart.example.invalid/d/{day}/{z}/{x}/{y}.{hour}00.png?id={g}', link: 'https://kart.example.invalid/?lat={lat}&lon={lon}', days: 2 };
const INFO = 'IDFri  2026-07-03   1900\nIC2026-07-03 06:40\nIG1798177421\nH0Fri  2026-07-03   1000\nC02026-07-03 06:01\nH4Fri  2026-07-03   1400\n';

async function db(conf = CONF) {
  const d = await memoryD1(); await ensureSchema(d);
  if (conf) await d.prepare("INSERT INTO app_kv (k, v) VALUES ('overlay', ?)").bind(JSON.stringify(conf)).run();
  resetOverlayConf();
  return d;
}

test('infofila: dato, kjøring og timene', () => {
  assert.deepEqual(parseInfo(INFO, [10, 14]), { date: '2026-07-03', calculated: '2026-07-03 06:40', generated: '1798177421', hours: [10, 14] });
  assert.equal(parseInfo('<html>404</html>', [10]), null);
});

test('uten oppsett er laget av, og ugyldig oppsett regnes som ikke satt', async () => {
  const env = { WX_DB: await db(null) };
  assert.deepEqual(await overlayInfo(env, { fetcher: async () => { throw new Error('skal ikke hentes'); } }), { enabled: false, days: [] });
  assert.equal((await overlayTile(env, { day: 0, z: 5, x: 1, y: 1, hour: 14, g: '1' })).status, 404);
  assert.equal(await overlayConf(await db({ ...CONF, tile: 'http://kart.example.invalid/x' })), null, 'bare https');
});

test('dagene hentes med hurtiglager, og flisene går gjennom Workeren uten noe fra brukeren', async () => {
  const env = { WX_DB: await db(), USER_AGENT: 'wx-test' };
  const asked = [];
  const fetcher = async (u, o) => {
    asked.push({ u, o });
    if (u.endsWith('.txt')) return u.includes('/1.txt') ? new Response('nei', { status: 404 }) : new Response(INFO);
    return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } });
  };
  const i = await overlayInfo(env, { fetcher });
  assert.equal(i.enabled, true);
  assert.equal(i.name, 'Testkartet');
  assert.equal(i.label, null, 'uten navn på knappen heter den Termikk på siden');
  assert.equal(i.days.length, 1);
  assert.equal(i.days[0].generated, '1798177421');
  assert.ok(asked[0].o.cf.cacheTtl > 0);
  assert.equal(asked[0].o.headers['User-Agent'], 'wx-test');
  const t = await overlayTile(env, { day: 0, z: 6, x: 34, y: 14, hour: 14, g: '1798177421' }, { fetcher });
  assert.equal(t.headers.get('Content-Type'), 'image/png');
  assert.equal(asked.at(-1).u, 'https://kart.example.invalid/d/0/6/34/14.1400.png?id=1798177421');
  assert.equal(Object.keys(asked.at(-1).o.headers).sort().join(), 'Accept,User-Agent');
  // Utenfor grensene: ingen henting
  const n = asked.length;
  for (const bad of [{ day: 5 }, { z: 12 }, { x: 64 }, { hour: 7 }, { g: 'x' }]) {
    assert.equal(await overlayTile(env, { day: 0, z: 6, x: 34, y: 14, hour: 14, g: '1', ...bad }, { fetcher }), null, JSON.stringify(bad));
  }
  assert.equal(asked.length, n);
  // Kilden svarer med noe annet enn et bilde
  const html = await overlayTile(env, { day: 0, z: 6, x: 34, y: 14, hour: 14, g: '1' }, { fetcher: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) });
  assert.equal(html.status, 404);
});

test('en dag med samme dato som dagen før (gammel kjøring hos kilden) tas ikke med', async () => {
  const env = { WX_DB: await db({ ...CONF, days: 3 }) };
  const fetcher = async (u) => new Response(u.includes('/0.txt') ? INFO : u.includes('/1.txt') ? INFO.replaceAll('2026-07-03', '2026-07-04') : INFO.replaceAll('2026-07-03', '2026-07-04'));
  const i = await overlayInfo(env, { fetcher });
  assert.deepEqual(i.days.map((d) => d.date), ['2026-07-03', '2026-07-04']);
});

test('fargeskalaen fra oppsettet: bare gyldige farger, kort tekst, og tom når den mangler', async () => {
  const legend = [{ color: '#8888FF', label: 'svak' }, { color: 'red', label: 'ugyldig' }, { color: '#44ff44', label: 'x'.repeat(40) }];
  const c = await overlayConf(await db({ ...CONF, title: 'Teststyrke', legend }));
  assert.equal(c.title, 'Teststyrke');
  assert.deepEqual(c.legend, [{ color: '#8888ff', label: 'svak' }, { color: '#44ff44', label: 'x'.repeat(20) }]);
  assert.deepEqual((await overlayConf(await db())).legend, []);
});

test('navnet på knappen kommer fra oppsettet, kort og uten tomme verdier', async () => {
  const fetcher = async () => new Response(INFO);
  assert.equal((await overlayInfo({ WX_DB: await db({ ...CONF, label: '  Testlag  ' }) }, { fetcher })).label, 'Testlag');
  assert.equal((await overlayInfo({ WX_DB: await db({ ...CONF, label: 'x'.repeat(40) }) }, { fetcher })).label.length, 20);
  assert.equal((await overlayInfo({ WX_DB: await db({ ...CONF, label: '   ' }) }, { fetcher })).label, null);
});
