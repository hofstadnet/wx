// Hvem man ringer før man flyr inn i en kontrollsone eller TIZ, fra telefonlista i den felles luftromstjenesten
// (hofstadnet/airspace, RPC contacts over service binding AIRSPACE, kopien av kontrakten i schema/rpc/AirspaceApi.json).
//   GET /api/v1/contacts?lat=&lon=&km=  (schema/v1/contacts.json)
// Numrene kommer fra AIP. Været har ingen egen liste: mangler et nummer, er unit null, og siden sier at det mangler.
// Bare punktet sendes videre, aldri hvem som spør.

const str = (v, n) => (typeof v === 'string' && v ? v.slice(0, n) : null);
const num = (v, lo, hi) => { const x = Number(v); return v !== null && v !== '' && Number.isFinite(x) && x >= lo && x <= hi ? x : null; };
const tel = (p) => (p && typeof p.text === 'string' && /^\+?[0-9]{5,15}$/.test(String(p.tel || '')) ? { text: p.text.slice(0, 30), tel: String(p.tel) } : null);
const unitOf = (u) => (u && typeof u.name === 'string' ? {
  name: u.name.slice(0, 60), type: str(u.type, 10), icao: typeof u.icao === 'string' && /^[A-Z]{4}$/.test(u.icao) ? u.icao : null,
  phones: (Array.isArray(u.phones) ? u.phones : []).map(tel).filter(Boolean).slice(0, 4),
  // Numre som ikke står i AIP (for eksempel oppgitt til en klubb), med merkelappen fra tjenesten
  extra: (Array.isArray(u.extra) ? u.extra : []).map((p) => { const t = tel(p); return t ? { ...t, label: str(p.label, 40) || 'Annet nummer' } : null; }).filter(Boolean).slice(0, 4),
} : null);
// Utgaven står som mappen hos AIP («2026-11-26-AIRAC/…»): bare datoen
const editionOf = (sources) => {
  const e = Object.values(sources && typeof sources === 'object' ? sources : {})[0]?.edition;
  return typeof e === 'string' ? (/(\d{4}-\d{2}-\d{2})/.exec(e)?.[1] || null) : null;
};

/** Svaret til GET /api/v1/contacts: { body, status } */
export async function contacts(env, q) {
  const lat = num(q.get('lat'), -90, 90), lon = num(q.get('lon'), -180, 180), km = num(q.get('km') ?? 0, 0, 50);
  if (lat == null || lon == null || km == null) return { status: 400, body: { error: 'Mangler punkt (lat og lon) eller ugyldig km' } };
  const p = { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4, km: Math.round(km) };
  let r = null;
  try { r = env.AIRSPACE?.contacts ? await env.AIRSPACE.contacts(p) : null; } catch { r = null; }
  if (!r?.ok) return { status: 200, body: { missing: true, edition: null, notice: null, contacts: [] } };
  return { status: 200, body: {
    missing: false, edition: editionOf(r.sources), notice: str(r.contactNotice, 300),
    contacts: (Array.isArray(r.contacts) ? r.contacts : []).slice(0, 20).map((c) => ({
      zone: { name: str(c.zone?.name, 80) || '', type: str(c.zone?.type, 10), cls: str(c.zone?.cls, 2) },
      inside: !!c.inside, km: Number.isFinite(c.km) ? c.km : null, unit: unitOf(c.unit),
    })),
  } };
}
