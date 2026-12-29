// Dager som kan klaffe (fc/src/klaff.js og fc/src/gridsource.js): rutenettet, lesingen av svarene fra arkivet, læringen,
// prøven og svaret i kontrakten. Oppdiktede steder, dager og svar, ingen nettverk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { gridIndex, runUrls, values, parseRun, dayFeatures, validSource } from '../../fc/src/gridsource.js';
import { importFlyDays, klaffJob, missingDays, buildModel, scoreDay, readKlaff, isGood, auc, FEATURES } from '../../fc/src/klaff.js';
import { ensureSchema } from '../../fc/src/schema.js';
import { memoryD1 } from './helpers.mjs';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);
// Oppdiktet kilde: adresse på example.invalid og en projeksjon som bare finnes her
const SRC = { base: 'https://arkiv.example.invalid/kjoringer/', sfc: 'flate_{ymd}T{hh}Z.ncml', pl: 'trykk_{ymd}T{hh}Z.ncml',
  legacy: 'alt_{ymd}T{hh}Z.nc', legacy_before: '2023-10-01', credit: 'Testmodellen (oppdiktet)',
  proj: { lat0: 60, lon0: 10, radius: 6371000, x0: -500000, y0: -500000, dx: 2500, nx: 400, ny: 400 } };
const withSource = (db) => db.prepare("INSERT INTO fc_kv (k, v) VALUES ('klaff:source', ?)").bind(JSON.stringify(SRC)).run();
const klaffSchema = ajv.compile(JSON.parse(readFileSync(new URL('../../schema/v1/klaff.json', import.meta.url))));

/** Et svar i tekstformatet fra OPeNDAP for et felt: tre indekser og verdien per rad. */
function block(name, rows) {
  return `${name}.${name}[${rows.length}][1][1][1]\n` + rows.map(([idx, v]) => `[${idx.join('][')}], ${v}`).join('\n') + '\n\n';
}
/** Oppdiktet kjøring med n timer: varmt nok og tørt for termikk når good er sann. */
function fakeRun(n, good = true) {
  const t = (h) => 273.15 + (good ? 16 : 9) + h * 0.2;
  const s = {
    atmosphere_boundary_layer_thickness: () => (good ? 1800 : 400), air_temperature_2m: t, relative_humidity_2m: () => (good ? 0.45 : 0.95),
    surface_air_pressure: () => 94000, cloud_area_fraction: () => (good ? 0.2 : 1), low_type_cloud_area_fraction: () => (good ? 0 : 0.9),
    convective_cloud_area_fraction: () => 0, wind_speed_of_gust: () => (good ? 5 : 12), wind_speed: () => (good ? 2 : 7),
    precipitation_amount_acc: (h) => (good ? 0 : h * 0.5),
  };
  const sfc = Object.entries(s).map(([v, f]) => block(v, Array.from({ length: n }, (_, h) => [[h, 0, 0], f(h)]))).join('');
  const P = [700, 800, 850, 925, 1000], rows = [];
  for (let h = 0; h < n; h++) P.forEach((p, k) => rows.push([[h, k, 0], 273.15 + (good ? -6 : 2) + (p - 700) * 0.06]));
  const pl = block('air_temperature_pl', rows) + block('x_wind_pl', Array.from({ length: n }, (_, h) => [[h, 0, 0], good ? 3 : 12]))
    + block('y_wind_pl', Array.from({ length: n }, (_, h) => [[h, 0, 0], 0])) + block('relative_humidity_pl', Array.from({ length: n }, (_, h) => [[h, 0, 0], 0.5]));
  return { sfc, pl };
}

test('rutenettet: sentrum av projeksjonen er midt i rutenettet, og punkter utenfor gir null', () => {
  assert.deepEqual(gridIndex(SRC.proj, 60, 10), { j: 200, i: 200 });
  const nord = gridIndex(SRC.proj, 61, 10);
  assert.ok(nord.j > 240 && nord.j < 250 && nord.i === 200, JSON.stringify(nord));
  assert.equal(gridIndex(SRC.proj, 40, -30), null);
});

