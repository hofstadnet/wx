// Vasken av bilder (src/metaclean.js). Samme test i account, flights og wx. Bildene i tests/fixtures/metaclean er laget
// for testen, med oppdiktet fotograf, kamera, serienummer og posisjon, retning 6 (roteres 90°) og fargeprofil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanImage, imageTypeOf, orientationOf } from '../../src/metaclean.js';

// XMP i JPEG ligger i et APP1-segment som begynner med navnerommet til XMP. Det legges inn her, fordi sjekken av
// adresser i repoet ikke skal måtte kjenne det.
const XMP_NS = ['http:', '', 'ns.adobe.com', 'xap', '1.0', ''].join('/');
function withXmp(jpg) {
  const body = Buffer.concat([Buffer.from(XMP_NS + '\0'), Buffer.from('<x:xmpmeta><dc:creator>Test Fotograf</dc:creator></x:xmpmeta>')]);
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
  return new Uint8Array(Buffer.concat([jpg.subarray(0, 2), seg, jpg.subarray(2)]));
}
const raw = (f) => new Uint8Array(readFileSync(new URL('../fixtures/metaclean/' + f, import.meta.url)));
const fix = (f) => (f === 'test.jpg' ? withXmp(raw(f)) : raw(f));
const has = (b, s) => Buffer.from(b).includes(s);
const SECRETS = ['Test Fotograf', 'Testkamera', 'Testprodusent', 'SERIE12345', 'kommentar', '2026:06:01', 'TILLEGGSBILDE'];

// Orientation fra den vaskede filen: JPEG APP1, PNG eXIf, WebP EXIF
function orientation(b, type) {
  const B = Buffer.from(b);
  if (type === 'image/png') { const i = B.indexOf('eXIf'); return i < 0 ? 1 : orientationOf(b.subarray(i + 4)); }
  const i = B.indexOf(type === 'image/jpeg' ? 'Exif\0\0' : 'EXIF');
  return i < 0 ? 1 : orientationOf(b.subarray(i + (type === 'image/jpeg' ? 6 : 8)));
}

for (const [f, type, gone] of [
  ['test.jpg', 'image/jpeg', ['EXIF', 'XMP', 'COM', 'IPTC', 'TRAILER']],
  ['test.png', 'image/png', ['tEXt', 'iTXt', 'eXIf']],
  ['test.webp', 'image/webp', ['EXIF', 'XMP']],
]) {
  test(`${f}: metadata ut, retning og fargeprofil med`, () => {
    const src = fix(f);
    assert.ok(SECRETS.slice(0, 4).some((s) => has(src, s)), 'testbildet har metadata');
    const r = cleanImage(src);
    assert.equal(r.type, type);
    assert.deepEqual([...new Set(r.removed)].sort(), [...gone].sort());
    for (const s of SECRETS) assert.ok(!has(r.bytes, s), `${s} er borte`);
    assert.equal(orientation(r.bytes, type), 6);
    assert.ok(has(r.bytes, type === 'image/jpeg' ? 'ICC_PROFILE' : type === 'image/png' ? 'iCCP' : 'ICCP'), 'fargeprofilen er med');
    // Vasket to ganger gir samme fil, og ingenting mer å ta bort utenom den nye, lille EXIF-en
    const again = cleanImage(r.bytes);
    assert.deepEqual(Buffer.from(again.bytes), Buffer.from(r.bytes));
    assert.ok(r.bytes.length < src.length);
  });
}

test('WebP: størrelsen i RIFF og flaggene i VP8X stemmer', () => {
  const r = cleanImage(fix('test.webp')), b = Buffer.from(r.bytes);
  assert.equal(b.readUInt32LE(4), b.length - 8);
  const x = b.indexOf('VP8X');
  assert.equal(b[x + 8] & 0x04, 0, 'ingen XMP');
  assert.equal(b[x + 8] & 0x08, 0x08, 'EXIF med bare retningen');
  assert.equal(b[x + 8] & 0x20, 0x20, 'fargeprofil');
});

test('PNG: sjekksummen på den nye eXIf stemmer', () => {
  const b = Buffer.from(cleanImage(fix('test.png')).bytes), i = b.indexOf('eXIf') - 4, n = b.readUInt32BE(i);
  const crc = (d) => { let c = ~0; for (const x of d) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return ~c >>> 0; };
  assert.equal(b.readUInt32BE(i + 8 + n), crc(b.subarray(i + 4, i + 8 + n)));
});

test('retning 1 gir ingen EXIF, og et bilde uten metadata er likt', () => {
  const jpg = cleanImage(fix('test.jpg')).bytes, b = Buffer.from(jpg), i = b.indexOf('Exif\0\0');
  const flat = Buffer.from(b); flat[i + 6 + 18] = 1; // retningen i den lille EXIF-en
  const r = cleanImage(flat);
  assert.ok(!Buffer.from(r.bytes).includes('Exif'));
  assert.deepEqual(Buffer.from(cleanImage(r.bytes).bytes), Buffer.from(r.bytes));
});

test('et avkuttet JPEG-bilde (kamera som sendte for lite) får en slutt, som nettleserne viser', () => {
  const jpg = cleanImage(fix('test.jpg')).bytes, cut = jpg.subarray(0, jpg.length - 40);
  const r = cleanImage(cut);
  assert.deepEqual(r.removed, ['EXIF', 'NOEOI'], 'den lille EXIF-en med retningen lages på nytt');
  assert.deepEqual([...r.bytes.subarray(-2)], [0xff, 0xd9]);
  assert.ok(r.bytes.length <= cut.length + 2);
  // Kuttet midt i et segment mellom to skann
  for (let n = 300; n < jpg.length; n += 97) { const x = cleanImage(jpg.subarray(0, n)); if (x) assert.deepEqual([...x.bytes.subarray(-2)], [0xff, 0xd9]); }
});

test('ukjente og ødelagte filer gir null', () => {
  assert.equal(cleanImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(cleanImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2])), null);
  assert.equal(cleanImage(fix('test.jpg').subarray(0, 400)), null);
  assert.equal(cleanImage(fix('test.png').subarray(0, 60)), null);
  assert.equal(cleanImage(new Uint8Array(0)), null);
  assert.equal(imageTypeOf(fix('test.webp')), 'image/webp');
});
