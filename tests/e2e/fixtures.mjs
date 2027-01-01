// Oppdiktede stasjoner og et falskt API for nettlesertestene. Ingen ekte stasjoner, steder eller adresser.
import { readFileSync } from 'node:fs';
import { parseArea, outlookForArea } from '../../src/outlookarea.js';
import { test as base, expect } from '@playwright/test';

export function stations(now = Date.now()) {
  const st = (id, name, o) => ({
    id, name, kind: 'official', source: 'kilde-a', site: 'takeoff', site_auto: false, lat: 61.2, lon: 9.5, elevation_m: 800,
    credit: 'Testkilde', credit_url: 'https://example.invalid/data', visibility: 'all', area: 'Testdalen', sectors: [{ from: 200, to: 280, quality: 'good' }],
    status: null, alert: null, resolution_s: 600,
    latest: { station: id, time: new Date(now - 5 * 60e3).toISOString(), wind_ms: 4.2, gust_ms: 6.1, dir_deg: 230, temp_c: 1.5, quality: [] },
    ...o,
  });
  return [
    st('testfjell', 'Testfjellet', { cameras: [
      { id: 'kam-a', name: 'Mot vest', mode: 'image', image: '/api/v1/cameras/kam-a/image', shots: '/api/v1/cameras/kam-a/shots', archive_h: 24, page_url: 'https://kamera.example.invalid/a', credit: 'Testkameraeieren', credit_url: 'https://kamera.example.invalid/', refresh_s: 600, share: true },
      { id: 'kam-b', name: 'Mot øst', mode: 'image', image: '/api/v1/cameras/kam-b/image', page_url: 'https://kamera.example.invalid/b', credit: 'Testkameraeieren', credit_url: 'https://kamera.example.invalid/', refresh_s: 600 },
    ] }),
    st('feilstasjon', 'Feilfjellet', { lat: 61.3, lon: 9.6 }),
    st('off-1', 'Målestasjon Øst', { source: 'kilde-b', credit: 'Kilde B', site: 'valley', lat: 60.9, lon: 10.1, resolution_s: 3600 }),
    st('se-1', 'Gränsfjäll', { source: 'kilde-c', credit: 'Kilde C', site: 'mountain', lat: 63.1, lon: 12.6, tz: 'Europe/Stockholm' }),
    st('privat-1', 'Privat testmast', { kind: 'private', source: 'private', visibility: 'owner', lat: 61.1, lon: 9.4, cameras: [
      { id: 'kam-p1', name: 'Mot nord', mode: 'link', image: null, page_url: 'http://privatkamera.example.invalid/side', credit: 'Mastens eier', credit_url: null, refresh_s: 1800 },
      { id: 'kam-p2', name: 'Mot sør', mode: 'link', image: null, page_url: 'http://privatkamera.example.invalid/side', credit: 'Mastens eier', credit_url: null, refresh_s: 1800 },
    ] }),
  ];
}

/** Kildene, som GET /api/v1/sources: én lokal (rund), to offisielle med eget merke. */
export const SOURCES = [
  { id: 'kilde-a', label: 'Kilde A', tag: '', group: 'gruppe-a', group_label: 'Gruppe A', local: true, credit: null, credit_url: null },
  { id: 'kilde-b', label: 'Kilde B', tag: 'KB', group: 'gruppe-b', group_label: 'Gruppe B', local: false, credit: 'Kilde B (testlisens)', credit_url: 'https://b.example.invalid/' },
  { id: 'kilde-c', label: 'Kilde C', tag: 'KC', group: null, group_label: null, local: false, credit: null, credit_url: null },
];
/** Bakgrunnskartet, som GET /api/v1/basemap: krediteringen og zoomgrensene, aldri adressene. */
export const BASEMAP = { layers: [
  { credit: 'Testkart', credit_url: 'https://kart.example.invalid/', min_zoom: 0, max_zoom: 17 },
  { credit: 'Reservekart', credit_url: null, min_zoom: 0, max_zoom: 17 },
], photo: { credit: 'Testfoto', credit_url: 'https://foto.example.invalid/', max_zoom: 19 } };
/** Oppdiktede kamerabilder (tegnet, ingen ekte steder). */
const CAM = { 'kam-a': readFileSync(new URL('./kamera-a.jpg', import.meta.url)), 'kam-b': readFileSync(new URL('./kamera-b.jpg', import.meta.url)) };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function rows(to) {
  const out = [];
  for (let t = to - 3 * 3600, i = 0; t <= to; t += 600, i++) out.push({ time: new Date(t * 1000).toISOString(), wind_ms: 4 + (i % 3), gust_ms: 6 + (i % 3), dir_deg: 230, temp_c: 1 });
  return out;
}