test('kilden: bare gyldig med alle feltene, og adressene følger filnavnene fra databasen', () => {
  assert.equal(validSource(SRC), true);
  assert.equal(validSource({ ...SRC, base: 'ftp://x/' }), false);
  assert.equal(validSource({ ...SRC, proj: { ...SRC.proj, dx: null } }), false);
  assert.equal(runUrls(SRC, '2022-06-01').sfc, 'https://arkiv.example.invalid/kjoringer/2022/06/01/alt_20220601T12Z.nc');
  assert.equal(runUrls(SRC, '2022-06-01').sfc, runUrls(SRC, '2022-06-01').pl);
  assert.equal(runUrls(SRC, '2025-06-01').pl, 'https://arkiv.example.invalid/kjoringer/2025/06/01/trykk_20250601T12Z.ncml');
});

test('svaret fra arkivet leses, og feltene for dagen regnes ut', () => {
  const f = fakeRun(7);
  assert.equal(values(f.sfc, 'air_temperature_2m').length, 7);
  assert.equal(values(f.sfc, 'finnes_ikke'), null);
  const run = parseRun(f.sfc, f.pl, 7);
  const d = dayFeatures(run, 0, 600);
  assert.ok(d.top > 1000 && d.top < 4000, 'termikktopp ' + d.top);
  assert.ok(d.spread > 10);
  assert.equal(d.pr, 0);
  assert.ok(d.lr > 5);
  const bad = dayFeatures(parseRun(fakeRun(7, false).sfc, fakeRun(7, false).pl, 7), 0, 600);
  assert.ok(bad.top < d.top && bad.pr > 0 && bad.g > d.g);
  assert.throws(() => parseRun('', f.pl, 7), /mangler/);
});

test('god dag: lang tur eller høy termikktopp, og en dag ingen fløy er ikke god', () => {
  assert.equal(isGood({ km: 20 }, 700), true);
  assert.equal(isGood({ km: 3, top: 1600 }, 700), true);
  assert.equal(isGood({ km: 3, top: 1200 }, 700), false);
  assert.equal(isGood(null, 700), false);
});

test('manglende dager hopper over vinteren og går ikke i ring', async () => {
  const db = await memoryD1(); await ensureSchema(db);
  const d = await missingDays(db, 's1', '2026-03-10', 5);
  assert.deepEqual(d, ['2025-09-30', '2025-09-29', '2025-09-28', '2025-09-27', '2025-09-26']);
  const all = await missingDays(db, 's1', '2020-05-01', 100);
  assert.equal(all.length, 30);
  assert.equal(all.at(-1), '2020-04-01');
});

test('fasiten fra Flylogg: bare tall, og ugyldige steder stoppes', async () => {
  const db = await memoryD1(); await ensureSchema(db); await withSource(db);
  const r = await importFlyDays(db, [{ id: '9001', name: 'Testfjellet', lat: 61.3, lon: 10.4, takeoff_m: 700, days: [{ date: '2025-06-01', pilots: 3, km: 22, top_m: 1800, pilot: 'skal ikke lagres' }] }]);
  assert.deepEqual(r, { sites: 1, days: 1 });
  const row = await db.prepare('SELECT * FROM fc_klaff_days').first();
  assert.deepEqual(Object.keys(row).sort(), ['date', 'km', 'pilots', 'site', 'top_m']);
  const site = await db.prepare('SELECT j, i FROM fc_klaff_sites').first();
  assert.ok(site.j > 0 && site.i > 0);
  await assert.rejects(importFlyDays(db, [{ id: 'ugyldig id!', lat: 61, lon: 10, days: [] }]), RangeError);
  await assert.rejects(importFlyDays(db, [{ id: '9002', lat: 10, lon: 10, days: [] }]), RangeError);
  // Uten kilde lagres stedet uten rute, og jobben gjør ingenting
  const db2 = await memoryD1(); await ensureSchema(db2);
  await importFlyDays(db2, [{ id: '9001', name: 'Testfjellet', lat: 61.3, lon: 10.4, takeoff_m: 700, days: [] }]);
  assert.equal((await db2.prepare('SELECT j FROM fc_klaff_sites').first()).j, null);
  assert.deepEqual(await klaffJob({ FC_DB: db2 }, { fetcher: async () => { throw new Error('skal ikke hentes'); } }), { skipped: 'ingen kilde' });
  await withSource(db2);
  await klaffJob({ FC_DB: db2 }, { now: Date.UTC(2026, 0, 10), fetcher: async () => new Response('', { status: 404 }), backfill: 0 });
  assert.ok((await db2.prepare('SELECT j FROM fc_klaff_sites').first()).j > 0);
  await assert.rejects(importFlyDays(db, 'ikke en liste'), RangeError);
});

