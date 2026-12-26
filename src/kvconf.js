// Oppsett for kildene som står i databasen (app_kv, JSON), bufret en kort stund per isolat. Adresser, modellnavn og
// kreditering for kildene ligger bare der, aldri i repoet. Mangler eller er oppsettet ugyldig, gir kvConf null, og
// jobben som trenger det, hopper over.

const CONF_MS = 5 * 60e3;
const cache = new Map();

export const httpsUrl = (u) => (typeof u === 'string' && /^https:\/\/[a-z0-9.-]+(:\d+)?\//i.test(u) ? u : null);

/** Oppsettet under nøkkelen, gjort gyldig med check (gir null når det ikke kan brukes). */
export async function kvConf(db, key, check, now = Date.now()) {
  const hit = cache.get(key);
  if (hit && now - hit.at < CONF_MS) return hit.v;
  let v = null;
  try {
    const r = await db.prepare('SELECT v FROM app_kv WHERE k = ?').bind(key).first();
    v = r ? check(JSON.parse(r.v)) ?? null : null;
  } catch { v = null; }
  cache.set(key, { at: now, v });
  return v;
}

export const resetKvConf = () => cache.clear();