/** Flyvær for to oppdiktede startsteder i dag og i morgen. */
function outlook(now = Date.now()) {
  // Tidsrom fra kl. a til kl. b norsk tid dag i (sommer- og vintertid)
  const period = (i, a, b) => {
    const at = (h) => { const d = date(i), t = Date.parse(`${d}T${String(h).padStart(2, '0')}:00:00Z`); const off = new Date(t).toLocaleString('en-US', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' }) - new Date(t).getUTCHours(); return new Date(t - ((off + 24) % 24) * 3600e3).toISOString().replace(/\.\d{3}Z$/, 'Z'); };
    return { from: at(a), to: at(b) };
  };
  const date = (i) => new Date(now + i * 864e5).toLocaleDateString('en-CA', { timeZone: 'Europe/Oslo' });
  const day = (i, score, o = {}) => ({ date: date(i), lead_d: i, today: i === 0, score, agree: score > 50 ? 4 : 1, yes: score > 50 ? ['modell-d', 'modell-b', 'modell-a', 'modell-e'] : ['modell-c'], models: 5, hours_n: 4, best: score > 50 ? [12, 14] : null, periods: score > 50 ? [period(i, 11, 14)] : [],
    wind_ms: [2, 3.5, 5], gust_max_ms: 7, dir_deg: 230, reason: score > 50 ? null : 'wind', corrected: true, ...fit(i, score), ...o });
  // Svaret og timene med samme regel som «Kan det passe nå?»: kan passe kl. 11–14 når score > 50, ellers vanskelig (vind)
  const fit = (i, score) => {
    const ok = score > 50;
    const hours = [10, 11, 12, 13, 14, 15, 16].map((h) => ({ hour: h, state: ok && h >= 12 && h <= 14 ? 'yes' : h === 11 || h === 15 ? 'maybe' : 'no',
      wind_ms: ok ? 3 : 7, gust_ms: ok ? 5 : 10, dir_deg: 230, why: ok && h >= 12 && h <= 14 ? null : 'wind' }));
    return { fit: { state: ok ? 'yes' : 'maybe', ...(ok ? period(i, 11, 14) : period(i, 10, 11)), reason: ok ? 'wind' : 'wind' }, fit_hours: hours };
  };
  const dark = (i) => day(i, null, { agree: 0, yes: [], hours_n: 0, best: null, periods: [], wind_ms: null, gust_max_ms: null, dir_deg: null, reason: 'dark', corrected: false, fit: undefined, fit_hours: undefined });
  const th = { ceiling_m: 1650, top_m: 1650, base_m: 1900, at: 15, wstar_ms: 1.8, hours_up: 5, cu_hours: 0, cape_max: 40, wind_ms: 3, dir_deg: 240, model: 'modell-a' };
  const site = (station, name, ...days) => ({ station, name, lat: 61.2, lon: 9.5, elevation_m: 800, sectors: [{ from: 200, to: 280, quality: 'good' }], days });
  return { generated: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), limits: { WIND_MAX: 6, GUST_MAX: 8, GUST_HARD: 10, GUST_SPREAD: 6, RAIN_MM: 0.2, BASE_MARGIN: 200 }, hours: [10, 18],
    sites: [site('feilstasjon', 'Feilfjellet', day(0, 20), day(1, 90, { best: [10, 18], periods: [period(1, 9, 12), period(1, 14, 18)] })), { ...site('testfjell', 'Testfjellet', day(0, 80, { thermal: th }), day(1, 30)), takeoff: { id: 'testfjell-start', name: 'Testfjellet' } }, site('nordfjell', 'Mørkfjellet', dark(0), dark(1))] };
}

/** Dager som kan klaffe for ett oppdiktet sted med poeng og ett uten nok historikk. */
function klaff(now = Date.now()) {
  const date = (i) => new Date(now + i * 864e5).toISOString().slice(0, 10);
  const band = { from: 80, days: 40, good: 9, flown: 22 };
  const day = (i, score) => ({ date: date(i), lead_d: i || 1, issued: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), thermal_top_m: 1900, score, chance: 0.2,
    up: [{ field: 'w8', label: 'vind i høyden', effect: 0.6 }], down: [{ field: 'lo', label: 'lavt skydekke', effect: -0.4 }],
    similar: [{ date: '2025-05-12', pilots: 4, km: 61, top_m: 2100, good: true }], band: score >= 80 ? band : null });
  return { generated: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'), trial: true, source: 'Testmodellen (oppdiktet), kjøringen kl. 12 UTC dagen før', good_day: { km: 15, above_takeoff_m: 800 },
    sites: [
      { id: '9001', name: 'Testfjellet', lat: 61.3, lon: 10.4, takeoff_m: 700, history: { days: 549, flown: 121, good: 34, seasons: 3 }, ready: true, reason: null,
        test: { auc_good: 0.79, auc_flown: 0.8, auc_among_flown: 0.57, top20_good: 20, per_season: { 2024: 0.81, 2025: 0.81 }, bands: [band] },
        check: { days: 0, high: 0, high_flown: 0, high_good: 0 }, days: [day(0, 88), day(1, 35)] },
      { id: '9002', name: 'Nyfjellet', lat: 61.2, lon: 10.2, takeoff_m: 600, history: { days: 40, flown: 3, good: 1, seasons: 1 }, ready: false, reason: 'for lite historikk', test: null,
        check: { days: 0, high: 0, high_flown: 0, high_good: 0 }, days: [] },
    ] };
}

