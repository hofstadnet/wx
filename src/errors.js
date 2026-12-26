// Feil til loggen: bare navnet og D1-koden, aldri teksten, som kan ha innhold fra forespørselen eller kilden.

/** Kort kode for feilen til loggen: navnet og D1-koden, aldri innhold fra forespørselen. */
export function errorCode(e) {
  const m = /^(D1_[A-Z_]+)/.exec(String(e?.message || ''));
  const name = /^[A-Za-z]{1,40}$/.test(e?.name || '') ? e.name : 'Error';
  return m ? `${name}:${m[1]}` : name;
}
