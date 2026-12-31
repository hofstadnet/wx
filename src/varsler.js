// Varsler til Konto › Innstillinger (api/produkt/v1/varsler, kontrakten i hofstadnet/app docs/produkt.md, account
// beslutning 0008): det som er aktuelt nå fra Været for den innloggede, og hvor mange enheter som får varsler i
// nettleseren. Av og på står i Konto (wx.fitAlert), ikke her.
//
// - items: varselet om favorittene for i dag og i morgen, når det fantes steder som kan passe (fit_notices, samme
//   tekst som i nettleseren). Ingen steder: ingen rad.
// - devices: antall enheter med abonnement (push_subs) for personen. Aldri adressene hos push-tjenesten.
// Lagrer ingenting nytt.

import { oslo, noticeOf } from './fitalert.js';

export async function alertsFor(db, person, now = Date.now()) {
  const today = oslo(now).date;
  const [rows, subs] = await Promise.all([
    db.prepare(`SELECT date, sites FROM fit_notices WHERE person = ?1 AND date >= ?2 AND sites <> '[]' ORDER BY date LIMIT 2`).bind(person, today).all(),
    db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE person = ?1').bind(person).first(),
  ]);
  const items = [];
  for (const r of rows.results || []) {
    let sites = [];
    try { sites = JSON.parse(r.sites); } catch { sites = []; }
    if (!Array.isArray(sites) || !sites.length) continue;
    const n = noticeOf(sites, r.date, now);
    items.push({ id: `favoritt-${r.date}`, category: 'favoritt', title: n.title.slice(0, 80), due: r.date, tone: 'ok', note: n.body.slice(0, 160), href: 'flyvaer' });
  }
  return { v: 1, part: 'vaeret', items, devices: Number(subs?.n) || 0 };
}
