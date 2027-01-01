// Bilde og GIF av kartet og termikken, til å kopiere, laste ned eller dele i en chat. Alt lages i nettleseren fra det
// som allerede vises: ingenting sendes til serveren. Flisene kommer fra egen opprinnelse (gjennom Workeren), så lerretet
// kan leses. Siden har Trusted Types og streng CSP: SVG-ene gjøres om til bilder med egenskapene som attributter (ikke
// style), og ingenting settes som HTML.

import { GIFEncoder, quantize, applyPalette } from './vendor/gifenc/gifenc.js';

const SVGNS = 'http://www.w3.org/2000/svg';

// Egenskapene som avgjør hvordan SVG-en ser ut. De leses fra stilarket (getComputedStyle) og settes som
// presentasjonsattributter på kopien, fordi stilarket ikke følger med når SVG-en blir et bilde.
const SVG_PROPS = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin',
  'stroke-linecap', 'opacity', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline', 'paint-order'];

const loadImg = (url) => new Promise((ok, fail) => {
  const img = new Image();
  img.onload = () => ok(img);
  img.onerror = () => fail(new Error('bildet kunne ikke lages'));
  img.src = url;
});

// Skriftene som data i SVG-en, så teksten i bildet får samme skrift som siden. Hentes én gang fra vendor/fonts.
let fontCss = null;
export function fontFaces() {
  fontCss ??= (async () => {
    try {
      const href = new URL('vendor/fonts/fonts.css', document.baseURI);
      const css = await (await fetch(href)).text();
      const out = [];
      for (const m of css.matchAll(/@font-face\{([^}]*)url\(\.\/([^)?]+)[^)]*\)([^}]*)\}/g)) {
        const buf = await (await fetch(new URL(m[2], href))).arrayBuffer();
        let bin = '';
        const b = new Uint8Array(buf);
        for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
        out.push(`@font-face{${m[1]}url(data:font/woff2;base64,${btoa(bin)})${m[3]}}`);
      }
      return out.join('');
    } catch { return ''; }
  })();
  return fontCss;
}

/** Kopi av SVG-en med utseendet som attributter. Skjulte deler tas bort. pad utvider viewBox (andel på hver side). */
export function inlineSvg(svg, { pad = 0, scale = 1 } = {}) {
  const copy = svg.cloneNode(true);
  const src = [svg, ...svg.querySelectorAll('*')], dst = [copy, ...copy.querySelectorAll('*')];
  const drop = [];
  src.forEach((n, i) => {
    const cs = getComputedStyle(n), d = dst[i];
    if (cs.display === 'none' || cs.visibility === 'hidden') { if (i) drop.push(d); return; }
    for (const p of SVG_PROPS) {
      const v = cs.getPropertyValue(p);
      if (v && v !== 'normal' && !(p === 'stroke-dasharray' && v === 'none')) d.setAttribute(p, v);
    }
    d.removeAttribute('class');
  });
  for (const d of drop) d.remove();
  copy.setAttribute('xmlns', SVGNS);
  const r = svg.getBoundingClientRect();
  const vb = (svg.getAttribute('viewBox') || `0 0 ${r.width} ${r.height}`).split(/[ ,]+/).map(Number);
  const v = [vb[0] - pad * vb[2], vb[1] - pad * vb[3], vb[2] * (1 + 2 * pad), vb[3] * (1 + 2 * pad)];
  copy.setAttribute('viewBox', v.join(' '));
  copy.setAttribute('width', String(Math.max(1, Math.round(r.width * (1 + 2 * pad) * scale))));
  copy.setAttribute('height', String(Math.max(1, Math.round(r.height * (1 + 2 * pad) * scale))));
  copy.removeAttribute('style');
  return copy;
}

/** SVG-element i siden til bilde, med skriftene (fontFaces) med når teksten skal stå i bildet. */
export async function svgImage(svg, { pad = 0, fonts = '', scale = 1 } = {}) {
  const copy = inlineSvg(svg, { pad, scale });
  if (fonts) {
    const st = document.createElementNS(SVGNS, 'style');
    st.textContent = fonts;
    copy.prepend(st);
  }
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const img = await loadImg(url);
    await img.decode?.().catch(() => {});
    return img;
  } finally { URL.revokeObjectURL(url); }
}

const visible = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null; };
const transparent = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
  g.fill();
}

/**
 * Tegner et element med barna på lerretet, der det står på skjermen (origo = øvre venstre hjørne av området som
 * avbildes): bakgrunnen til HTML-elementer, SVG som bilde og teksten med sidens egne skrifter.
 */
