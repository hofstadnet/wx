// Været «nå» ved et startsted i Flylogg (RPC takeoffNow, schema/v1/takeoffnow.json): stasjonene rundt starten med siste
// måling, og webkameraene som hører til stedet. Flylogg viser dette øverst på stedssiden.
//
// - Kameraene: først de som er koblet for hånd til startstedet (tabellen camera_takeoffs, med hva de viser), så
//   kameraene ved stasjonene som står på selve starten. Aldri et kamera bare fordi det er innen en viss avstand: et
//   kamera ved en veistasjon 10 km unna viser sjelden starten (januar 2027, Blomjoten på Sollifjellet).
// - Stasjonene: innen 15 km, nærmest først. on_start når stasjonen står på starten (samme regel som FlightsAccess.
//   launchesNear: innen 500 m og høyst 150 m i høyde).
// - Hvem som spør (viewer: { owner, rights, deny } fra Konto, via Flylogg) avgjør hva som er med, med de samme reglene
//   som i Været (src/viewer.js): private stasjoner og kameraene deres bare for dem som har lov. Ingen eiernavn går ut.
// - Retningsringen og fargen regnes her, med samme regel som stasjonskortet og «Favoritter nå» på I dag (stationOut i
//   src/produkt.js): sektorene til stasjonen, tone (ok, warn, bad, calm), fit («Rett inn», «Grenseretning», «Utenfor»)
//   og flag når målingen er usikker. Flylogg tegner bare, så ringen ser lik ut på alle sidene.

import { stationsNear } from './api.js';
import { camerasFor, visibleCamera, toCamera } from './cameras.js';
import { viewerOf } from './viewer.js';
import { stationOut, windNow } from './produkt.js';

export const NEAR_KM = 15;
export const ON_START_KM = 0.5;
export const ON_START_DZ = 150;
const MAX_STATIONS = 6;
const MAX_CAMERAS = 6;
const TAKEOFF = /^[a-z0-9-]{1,64}$/;

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const text = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);

/** Seeren fra Flylogg: eier, eller rettighetene og unntakene fra Konto. Alt annet er en vanlig innlogget bruker. */
export function viewerFrom(who) {
  if (!who || typeof who !== 'object') return viewerOf(false);
  if (who.owner === true) return viewerOf(true);
  const list = (x) => (Array.isArray(x) ? x.filter((r) => typeof r === 'string').slice(0, 200) : []);
  return viewerOf({ owner: false, rights: list(who.rights), deny: list(who.deny) });
}

/**
 * { v, stations, cameras } for startstedet. pos: { lat, lon, elevation_m } for hovedstarten. who: se viewerFrom.
 * RangeError når startstedet eller posisjonen er ugyldig.
 */
export async function takeoffNow(db, takeoff, pos, who) {
  const id = String(takeoff ?? '');
  if (!TAKEOFF.test(id)) throw new RangeError('ugyldig startsted');
  const p = pos && typeof pos === 'object' ? pos : {};
  const lat = num(p.lat), lon = num(p.lon), ele = num(p.elevation_m);
  if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new RangeError('ugyldig punkt');
  const v = viewerFrom(who);
  const near = await stationsNear(db, lat, lon, NEAR_KM, { owner: v });
  const onStart = (s) => s.distance_km <= ON_START_KM && (ele == null || s.elevation_m == null || Math.abs(s.elevation_m - ele) <= ON_START_DZ);

  const stations = near.slice(0, MAX_STATIONS).map((s) => { const c = stationOut(s, windNow(s)); return {
    id: s.id, number: s.number ?? null, name: s.name, kind: s.kind, distance_km: s.distance_km, elevation_m: s.elevation_m ?? null,
    on_start: onStart(s),
    // Krediteringen bare for åpne kilder. Private stasjoner vises uten navn på eieren.
    credit: s.kind === 'private' ? null : text(s.credit, 120),
    latest: s.latest ? { time: s.latest.time, wind_ms: num(s.latest.wind_ms), gust_ms: num(s.latest.gust_ms), dir_deg: num(s.latest.dir_deg),
      temp_c: num(s.latest.temp_c), quality: Array.isArray(s.latest.quality) ? s.latest.quality : [] } : null,
    sectors: c.sectors || [], tone: c.tone, fit: c.fit ?? null, flag: c.flag ?? null,
  }; });

  // Kameraene koblet for hånd, i rekkefølgen i tabellen, og bare de brukeren ser
  const cameras = [], seen = new Set();
  const add = (c, extra) => {
    if (cameras.length >= MAX_CAMERAS || seen.has(c.id) || c.mode !== 'image') return;
    seen.add(c.id);
    cameras.push({ id: c.id, name: c.name, credit: c.credit ?? null, ...extra });
  };
  let linked = [];
  try {
    ({ results: linked } = await db.prepare(
      `SELECT t.camera, t.view, c.* FROM camera_takeoffs t JOIN cameras c ON c.id = t.camera
        WHERE t.takeoff = ?1 AND c.enabled = 1 ORDER BY t.sort, c.sort, c.name`).bind(id).all());
  } catch { linked = []; }
  for (const row of linked) {
    if (!(await visibleCamera(db, row.id, v))) continue;
    add(toCamera(row, v), { view: text(row.view, 120), linked: true, on_start: false });
  }
  // Kameraene ved stasjonene på starten. Kameraer som bare er «i nærheten» av en stasjon (near_m), tas ikke med.
  const own = near.filter(onStart);
  if (own.length) {
    // stationsNear har alt kameraene med, men regnet ut med nærhet. Her bare stasjonens egne.
    const rows = own.map((s) => ({ id: s.id, place: s.place ?? null, lat: s.lat, lon: s.lon }));
    const cams = await camerasFor(db, rows, v);
    for (const s of own) for (const c of cams.get(s.id) || []) if (c.near_m == null) add(c, { view: null, linked: false, on_start: true });
  }
  return { v: 1, stations, cameras };
}
