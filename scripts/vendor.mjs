// Kopierer Leaflet, GIF-koderen og skriftene fra node_modules til public/vendor/, så siden laster alt fra egen opprinnelse.
// Versjonene er låst i package.json og package-lock.json. public/vendor/ ligger ikke i git og lages før publisering
// (ci.yml) og før «npm run dev». Samme skrifter som Flylogg, så sidene ser ut som samme familie.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = (p) => join(root, 'node_modules', p);
const out = join(root, 'public', 'vendor');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const [to, from] of Object.entries({
  'leaflet/leaflet.js': 'leaflet/dist/leaflet-src.esm.js',
  'leaflet/leaflet.css': 'leaflet/dist/leaflet.css',
  // GIF-en av kartet og termikken (public/snap.js)
  'gifenc/gifenc.js': 'gifenc/dist/gifenc.esm.js',
})) {
  mkdirSync(dirname(join(out, to)), { recursive: true });
  cpSync(nm(from), join(out, to));
}

// Siden har Trusted Types på, så ingen HTML kan settes fra tekst. Leaflet tester SVG-støtte med innerHTML når den
// lastes; den testen byttes ut med svaret (alle nettlesere siden bruker, har SVG i HTML). Resten av Leaflet brukes
// uten innerHTML: egne knapper for zoom, egen kreditering og markører som elementer (public/map.js).
const lf = join(out, 'leaflet/leaflet.js');
const svgTest = /div\.innerHTML = '<svg\/>';\s*return \(div\.firstChild && div\.firstChild\.namespaceURI\) === '[^']+';/;
const src = readFileSync(lf, 'utf8');
if (!svgTest.test(src)) throw new Error('vendor: fant ikke SVG-testen i Leaflet. Sjekk ny versjon.');
writeFileSync(lf, src.replace(svgTest, 'return true;'));

// Bare latin (dekker æ, ø og å) og vektene siden bruker. ?v= er en sum av innholdet, så en ny versjon får ny adresse.
const fonts = [
  ['Inter', '@fontsource/inter', 'inter', [400, 500, 600, 700]],
  ['Inter Tight', '@fontsource/inter-tight', 'inter-tight', [400, 500, 600, 700, 800]],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono', 'ibm-plex-mono', [500, 600]],
];
mkdirSync(join(out, 'fonts'), { recursive: true });
let css = '/* Laget av scripts/vendor.mjs fra @fontsource. Ikke rediger. */\n';
for (const [family, pkg, prefix, weights] of fonts) {
  for (const w of weights) {
    const file = `${prefix}-latin-${w}-normal.woff2`;
    cpSync(nm(`${pkg}/files/${file}`), join(out, 'fonts', file));
    const sum = createHash('sha256').update(readFileSync(join(out, 'fonts', file))).digest('hex').slice(0, 10);
    css += `@font-face{font-family:'${family}';font-style:normal;font-display:swap;font-weight:${w};src:url(./${file}?v=${sum}) format('woff2');}\n`;
  }
}
writeFileSync(join(out, 'fonts', 'fonts.css'), css);
console.log('vendor: kopierte Leaflet og skriftene til public/vendor/');
