// Dagskvotene for kallene til modellkilden (fc_kv 'quota-ahead' og 'quota-thermal', { day, used } per UTC-døgn).
//
// Reservasjonen er én SQL-setning: dagens forbruk leses, sjekkes mot grensen og økes i samme operasjon. To kall som
// kommer samtidig, kan derfor ikke begge bygge på samme gamle tall og til sammen gå over grensen.

/**
 * Reserverer `cost` av kvoten `name` for døgnet `now` (ms) når det er plass under `budget`. Gir true når den ble
 * reservert, ellers false (og ingenting endres). Et nytt døgn begynner på 0.
 */
export async function spend(db, name, cost, budget, now) {
  if (!(cost > 0)) return true;
  if (!(cost <= budget)) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  const used = `(CASE WHEN json_extract(v, '$.day') = ?2 THEN COALESCE(json_extract(v, '$.used'), 0) ELSE 0 END)`;
  const r = await db.prepare(`INSERT INTO fc_kv (k, v) VALUES (?1, json_object('day', ?2, 'used', ?3))
    ON CONFLICT(k) DO UPDATE SET v = json_object('day', ?2, 'used', ${used} + ?3) WHERE ${used} + ?3 <= ?4`)
    .bind(name, day, cost, budget).run();
  return (r.meta?.changes ?? 0) > 0;
}

/** Forbruket i dag for kvoten: { day, used }. */
export async function usage(db, name, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const r = await db.prepare('SELECT v FROM fc_kv WHERE k = ?').bind(name).first();
  const q = r ? JSON.parse(r.v) : null;
  return { day, used: q && q.day === day ? Number(q.used) || 0 : 0 };
}