/** Oppdiktet historikk: tre sesonger der gode dager har høy topp og lite vind. */
function history() {
  const rows = [];
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const y of [2023, 2024, 2025]) for (let k = 0; k < 120; k++) {
    const date = `${y}-${String(4 + Math.floor(k / 20)).padStart(2, '0')}-${String(1 + (k % 20)).padStart(2, '0')}`;
    const q = rnd();
    const wx = Object.fromEntries(FEATURES.map((f) => [f, rnd()]));
    wx.top = 1000 + q * 1500; wx.g = 12 - q * 8; wx.lo = 1 - q;
    const good = q > 0.75 && rnd() > 0.2, flown = good || rnd() < 0.2;
    rows.push({ date, wx, day: flown ? { pilots: 2, km: good ? 30 : 3, top: good ? 2000 : 900 } : null });
  }
  return rows;
}

test('læringen: prøven på sesonger den ikke har sett, poeng og like dager', () => {
  const m = buildModel(history(), 700);
  assert.equal(m.ready, true);
  assert.ok(m.test.auc_good > 0.8, 'auc ' + m.test.auc_good);
  assert.deepEqual(Object.keys(m.test.per_season).sort(), ['2023', '2024', '2025']);
  assert.equal(m.test.bands.reduce((s, b) => s + b.days, 0), 360);
  const hi = scoreDay(m, { top: 2500, g: 4, lo: 0 });
  const lo = scoreDay(m, { top: 1000, g: 12, lo: 1 });
  assert.ok(hi.score > lo.score && hi.score >= 80 && lo.score <= 20, `${hi.score} ${lo.score}`);
  assert.equal(hi.similar.length, 3);
  assert.ok(hi.up.some((u) => u.field === 'top' || u.field === 'g' || u.field === 'lo'));
  // For lite historikk: ingen poeng
  const few = buildModel(history().filter((r) => r.date.startsWith('2025')), 700);
  assert.equal(few.ready, false);
  assert.equal(few.reason, 'for lite historikk');
});

test('auc: 1 når alle gode er høyest, 0,5 når det er tilfeldig likt', () => {
  assert.equal(auc([3, 2, 1, 0], [1, 1, 0, 0]), 1);
  assert.equal(auc([1, 1, 1, 1], [1, 0, 1, 0]), 0.5);
  assert.equal(auc([1, 2], [0, 0]), null);
});

