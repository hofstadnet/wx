// Feil til loggen: navnet, D1-koden, en fast kategori og hvor i koden den oppsto. Aldri teksten, som kan ha innhold fra
// forespørselen eller kilden.

// Kjente feiltekster fra plattformen, som faste koder. Teksten selv logges ikke.
const KINDS = [
  [/overloaded|too many requests queued/i, 'overloaded'],
  [/timed? ?out|timeout|exceeded.*time/i, 'timeout'],
  [/network connection lost|connection (reset|refused|closed)/i, 'network'],
  [/too many (api )?requests|subrequest/i, 'subrequests'],
  [/memory/i, 'memory'],
  [/too big|too large|exceed(s|ed)? .*(size|limit)/i, 'too_large'],
  [/is not a function|is not iterable|cannot read prop|undefined|null/i, 'code'],
  [/json/i, 'json'],
  [/no such (table|column)|syntax error|constraint/i, 'sql'],
];

/** Kort kode for feilen til loggen: navnet og D1-koden, aldri innhold fra forespørselen. */
export function errorCode(e) {
  const m = /^(D1_[A-Z_]+)/.exec(String(e?.message || ''));
  const name = /^[A-Za-z]{1,40}$/.test(e?.name || '') ? e.name : 'Error';
  return m ? `${name}:${m[1]}` : name;
}

/** Fast kategori for feilteksten (se KINDS), eller 'other'. Teksten selv kommer aldri ut. */
export function errorKind(e) {
  const msg = String(e?.message || '');
  for (const [re, k] of KINDS) if (re.test(msg)) return k;
  return 'other';
}

/** Funksjonen og fila der feilen oppsto (første linje i stakken med et navn), f.eks. «stations@api.js». Bare kode. */
export function errorAt(e) {
  for (const line of String(e?.stack || '').split('\n').slice(1, 8)) {
    const m = /at (?:async )?([A-Za-z_$][\w$.]{0,60}) \(.*?([\w-]{1,40}\.m?js)(?::\d+)?/.exec(line);
    if (m) return `${m[1]}@${m[2]}`;
    const f = /([\w-]{1,40}\.m?js):\d+/.exec(line);
    if (f) return f[1];
  }
  return null;
}
