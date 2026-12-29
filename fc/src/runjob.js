// Jobbene i timesjobben (src/index.js): utfallet logges som én linje med jobbnavnet, aldri innhold fra kildene.
// Hver jobb får høyst `ms`. En jobb som henger (et kall som aldri svarer), logges som «tidsfrist», og de neste jobbene går
// likevel. Uten fristen stoppet Workeren hele timesjobben etter 15 min, og jobbene etter fikk aldri gå.
export const JOB_MS = 6 * 60e3;
export async function runJob(job, fn, ms = JOB_MS) {
  let timer;
  try {
    const r = await Promise.race([Promise.resolve().then(fn), new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('tidsfrist'), { timeout: true })), ms); })]);
    console.log(JSON.stringify({ job, ...(typeof r === 'object' && r ? r : { n: r }) }));
  } catch (e) {
    console.log(JSON.stringify({ job, error: e?.timeout ? 'tidsfrist' : 'feil' }));
  } finally { clearTimeout(timer); }
}
