// Velg område på kart i Flyvær: startstedene som merker med beste andel de neste dagene, sirkelen for avstanden, trykk på
// et sted for å velge det som fast sted, eller trykk på kartet for å velge et punkt. Punktet rundes til to desimaler
// (om lag 1 km), sendes bare som near= og huskes ikke. Leaflet lastes først når kartet åpnes.

import { el } from './lib.js';

let ctx = null; // { L, map, pins, ring }
let last = null;
let handlers = null;

/** Merket for et sted: ring med andelen, lysere jo høyere (nøytral farge som lista). */
export function pinEl(place, selected = false) {
  const lvl = place.score == null ? 'none' : `s${Math.round(place.score / 10)}`;
  const b = el('span', `ol-pin ${lvl}${selected ? ' on' : ''}`, place.score == null ? '–' : String(place.score));
  b.setAttribute('aria-hidden', 'true');
  return b;
}

/** Sirkelen og midten for valget: { lat, lon, km } eller null. */
export function ringOf(data, picked) {
  const a = data?.area || {};
  if (picked) return { lat: picked.lat, lon: picked.lon, km: a.km || 50 };
  if (a.kind === 'place') {
    const p = (data.areas?.places || []).find((x) => x.station === a.station);
    return p && Number.isFinite(p.lat) ? { lat: p.lat, lon: p.lon, km: a.km } : null;
  }
  return null;
}

function draw(data, picked) {
  if (!ctx) return;
  const { L, map } = ctx;
  ctx.pins.clearLayers();
  const places = (data?.areas?.places || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  const sel = data?.area?.kind === 'place' ? data.area.station : null;
  for (const p of places) {
    const m = L.marker([p.lat, p.lon], { icon: L.divIcon({ html: pinEl(p, p.station === sel), className: 'ol-pin-wrap', iconSize: [36, 36], iconAnchor: [18, 18] }),
      title: `${p.name}${p.score == null ? '' : `, ${p.score} %`}`, keyboard: true, riseOnHover: true });
    m.on('click', (e) => { L.DomEvent.stop(e); handlers.onPlace(p); });
    m.addTo(ctx.pins);
  }
  if (ctx.ring) { ctx.ring.remove(); ctx.ring = null; }
  const r = ringOf(data, picked);
  if (r) {
    ctx.ring = L.circle([r.lat, r.lon], { radius: r.km * 1000, className: 'ol-ring', interactive: false }).addTo(map);
    map.fitBounds(ctx.ring.getBounds(), { padding: [16, 16], maxZoom: 11 });
  } else if (places.length && !ctx.fitted) {
    map.fitBounds(L.latLngBounds(places.map((p) => [p.lat, p.lon])), { padding: [24, 24], maxZoom: 9 });
  }
  ctx.fitted = true;
}

/** Åpner kartet i boksen (lager det første gang) og tegner valget. */
export async function showAreaMap(box, data, picked, on) {
  handlers = on;
  last = { data, picked };
  if (!ctx) {
    const { baseMap } = await import('./map.js');
    const { L, map } = await baseMap(box.querySelector('.ol-map'));
    ctx = { L, map, pins: L.layerGroup().addTo(map), ring: null, fitted: false };
    map.setView([65, 14], 4);
    map.on('click', (e) => {
      const { lat, lng } = e.latlng.wrap();
      handlers.onPoint({ lat: Math.round(lat * 100) / 100, lon: Math.round(lng * 100) / 100 });
    });
  }
  requestAnimationFrame(() => { ctx.map.invalidateSize(); draw(last.data, last.picked); });
}

/** Tegner på nytt når kartet er åpent. */
export function updateAreaMap(data, picked) {
  last = { data, picked };
  if (ctx) draw(data, picked);
}

/**
 * Kartet med merkene og sirkelen som bilde (public/snap.js): kopier, del og last ned. title er dagen og området som
 * velges i lista. Bare startsteder og modellandeler er med, ingen stasjoner.
 */
export async function shareAreaMap(panel, { title, sub }) {
  const snap = await import('./snap.js');
  const { snapCredit } = await import('./map.js');
  snap.sharePanel(panel, {
    what: 'flyvaer', title: 'Flyvær',
    make: async () => {
      const cv = await snap.paintMap(ctx.map.getContainer(), { scale: 2 });
      return snap.pngBlob(snap.framed(cv, { title, sub, note: 'Tallet er beste andel av timene med dagslys innenfor grensene. Modell, ikke måling: se på målingene og vurder selv.', credit: snapCredit(), scale: 2 }));
    },
  }).run('png');
}
