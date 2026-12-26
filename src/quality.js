// Kvalitetsflagg på målingene. Nye bit legges sist.

// Bit i databasen og navnet i datakontrakten (quality i schema/v1/observation.json)
export const FLAGS = {
  ICING: 1, // kulde og høy fuktighet: vindmåleren kan ise ned
  CALM_COLD: 2, // vind og kast er null i kulde, ofte nedisa måler
};
export const FLAG_NAMES = { [FLAGS.ICING]: 'icing', [FLAGS.CALM_COLD]: 'calm_cold' };

export function flagsFor(o) {
  let f = 0;
  if (o.temp_c != null && o.rh_pct != null && o.temp_c <= 0.5 && o.rh_pct >= 95) f |= FLAGS.ICING;
  if (o.temp_c != null && o.temp_c <= 0 && o.wind_ms === 0 && o.gust_ms === 0) f |= FLAGS.CALM_COLD;
  return f;
}

// Det samme i SQL, regnet fra raden slik den ligger i databasen etter at felt fra flere filer er slått sammen. Bitene
// som regnes ut her, settes på nytt (også til 0 når en verdi er rettet), andre bit beholdes.
const BITS = FLAGS.ICING | FLAGS.CALM_COLD;
export const FLAGS_SQL = `(flags & ~${BITS})
  | (CASE WHEN temp_c IS NOT NULL AND rh_pct IS NOT NULL AND temp_c <= 0.5 AND rh_pct >= 95 THEN ${FLAGS.ICING} ELSE 0 END)
  | (CASE WHEN temp_c IS NOT NULL AND temp_c <= 0 AND wind_ms = 0 AND gust_ms = 0 THEN ${FLAGS.CALM_COLD} ELSE 0 END)`;

export const flagNames = (bits) => Object.entries(FLAG_NAMES).filter(([b]) => bits & Number(b)).map(([, n]) => n);