export async function paintNode(g, node, o, { fonts = '' } = {}) {
  const cs = getComputedStyle(node);
  if (cs.display === 'none' || cs.visibility === 'hidden') return;
  if (node instanceof SVGSVGElement) {
    const r = visible(node);
    if (!r) return;
    const pad = cs.overflow === 'visible' ? 0.15 : 0;
    try {
      const img = await svgImage(node, { pad, fonts });
      g.drawImage(img, r.left - o.x - pad * r.width, r.top - o.y - pad * r.height, r.width * (1 + 2 * pad), r.height * (1 + 2 * pad));
    } catch { /* hopper over det som ikke kan tegnes */ }
    return;
  }
  const r = visible(node);
  if (r && !transparent(cs.backgroundColor)) {
    g.save();
    g.globalAlpha *= Number(cs.opacity) || 1;
    g.fillStyle = cs.backgroundColor;
    roundRect(g, r.left - o.x, r.top - o.y, r.width, r.height, parseFloat(cs.borderTopLeftRadius) || 0);
    g.restore();
  }
  // Kanten (som ringen rundt merkene i Flyvær), stiplet når stilarket sier det
  const bw = parseFloat(cs.borderTopWidth) || 0;
  if (r && bw > 0 && cs.borderTopStyle !== 'none' && !transparent(cs.borderTopColor)) {
    g.save();
    g.globalAlpha *= Number(cs.opacity) || 1;
    g.strokeStyle = cs.borderTopColor; g.lineWidth = bw;
    if (cs.borderTopStyle === 'dashed') g.setLineDash([bw * 3, bw * 2]);
    const x = r.left - o.x + bw / 2, y = r.top - o.y + bw / 2, w = r.width - bw, h = r.height - bw;
    const rad = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, w / 2, h / 2);
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, rad); else g.rect(x, y, w, h);
    g.stroke();
    g.restore();
  }
  for (const c of node.childNodes) {
    if (c.nodeType === 1) await paintNode(g, c, o, { fonts });
    else if (c.nodeType === 3 && c.textContent.trim()) {
      const range = document.createRange();
      range.selectNodeContents(c);
      const tr = range.getBoundingClientRect();
      if (!tr.width) continue;
      g.save();
      g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      g.fillStyle = cs.color;
      g.textBaseline = 'middle';
      g.fillText(c.textContent.replace(/\s+/g, ' '), tr.left - o.x, tr.top - o.y + tr.height / 2);
      g.restore();
    }
  }
}

const zOf = (n) => Number(getComputedStyle(n).zIndex) || 0;

/**
 * Leaflet-kartet i boksen som et lerret: bakgrunnskart og prognoselag (med filtrene fra stilarket, som mørk visning),
 * bilder og luftrom over, og markørene øverst. Markører merket data-snap-skip (private stasjoner) er ikke med.
 * Knapper, paneler og bobler på kartet er ikke med.
 */
export async function paintMap(container, { scale = 1 } = {}) {
  const box = container.getBoundingClientRect();
  const cv = document.createElement('canvas');
  cv.width = Math.round(box.width * scale);
  cv.height = Math.round(box.height * scale);
  const g = cv.getContext('2d');
  g.scale(scale, scale);
  const o = { x: box.left, y: box.top };
  g.fillStyle = getComputedStyle(container).backgroundColor || '#1E2D38';
  g.fillRect(0, 0, box.width, box.height);
  const inView = (r) => r && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
  const draw = (n, f = {}) => {
    const r = visible(n);
    if (!inView(r)) return;
    g.save();
    if (f.filter && f.filter !== 'none' && 'filter' in g) g.filter = f.filter;
    if (f.blend === 'multiply') g.globalCompositeOperation = 'multiply';
    g.globalAlpha = f.alpha ?? 1;
    // Kantene rundes til hele punkter i bildet, så flisene møtes uten strek mellom (verken glipe eller overlapp)
    const q = (v) => Math.round(v * scale) / scale;
    const x0 = q(r.left - o.x), y0 = q(r.top - o.y), x1 = q(r.right - o.x), y1 = q(r.bottom - o.y);
    try { g.drawImage(n, x0, y0, x1 - x0, y1 - y0); } catch { /* flis som ikke kan leses */ }
    g.restore();
  };
  // Flisene: hvert lag med sitt filter, sin blanding og gjennomsiktighet
  const tiles = container.querySelector('.leaflet-tile-pane');
  for (const lay of [...(tiles?.children || [])].sort((a, b) => zOf(a) - zOf(b))) {
    const cs = getComputedStyle(lay);
    // Et lag som venter på flisene (skjult til det byttes inn), er ikke med
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    for (const tc of lay.querySelectorAll('.leaflet-tile-container')) {
      const f = { filter: cs.filter, blend: cs.mixBlendMode, alpha: (Number(cs.opacity) || 1) * (Number(getComputedStyle(tc).opacity) || 1) };
      for (const t of tc.querySelectorAll('.leaflet-tile-loaded')) draw(t, f);
    }
  }
  // Bilder (varselkartet fra modellfilene) og luftrommet
  const over = container.querySelector('.leaflet-overlay-pane');
  for (const n of over?.children || []) {
    const cs = getComputedStyle(n);
    if (n.tagName === 'IMG') draw(n, { blend: cs.mixBlendMode, alpha: Number(cs.opacity) || 1 });
    else if (n instanceof SVGSVGElement) await paintNode(g, n, o);
  }
  const fonts = await fontFaces();
  const marks = container.querySelector('.leaflet-marker-pane');
  for (const n of [...(marks?.children || [])].sort((a, b) => zOf(a) - zOf(b))) {
    if (n.dataset.snapSkip || !inView(visible(n))) continue;
    await paintNode(g, n, o, { fonts });
  }
  return cv;
}

