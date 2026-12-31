// Lært hentetakt (beslutning 0002). Ingen fast tid per kilde: innsamleren ser hvor ofte tidsstempelet i målingene
// endrer seg, og henter like etter at neste måling bør være klar.
//
// - period: glidende snitt av tiden mellom to nye målinger, innenfor [min_s, max_s]. Lært etter to målinger. Gir hver
//   henting ny måling, strammes takten inn, siden stasjonen da kan være raskere enn vi henter.
// - Ny måling: neste henting = siste målingstid + period + litt slakk, hver fjerde gang halvveis for å se om
//   stasjonen har blitt raskere.
// - Ingen ny måling (304, samme tid): vent en firedel av period, dobbelt så lenge for hver bom, høyst max_s.
// - Feil: vent min_s, dobbelt så lenge for hver feil, høyst 6 timer.
// min_s er nedre grense, satt per kilde. Grenser fra kilden eller eieren legges inn der og går alltid foran.

export const MAX_ERROR_WAIT = 6 * 3600;
export const paused = (row, at) => row.pause_until === -1 || row.pause_until > at;
/** Er hentingen eller stasjonen den hører til, satt på pause? `station_pause_until` er stasjonens pause når raden har den
 *  (feedForTest i src/api.js). Samme regel som STATION_ON for de planlagte og manuelle hentingene. */
export const feedPaused = (feed, at) => paused(feed, at) || (feed.station_pause_until != null && paused({ pause_until: feed.station_pause_until }, at));
// En stasjon kan settes på pause for seg (stations.pause_until, samme verdier som på hentingen). Da hentes ikke dens egne
// kilder, og målingene til den fra felles hentinger forkastes (mapRefs i src/harvest.js). `f` er hentingen, `at` parameteren.
export const STATION_ON = (f = 'f', at = '?') =>
  `NOT EXISTS (SELECT 1 FROM stations ps WHERE ps.id = ${f}.station AND ps.pause_until NOT BETWEEN 0 AND ${at})`;

// Tidligste manuelle forsøk. Samme grenser i oversikten og når vi reserverer raden.
export const FEED_READY = `MAX(f.claim_until, COALESCE(f.last_at, 0) + MAX(60, f.min_s),
  CASE WHEN f.fails > 0 THEN f.next_at ELSE 0 END)`;
export const CAMERA_READY = 'MAX(c.retry_at, c.archive_at + MAX(60, COALESCE(c.refresh_s, 0)))';

export function retryAfter(res, at) {
  const ra = res.headers.get('Retry-After');
  const sec = ra == null ? NaN : /^\d+$/.test(ra.trim()) ? Number(ra) : Math.ceil(Date.parse(ra) / 1000 - at);
  return Number.isFinite(sec) && sec > 0 ? Math.min(sec, 30 * 86400) : 0;
}
const TIGHTEN = 0.9;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * feed: { min_s, max_s, period_s, last_obs, misses, fails }
 * result: { kind: 'new', obsTime } | { kind: 'same' } | { kind: 'error' }
 * Gir feltene som skal lagres: { next_at, period_s, last_obs, misses, fails }.
 */
export function plan(feed, result, now) {
  const minS = Math.max(30, feed.min_s || 60);
  const maxS = Math.max(minS, feed.max_s || 3600);
  let period = feed.period_s || null;
  const misses = feed.misses || 0, fails = feed.fails || 0;

  if (result.kind === 'error') {
    // Dobbel ventetid for hver feil på rad, og aldri kortere enn kilden ber om (429/503 med Retry-After)
    // Nedre grense og Retry-After går alltid foran taket på ventetiden
    const wait = Math.max(clamp(minS * 2 ** fails, minS, Math.max(MAX_ERROR_WAIT, minS)), result.retryAfter || 0);
    return { next_at: now + Math.round(wait), period_s: period, last_obs: feed.last_obs ?? null, misses, fails: fails + 1 };
  }

  if (result.kind === 'new') {
    const t = result.obsTime;
    if (feed.last_obs && t > feed.last_obs) {
      let gap = t - feed.last_obs;
      // Hentet vi for sjelden (ingen bom siden forrige måling), dekker gapet flere målinger: del på antallet, så
      // takten ikke lærer seg treg. Bommet vi underveis, har stasjonen faktisk blitt tregere, og da gjelder gapet.
      if (period && gap > 1.5 * period && misses === 0) gap = gap / Math.round(gap / period);
      // Uten bom siden forrige måling vet vi bare at stasjonen er minst så rask som gapet. Er gapet lengre enn takten, er
      // det vår egen henting (takt pluss slakk og ventetid på cron) og ikke stasjonen, og takten ville krype oppover.
      // Da strammes den litt inn i stedet, til en bom viser den virkelige takten eller nedre grense er nådd.
      else if (period && misses === 0 && gap > period) gap = period * TIGHTEN;
      gap = clamp(gap, minS, maxS);
      // Første gap gir takten. Siden følger den halvveis per ny måling, så en endring sitter etter to–tre målinger.
      period = period ? 0.5 * period + 0.5 * gap : gap;
    }
    const p = period || minS;
    const slack = Math.max(15, 0.1 * p);
    // Vi ser bare siste måling, så at stasjonen har blitt raskere, merkes bare om vi spør før den ventede tiden.
    // Hver fjerde gang spør vi derfor halvveis. Er det kommet noe nytt da, blir gapet kortere og takten følger.
    const probe = Math.floor(t / p) % 4 === 0 && p >= 2 * minS;
    let next = t + (probe ? p / 2 : p) + slack;
    if (next < now + minS) next = now + minS;
    return { next_at: Math.round(next), period_s: period ? Math.round(period) : null, last_obs: t, misses: 0, fails: 0 };
  }

  // Ingen ny måling
  const base = period || minS;
  const wait = clamp((base / 4) * 2 ** misses, minS, maxS);
  return { next_at: now + Math.round(wait), period_s: period ? Math.round(period) : null, last_obs: feed.last_obs ?? null, misses: misses + 1, fails: 0 };
}
