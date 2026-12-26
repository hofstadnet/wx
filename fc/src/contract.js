// Det som går ut av varselmodulen, i datakontrakten (docs/kontrakt.md): schema/v1/forecast.json for timene og
// schema/v1/verify.json for treffsikkerheten.

import { VARS } from './modelapi.js';
import { modelName } from './models.js';

export { modelName };

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** Skybase fra temperatur og duggpunkt (125 m per grad) over høyden, som lapse i wx. */
export function cloudbase(t, td, elevation) {
  if (t == null || td == null || !Number.isFinite(elevation)) return null;
  return Math.round(elevation + Math.max(0, t - td) * 125);
}

/** En lagret dag som timer i kontrakten. issued er tidligst mulige kjøring: timen minus lead_d døgn. */
export function toHours(point, row) {
  const d = typeof row.data === 'string' ? JSON.parse(row.data) : row.data, t0 = Date.parse(row.date + 'T00:00:00Z');
  const out = [];
  for (let k = 0; k < d.w.length; k++) {
    const valid = t0 + (d.h0 + k) * 3600e3;
    const h = {
      station: point.id, lat: point.lat, lon: point.lon, model: modelName(row.model), lead_d: row.lead_d,
      issued: iso(valid - row.lead_d * 864e5), valid: iso(valid),
    };
    for (const [, s, , c] of VARS) h[c] = d[s]?.[k] ?? null;
    h.cloudbase_m = cloudbase(h.temp_c, h.dewpoint_c, point.elevation_m);
    h.thermal_top_m = null;
    out.push(h);
  }
  return out;
}

/** Summene lagt sammen til ett tall per modell, ledetid og felt (schema/v1/verify.json). */
export function toVerify(point, rows) {
  const by = new Map();
  for (const r of rows) {
    const k = `${r.model}|${r.lead_d}|${r.var}`, t = by.get(k) || { model: r.model, lead_d: r.lead_d, var: r.var, n: 0, se: 0, sae: 0, sse: 0, hit: 0, from: r.month, to: r.month };
    for (const f of ['n', 'se', 'sae', 'sse', 'hit']) t[f] += r[f];
    if (r.month < t.from) t.from = r.month; if (r.month > t.to) t.to = r.month;
    by.set(k, t);
  }
  const r1 = (x) => Math.round(x * 10) / 10;
  return [...by.values()].filter((t) => t.n > 0).map((t) => ({
    station: point, model: modelName(t.model), lead_d: t.lead_d, var: t.var, n: t.n,
    bias: t.var === 'dir' ? null : r1(t.se / t.n), mae: r1(t.sae / t.n), rmse: r1(Math.sqrt(t.sse / t.n)),
    hit_pct: t.var === 'dir' ? Math.round((100 * t.hit) / t.n) : null, from_month: t.from, to_month: t.to,
  })).sort((a, b) => a.var.localeCompare(b.var) || a.lead_d - b.lead_d || a.mae - b.mae);
}