// Fargene fra siden, så bildet følger lys og mørk visning
function palette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (k, d) => cs.getPropertyValue(k).trim() || d;
  const dark = document.documentElement.dataset.theme === 'dark';
  return { bg: v('--surface', dark ? '#14222C' : '#FFFFFF'), ink: v('--ink', dark ? '#EAF0F3' : '#10232F'), soft: v('--soft', '#8A99A3'), dark };
}
const fontOf = (w, px, fam = 'body') => `${w} ${px}px ${getComputedStyle(document.documentElement).getPropertyValue(`--${fam}`).trim() || 'system-ui, sans-serif'}`;

/** Bryter teksten i linjer som får plass i bredden w. */
export function wrapText(g, text, w) {
  const out = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > w) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

/**
 * Bildet som deles. Innholdet får plassen: ingen adresse, og bare det som ikke står i bildet fra før.
 * over (standard, for kart, foto og 3D): bildet er like stort som innholdet, og tittel og undertittel står lite oppå
 * øverst til venstre, tegnforklaringen ([{ color, label }]) nederst til venstre og krediteringen nederst til høyre,
 * på en halvgjennomsiktig flate. Uten tittel står undertittelen sammen med krediteringen.
 * over: false (for grafer og tegninger, der tekst oppå ville dekke tall): én smal linje under innholdet med
 * tegnforklaringen, tittel og undertittel til venstre og krediteringen til høyre.
 * Alle bildene i en GIF får samme høyde når de har like mye tekst, så tegningen står stille.
 */
