// Siden skal kunne stå under en sti på en annen adresse (for eksempel /vaeret/ på en samlet side), i tillegg til på
// sin egen. Da må egne filer og API-et nås relativt: «style.css» og «api/v1/…», ikke «/style.css». Testen stopper nye
// adresser som begynner med skråstrek. Unntaket er /cdn-cgi/, som hører til innloggingen på verten, ikke til siden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../../public/', import.meta.url));
const ALLOWED = /^\/cdn-cgi\//;

function rootPaths(text) {
  const out = [];
  // Attributter i HTML og strenger i JS som begynner med én skråstrek (ikke // og ikke /* kommentarer)
  for (const m of text.matchAll(/(?:href|src|action)=["'](\/(?!\/)[^"']*)["']|["'`](\/[a-z#?][^"'`\s]*)["'`]/gi)) {
    const p = m[1] || m[2];
    if (!ALLOWED.test(p)) out.push(p);
  }
  return out;
}

test('egne adresser i public/ er relative, så siden virker under en sti', () => {
  const files = readdirSync(dir).filter((f) => /\.(html|js)$/.test(f));
  assert.ok(files.includes('index.html') && files.includes('sw.js'));
  for (const f of files) {
    const found = rootPaths(readFileSync(dir + f, 'utf8'));
    assert.deepEqual(found, [], `${f} har adresser fra roten`);
  }
});

test('sjekken finner adresser fra roten og godtar relative', () => {
  assert.deepEqual(rootPaths('<link href="/style.css"> fetch(\'/api/v1/x\')'), ['/style.css', '/api/v1/x']);
  // Lenker til ruter på forsiden må også være relative (./#/…), ellers havner de på forsiden til den samlede siden
  assert.deepEqual(rootPaths('a.href = `/#/stasjon/${id}`'), ['/#/stasjon/${id}']);
  assert.deepEqual(rootPaths('<link href="style.css"> fetch(\'api/v1/x\') <a href="/cdn-cgi/access/logout">'), []);
});