/** Varsel fra to oppdiktede modeller, fra i går til to døgn fram. */
function forecast(id, now = Date.now()) {
  const out = [], h0 = now - (now % 3600e3);
  for (let t = h0 - 24 * 3600e3; t <= h0 + 48 * 3600e3; t += 3600e3) {
    for (const [model, w] of [['modell-b', 4], ['modell-a', 6], ['samlet', 4.8]]) {
      out.push({ station: id, lat: 61.2, lon: 9.5, model, issued: new Date(h0).toISOString(), valid: new Date(t).toISOString(), wind_ms: w, gust_ms: w + 3,
        dir_deg: 230, temp_c: 1, dewpoint_c: -2, cloud_low_pct: 10, precip_mm: 0, cloudbase_m: 1175, thermal_top_m: null });
    }
  }
  return out;
}
/** Termikk og sounding fra én oppdiktet modell: tre døgn, stabilere om natta, cumulus fra kl. 15 norsk tid i morgen. */
export function thermal(id, model, now = Date.now()) {
  const hours = [], h0 = now - (now % 3600e3);
  for (let t = h0 + 3600e3; t <= h0 + 60 * 3600e3; t += 3600e3) {
    const hr = +new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' });
    if (hr < 6 || hr > 21) continue;
    const warm = hr >= 11 && hr <= 17, temp = warm ? 14 : 8, cu = warm && hr >= 15;
    const top = warm ? 1700 : 900, base = cu ? 1400 : 2050;
    hours.push({ station: id, lat: 61.2, lon: 9.5, elevation_m: 800, model, issued: new Date(h0).toISOString(), valid: new Date(t).toISOString(), lead_d: 0,
      temp_c: temp, dewpoint_c: cu ? 9.2 : 3, sw_wm2: warm ? 550 : 100, cape_jkg: cu ? 420 : 20, cloud_pct: 30, snow_m: 0,
      top_m: top, base_m: base, ceiling_m: cu ? base : top, cu, wstar_ms: warm ? 1.7 : 0.6, lapse_c_km: warm ? 8.1 : 5.5, bl_m: null,
      wind_ms: 3, dir_deg: 240, top_wind_ms: 6, top_dir_deg: 260, capped: false,
      levels: [{ p: 900, z_m: 1000, temp_c: temp - 2, dewpoint_c: 0, wind_ms: 3, dir_deg: 240 }, { p: 850, z_m: 1500, temp_c: temp - 6.5, dewpoint_c: -3, wind_ms: 5, dir_deg: 250 },
        { p: 800, z_m: 2000, temp_c: temp - 9, dewpoint_c: -8, wind_ms: 6, dir_deg: 260 }, { p: 700, z_m: 3050, temp_c: temp - 18, dewpoint_c: -20, wind_ms: 9, dir_deg: 270 },
        { p: 600, z_m: 4250, temp_c: temp - 26, dewpoint_c: -32, wind_ms: 12, dir_deg: 270 }] });
  }
  return { station: id, name: id === 'testfjell' ? 'Testfjellet' : id, lat: 61.2, lon: 9.5, elevation_m: 800, model, models: ['modell-a', 'modell-b', 'modell-c', 'modell-d'],
    issued: new Date(h0).toISOString(), past: false, fresh: true, hours };
}

