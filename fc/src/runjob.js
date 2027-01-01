// Jobbene i timesjobben (src/index.js): utfallet logges som én linje med jobbnavnet, aldri innhold fra kildene.
// Hver jobb får høyst `ms`. En jobb som henger (et kall som aldri svarer), logges som «tidsfrist», og de neste jobbene går
// likevel. Uten fristen stoppet Workeren hele timesjobben etter 15 min, og jobbene etter fikk aldri gå.
//
// Med db lagres utfallet også i fc_kv «job:<id>» ({ at, ok, error }, tider i ms), så Været kan melde jobbene til Status
// (jobs() i FcApi). Status ser da når en jobb har stoppet, også når Workeren dør midt i timesjobben og ikke rekker å si
// fra: tidspunktet for jobbene etter blir stående. Bare tider og «tidsfrist»/«feil».
export const JOB_MS = 6 * 60e3;

/** Hvor mange timer det høyst skal gå mellom to kjøringer av jobbene, til Status (every_h). */
export const FC_JOBS = {
  'fc-points': 1, 'fc-train-probe': 1, 'fc-collect': 1, 'fc-verify': 1, 'fc-blend-eval': 1, 'fc-thermal-check': 1,
  'fc-outlook': 1, 'fc-fit-log': 1, 'fc-fit-check': 1, 'fc-klaff': 1, 'fc-grid': 0.25,
};

export async function runJob(job, fn, ms = JOB_MS, db = null) {
  let timer, error = null;
  try {
    const r = await Promise.race([Promise.resolve().then(fn), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('tidsfrist'), { timeout: true })), ms); })]);
    console.log(JSON.stringify({ job, ...(typeof r === 'object' && r ? r : { n: r }) }));
  } catch (e) {
    error = e?.timeout ? 'tidsfrist' : 'feil';
    console.log(JSON.stringify({ job, error }));
  } finally { clearTimeout(timer); }
  if (db) await saveJob(db, job, error).catch(() => {});
}

/** Lagrer utfallet: siste kjøring (at), siste vellykkede (ok) og feilen fra siste kjøring. */
export async function saveJob(db, job, error, now = Date.now()) {
  const key = 'job:' + job;
  const prev = await db.prepare('SELECT v FROM fc_kv WHERE k = ?1').bind(key).first();
  let p = null;
  try { p = prev ? JSON.parse(prev.v) : null; } catch { p = null; }
  const row = { at: now, ok: error ? p?.ok ?? null : now, error };
  await db.prepare('INSERT INTO fc_kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = ?2').bind(key, JSON.stringify(row)).run();
}

/** Jobbene til Status: [{ id, state, last_at, ok_at, every_h, error }]. state: ok, failed (siste kjøring feilet), late
 *  (ikke lyktes på to runder) eller never. */
export async function jobsState(db, now = Date.now()) {
  const { results } = await db.prepare("SELECT k, v FROM fc_kv WHERE k LIKE 'job:%'").all();
  const rows = Object.fromEntries(results.map((r) => { try { return [r.k.slice(4), JSON.parse(r.v)]; } catch { return [r.k.slice(4), null]; } }));
  const iso = (t) => (Number.isFinite(t) ? new Date(t).toISOString() : null);
  return Object.entries(FC_JOBS).map(([id, every]) => {
    const r = rows[id];
    const state = !r ? 'never' : r.error ? 'failed' : now - (r.ok ?? 0) > 2 * every * 3600e3 ? 'late' : 'ok';
    return { id, state, last_at: iso(r?.at), ok_at: iso(r?.ok), every_h: every, error: r?.error ?? null };
  });
}
