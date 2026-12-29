// Hvem som ser på: eieren, eller en bruker med nivå fra den felles kontoen (src/access.js). Synligheten av stasjoner
// håndheves i SQL (VISIBLE i src/api.js og src/cameras.js), så API-et, RPC-en og alt som bygger på dem gir det samme.
//
// - visibility «all»: alle med tilgang. «vip»: de med rettigheten «private» (VIP og Admin i Konto). «owner»: bare eieren.
// - Unntak per person fra Konto: «station:<nummer>» i rights viser stasjonen med det faste nummeret, og i deny skjuler
//   det den. Eieren ser alltid alt.

const NUM = /^station:([0-9]{1,9})$/;
const nums = (list) => [...new Set((Array.isArray(list) ? list : []).map((r) => NUM.exec(String(r))?.[1]).filter(Boolean).map(Number))].sort((a, b) => a - b).slice(0, 200);

/** Seeren for en bruker fra userFor/accessFor, eller for true/false (eier eller ikke). */
export function viewerOf(u) {
  if (u && typeof u === 'object' && 'priv' in u && 'allow' in u) return u;
  if (typeof u !== 'object' || !u) return { owner: !!u, priv: !!u, allow: [], deny: [] };
  if (u.owner) return { owner: true, priv: true, allow: [], deny: [] };
  const rights = Array.isArray(u.rights) ? u.rights : [];
  return { owner: false, priv: rights.includes('private'), allow: nums(rights), deny: nums(u.deny) };
}

/**
 * Om brukeren kan dele bilder av stasjonen eller kameraet fra siden (share i D1): 0 aldri, 1 alle som ser den,
 * 2 bare VIP og høyere (rettigheten «private») og eieren, NULL = dflt.
 */
export const shareOk = (share, v, dflt) => (share === 0 ? false : share === 1 ? true : share === 2 ? !!(v?.owner || v?.priv) : dflt);

/** Parametrene ?1–?4 til VISIBLE. */
export const visArgs = (v) => [v.owner ? 1 : 0, v.priv ? 1 : 0, JSON.stringify(v.allow), JSON.stringify(v.deny)];

export const VISIBLE = `(?1 = 1 OR ((s.visibility = 'all' OR (s.visibility = 'vip' AND ?2 = 1)
  OR s.number IN (SELECT value FROM json_each(?3))) AND (s.number IS NULL OR s.number NOT IN (SELECT value FROM json_each(?4)))))`;

/** Nøkkelen til hurtiglageret per visning: o (eier), u (alle), v (VIP), og unntakene når de finnes. */
export function scopeOf(v) {
  const base = v.owner ? 'o' : v.priv ? 'v' : 'u';
  return v.owner || (!v.allow.length && !v.deny.length) ? base : `${base}:${v.allow.join('.')}:${v.deny.join('.')}`;
}

export function viewerFromScope(scope) {
  const [base, a = '', d = ''] = String(scope).split(':');
  const list = (s) => (s ? s.split('.').map(Number).filter(Number.isInteger) : []);
  return { owner: base === 'o', priv: base === 'o' || base === 'v', allow: list(a), deny: list(d) };
}
