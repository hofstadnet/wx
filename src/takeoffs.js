// Startstedene ved en stasjon, fra Flylogg over bindingen FLIGHTS (FlightsAccess.launchesNear, schema/rpc/FlightsAccess.json).
// Felles regel med stedssiden i Flylogg: en stasjon hører til et startsted når hovedstarten ligger innen 500 m luftlinje
// og høyden skiller høyst 150 m (når begge er kjent; sjekkes i Flylogg). Bare id, navn, høyde og avstand går videre til siden, som lenker til stedssiden i Flylogg. Startstedene
// står bare i Flylogg; ingenting lagres her utover et kort hurtiglager i minnet.

import { VISIBLE, viewerOf, visArgs } from './viewer.js';

export const TAKEOFF_KM = 0.5;
const TTL_MS = 60 * 60e3;
const TIMEOUT_MS = 1500;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const cache = new Map();

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('tidsavbrudd')), ms))]);

/** Svaret fra Flylogg renset: høyst 3, bare kjente felt med riktig type. */
export function cleanTakeoffs(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const t of list) {
    if (out.length >= 3) break;
    if (!t || (typeof t.id !== 'string' && typeof t.id !== 'number') || typeof t.name !== 'string' || !t.name.trim()) continue;
    const id = String(t.id).slice(0, 60);
    if (!/^[\w.-]{1,60}$/.test(id)) continue;
    const km = Number(t.distance_km);
    if (!Number.isFinite(km) || km < 0 || km > TAKEOFF_KM) continue;
    out.push({ id, name: t.name.trim().slice(0, 80), elevation_m: Number.isFinite(t.elevation_m) ? Math.round(t.elevation_m) : null, distance_km: Math.round(km * 100) / 100 });
  }
  return out.sort((a, b) => a.distance_km - b.distance_km);
}

/**
 * Startstedene som stasjonen hører til (innen 500 m og 150 m i høyde): { available, km, takeoffs }. null når brukeren ikke ser stasjonen.
 * available er false når Flylogg ikke svarer (eller bindingen mangler); siden viser da ingenting.
 */
export async function takeoffsFor(env, id, { owner = false, now = Date.now() } = {}) {
  if (!ID.test(String(id))) return null;
  const s = await env.WX_DB.prepare(`SELECT s.lat, s.lon, s.masl FROM stations s WHERE s.id = ?5 AND ${VISIBLE}`).bind(...visArgs(viewerOf(owner)), String(id)).first();
  if (!s) return null;
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return { available: true, km: TAKEOFF_KM, takeoffs: [] };
  if (!env.FLIGHTS?.launchesNear) return { available: false, km: TAKEOFF_KM, takeoffs: [] };
  const ele = Number.isFinite(s.masl) ? Math.round(s.masl) : undefined;
  const key = `${s.lat.toFixed(4)},${s.lon.toFixed(4)},${ele ?? ''}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return { available: true, km: TAKEOFF_KM, takeoffs: hit.list };
  try {
    const list = cleanTakeoffs(await withTimeout(env.FLIGHTS.launchesNear(s.lat, s.lon, TAKEOFF_KM, ele), TIMEOUT_MS));
    cache.set(key, { at: now, list });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return { available: true, km: TAKEOFF_KM, takeoffs: list };
  } catch {
    return { available: false, km: TAKEOFF_KM, takeoffs: [] };
  }
}

export const clearTakeoffCache = () => cache.clear();
