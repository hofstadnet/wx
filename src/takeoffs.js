// Startstedene ved en stasjon, fra Flylogg over bindingen FLIGHTS (FlightsAccess.launchesNear, schema/rpc/FlightsAccess.json).
// Felles regel med stedssiden i Flylogg: en stasjon hører til et startsted når hovedstarten ligger innen 500 m luftlinje
// og høyden skiller høyst 150 m (når begge er kjent; sjekkes i Flylogg). Bare id, navn, høyde og avstand går videre til siden, som lenker til stedssiden i Flylogg. Startstedene
// står bare i Flylogg; ingenting lagres her utover et kort hurtiglager i minnet.

import { VISIBLE, viewerOf, visArgs } from './viewer.js';

export const TAKEOFF_KM = 0.5;
// Startsteder i nærheten: bare til en egen, tydelig skilt linje («I nærheten»), ikke en kobling
export const NEARBY_KM = 5;
const TTL_MS = 60 * 60e3;
const TIMEOUT_MS = 1500;
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const cache = new Map();

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('tidsavbrudd')), ms))]);

/** Svaret fra Flylogg renset: høyst 3, bare kjente felt med riktig type. */
export function cleanTakeoffs(list, maxKm = TAKEOFF_KM) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const t of list) {
    if (out.length >= 3) break;
    if (!t || (typeof t.id !== 'string' && typeof t.id !== 'number') || typeof t.name !== 'string' || !t.name.trim()) continue;
    const id = String(t.id).slice(0, 60);
    if (!/^[\w.-]{1,60}$/.test(id)) continue;
    const km = Number(t.distance_km);
    if (!Number.isFinite(km) || km < 0 || km > maxKm) continue;
    out.push({ id, name: t.name.trim().slice(0, 80), elevation_m: Number.isFinite(t.elevation_m) ? Math.round(t.elevation_m) : null, distance_km: Math.round(km * 100) / 100 });
  }
  return out.sort((a, b) => a.distance_km - b.distance_km);
}

/**
 * Startstedene ved stasjonen: { available, km, takeoffs, nearby_km, nearby }. null når brukeren ikke ser stasjonen.
 * takeoffs: startstedene stasjonen står på (innen 500 m og 150 m i høyde). nearby: andre startsteder innen 5 km, uten
 * høydekrav. available er false når Flylogg ikke svarer (eller bindingen mangler); siden viser da ingenting.
 */
export async function takeoffsFor(env, id, { owner = false, now = Date.now() } = {}) {
  if (!ID.test(String(id))) return null;
  const s = await env.WX_DB.prepare(`SELECT s.lat, s.lon, s.masl FROM stations s WHERE s.id = ?5 AND ${VISIBLE}`).bind(...visArgs(viewerOf(owner)), String(id)).first();
  if (!s) return null;
  const out = (available, takeoffs = [], nearby = []) => ({ available, km: TAKEOFF_KM, takeoffs, nearby_km: NEARBY_KM, nearby });
  if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return out(true);
  if (!env.FLIGHTS?.launchesNear) return out(false);
  const ele = Number.isFinite(s.masl) ? Math.round(s.masl) : undefined;
  const key = `${s.lat.toFixed(4)},${s.lon.toFixed(4)},${ele ?? ''}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return out(true, hit.on, hit.near);
  try {
    const [onRaw, nearRaw] = await withTimeout(Promise.all([env.FLIGHTS.launchesNear(s.lat, s.lon, TAKEOFF_KM, ele), env.FLIGHTS.launchesNear(s.lat, s.lon, NEARBY_KM)]), TIMEOUT_MS);
    const on = cleanTakeoffs(onRaw);
    const ids = new Set(on.map((t) => t.id));
    const near = cleanTakeoffs(nearRaw, NEARBY_KM).filter((t) => !ids.has(t.id));
    cache.set(key, { at: now, on, near });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return out(true, on, near);
  } catch {
    return out(false);
  }
}

export const clearTakeoffCache = () => cache.clear();
