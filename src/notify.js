// Varsel på e-post til eieren når kontrollen av en stasjon (src/health.js) setter eller fjerner et varsel: stopp,
// fastlåst måler, mulig ising eller lavt batteri. Eieren velger per stasjon (stations.notify). Av som standard.
//
// Sendes bare når alt dette finnes i miljøet, ellers gjør jobben ingenting:
//   - bindingen EMAIL (send_email i wrangler.jsonc). Sonen har e-postruting hos Cloudflare, og da kan Workeren sende
//     gratis til bekreftede mottakeradresser der, uten nye DNS-poster.
//   - ALERT_TO (mottakeren, en bekreftet adresse) som hemmelighet i miljøet, aldri i repoet. Avsenderen ALERT_FROM er
//     varsel@ på domenet over WX_HOSTNAME, om ikke hemmeligheten ALERT_FROM sier noe annet (.github/workflows/ci.yml).
// Én e-post per kjøring med alle endringene. Hvilket varsel som er sendt, står i stations.notified, så samme varsel
// sendes bare én gang. Treghet, så et varsel som slår av og på ikke gir en e-post hver time:
//   - «i orden igjen» sendes først etter CLEAR_RUNS kjøringer på rad uten varsel (stations.notify_ok)
//   - samme varsel sendes høyst én gang per REPEAT_S per stasjon (stations.notify_last og notify_at)
// Loggene har bare antallet, aldri adresser.

export const CLEAR_RUNS = 2;
export const REPEAT_S = 6 * 3600;

/** Endringene som skal sendes nå: [{ id, name, alert, was }], og tellerne som skal lagres. */
/** Hendelsen i et varsel, uten måleverdien på slutten («Lavt batteri: 3,55 V» → «Lavt batteri»). */
export const alertKey = (a) => (a == null ? null : String(a).replace(/:\s*[\d.,]+\s*[A-Za-z%°]*$/, ''));

export async function pendingAlerts(db, now = Math.floor(Date.now() / 1000)) {
  const { results } = await db.prepare(
    `SELECT id, name, alert, notified, notify_ok, notify_last, notify_at FROM stations
      WHERE notify = 1 AND (alert IS NOT NULL OR notified IS NOT NULL) ORDER BY name`).all();
  const send = [], ok = [];
  for (const r of results) {
    if (r.alert) {
      if (r.notify_ok) ok.push([r.id, 0]);
      // Samme hendelse selv om måleverdien i teksten endrer seg (Lavt batteri: 3,55 V → 3,54 V)
      if (alertKey(r.alert) === alertKey(r.notified)) continue;
      if (alertKey(r.alert) === alertKey(r.notify_last) && r.notify_at && now - r.notify_at < REPEAT_S) continue; // venter til det har gått lenge nok
      send.push({ id: r.id, name: r.name, alert: r.alert, was: r.notified ?? null });
    } else {
      const n = (r.notify_ok || 0) + 1;
      if (n >= CLEAR_RUNS) send.push({ id: r.id, name: r.name, alert: null, was: r.notified });
      else ok.push([r.id, n]);
    }
  }
  return Object.assign(send, { ok });
}

/** Teksten i e-posten. */
export function alertText(list, site) {
  const lines = list.map((c) => (c.alert ? `- ${c.name}: ${c.alert}` : `- ${c.name}: i orden igjen (var: ${c.was})`));
  return [`Endringer i kontrollen av stasjonene:`, '', ...lines, '', site ? `Se ${site}` : ''].join('\n').trim() + '\n';
}

/** Sender varslene som venter. Gir { sent } eller { skipped } med grunnen. */
export async function notifyJob(env) {
  const db = env.WX_DB;
  if (!env.EMAIL || !env.ALERT_TO || !env.ALERT_FROM) return { skipped: 'ikke satt opp' };
  // Testvarsel: eieren (eller driften) legger app_kv 'notify:test' rett i databasen, og neste kjøring sender én e-post
  const test = await db.prepare(`SELECT v FROM app_kv WHERE k = 'notify:test'`).first().catch(() => null);
  if (test) {
    await db.prepare(`DELETE FROM app_kv WHERE k = 'notify:test'`).run();
    await env.EMAIL.send({ from: env.ALERT_FROM, to: env.ALERT_TO, subject: 'Vær: TESTVARSEL',
      text: 'Dette er et testvarsel fra værtjenesten. Varsler på e-post kommer fram. Du trenger ikke gjøre noe.\n' });
    return { sent: 0, test: true };
  }
  const now = Math.floor(Date.now() / 1000);
  const list = await pendingAlerts(db, now);
  const counters = list.ok.map(([id, n]) => db.prepare('UPDATE stations SET notify_ok = ? WHERE id = ?').bind(n, id));
  if (!list.length) { if (counters.length) await db.batch(counters); return { sent: 0 }; }
  const site = env.WX_HOSTNAME ? `https://${env.WX_HOSTNAME}/` : null;
  const active = list.filter((c) => c.alert);
  const subject = active.length ? `Vær: ${active.length === 1 ? `${active[0].name}: ${active[0].alert}` : `${active.length} stasjoner har varsel`}`
    : 'Vær: stasjonene er i orden igjen';
  await env.EMAIL.send({ from: env.ALERT_FROM, to: env.ALERT_TO, subject: subject.slice(0, 120), text: alertText(list, site) });
  await db.batch([...counters, ...list.map((c) => (c.alert
    ? db.prepare('UPDATE stations SET notified = ?, notify_ok = 0, notify_last = ?, notify_at = ? WHERE id = ?').bind(c.alert, c.alert, now, c.id)
    : db.prepare('UPDATE stations SET notified = NULL, notify_ok = 0 WHERE id = ?').bind(c.id)))]);
  return { sent: list.length };
}
