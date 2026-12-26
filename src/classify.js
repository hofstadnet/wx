// Klassifisering av stasjonene, så siden kan sortere og filtrere: hvem som leverer (source, en id i tabellen sources)
// og hvor stasjonen står
// (site). site foreslås ut fra det vi vet, og eieren kan rette den på styringssiden (stations.site_auto = 0).
//
// Forslaget er med vilje forsiktig: heller null enn feil.
// - road: stasjonen er lagt inn med typen road (veistasjon).
// - mountain: minst MOUNTAIN_M over havet. Så høyt står i Nord-Norge nesten bare stasjoner i fjellet.
// - ellers null. Startsted, landing, dal og kyst krever kjennskap til stedet og settes av eieren.

export const SITES = ['takeoff', 'landing', 'mountain', 'valley', 'coast', 'road'];
export const MOUNTAIN_M = 400;

/** Foreslått beliggenhet for en stasjon, eller null. */
export function suggestSite(s) {
  if (s.kind === 'road') return 'road';
  if (Number.isFinite(s.masl) && s.masl >= MOUNTAIN_M) return 'mountain';
  return null;
}

const SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/**
 * Hvem som leverer: kilden stasjonen er knyttet til (source_id, satt i src/api.js fra databasen), ellers private for
 * egne stasjoner og other for resten. En privat stasjon med kilde (lokale stasjoner med eier) får kilden.
 */
export function sourceOf(s) {
  if (typeof s.source_id === 'string' && SOURCE_ID.test(s.source_id)) return s.source_id;
  return s.kind === 'private' ? 'private' : 'other';
}

/** Beliggenheten som vises: den eieren har satt, ellers forslaget. */
export function siteOf(s) {
  if (s.site_auto === 0 && SITES.includes(s.site)) return { site: s.site, site_auto: false };
  return { site: suggestSite(s), site_auto: true };
}