export function framed(content, { title = '', sub = '', legend = [], credit = '', scale = 1, over = true } = {}) {
  const p = palette();
  const W = content.width, H = content.height, s = scale, pad = 8 * s, gap = 6 * s;
  const probe = document.createElement('canvas').getContext('2d');
  const head = [title, sub].filter(Boolean).join(' · ');
  const font = { head: fontOf(600, 11 * s, 'display'), lg: fontOf(500, 10 * s), cr: fontOf(400, 9 * s) };
  const lh = { head: 11 * s * 1.3, lg: 14 * s, cr: 9 * s * 1.3 };
  const sw = 9 * s;
  // Tegnforklaringen brutt i rader innenfor bredden w
  const legendRows = (w) => {
    probe.font = font.lg;
    const rows = [];
    let row = [], x = 0, width = 0;
    for (const it of legend) {
      const iw = sw + 3 * s + probe.measureText(it.label).width;
      if (row.length && x + iw > w) { rows.push(row); width = Math.max(width, x - 8 * s); row = []; x = 0; }
      row.push({ ...it, x }); x += iw + 8 * s;
    }
    if (row.length) { rows.push(row); width = Math.max(width, x - 8 * s); }
    return { rows, width: Math.min(w, width) };
  };
  const lines = (t, f, w) => { if (!t) return []; probe.font = f; return wrapText(probe, t, w); };
  const drawLegend = (g, rows, x, y) => {
    for (const r of rows) {
      for (const it of r) {
        g.fillStyle = it.color; g.fillRect(x + it.x, y + (lh.lg - sw) / 2, sw, sw);
        g.font = font.lg; g.fillStyle = p.ink; g.textAlign = 'left'; g.fillText(it.label, x + it.x + sw + 3 * s, y + lh.lg / 2);
      }
      y += lh.lg;
    }
  };
  const cv = document.createElement('canvas');
  const g0 = () => { const g = cv.getContext('2d'); g.textBaseline = 'middle'; return g; };

  if (!over) {
    // Én smal linje under: tegnforklaring og tittel til venstre, kreditering til høyre (brytes bare når det ikke får plass)
    const inner = W - 2 * pad;
    const crLines = lines(credit, font.cr, inner * 0.45);
    probe.font = font.cr;
    const crW = Math.max(0, ...crLines.map((t) => probe.measureText(t).width));
    const left = inner - (crW ? crW + 12 * s : 0);
    const lg = legendRows(left);
    const hd = lines(head, font.head, left);
    const hL = Math.max(lg.rows.length * lh.lg + hd.length * lh.head, crLines.length * lh.cr);
    const footH = hL ? Math.round(hL + 2 * gap) : 0;
    cv.width = W; cv.height = H + footH;
    const g = g0();
    g.fillStyle = p.bg; g.fillRect(0, 0, W, cv.height);
    g.drawImage(content, 0, 0);
    let y = H + gap;
    drawLegend(g, lg.rows, pad, y); y += lg.rows.length * lh.lg;
    for (const t of hd) { g.font = font.head; g.fillStyle = p.ink; g.textAlign = 'left'; g.fillText(t, pad, y + lh.head / 2); y += lh.head; }
    let cy = H + footH - gap - crLines.length * lh.cr;
    for (const t of crLines) { g.font = font.cr; g.fillStyle = p.soft; g.textAlign = 'right'; g.fillText(t, W - pad, cy + lh.cr / 2); cy += lh.cr; }
    return cv;
  }

  // Oppå bildet: små flater i hjørnene
  cv.width = W; cv.height = H;
  const g = g0();
  g.drawImage(content, 0, 0);
  const box = (x, y, w, h) => {
    g.save(); g.globalAlpha = 0.78; g.fillStyle = p.bg;
    g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, 4 * s); else g.rect(x, y, w, h); g.fill();
    g.restore();
  };
  const bp = 5 * s; // luft inne i flatene
  const maxW = W - 2 * pad - 2 * bp;
  const topText = title ? head : '';
  const hd = lines(topText, font.head, maxW).slice(0, 2);
  if (hd.length) {
    probe.font = font.head;
    const w = Math.max(...hd.map((t) => probe.measureText(t).width));
    box(pad, pad, w + 2 * bp, hd.length * lh.head + 2 * bp * 0.6);
    let y = pad + bp * 0.6;
    for (const t of hd) { g.font = font.head; g.fillStyle = p.ink; g.textAlign = 'left'; g.fillText(t, pad + bp, y + lh.head / 2); y += lh.head; }
  }
  const crText = [title ? '' : sub, credit].filter(Boolean).join(' · ');
  const crLines = lines(crText, font.cr, legend.length ? maxW * 0.5 : maxW);
  probe.font = font.cr;
  const crW = Math.max(0, ...crLines.map((t) => probe.measureText(t).width));
  if (crLines.length) {
    const h = crLines.length * lh.cr + 2 * bp * 0.5;
    box(W - pad - crW - 2 * bp, H - pad - h, crW + 2 * bp, h);
    let y = H - pad - h + bp * 0.5;
    for (const t of crLines) { g.font = font.cr; g.fillStyle = p.ink; g.textAlign = 'right'; g.fillText(t, W - pad - bp, y + lh.cr / 2); y += lh.cr; }
  }
  if (legend.length) {
    const lg = legendRows(maxW - (crW ? crW + 2 * bp + gap : 0));
    const h = lg.rows.length * lh.lg + bp;
    box(pad, H - pad - h, lg.width + 2 * bp, h);
    drawLegend(g, lg.rows, pad + bp, H - pad - h + bp / 2);
  }
  return cv;
}

/** Skalerer lerretet ned til høyst maxW bredt (for GIF-en, så fila ikke blir for stor). */
export function fit(cv, maxW) {
  if (cv.width <= maxW) return cv;
  const out = document.createElement('canvas');
  out.width = maxW; out.height = Math.round((cv.height * maxW) / cv.width);
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(cv, 0, 0, out.width, out.height);
  return out;
}

export const pngBlob = (cv) => new Promise((ok, fail) => cv.toBlob((b) => (b ? ok(b) : fail(new Error('bildet kunne ikke lages'))), 'image/png'));

