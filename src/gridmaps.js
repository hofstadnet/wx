// Varselkartene fra flere modeller, laget av varselmodulen (fc/src/gridmaps.js) og lagret i bøtta under grid/.
// Her leses lista og rutenettene for siden. Nivåene gjelder som for resten av varselet (src/levels.js): timer fra og
// med grensen tas bort fra lista og gir 404.

const INDEX_MS = 5 * 60e3, ID = /^[a-z0-9-]{1,30}$/;
let cache = { at: 0, v: null };
export const resetGridCache = () => { cache = { at: 0, v: null }; };

async function index(env, now) {
  if (now - cache.at < INDEX_MS && cache.v) return cache.v;
  let v = { models: [] };
  try {
    const o = env.RAW && (await env.RAW.get('grid/index.json'));
    const d = o ? await o.json() : null;
    if (d && Array.isArray(d.models)) v = d;
  } catch { /* tom liste */ }
  cache = { at: now, v };
  return v;
}

/** Modellene med kart: [{ id, label, credit, credit_url, run, grid, fields, have, steps: [valid] }], timene etter nivået. */
export async function gridModels(env, { until = null, now = Date.now() } = {}) {
  const { models } = await index(env, now);
  return models.filter((m) => m && ID.test(m.id)).map((m) => ({
    id: m.id, label: m.label, credit: m.credit, credit_url: m.credit_url, run: m.run, grid: m.grid, fields: m.fields, have: m.have,
    steps: m.steps.map((s) => s.valid).filter((v) => until == null || Date.parse(v) < until),
  }));
}

/** Rutenettet for én modell og time (alle feltene), eller null når det ikke finnes for brukeren. */
// run: kjøringen siden ba om (?r=). Når den ikke er den som ligger ute nå, finnes ikke timen (null).
export async function gridStep(env, id, valid, { until = null, now = Date.now(), run = null } = {}) {
  if (!ID.test(id) || !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/.test(valid)) return null;
  if (until != null && Date.parse(valid) >= until) return null;
  let m = (await index(env, now)).models.find((x) => x.id === id);
  // Siden kan ha en nyere liste enn hurtiglageret her: les lista på nytt én gang før vi svarer at kjøringen er borte
  if (m && run != null && run !== m.run) { cache = { at: 0, v: null }; m = (await index(env, now)).models.find((x) => x.id === id); }
  const s = m && m.steps.find((x) => x.valid === valid);
  if (!s || (run != null && run !== m.run)) return null;
  const o = await env.RAW.get(`grid/${id}/${m.run.slice(0, 13)}/${s.step}.bin`);
  if (!o) return null;
  return new Response(o.body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
}
