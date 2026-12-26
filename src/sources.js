// Kildene står i tabellen sources i databasen, aldri i repoet: navnet og krediteringen som vises, merket på kartet,
// gruppen i filteret og om stasjonene er lokale. config (JSON) har oppsettet for stasjoner kilden selv lister, og som
// legges inn automatisk: { prefix, kind, tz } (prefix er starten på id-en hos oss, kind official eller road).
//
// To kilder finnes alltid og kan ikke overstyres: private (egne stasjoner uten kilde) og other (resten).

const CACHE_MS = 5 * 60e3;
let cache = { at: 0, db: null, list: null };

export const BUILTIN = [
  { id: 'private', label: 'Egen stasjon', tag: '', group: 'own', group_label: 'Egne', local: true, credit: null, credit_url: null },
  { id: 'other', label: 'Annen', tag: '', group: 'other', group_label: 'Andre', local: false, credit: null, credit_url: null },
];
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const https = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);

function parseConfig(text) {
  try {
    const c = text ? JSON.parse(text) : null;
    return c && typeof c === 'object' ? c : null;
  } catch { return null; }
}

/** Kildene fra databasen, sortert, med oppsettet tolket. Bufret en kort stund per isolat. */
export async function loadSources(db, now = Date.now()) {
  if (cache.list && cache.db === db && now - cache.at < CACHE_MS) return cache.list;
  let list = [];
  try {
    const { results } = await db.prepare('SELECT * FROM sources ORDER BY sort, id').all();
    list = results.filter((r) => ID.test(r.id) && !BUILTIN.some((b) => b.id === r.id)).map((r) => ({
      id: r.id, label: String(r.label).slice(0, 60), tag: r.tag ? String(r.tag).slice(0, 12) : '',
      group: r.grp && ID.test(r.grp) ? r.grp : null, group_label: r.grp_label ? String(r.grp_label).slice(0, 40) : null,
      local: r.local === 1, credit: r.credit || null, credit_url: https(r.credit_url), config: parseConfig(r.config),
    }));
  } catch { list = []; }
  cache = { at: now, db, list };
  return list;
}
export const resetSources = () => { cache = { at: 0, db: null, list: null }; };

/**
 * Andre datasett siden bruker og må kreditere (grenser, stedsnavn), fra app_kv 'datasets':
 * [{ "credit": "...", "credit_url": lenke, "description": "..." }]. Tom liste når det mangler.
 */
async function datasets(db) {
  try {
    const r = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind('datasets').first();
    const list = r ? JSON.parse(r.v) : [];
    return (Array.isArray(list) ? list : []).filter((d) => d && typeof d.credit === 'string' && d.credit).slice(0, 20)
      .map((d) => ({ credit: d.credit.slice(0, 120), credit_url: https(d.credit_url),
        description: typeof d.description === 'string' ? d.description.slice(0, 200) : null }));
  } catch { return []; }
}

/** Det API-et viser: alle kildene uten oppsettet, de innebygde sist, og krediteringen for andre datasett. */
export async function publicSources(db) {
  const list = await loadSources(db);
  return { sources: [...list.map(({ config: _c, ...s }) => s), ...BUILTIN], datasets: await datasets(db) };
}

/** Oppsettet for automatisk innlegging av stasjoner fra en kilde, eller null. */
export async function registerConfig(db, sourceId) {
  if (!sourceId) return null;
  const s = (await loadSources(db)).find((x) => x.id === sourceId);
  const c = s?.config;
  if (!c || typeof c.prefix !== 'string' || !/^[a-z0-9-]{1,20}$/.test(c.prefix)) return null;
  return {
    prefix: c.prefix, kind: c.kind === 'road' ? 'road' : 'official', tz: typeof c.tz === 'string' ? c.tz : 'Europe/Oslo',
    credit: s.credit, credit_url: s.credit_url, source: s.id,
  };
}