/** Oppdiktede NOTAM rundt teststasjonene (GET /api/v1/notams). */
export const NOTAMS = {
  available: true, missing: false, reason: null, updated_at: '2026-12-26T18:00:00Z', stale: false,
  credit: { label: 'Offisielle NOTAM: Prøvekilden', href: 'https://notam.example.invalid/' }, notice: 'Prøvemerknad: sjekk offisielle NOTAM.', truncated: false,
  notams: [
    { id: 'n1', number: 'A0001/26', loc: 'XXBB', fir: 'XXAA', starts: '2026-12-26T06:00:00Z', ends: null, estimated: false, schedule: null, lower: '000', upper: '050', text: 'OPPDIKTET <b>PRØVE</b> FELT', qcode: 'QWULW', circle: { lat: 60.8, lon: 8.8, nm: 3 } },
    { id: 'n2', number: 'A0002/26', loc: 'XXAA', fir: 'XXAA', starts: '2026-12-26T06:00:00Z', ends: null, estimated: false, schedule: null, lower: '000', upper: '030', text: 'XX-D901 PRØVEFELT A ACT', qcode: 'QRDCA', circle: { lat: 61.5, lon: 10.25, nm: 8 } },
    // Starter om fem dager: utenfor standarden (neste 48 timer)
    { id: 'n4', number: 'A0004/26', loc: 'XXBB', fir: 'XXAA', starts: new Date(Date.now() + 5 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z'), ends: new Date(Date.now() + 6 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z'), estimated: false, schedule: null, lower: '000', upper: '020', text: 'OPPDIKTET SENERE ØVELSE', qcode: 'QWMLW', circle: { lat: 61.0, lon: 9.0, nm: 2 } },
    { id: 'n3', number: 'A0003/26', loc: 'XXBB', fir: 'XXAA', starts: '2026-12-26T06:00:00Z', ends: null, estimated: false, schedule: null, lower: null, upper: null, text: 'OPPDIKTET DRIVSTOFF IKKE TILGJENGELIG', qcode: 'QFUAU', circle: { lat: 61.2, lon: 9.5, nm: 5 } },
  ],
};
/** Oppdiktet luftrom rundt teststasjonene (GET /api/v1/airspace). */
export const AIRSPACE = {
  at: '2026-12-26T06:00:00Z', stale: false, missing: false, coverage: 'full', truncated: false, old: false,
  credit: { label: 'Prøvekilden', href: 'https://kilde.example.invalid/', license: 'CC BY-NC 4.0', license_url: 'https://lisens.example.invalid/' },
  control_credit: { label: 'Kontrollkilden', href: 'https://kontroll.example.invalid/', license: null, license_url: null },
  notice: 'Luftrommet kan være ufullstendig eller utdatert. AIP og NOTAM gjelder alltid.',
  zones: [
    { id: 'z1', name: 'Prøveby TMA', type: 'TMA', typeLabel: 'Terminalområde', cls: 'D', lower: { value: 4500, unit: 'FT', ref: 'MSL' }, upper: { value: 105, unit: 'FL', ref: 'STD' },
      lo: 1372, hi: 3200, loGnd: false, hiGnd: false, byNotam: false, onRequest: false, activity: null, unconfirmed: false, check: { about: 'cls', other: 'C', was: null }, aip: null, poly: [[8.5, 60.6], [10.5, 60.6], [10.5, 61.8], [8.5, 61.8]] },
    { id: 'z2', name: 'Prøvefelt D', type: 'D', typeLabel: 'Fareområde', cls: null, lower: { value: 0, unit: 'FT', ref: 'GND' }, upper: { value: 3000, unit: 'FT', ref: 'MSL' },
      lo: 0, hi: 914, loGnd: true, hiGnd: false, byNotam: true, onRequest: false, activity: null, unconfirmed: false, check: null, aip: { edition: 'utgave-1', changed: ['øvre grense'] }, poly: [[9.3, 61.1], [9.7, 61.1], [9.7, 61.3], [9.3, 61.3]] },
    { id: 'x-z3', name: 'Prøvefelt U', type: 'D', typeLabel: 'Fareområde', cls: null, lower: { value: 0, unit: 'FT', ref: 'MSL' }, upper: { value: 2000, unit: 'FT', ref: 'MSL' },
      lo: 0, hi: 610, loGnd: false, hiGnd: false, byNotam: false, onRequest: false, activity: null, unconfirmed: true, check: { about: 'only', other: null, was: null }, aip: null, poly: [[9.8, 61.0], [10.0, 61.0], [10.0, 61.1], [9.8, 61.1]] },
    { id: 'z4', name: 'XX-D901 PRØVEFELT A', type: 'D', typeLabel: 'Fareområde', cls: null, lower: { value: 0, unit: 'FT', ref: 'GND' }, upper: { value: 3000, unit: 'FT', ref: 'MSL' },
      lo: 0, hi: 914, loGnd: true, hiGnd: false, byNotam: true, onRequest: false, activity: null, unconfirmed: false, check: { about: 'aip', other: 'omriss', was: 3.2 }, aip: null, poly: [[10.1, 61.4], [10.4, 61.4], [10.4, 61.6], [10.1, 61.6]] },
    { id: 'z5', name: 'XXT901 Ø1', type: 'MTA', typeLabel: 'Militært treningsområde', cls: null, lower: { value: 0, unit: 'FT', ref: 'GND' }, upper: { value: 660, unit: 'FL', ref: 'STD' },
      lo: 0, hi: 20117, loGnd: true, hiGnd: false, byNotam: false, onRequest: false, activity: null, unconfirmed: false, check: null, aip: null, poly: [[10.6, 60.6], [11.2, 60.6], [11.2, 61.8], [10.6, 61.8]] },
  ],
};

