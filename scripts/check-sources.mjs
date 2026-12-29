// Repoet har bare kode, aldri data, navn eller oppsett for en bestemt kilde. Kilder, stasjoner, kreditering og nøkler
// ligger i databasen, og adresse, konto og innlogging i repovariablene. Denne sjekken stopper:
// - adresser til andre enn verktøyene under og oppdiktede adresser
// - id-er som ser ut som Cloudflare-kontoer, -databaser eller -apper (32 heksadesimale tegn eller UUID)
// - ord fra lista over kilder, når den finnes: hemmeligheten SOURCE_TERMS i CI, eller lokalt miljøvariabelen
//   SOURCE_TERMS eller fila .source-terms (ikke i git). Ett ord eller uttrykk per linje eller skilt med komma, uten
//   hensyn til store og små bokstaver. Lista står aldri i repoet, og loggen viser bare fil og linje, aldri ordet.
// - de samme ordene i tittelen og teksten til pull requesten (PR_TEXT), som blir commit-meldingen ved sammenslåing.

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const ALLOWED = [
  // Verktøy, standarder og dokumentasjon (w3.org: navnerommet til SVG)
  'github.com', 'githubusercontent.com', 'json-schema.org', 'api.cloudflare.com', 'r2.cloudflarestorage.com',
  'developers.cloudflare.com', 'opentofu.org', 'npmjs.org', 'nodejs.org', 'localhost', 'w3.org',
  // Push-tjenestene i nettleserne (varsler i nettleseren, src/webpush.js). Ikke kilder: bare dit varslene sendes
  'fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com',
  // Oppdiktede adresser i testene og eksemplene
  'example.invalid', 'example.com', 'example.org',
];
const ID = /\b[0-9a-f]{32}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PLACEHOLDER = '00000000-0000-0000-0000-000000000000';

/** Ordene fra lista, i små bokstaver. Tom liste når den mangler (da sjekkes bare adressene og id-ene). */
export function loadTerms(env = process.env) {
  const text = env.SOURCE_TERMS || (existsSync('.source-terms') ? readFileSync('.source-terms', 'utf8') : '');
  return [...new Set(text.split(/[\n,]/).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 2 && !t.startsWith('#')))];
}

/** Linjenumrene (fra 1) der et av ordene står, uten å si hvilket. */
export function termLines(text, terms) {
  if (!terms.length) return [];
  const out = [];
  text.toLowerCase().split('\n').forEach((l, i) => { if (terms.some((t) => l.includes(t))) out.push(i + 1); });
  return out;
}

export function check({ files, read, terms, prText = '' }) {
  const line = (text, i) => text.slice(0, i).split('\n').length;
  const bad = [];
  for (const f of files) {
    if (termLines(f, terms).length) bad.push(`${f}: navnet på fila`);
    let text;
    try { text = read(f); } catch { continue; }
    for (const m of text.matchAll(/\bhttps?:\/\/([a-z0-9.-]+)/gi)) {
      const host = m[1].toLowerCase();
      if (!ALLOWED.some((a) => host === a || host.endsWith('.' + a))) bad.push(`${f}:${line(text, m.index)}: ukjent adresse`);
    }
    for (const m of text.matchAll(ID)) if (m[0] !== PLACEHOLDER) bad.push(`${f}:${line(text, m.index)}: id`);
    for (const n of termLines(text, terms)) bad.push(`${f}:${n}: navn på en kilde`);
  }
  for (const n of termLines(prText, terms)) bad.push(`pull requesten, linje ${n}: navn på en kilde`);
  return bad;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' })
    .split('\n').filter((f) => f && !f.startsWith('node_modules/') && f !== 'package-lock.json' && f !== '.source-terms');
  const terms = loadTerms();
  const bad = check({ files, read: (f) => readFileSync(f, 'utf8'), terms, prText: process.env.PR_TEXT || '' });
  if (bad.length) {
    console.error('Adresser, id-er eller kildenavn som ikke hører hjemme i repoet (scripts/check-sources.mjs):\n' + bad.join('\n'));
    process.exit(1);
  }
  console.log(`Ingen ukjente adresser${terms.length ? ' eller kildenavn' : ''} i ${files.length} filer${terms.length ? '' : ' (uten ordlista)'}.`);
}
