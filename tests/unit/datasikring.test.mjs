// Vakt mot at målinger kan endres eller slettes for hele historikken ved en feil: hver UPDATE og DELETE på obs og
// obs_hour i src/ må ha en grense på tid (time eller hour). Unntaket er sletting av en hel stasjon, som eieren ber om.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const files = (dir) => readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(`${dir}${e.name}/`) : e.name.endsWith('.js') ? [`${dir}${e.name}`] : []));

test('UPDATE og DELETE på målingene har alltid en tidsgrense', () => {
  const bad = [];
  let seen = 0;
  for (const f of files('../../src/')) {
    const code = readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    for (const m of code.matchAll(/(UPDATE\s+obs(?:_hour)?\s+SET|DELETE\s+FROM\s+obs(?:_hour)?\b)[^`'"]*/g)) {
      seen++;
      if (!/\b(time|hour)\s*(>=|<=|<|>|=|IN\b|BETWEEN\b)/i.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 80)}`);
    }
    // Sletting med tabellnavn fra en liste: bare for en hel stasjon (deleteStation i src/api.js)
    for (const m of code.matchAll(/DELETE\s+FROM\s+\$\{[^}]+\}[^`]*/g)) {
      if (!(f.endsWith('/api.js') && /WHERE station = \?$/.test(m[0].trim()))) bad.push(`${f}: ${m[0].slice(0, 80)}`);
    }
  }
  assert.ok(seen >= 4, `fant bare ${seen} setninger, sjekken leser kanskje feil`);
  assert.deepEqual(bad, []);
});
