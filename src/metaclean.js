// Vask av bilder: tar bort alt i filen som ikke er selve bildet, uten å kode bildet på nytt.
//
// Samme fil ligger i account, flights og wx (src/metaclean.js). Endres den, endres alle tre i samme omgang, og testene
// (tests/unit/metaclean.test.mjs) er like.
//
// Med: pikslene, fargeprofilen (ICC), og retningen (Orientation) som en ny, liten EXIF med bare den ene verdien, så
// bildet står riktig vei. Ute: EXIF (GPS, kamera, serienummer, tidspunkt, eier, miniatyrbilde), XMP, IPTC, Photoshop,
// kommentarer, innholdslegitimasjon (C2PA/JUMBF), tilleggsbilder (MPF, dybdekart) og alt etter slutten av bildet.
// Skrevet som en liste over det som tas med, så noe nytt i et filformat ikke blir med av seg selv.
//
// cleanImage(bytes) gir { bytes, type, removed } for JPEG, PNG og WebP, ellers null (ukjent eller ødelagt fil).
// removed er navnene på det som ble tatt bort (til tester og telling, aldri innholdet).

const u8 = (b) => (b instanceof Uint8Array ? b : new Uint8Array(b));
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------- EXIF: bare retningen ----------

/** Orientation (1–8) fra en TIFF-blokk (EXIF uten «Exif\0\0»), ellers 1. */
export function orientationOf(t) {
  if (!t || t.length < 8) return 1;
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1;
  const u16 = (i) => (le ? t[i] | (t[i + 1] << 8) : (t[i] << 8) | t[i + 1]);
  const u32 = (i) => (le ? t[i] | (t[i + 1] << 8) | (t[i + 2] << 16) | (t[i + 3] << 24) : (t[i] << 24) | (t[i + 1] << 16) | (t[i + 2] << 8) | t[i + 3]) >>> 0;
  const ifd = u32(4);
  if (ifd + 2 > t.length) return 1;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > t.length) break;
    if (u16(e) === 0x0112 && u16(e + 2) === 3) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
  }
  return 1;
}

/** En TIFF-blokk med bare Orientation (little endian, én IFD, ingen neste). */
export function orientationTiff(o) {
  return new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, o & 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
}
const EXIF_HEAD = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // «Exif\0\0»

// ---------- JPEG ----------

// Segmentene som tas med før bildedataene. Alle APPn og COM ellers er metadata.
const JPEG_KEEP = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf, // SOFn
  0xc4, 0xcc, 0xdb, 0xdd, 0xdc]); // DHT, DAC, DQT, DRI, DNL
const JPEG_NAME = (m, b, i) => {
  if (m === 0xfe) return 'COM';
  if (m === 0xe1) return ascii(b, i, 4) === 'Exif' ? 'EXIF' : 'XMP';
  if (m === 0xe2) return ascii(b, i, 11) === 'ICC_PROFILE' ? 'ICC' : ascii(b, i, 3) === 'MPF' ? 'MPF' : 'APP2';
  if (m === 0xed) return 'IPTC';
  if (m === 0xeb) return 'C2PA';
  return 'APP' + (m - 0xe0);
};

function cleanJpeg(b) {
  const keep = [b.subarray(0, 2)], removed = [];
  let p = 2, orientation = 1, jfif = false, scan = false, scans = 0, cut = false;
  while (p + 1 < b.length) {
    if (b[p] !== 0xff) {
      if (!scan) return null;
      p = b.indexOf(0xff, p);
      if (p < 0) break;
      continue;
    }
    const m = b[p + 1];
    // Inne i bildedataene: FF00 er en vanlig byte, FFD0–FFD7 er omstartsmerker, FFFF er fyll
    if (scan && (m === 0x00 || (m >= 0xd0 && m <= 0xd7) || m === 0xff)) { p += m === 0xff ? 1 : 2; continue; }
    if (m === 0xff) { p++; continue; }
    if (m === 0xd9) { // slutt på bildet: resten av filen (tilleggsbilder o.l.) tas ikke med
      if (scan) keep.push(b.subarray(scan, p));
      keep.push(b.subarray(p, p + 2));
      if (p + 2 < b.length) removed.push('TRAILER');
      break;
    }
    const len = p + 4 <= b.length ? (b[p + 2] << 8) | b[p + 3] : 0;
    if (len < 2 || p + 2 + len > b.length) { // avkuttet segment: godtas bare etter at bildedataene har begynt
      if (!scans || len === 1) return null;
      if (scan) keep.push(b.subarray(scan, p));
      scan = false; cut = true;
      break;
    }
    if (scan) { keep.push(b.subarray(scan, p)); scan = false; }
    const seg = b.subarray(p, p + 2 + len);
    if (m === 0xda) { keep.push(seg); scan = p + 2 + len; p = scan; scans++; continue; }
    if (JPEG_KEEP.has(m)) keep.push(seg);
    else if (m === 0xe0 && ascii(b, p + 4, 5) === 'JFIF\0' && !jfif) { keep.push(seg); jfif = true; }
    else if (m === 0xe2 && ascii(b, p + 4, 11) === 'ICC_PROFILE') keep.push(seg);
    else if (m === 0xee && ascii(b, p + 4, 5) === 'Adobe') keep.push(seg); // fargerommet (CMYK/YCC), ingen tekst
    else {
      if (m === 0xe1 && ascii(b, p + 4, 4) === 'Exif' && orientation === 1) orientation = orientationOf(b.subarray(p + 10, p + 2 + len));
      removed.push(JPEG_NAME(m, b, p + 4));
    }
    p += 2 + len;
  }
  // Kamera som sendte et avkuttet bilde: bildedataene som kom, tas med og får en slutt, som nettleserne viser
  if (scan && keep[keep.length - 1][1] !== 0xd9) { keep.push(b.subarray(scan)); cut = true; }
  if (cut) { keep.push(new Uint8Array([0xff, 0xd9])); removed.push('NOEOI'); }
  if (!scans || !(keep[keep.length - 1][0] === 0xff && keep[keep.length - 1][1] === 0xd9)) return null;
  if (orientation !== 1) {
    const t = orientationTiff(orientation), len = 2 + EXIF_HEAD.length + t.length;
    const app1 = concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...EXIF_HEAD]), t]);
    // Rett etter SOI, og etter JFIF når den finnes
    keep.splice(jfif && keep[1][1] === 0xe0 ? 2 : 1, 0, app1);
  }
  return { bytes: concat(keep), type: 'image/jpeg', removed };
}

