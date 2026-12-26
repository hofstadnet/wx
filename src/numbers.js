// Faste stasjonsnumre hos oss (stations.number), fra 10001 og oppover. Et nummer deles ut én gang og endres eller
// gjenbrukes aldri, heller ikke når stasjonen slettes: det høyeste som er delt ut, står i app_kv 'station_number'.
// Stasjoner uten nummer får det i rekkefølge etter id. Id-en er fortsatt nøkkelen i databasen.

export const FIRST_NUMBER = 10001;

/** Gir nummer til stasjoner som mangler det. Gir antallet. */
export async function numberJob(env) {
  const db = env.WX_DB;
  const { results } = await db.prepare('SELECT id FROM stations WHERE number IS NULL ORDER BY id').all();
  if (!results.length) return { numbered: 0 };
  const kv = await db.prepare("SELECT v FROM app_kv WHERE k = 'station_number'").first();
  const max = await db.prepare('SELECT MAX(number) AS m FROM stations').first();
  let n = Math.max(Number(kv?.v) || 0, Number(max?.m) || 0, FIRST_NUMBER - 1);
  const st = results.map((r) => db.prepare('UPDATE stations SET number = ? WHERE id = ? AND number IS NULL').bind(++n, r.id));
  st.push(db.prepare("INSERT INTO app_kv (k, v) VALUES ('station_number', ?1) ON CONFLICT (k) DO UPDATE SET v = ?1").bind(String(n)));
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return { numbered: results.length };
}
