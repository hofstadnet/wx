// NOTAM til kartet, fra den felles luftromstjenesten (hofstadnet/airspace) over service binding AIRSPACE (RPC
// AirspaceApi.notams). Været henter ikke NOTAM selv.
//   GET /api/v1/notams?bbox=vest,sør,øst,nord  (schema/v1/notams.json)
// Svarer ikke tjenesten, er missing: true. available: false betyr at tjenesten ikke har NOTAM å vise (ennå). Siden
// sier da at NOTAM mangler, aldri at det ikke finnes noen. Bare området sendes videre, aldri hvem som spør.
import { bboxOf } from './airspace.js';

const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString().replace('.000Z', 'Z') : null);
const str = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);
const code = (v) => (typeof v === 'string' && /^[A-Z0-9]{3,4}$/.test(v) ? v : null);

// Sirkelen fra Q-linjen (sentrum og radius i NM), bare når den er gyldig og ikke dekker hele regionen
const circleOf = (c) => (c && Number.isFinite(c.lat) && Number.isFinite(c.lon) && Number.isFinite(c.nm) && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && c.nm >= 0 && c.nm <= 100
  ? { lat: c.lat, lon: c.lon, nm: c.nm } : null);

/** Én NOTAM fra tjenesten til kontrakten: bare feltene i schema/v1/notams.json. */
export function toNotam(x) {
  const num = [str(x.series, 4), str(x.number, 12)].filter(Boolean).join('');
  return {
    id: String(x.id).slice(0, 60), number: num || null, loc: code(x.loc), fir: code(x.fir),
    starts: iso(x.starts), ends: iso(x.ends), estimated: x.estimated === true, schedule: str(x.schedule, 200),
    lower: str(x.lower, 12), upper: str(x.upper, 12), text: str(x.text, 4000) || '',
    qcode: typeof x.qcode === 'string' && /^Q[A-Z]{4}$/.test(x.qcode) ? x.qcode : null, circle: circleOf(x.circle),
  };
}

const EMPTY = { available: false, missing: false, reason: null, updated_at: null, stale: true, credit: null, notice: null, truncated: false, notams: [] };

/** Svaret til GET /api/v1/notams: { body, status } */
export async function notams(env, bboxParam) {
  const b = bboxOf(bboxParam);
  if (!b) return { status: 400, body: { error: 'Mangler område (bbox=vest,sør,øst,nord)' } };
  if (b[2] - b[0] > 8.5 || b[3] - b[1] > 8.5) return { status: 400, body: { error: 'Området er for stort' } };
  let r = null;
  try { r = env.AIRSPACE?.notams ? await env.AIRSPACE.notams({ bbox: b }) : null; } catch { r = null; }
  if (!r || r.ok === false) return { status: 200, body: { ...EMPTY, missing: true } };
  const c = r.credit && typeof r.credit.label === 'string' ? { label: r.credit.label.slice(0, 80), href: /^https:\/\//.test(r.credit.href || '') ? r.credit.href : null } : null;
  return {
    status: 200,
    body: {
      available: r.available === true, missing: false, reason: r.available === true ? null : str(r.reason, 120) || 'NOTAM vises ikke ennå',
      updated_at: iso(r.updatedAt), stale: r.stale !== false, credit: c, notice: str(r.notice, 300), truncated: !!r.truncated,
      notams: r.available === true ? (r.notams || []).slice(0, 500).map(toNotam) : [],
    },
  };
}