// ---------- PNG ----------

// Bildet og det som trengs for å vise det riktig. Ute: tEXt, zTXt, iTXt, eXIf, tIME, caBX og alt ukjent.
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV',
  'cLLI', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);

let CRC = null;
function crc32(b) {
  if (!CRC) CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const be32 = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

function cleanPng(b) {
  const keep = [b.subarray(0, 8)], removed = [];
  let p = 8, end = false, orientation = 1;
  while (p + 12 <= b.length) {
    const len = ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
    if (p + 12 + len > b.length) return null;
    const type = ascii(b, p + 4, 4);
    if (PNG_KEEP.has(type)) keep.push(b.subarray(p, p + 12 + len));
    else {
      if (type === 'eXIf') orientation = orientationOf(b.subarray(p + 8, p + 8 + len));
      removed.push(type);
    }
    p += 12 + len;
    if (type === 'IEND') { end = true; break; }
  }
  if (!end || ascii(b, 12, 4) !== 'IHDR') return null;
  if (p < b.length) removed.push('TRAILER');
  if (orientation !== 1) { // eXIf skal stå før bildedataene
    const data = concat([new Uint8Array([0x65, 0x58, 0x49, 0x66]), orientationTiff(orientation)]);
    const chunk = concat([new Uint8Array(be32(data.length - 4)), data, new Uint8Array(be32(crc32(data)))]);
    keep.splice(keep.findIndex((c) => ascii(c, 4, 4) === 'IDAT'), 0, chunk);
  }
  return { bytes: concat(keep), type: 'image/png', removed };
}

// ---------- WebP ----------

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

function cleanWebp(b) {
  const chunks = [], removed = [];
  const total = Math.min(b.length, 8 + ((b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0));
  let p = 12, orientation = 1;
  while (p + 8 <= total) {
    const id = ascii(b, p, 4), n = (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24)) >>> 0;
    if (p + 8 + n > b.length) return null;
    if (WEBP_KEEP.has(id)) chunks.push(b.slice(p, p + 8 + n + (n & 1)));
    else {
      if (id === 'EXIF') {
        let t = b.subarray(p + 8, p + 8 + n);
        if (ascii(t, 0, 4) === 'Exif') t = t.subarray(6);
        orientation = orientationOf(t);
      }
      removed.push(id.trim());
    }
    p += 8 + n + (n & 1);
  }
  if (!chunks.some((c) => /^VP8[ LX]$/.test(ascii(c, 0, 4)))) return null;
  if (p < b.length) removed.push('TRAILER');
  const x = chunks.find((c) => ascii(c, 0, 4) === 'VP8X');
  if (x) x[8] &= ~0x0c; // flaggene for EXIF (0x08) og XMP (0x04)
  if (orientation !== 1 && x) {
    const t = orientationTiff(orientation);
    x[8] |= 0x08;
    chunks.push(concat([new Uint8Array([0x45, 0x58, 0x49, 0x46, t.length, 0, 0, 0]), t]));
  }
  const body = concat(chunks), size = body.length + 4;
  const head = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff, 0x57, 0x45, 0x42, 0x50]);
  return { bytes: concat([head, body]), type: 'image/webp', removed };
}

// ---------- Felles ----------

/** Filtypen ut fra de første bytene: image/jpeg, image/png, image/webp eller null. */
export function imageTypeOf(bytes) {
  const b = u8(bytes);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'image/webp';
  return null;
}

/** Bildet uten metadata: { bytes, type, removed }, eller null når filen ikke er et JPEG-, PNG- eller WebP-bilde som kan leses. */
export function cleanImage(bytes) {
  const b = u8(bytes), type = imageTypeOf(b);
  try {
    if (type === 'image/jpeg') return cleanJpeg(b);
    if (type === 'image/png') return cleanPng(b);
    if (type === 'image/webp') return cleanWebp(b);
  } catch { /* ødelagt fil */ }
  return null;
}
