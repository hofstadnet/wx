// Hurtiglager for stasjonslista i Workeren, og hvilke stasjoner som er endret siden en gitt liste.
//
// - Lista bygges høyst hvert FRESH_MS per visning (eier / andre) og isolat. Kall innimellom leser ikke databasen.
// - Hver gang lista bygges, sammenlignes hver stasjon med forrige liste. En stasjon som er ny eller endret (ny måling,
//   status, batteri, navn), får tidspunktet for byggingen. Siden sender tidspunktet for lista den har (since), og får
//   bare stasjonene som er endret etter det. Isolatet kjenner bare endringene siden det startet: er since eldre, eller
//   er stasjoner fjernet, får siden hele lista (full: true).
// - Hver visning har sitt eget lager. Lista for eieren har private stasjoner og gis aldri til andre.
// - Feiler databasen, gis forrige liste i inntil STALE_MS for eieren og STALE_USER_MS for andre (reserven fra PR 107).
//   Lista for andre har kort reserve, fordi en stasjon eieren nettopp har gjort privat, ellers kunne stått i den i
//   ti minutter i et annet isolat. invalidate() gjelder bare isolatet som fikk endringen, så et annet isolat kan vise
//   den gamle lista i inntil FRESH_MS.
// - Byggetidene kommer fra ulike isolater, med litt ulik klokke. Endringer tas derfor med fra SKEW_MS før since, så en
//   måling aldri hoppes over (den kommer heller to ganger).

export const FRESH_MS = 20e3;
export const STALE_MS = 600e3;
export const STALE_USER_MS = 60e3;
export const SKEW_MS = 2000;

export class StationCache {
  constructor(load) {
    this.load = load; // (scope) => Promise<stasjoner>
    this.views = new Map(); // scope -> { at, built, since, list, text: Map(id -> json), changed: Map(id -> built) }
    this.dirtyAt = 0;
  }

  /** Eieren har endret noe: neste kall bygger lista på nytt (reserven ved feil beholdes). */
  invalidate(now = Date.now()) { this.dirtyAt = now; }

  /** Lista for visningen, bygget på nytt når den er eldre enn FRESH_MS. Gir { list, built, stale }. */
  async get(scope, now = Date.now(), onStale = () => {}) {
    const v = this.views.get(scope);
    if (v && v.at > this.dirtyAt && now - v.at < FRESH_MS) return v;
    let list;
    try { list = await this.load(scope); } catch (e) {
      if (!v || now - v.at > (scope === 'o' ? STALE_MS : STALE_USER_MS)) throw e;
      onStale(e);
      return v;
    }
    // Byggetidspunktet øker alltid, også når to bygginger skjer samme millisekund
    const built = Math.max(now, (v?.built ?? 0) + 1);
    const text = new Map(list.map((s) => [s.id, JSON.stringify(s)]));
    let changed, since, removed = false;
    if (!v) { changed = new Map(); since = built; } else {
      changed = v.changed; since = v.since;
      for (const [id, t] of text) if (v.text.get(id) !== t) changed.set(id, built);
      for (const id of v.text.keys()) if (!text.has(id)) { removed = true; changed.delete(id); }
      // Er noe fjernet, kan ingen eldre liste oppdateres med bare endringer
      if (removed) { changed = new Map(); since = built; }
    }
    const next = { at: now, built, since, list, text, changed };
    this.views.set(scope, next);
    return next;
  }

  /** Stasjonene som er endret etter listen med byggetidspunkt since, eller hele lista. */
  async changes(scope, since, now = Date.now(), onStale) {
    const v = await this.get(scope, now, onStale);
    if (!(since >= v.since) || since > v.built) return { built: v.built, full: true, stations: v.list };
    return { built: v.built, full: false, stations: v.list.filter((s) => v.changed.get(s.id) > since - SKEW_MS) };
  }
}