test('jobben henter historikk og varsel fra arkivet, lærer, og svaret følger kontrakten', async () => {
  const db = await memoryD1(); await ensureSchema(db); await withSource(db);
  const rows = history();
  await importFlyDays(db, [{ id: '9001', name: 'Testfjellet', lat: 61.3, lon: 10.4, takeoff_m: 700,
    days: rows.filter((r) => r.day).map((r) => ({ date: r.date, pilots: r.day.pilots, km: r.day.km, top_m: r.day.top })) }]);
  // Historikken legges inn direkte, så jobben bare henter terreng, varsel og noen få dager
  for (const r of rows) await db.prepare("INSERT INTO fc_klaff_wx (site, date, lead, run, data, at) VALUES ('9001', ?, 1, ?, ?, 0)").bind(r.date, r.date, JSON.stringify(r.wx)).run();
  const urls = [];
  const fetcher = async (u) => {
    urls.push(u);
    if (u.includes('surface_geopotential')) return new Response('surface_geopotential.surface_geopotential[1][1][1][1]\n[0][0][0], 5884\n\n');
    const n = /%5B21:1:(\d+)%5D/.exec(u) ? +/%5B21:1:(\d+)%5D/.exec(u)[1] - 20 : 7;
    const f = fakeRun(n);
    return new Response(u.includes('x_wind_pl') ? f.pl : f.sfc);
  };
  const now = Date.UTC(2026, 6, 10, 17);
  const r = await klaffJob({ FC_DB: db }, { now, fetcher, backfill: 3 });
  assert.equal(r.sites, 1);
  assert.equal(r.trained, 1);
  assert.ok(r.fetched >= 4, JSON.stringify(r));
  assert.ok(urls.every((u) => u.startsWith(SRC.base)));
  const z0 = await db.prepare('SELECT z0 FROM fc_klaff_sites').first();
  assert.equal(z0.z0, 600);
  const out = await readKlaff(db, now);
  assert.ok(klaffSchema(out), JSON.stringify(klaffSchema.errors));
  assert.equal(out.trial, true);
  assert.equal(out.source, 'Testmodellen (oppdiktet), kjøringen kl. 12 UTC dagen før');
  const s = out.sites[0];
  assert.equal(s.ready, true);
  assert.deepEqual(s.days.map((d) => d.date), ['2026-07-11', '2026-07-12']);
  assert.equal(s.days[0].lead_d, 1);
  // Poenget dagen før er lagret én gang for etterkontrollen
  const log = await db.prepare('SELECT COUNT(*) AS n FROM fc_klaff_log').first();
  assert.equal(log.n, 2);
  await klaffJob({ FC_DB: db }, { now: now + 3600e3, fetcher, backfill: 0 });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM fc_klaff_log').first()).n, 2);
  // Uten modell: grunnen står i svaret, og ingen poeng
  const db2 = await memoryD1(); await ensureSchema(db2);
  await importFlyDays(db2, [{ id: '9002', name: 'Nytt sted', lat: 61.3, lon: 10.4, takeoff_m: 700, days: [] }]);
  const o2 = await readKlaff(db2, now);
  assert.equal(o2.source, null);
  assert.ok(klaffSchema(o2), JSON.stringify(klaffSchema.errors));
  assert.equal(o2.sites[0].ready, false);
  assert.equal(o2.sites[0].days.length, 0);
});

test('hentingen stopper når tiden er brukt, og læringen går likevel', async () => {
  const db = await memoryD1(); await ensureSchema(db); await withSource(db);
  const rows = history();
  await importFlyDays(db, [{ id: '9001', name: 'Testfjellet', lat: 61.3, lon: 10.4, takeoff_m: 700,
    days: rows.filter((r) => r.day).map((r) => ({ date: r.date, pilots: r.day.pilots, km: r.day.km, top_m: r.day.top })) }]);
  for (const r of rows) await db.prepare("INSERT INTO fc_klaff_wx (site, date, lead, run, data, at) VALUES ('9001', ?, 1, ?, ?, 0)").bind(r.date, r.date, JSON.stringify(r.wx)).run();
  // Hvert kall tar et «minutt» på klokka jobben får
  let t = 0, calls = 0;
  const fetcher = async (u) => {
    calls++; t += 60e3;
    if (u.includes('surface_geopotential')) return new Response('surface_geopotential.surface_geopotential[1][1][1][1]\n[0][0][0], 5884\n\n');
    const f = fakeRun(7);
    return new Response(u.includes('x_wind_pl') ? f.pl : f.sfc);
  };
  const r = await klaffJob({ FC_DB: db }, { now: Date.UTC(2026, 6, 10, 17), fetcher, backfill: 20, budget: 5 * 60e3, clock: () => t });
  assert.equal(r.more, true);
  assert.ok(calls <= 7, `for mange kall: ${calls}`);
  assert.equal(r.trained, 1);
});
