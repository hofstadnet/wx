// «Last ned alt ditt» (api/produkt/v1/eksport, kontrakten i hofstadnet/app docs/produkt.md): det Været selv har om
// personen. Det er bare varslene i nettleseren: enhetene som tar imot (push_subs) og varslene kvelden før (fit_notices).
// Favorittene, området og valget om varsler ligger i Konto og kommer med i konto/konto.json.
//
// Adressen hos push-tjenesten er nøkkelen som lar oss sende til enheten, så den tas ikke med: bare tjenesten (verten),
// når enheten ble lagt til, sist et varsel ble tatt imot, og feil på rad. Ingen e-post, tokener eller nøkler.

const iso = (s) => (Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null);
const isoMs = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const hostOf = (ep) => { try { return new URL(ep).hostname; } catch { return null; } };
// Tidene lagres i sekunder (saveSub, sendPush, fitAlertJob). Står det millisekunder, tas de også
const msOrS = (v) => (Number.isFinite(v) && v > 1e11 ? isoMs(v) : iso(v));

export const README = [
  'Været: det Været selv har lagret om deg.',
  '',
  'varsler.json',
  '  enheter: nettleserne som tar imot varsler kvelden før (Flyvær > Varsel). Bare push-tjenesten, når enheten ble lagt',
  '    til, sist et varsel ble tatt imot og feil på rad. Selve adressen hos push-tjenesten er ikke med: den er nøkkelen',
  '    som lar Været sende til enheten. Slå av varselet på enheten for å slette den.',
  '  varsler: varslene for i dag og i morgen, med stedene som kunne passe, når varselet ble laget og hvor mange enheter',
  '    som tok imot det. Eldre varsler slettes hver kveld.',
  '',
  'Favorittene, området på Flyvær og valget om varsler følger deg mellom enhetene og står i konto/konto.json.',
  'Været lagrer ingen målinger, turer eller posisjoner om deg.',
].join('\n') + '\n';

/** Svaret til eksporten for personen (Konto-id), eller med tom files når Været ikke har noe om personen. */
export async function exportFor(db, person) {
  const base = { v: 1, part: 'vaeret', name: 'Været', readme: README, files: [] };
  if (!person) return base;
  const { results: subs } = await db.prepare('SELECT endpoint, created_at, last_ok, fails FROM push_subs WHERE person = ?1 ORDER BY created_at').bind(person).all();
  const { results: notices } = await db.prepare('SELECT * FROM fit_notices WHERE person = ?1 ORDER BY date').bind(person).all();
  if (!subs.length && !notices.length) return base;
  const sites = (t) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v : []; } catch { return []; } };
  const json = {
    enheter: subs.map((s) => ({ tjeneste: hostOf(s.endpoint), lagt_til: msOrS(s.created_at), sist_tatt_imot: msOrS(s.last_ok), feil_paa_rad: s.fails ?? 0 })),
    varsler: notices.map((n) => ({ dato: n.date, steder: sites(n.sites), laget: msOrS(n.at), enheter_som_tok_imot: Number.isInteger(n.pushed) ? n.pushed : null })),
  };
  return { ...base, files: [{ path: 'varsler.json', json }] };
}