/** GIF fra lerretene, like store, med delay ms per bilde og lengre på det siste. Gir en Blob. */
export function gifBlob(frames, { delay = 900, last = 2000 } = {}) {
  const gif = GIFEncoder();
  // Alle bildene like store: det største, med de mindre øverst til venstre på bakgrunnen
  const w = Math.max(...frames.map((f) => f.width)), h = Math.max(...frames.map((f) => f.height));
  frames = frames.map((f) => {
    if (f.width === w && f.height === h) return f;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = palette().bg; g.fillRect(0, 0, w, h);
    g.drawImage(f, 0, 0);
    return c;
  });
  frames.forEach((cv, i) => {
    const data = cv.getContext('2d').getImageData(0, 0, w, h).data;
    const pal = quantize(data, 256);
    gif.writeFrame(applyPalette(data, pal), w, h, { palette: pal, delay: i === frames.length - 1 ? last : delay, repeat: 0 });
  });
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

/** Filnavn som «vaeret-kart-2026-12-29-1405.png». */
export function fileName(what, ext, d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `vaeret-${what}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.${ext}`;
}

export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30e3);
}

export const canCopy = () => typeof ClipboardItem === 'function' && !!navigator.clipboard?.write;
export async function copyImage(blob) {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
export function canShareFile(blob, name) {
  try { return !!navigator.canShare?.({ files: [new File([blob], name, { type: blob.type })] }); } catch { return false; }
}
export async function shareFile(blob, name, title) {
  await navigator.share({ files: [new File([blob], name, { type: blob.type })], title });
}

/**
 * Panelet med valgene for det som er laget: Kopier bilde (PNG), Last ned og Del (telefonens delemeny). Valgene vises
 * først når bildet er ferdig, så trykket på dem er et nytt trykk (nettleserne krever det for utklippstavlen og deling).
 * make() lager PNG-en; makeGif(progress) lager GIF-en, eller er null når det ikke er noe tidsforløp.
 */
export function sharePanel(box, { make, makeGif = null, what = 'kart', title = 'Været', gifLabel = 'Lag GIF av timene' }) {
  const status = box.querySelector('.snap-status');
  const acts = box.querySelector('.snap-acts');
  const btn = (text, f, cls = 'chip-btn') => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = text;
    b.addEventListener('click', async () => {
      try { await f(b); } catch (e) { if (e?.name !== 'AbortError') status.textContent = `Det gikk ikke: ${e?.message || 'ukjent feil'}.`; }
    });
    return b;
  };
  let busy = false;
  const offer = (blob, name, kind) => {
    const out = [];
    if (kind === 'png' && canCopy()) out.push(btn('Kopier bilde', async (b) => { await copyImage(blob); b.textContent = 'Kopiert ✓'; status.textContent = 'Bildet er kopiert. Lim det inn i chatten.'; }));
    if (canShareFile(blob, name)) out.push(btn('Del …', () => shareFile(blob, name, title)));
    out.push(btn(kind === 'gif' ? 'Last ned GIF' : 'Last ned bilde', () => download(blob, name)));
    if (kind === 'gif' && !canShareFile(blob, name)) status.textContent += ' GIF kan ikke kopieres i nettleseren: last den ned og send fila.';
    return out;
  };
  async function run(kind) {
    if (busy) return;
    busy = true;
    acts.replaceChildren();
    try {
      status.textContent = kind === 'gif' ? 'Lager GIF …' : 'Lager bilde …';
      const blob = kind === 'gif' ? await makeGif((i, n) => { status.textContent = `Lager GIF: bilde ${i} av ${n} …`; }) : await make();
      const name = fileName(what, kind);
      const kb = Math.round(blob.size / 1024);
      status.textContent = kind === 'gif' ? `GIF-en er klar (${kb > 1024 ? `${(kb / 1024).toFixed(1).replace('.', ',')} MB` : `${kb} kB`}).` : 'Bildet er klart.';
      acts.replaceChildren(...offer(blob, name, kind), ...(kind === 'png' && makeGif ? [btn(gifLabel, () => run('gif'), 'chip-btn snap-alt')] : []),
        ...(kind === 'gif' ? [btn('Bilde av denne timen', () => run('png'), 'chip-btn snap-alt')] : []));
    } catch (e) {
      status.textContent = `Bildet kunne ikke lages: ${e?.message || 'ukjent feil'}.`;
    } finally { busy = false; }
  }
  return { run };
}