/** Oppdiktet telefonliste (GET /api/v1/contacts): tårnet for en TIZ, med et nummer som ikke står i AIP. */
export const CONTACTS = { missing: false, edition: '2026-11-26', notice: 'Numrene er fra AIP.',
  contacts: [{ zone: { name: 'PRØVEBY TIZ', type: 'TIZ', cls: 'G' }, inside: true, km: 0,
    unit: { name: 'Prøveby', type: 'AFIS', icao: 'XXPR', phones: [{ text: '+47 00 00 00 01', tel: '+4700000001' }], extra: [{ text: '+47 00 00 00 09', tel: '+4700000009', label: 'Oppgitt til klubben' }] } }] };

/** Oppdiktede værmodeller (GET /api/v1/models). */
const MODELS = { models: [['modell-a', 'Modell A', true], ['modell-b', 'Modell B', true], ['modell-c', 'Modell C', true], ['modell-d', 'Modell D', true], ['modell-e', 'Modell E', false]]
  .map(([id, label, thermal], color) => ({ id, label, color, thermal })), credit: 'Kilde A', credit_url: 'https://example.invalid/', thermal_default: 'modell-a' };

const verify = (id) => ['wind', 'gust', 'dir'].flatMap((v) => [['modell-b', 1.2], ['modell-a', 1.9]].map(([model, mae]) => ({
  station: id, model, lead_d: 1, var: v, n: 240, bias: v === 'dir' ? null : 0.3, mae, rmse: mae * 1.2, hit_pct: v === 'dir' ? 66 : null, from_month: '2026-01', to_month: '2026-12',
})));

/** Treffsikkerheten per sted (schema/v1/siteverify.json): Modell B best, Modell C med for få timer. */
const siteVerify = (id, kind, q) => {
  const lead = Number(q.get('lead') ?? 1), season = q.get('season') || 'summer', k = season === 'all' ? 1.5 : 1;
  const m = (model, mae, hours) => ({ model, hours, enough: hours >= 100, wind: { mae: mae * k, bias: 0.3, rmse: mae * 1.2, hours }, gust: { mae: 1.5, bias: -0.4, rmse: 2, hours },
    dir: { mae: Math.round(18 * mae), hit_pct: 80, hours: hours - 20 }, temp: null });
  const near = kind === 'takeoffs';
  return { v: 1, generated: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), id, name: 'Testfjellet', basis: near ? 'near' : 'station', lead_d: lead, season,
    from_month: '2025-04', to_month: '2026-09', min_hours: 100,
    stations: near ? [{ id: 'dalstasjon', name: 'Dalstasjonen', distance_km: 4.2, elevation_m: 120 }] : [{ id, name: 'Testfjell', distance_km: 0, elevation_m: 800 }],
    best: 'modell-b', close: [], models: [m('modell-b', 1.2, 340), m('modell-a', 1.8, 320), m('modell-c', 0.9, 40)] };
};

/**
 * api.set({ me, meBody, offline, fail, stationsFail }) styrer svarene: me = 200 | 401, meBody = svaret fra /api/me, offline = alle kall feiler som uten nett,
 * stationsFail = stasjonslista svarer 500,
 * fail = id-er der målingene svarer 503, airspaceDown = luftrommet svarer 503 (true, eller en funksjon av kallene så langt).
 */
