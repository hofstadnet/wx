// Høyde over havet for stasjoner der kilden ikke oppgir den (for eksempel veistasjoner og noen stasjoner ved startsteder).
// Hentes fra en høydemodell (adressen i app_kv 'elevation' = { url }), opptil ELEV_BATCH punkter per kall, og merkes
// stations.masl_src = 'dem' så det er tydelig at høyden er anslått fra terrenget og ikke målt. Høyder som er satt av
// kilden eller eieren, røres aldri. Jobben gjør ingenting når alle stasjonene har høyde eller oppsettet mangler.
// Høydemodellen tar latitude og longitude som kommalister og svarer { elevation: [meter, …] } i samme rekkefølge.

import { kvConf, httpsUrl } from './kvconf.js';

export const ELEV_BATCH = 100;
export const elevationConf = (db) => kvConf(db, 'elevation', (c) => (httpsUrl(c?.url) ? { url: c.url } : null));

/** Fyller inn høyden for inntil ELEV_BATCH stasjoner uten høyde. Gir antallet som ble fylt. */
export async function elevationJob(env, fetchFn = fetch) {
  const db = env.WX_DB;
  const { results } = await db.prepare(
    `SELECT id, lat, lon FROM stations WHERE masl IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ORDER BY id LIMIT ?`)
    .bind(ELEV_BATCH).all();
  if (!results.length) return { filled: 0 };
  const conf = await elevationConf(db);
  if (!conf) return { skipped: 'mangler oppsett' };
  const u = new URL(conf.url);
  u.searchParams.set('latitude', results.map((s) => s.lat.toFixed(5)).join(','));
  u.searchParams.set('longitude', results.map((s) => s.lon.toFixed(5)).join(','));
  const headers = { Accept: 'application/json' };
  if (env.USER_AGENT) headers['User-Agent'] = env.USER_AGENT;
  const res = await fetchFn(u, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`høydemodellen svarte ${res.status}`);
  const body = await res.json().catch(() => null);
  const el = body?.elevation;
  if (!Array.isArray(el) || el.length !== results.length) throw new Error('ukjent svar fra høydemodellen');
  const st = [];
  results.forEach((s, i) => {
    const h = Number(el[i]);
    if (Number.isFinite(h) && h > -500 && h < 9000) {
      st.push(db.prepare(`UPDATE stations SET masl = ?, masl_src = 'dem' WHERE id = ? AND masl IS NULL`).bind(Math.round(h), s.id));
    }
  });
  for (let i = 0; i < st.length; i += 50) await db.batch(st.slice(i, i + 50));
  return { filled: st.length };
}
