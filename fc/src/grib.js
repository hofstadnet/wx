// Leser GRIB2-meldinger fra åpne modellfiler: regulært bredde/lengde-gitter (mal 3.0) med enkel pakking (mal 5.0)
// eller CCSDS/AEC-pakking (mal 5.42). Andre maler gir en feil. Ingen avhengigheter, så det går i Workeren.

class Bits {
  constructor(b, pos = 0) { this.b = b; this.p = pos * 8; }
  get(n) {
    let v = 0;
    for (let k = 0; k < n; k++) { const p = this.p++; v = v * 2 + ((this.b[p >> 3] >> (7 - (p & 7))) & 1); }
    return v;
  }
  bit() { const p = this.p++; return (this.b[p >> 3] >> (7 - (p & 7))) & 1; }
  fs() { let n = 0; while (this.bit() === 0) { if (this.p > this.b.length * 8) throw new Error('slutt på data'); n++; } return n; }
}

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const u32 = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const s32 = (b, i) => (b[i] & 0x80 ? -1 : 1) * (u32(b, i) & 0x7fffffff); // GRIB: tegn i øverste bit
const s16 = (b, i) => (b[i] & 0x80 ? -1 : 1) * (u16(b, i) & 0x7fff);
const f32 = (b, i) => new DataView(b.buffer, b.byteOffset + i, 4).getFloat32(0, false);

// Andre utvidelse i AEC: m → (sum, start)
const SE = (() => { const t = []; let k = 0; for (let i = 0; i < 13; i++) { const ms = k; for (let j = 0; j <= i; j++) { t[2 * k] = i; t[2 * k + 1] = ms; k++; } } return t; })();

/** Pakker ut CCSDS/AEC (CCSDS 121.0-B, som libaec) til heltall. Bare usignerte verdier, uten RSI-utfylling. */
export function aecDecode(bytes, n, { bps, block, rsi, flags }) {
  if (flags & 1) throw new Error('signerte verdier støttes ikke');
  if (flags & 16 && bps <= 4) throw new Error('begrenset modus støttes ikke');
  if (flags & 32) throw new Error('RSI-utfylling støttes ikke');
  const pp = !!(flags & 8), idLen = bps > 16 ? 5 : bps > 8 ? 4 : 3, idMax = (1 << idLen) - 1;
  const out = new Uint32Array(n), br = new Bits(bytes);
  let o = 0;
  while (o < n) {
    // Én RSI: høyst rsi blokker
    const start = o;
    for (let b = 0; b < rsi && o < n; b++) {
      const ref = pp && b === 0 ? 1 : 0;
      const id = br.get(idLen);
      const put = (v) => { if (o < n) out[o] = v; o++; };
      if (id === 0) {
        const zero = br.bit() === 0;
        if (ref) put(br.get(bps));
        if (zero) {
          let zb = br.fs() + 1;
          if (zb === 5) zb = Math.min(rsi - b, 64 - (b % 64));
          else if (zb > 5) zb--;
          for (let k = zb * block - ref; k > 0; k--) put(0);
          b += zb - 1;
        } else {
          for (let i = ref; i < block;) {
            const m = br.fs(), d1 = m - SE[2 * m + 1];
            if ((i & 1) === 0) { put(SE[2 * m] - d1); i++; }
            put(d1); i++;
          }
        }
      } else if (id === idMax) {
        for (let i = 0; i < block; i++) put(br.get(bps));
      } else {
        const k = id - 1, cnt = block - ref, hi = new Array(cnt);
        if (ref) put(br.get(bps));
        for (let i = 0; i < cnt; i++) hi[i] = br.fs();
        for (let i = 0; i < cnt; i++) put(hi[i] * 2 ** k + (k ? br.get(k) : 0));
      }
    }
    if (pp) {
      // Tilbake fra differansene: første verdi i RSI-en er referansen
      const xmax = 2 ** bps - 1, med = Math.floor(xmax / 2) + 1, end = Math.min(o, n);
      let x = out[start];
      for (let i = start + 1; i < end; i++) {
        const d = out[i], half = (d >>> 1) + (d & 1), mask = x >= med ? xmax : 0, room = mask ? xmax - x : x;
        x = half <= room ? (d & 1 ? x - ((d + 1) >>> 1) : x + (d >>> 1)) : (mask ? xmax - d : d);
        out[i] = x;
      }
    }
  }
  return out;
}

/** Alle meldingene i en fil (eller bit av en fil): [{ discipline, category, number, grid, values }]. */
export function readGrib(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const msgs = [];
  let at = 0;
  while (at + 16 <= b.length) {
    if (!(b[at] === 71 && b[at + 1] === 82 && b[at + 2] === 73 && b[at + 3] === 66)) { at++; continue; }
    const discipline = b[at + 6], len = u32(b, at + 8) * 2 ** 32 + u32(b, at + 12);
    let i = at + 16, grid = null, prod = null, pack = null, bitmap = null, data = null;
    while (i < at + len - 4) {
      const sl = u32(b, i), sn = b[i + 4];
      if (sn === 3) {
        const tpl = u16(b, i + 12);
        if (tpl !== 0) throw new Error(`gittermal ${tpl} støttes ikke`);
        const ni = u32(b, i + 30), nj = u32(b, i + 34);
        const la1 = s32(b, i + 46) / 1e6, lo1 = s32(b, i + 50) / 1e6, la2 = s32(b, i + 55) / 1e6, lo2 = s32(b, i + 59) / 1e6;
        grid = { ni, nj, la1, lo1, la2, lo2, di: u32(b, i + 63) / 1e6, dj: u32(b, i + 67) / 1e6, scan: b[i + 71] };
      } else if (sn === 4) {
        // Mal 4.0 og 4.8 har flaten (type, skala, verdi) på samme plass
        prod = { category: b[i + 9], number: b[i + 10], surface: b[i + 22], level: s32(b, i + 24) / 10 ** (b[i + 23] & 0x7f) };
      } else if (sn === 5) {
        const n = u32(b, i + 5), tpl = u16(b, i + 9);
        const R = f32(b, i + 11), E = s16(b, i + 15), D = s16(b, i + 17), bps = b[i + 19];
        pack = { n, tpl, R, E, D, bps };
        if (tpl === 42) Object.assign(pack, { flags: b[i + 21], block: b[i + 22], rsi: u16(b, i + 23) });
        else if (tpl !== 0) throw new Error(`pakkemal ${tpl} støttes ikke`);
      } else if (sn === 6) {
        if (b[i + 5] === 0) bitmap = b.subarray(i + 6, i + sl);
        else if (b[i + 5] !== 255) throw new Error('forhåndsdefinert bitmap støttes ikke');
      } else if (sn === 7) {
        data = b.subarray(i + 5, i + sl);
      }
      i += sl;
    }
    if (grid && pack && data) {
      const { n, R, E, D, bps } = pack, scale = 2 ** E, dec = 10 ** -D;
      let ints;
      if (bps === 0) ints = new Uint32Array(n);
      else if (pack.tpl === 42) ints = aecDecode(data, n, pack);
      else { ints = new Uint32Array(n); const br = new Bits(data); for (let k = 0; k < n; k++) ints[k] = br.get(bps); }
      const total = grid.ni * grid.nj, values = new Float32Array(total);
      for (let k = 0, q = 0; k < total; k++) {
        if (bitmap && !((bitmap[k >> 3] >> (7 - (k & 7))) & 1)) { values[k] = NaN; continue; }
        values[k] = (R + ints[q++] * scale) * dec;
      }
      msgs.push({ discipline, ...prod, grid, values });
    }
    at += len;
  }
  return msgs;
}