export const test = base.extend({
  api: async ({ page }, use) => {
    // PW_THROTTLE=4 gjør nettleseren fire ganger tregere, som en travel maskin i CI. Brukes for å finne tester som
    // avhenger av tid: PW_THROTTLE=4 npx playwright test -g <navn> --repeat-each 20
    if (process.env.PW_THROTTLE) { const c = await page.context().newCDPSession(page); await c.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.PW_THROTTLE) }); }
    // logins: hvor mange ganger siden gikk til /api/login. loginGives: det /api/me svarer etter en innlogging (som Access)
    const state = { accAsked: [], prefs: null, prefsPut: [], pushSent: [], outlookAsked: [], areas: null, me: 200, offline: false, fail: [], list: stations(), logins: 0, loginGives: null, built: 0, sources: SOURCES, datasets: [{ credit: 'Teststeder, testlisens', credit_url: 'https://steder.example.invalid/', description: 'Stedsnavn og grenser (oppdiktet)' }], tiles: [], airspace: AIRSPACE, airspaceAsked: [], contacts: CONTACTS, contactsAsked: [], airspaceDown: false, fcAsked: [], fieldTiles: [], gridAsked: [], notams: NOTAMS, camImages: [], camShots: [], daytext: null, daytextAsked: [], shotFail: false, longShots: false,
      cameraMap: { enabled: true, url: 'https://kamerakart.example.invalid/?{lat},{lon},11', label: 'Webkameraer i nærheten', credit: 'Kamerakartet', credit_url: null } };
    await page.route('**/api/**', (r) => {
      const u = new URL(r.request().url());
      if (state.offline) return r.abort('internetdisconnected');
      if (u.pathname === '/api/login') { state.logins++; if (state.loginGives) state.me = state.loginGives; return r.fulfill({ status: 302, headers: { Location: '/', 'Cache-Control': 'no-store' } }); }
      // Innstillingene i Konto (public/sync.js). state.prefs = null: Konto svarer ikke. prefsPut: det siden sendte.
      if (u.pathname === '/api/konto/prefs' || u.pathname.startsWith('/api/konto/prefs/')) {
        if (!state.prefs) return r.fulfill({ status: 503, json: { ok: false, error: 'Konto svarer ikke' } });
        if (r.request().method() === 'GET') return r.fulfill({ json: { ok: true, id: 'p-test', site: 'vaeret', prefs: state.prefs } });
        const key = u.pathname.split('/').pop(), v = JSON.parse(r.request().postData() || '{}').v;
        state.prefsPut.push({ key, v });
        if (v == null) delete state.prefs[key]; else state.prefs[key] = { v, at: Date.now() };
        return r.fulfill({ json: { ok: true, at: Date.now() } });
      }
      // Varsler i nettleseren (src/webpush.js): nøkkelen og det siden sender om enheten (state.pushSent)
      if (u.pathname === '/api/push') {
        if (r.request().method() === 'GET') return r.fulfill({ json: { key: 'BOrn5Yq0f9Z0dE7nqk0x2wq3k2m3x4fJ0bJ3i8l0m7f5v1c2d4e6g8h0j2k4l6n8p0r2t4v6x8z0B2D4F6H8J0' } });
        state.pushSent.push({ method: r.request().method(), ...JSON.parse(r.request().postData() || '{}') });
        return r.fulfill({ json: { ok: true } });
      }
      if (u.pathname === '/api/me') return state.me === 200 ? r.fulfill({ json: state.meBody || { owner: true } }) : r.fulfill({ status: state.me, json: { error: 'innlogging' } });
      // Med since svarer Workeren med { built, full, stations }. Her alltid hele lista, så endringer i state.list vises.
      if (u.pathname === '/api/v1/stations' && state.stationsFail) return r.fulfill({ status: 500, json: { error: 'Intern feil', trace_id: 'ab12cd34'.repeat(4), code: 'ab12cd34' } });
      if (u.pathname === '/api/v1/stations') return r.fulfill({ json: u.searchParams.has('since') ? { built: ++state.built, full: true, stations: state.list } : state.list });
      const m = u.pathname.match(/^\/api\/v1\/stations\/([^/]+)\/observations$/);
      if (m) {
        if (state.fail.includes(decodeURIComponent(m[1]))) return r.fulfill({ status: 503, json: { error: 'Utilgjengelig' } });
        return r.fulfill({ json: rows(Number(u.searchParams.get('to')) || Math.floor(Date.now() / 1000)) });
      }
      // Mange stasjoner i ett kall (vindgrafene i lista): { id: [måling] }, uten stasjonene i state.fail
      if (u.pathname === '/api/v1/observations') {
        state.manyAsked = (state.manyAsked || 0) + 1;
        const to = Number(u.searchParams.get('to')) || Math.floor(Date.now() / 1000);
        const ids = (u.searchParams.get('ids') || '').split(',').filter(Boolean);
        if (ids.length > 20) return r.fulfill({ status: 400, json: { error: 'For mange stasjoner' } });
        return r.fulfill({ json: Object.fromEntries(ids.filter((id) => !state.fail.includes(id)).map((id) => [id, rows(to)])) });
      }
      // Med state.areas (Map stasjon → område) filtreres flyværet som i Workeren (src/outlookarea.js). Uten: hele.
      if (u.pathname === '/api/v1/outlook') {
        state.outlookAsked.push(u.search);
        if (!state.areas) return r.fulfill({ json: outlook() });
        const area = parseArea(u.searchParams);
        return area ? r.fulfill({ json: outlookForArea(outlook(), state.areas, area, { club: state.club || null }) }) : r.fulfill({ status: 400, json: { error: 'Ugyldig område' } });
      }
      // «Dagen forklart»: state.daytext = svaret ({ text }), null = ingen tilgang (404)
      if (u.pathname === '/api/v1/daytext') {
        state.daytextAsked.push(u.search);
        return state.daytext ? r.fulfill({ json: state.daytext }) : r.fulfill({ status: 404, json: { error: 'Ikke funnet' } });
      }
      if (u.pathname === '/api/v1/models') return r.fulfill({ json: MODELS });
      if (u.pathname === '/api/v1/sources') return r.fulfill({ json: { sources: state.sources, datasets: state.datasets } });
      if (u.pathname === '/api/v1/basemap') return r.fulfill({ json: BASEMAP });
      if (u.pathname === '/api/v1/camera-map') return r.fulfill({ json: state.cameraMap });
      // Tidslinja: tre oppdiktede bilder de siste timene (samme to bildefiler om hverandre)
      const shotList = u.pathname.match(/^\/api\/v1\/cameras\/(kam-[ab])\/shots$/);
      if (shotList) {
        const id = shotList[1], t = Math.floor(Date.now() / 60e3) * 60e3;
        const mins = state.longShots ? [20 * 1440, 3 * 1440, 90, 60, 30] : [90, 60, 30];
        const shots = mins.map((m) => ({ at: new Date(t - m * 60e3).toISOString(), image: `/api/v1/cameras/${id}/shots/${t - m * 60e3}` }));
        return r.fulfill({ json: { camera: id, archive_h: state.longShots ? 720 : 24, shots } });
      }
      const shot = u.pathname.match(/^\/api\/v1\/cameras\/kam-[ab]\/shots\/(\d+)$/);
      if (shot && state.shotFail) { state.camShots.push(shot[1]); return r.fulfill({ status: 404, json: { error: 'Ikke funnet' } }); }
      if (shot) { state.camShots.push(shot[1]); return r.fulfill({ contentType: 'image/jpeg', body: CAM[state.camShots.length % 2 ? 'kam-b' : 'kam-a'] }); }
      const cam = u.pathname.match(/^\/api\/v1\/cameras\/([^/]+)\/image$/);
      if (cam) {
        state.camImages.push(cam[1]);
        return CAM[cam[1]] ? r.fulfill({ contentType: 'image/jpeg', body: CAM[cam[1]], headers: { 'Last-Modified': new Date(Date.now() - 7 * 60e3).toUTCString() } }) : r.fulfill({ status: 404, json: { error: 'Ikke funnet' } });
      }
      if (u.pathname.startsWith('/api/v1/basemap/')) { state.tiles.push(u.pathname); return r.fulfill({ contentType: 'image/png', body: PNG }); }
      if (u.pathname === '/api/v1/notams') return r.fulfill({ json: state.notams });
      if (u.pathname === '/api/v1/contacts') { state.contactsAsked.push(u.search); return r.fulfill({ json: state.contacts }); }
      if (u.pathname === '/api/v1/airspace') {
        state.airspaceAsked.push(u.searchParams.get('bbox'));
        const down = typeof state.airspaceDown === 'function' ? state.airspaceDown(state.airspaceAsked) : state.airspaceDown;
        if (down) return r.fulfill({ status: 503, json: { error: 'Utilgjengelig' } });
        return r.fulfill({ json: state.airspace });
      }
      // state.overlayDown: 'days' = laget finnes, men kilden gir ingen dager; 'error' = 503
      if (u.pathname === '/api/v1/overlay') {
        if (state.overlayDown === 'error') return r.fulfill({ status: 503, json: { error: 'Utilgjengelig' } });
        if (state.overlayDown === 'days') return r.fulfill({ json: { enabled: true, name: 'Testkartet', days: [] } });
        const date = (i) => new Date(Date.now() + i * 864e5).toISOString().slice(0, 10);
        return r.fulfill({ json: { enabled: true, name: 'Testkartet', url: 'https://kart.example.invalid/', link: 'https://kart.example.invalid/?lat={lat}&lon={lon}', minZoom: 3, maxZoom: 8, title: 'Teststyrke', label: state.overlayLabel ?? null,
          legend: [['#3366cc', 'svak'], ['#33aa33', 'middels'], ['#ddcc33', 'god'], ['#dd3333', 'sterk']].map(([color, label]) => ({ color, label })),
          days: [0, 1].map((d) => ({ day: d, date: date(d), calculated: `${date(0)} 06:40`, generated: String(1000 + d), hours: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19] })) } });
      }
      if (u.pathname.startsWith('/api/v1/overlay/grid/')) {
        state.gridAsked.push(u.pathname + u.search);
        // Vind som øker mot øst (0–12 m/s) fra vest (270°), kast mangler. state.gridDelay(adresse): ms å vente
        const b = new Uint8Array(3 * 25).fill(255);
        for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) { b[j * 5 + i] = i * 15; b[50 + j * 5 + i] = 135; }
        const wait = state.gridDelay ? state.gridDelay(u.pathname) : 0;
        const send = () => r.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(b) }).catch(() => {});
        if (wait) { setTimeout(send, wait); return undefined; }
        return send();
      }
      if (u.pathname.startsWith('/api/v1/overlay/fields/')) { state.fieldTiles.push(u.pathname + u.search); return r.fulfill({ contentType: 'image/png', body: PNG }); }
      if (u.pathname.startsWith('/api/v1/overlay/')) return r.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') });
      if (u.pathname === '/api/v1/fields') {
        const t = Date.now(), h0 = t - (t % 3600e3);
        const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
        return r.fulfill({ json: { enabled: true, name: 'Testinstituttet', url: 'https://kart.example.invalid/', model: 'Testmodell', model_id: 'modell-a', minZoom: 3, maxZoom: 12, arrows: true,
          from: iso(h0), to: iso(h0 + 54 * 3600e3),
          layers: [{ id: 'vind', label: 'Vind', unit: 'm/s', legend: [{ color: '#1a9850', label: '0–3' }, { color: '#d73027', label: '>12' }], scale: { min: 0, max: 14, clear_below: false } },
            { id: 'temp', label: 'Temperatur', unit: '°C', legend: [], scale: null }],
          // Kart fra modellfilene for Modell B: et lite oppdiktet rutenett, hver time
          models: [{ id: 'modell-b', label: 'Modell B', credit: 'Kilde G', credit_url: 'https://g.example.invalid/', run: iso(h0 - 6 * 3600e3),
            grid: { n: 62, w: 8, d: 0.5, ni: 5, nj: 5 }, fields: [{ id: 'vind', offset: 0, scale: 0.2 }, { id: 'kast', offset: 0, scale: 0.2 }, { id: 'retning', offset: 0, scale: 2 }],
            have: ['vind', 'kast', 'retning'], steps: Array.from({ length: 55 }, (_, i) => iso(h0 + i * 3600e3)) }] } });
      }
      if (u.pathname === '/api/v1/forecast-area') {
        state.fcAsked.push(u.searchParams.get('model'));
        const model = u.searchParams.get('model') || 'modell-a', h0 = Math.floor(Date.now() / 3600e3) * 3600e3;
        const hours = [];
        for (let t = h0; t <= h0 + 48 * 3600e3; t += 3600e3) hours.push({ valid: new Date(t).toISOString().replace('.000Z', 'Z'), wind_ms: model === 'modell-b' ? 11 : 3, gust_ms: model === 'modell-b' ? 15 : 5, dir_deg: 200, temp_c: 5, cloudbase_m: 1200 });
        return r.fulfill({ json: { model, models: ['modell-a', 'modell-b', 'modell-c', 'modell-d'], issued: new Date(h0).toISOString().replace('.000Z', 'Z'),
          points: [{ station: 'testfjell', lat: 61.2, lon: 9.5, elevation_m: 800, hours }] } });
      }
      if (u.pathname === '/api/v1/sounding') {
        const lat = Number(u.searchParams.get('lat')), lon = Number(u.searchParams.get('lon'));
        if (lat < 54) return r.fulfill({ status: 404, json: { error: 'Punktet er utenfor området' } });
        const d = thermal(null, u.searchParams.get('model') || 'modell-a');
        const cell = { lat: Math.round(lat / 0.05) * 0.05, lon: Math.round(lon * 10) / 10 };
        for (const h of d.hours) Object.assign(h, cell, { elevation_m: 650 });
        // Inversjon over toppen og vindskjær høyere opp, så de vises i diagrammet
        for (const h of d.hours) { h.levels[2] = { ...h.levels[2], temp_c: h.levels[1].temp_c + 1.5 }; h.levels[3] = { ...h.levels[3], wind_ms: 16, dir_deg: 320 }; }
        return r.fulfill({ json: { ...d, station: null, name: null, ...cell, elevation_m: 650 } });
      }
      const th = u.pathname.match(/^\/api\/v1\/stations\/([^/]+)\/(thermal|thermal-verify)$/);
      if (th) {
        if (th[2] === 'thermal-verify') return r.fulfill({ json: [{ station: th[1], model: 'modell-a', lead_d: 0, n: 42, base_bias_m: 120, base_mae_m: 260, lapse_n: 40, lapse_bias: -0.4 }] });
        return r.fulfill({ json: thermal(decodeURIComponent(th[1]), u.searchParams.get('model') || 'modell-a') });
      }
      if (u.pathname === '/api/v1/klaff') return r.fulfill({ json: klaff() });
      const sv = u.pathname.match(/^\/api\/v1\/(stations|takeoffs)\/([^/]+)\/(verify-site|verify)$/);
      if (sv && (sv[1] === 'stations') === (sv[3] === 'verify-site')) {
        state.accAsked.push(u.pathname + u.search);
        return r.fulfill({ json: siteVerify(decodeURIComponent(sv[2]), sv[1], u.searchParams) });
      }
      const f = u.pathname.match(/^\/api\/v1\/stations\/([^/]+)\/(forecast|verify)$/);
      if (f) {
        if (state.fail.includes(decodeURIComponent(f[1]))) return r.fulfill({ status: 503, json: { error: 'Varslene svarer ikke nå' } });
        return r.fulfill({ json: f[2] === 'forecast' ? forecast(decodeURIComponent(f[1])) : verify(decodeURIComponent(f[1])) });
      }
      return r.fulfill({ json: [] });
    });
    await use({ set: (o) => Object.assign(state, o), state });
  },
});
export { expect };
