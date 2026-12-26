// Webkameraene ved stasjonene (station.cameras fra API-et, src/cameras.js). Diskret: et lite kameramerke ved navnet i
// lista, en knapp i kortet som åpner et ark med kameraene, og miniatyrer på stasjonssiden. Bildene lastes først når de
// vises, og bare fra egen opprinnelse. Kameraer som ikke viser bilder hos oss, er en lenke til kilden.

import { el, svgEl, ageText, clock } from './lib.js';

/** Kameraikonet (strektegning, følger tekstfargen). */
export function camIcon(cls = 'cam-ico') {
  const svg = svgEl('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M4 8.5h3l1.6-2.2h6.8L17 8.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z' }),
    svgEl('circle', { cx: 12, cy: 13.4, r: 3.4 }));
  return svg;
}

// Lenken til kamerakartet rundt stasjonen (GET /api/v1/camera-map), hentet én gang når den trengs
let mapInfo = null;
const cameraMapInfo = () => (mapInfo ??= fetch('/api/v1/camera-map', { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : { enabled: false })).catch(() => { mapInfo = null; return { enabled: false }; }));

/** Fyller box med lenken «Webkameraer i nærheten» når kamerakartet er satt opp og stasjonen har posisjon. */
function nearbyLink(s, box, { onEmpty = null } = {}) {
  if (s.lat == null || s.lon == null) { onEmpty?.(); return; }
  cameraMapInfo().then((m) => {
    if (!m?.enabled) { onEmpty?.(); return; }
    const a = el('a', 'cam-near', null, camIcon(), el('span', null, m.label), el('span', 'cam-ext', '↗'));
    a.href = m.url.replace('{lat}', String(Math.round(s.lat * 1e4) / 1e4)).replace('{lon}', String(Math.round(s.lon * 1e4) / 1e4));
    a.rel = 'noopener noreferrer'; a.target = '_blank';
    if (m.credit) a.title = `Åpnes hos ${m.credit}`;
    box.append(a);
  });
}

const every = (s) => (s == null ? null : s < 90 ? `hvert ${Math.round(s)}. sekund` : s < 5400 ? `om lag hvert ${Math.round(s / 60)}. minutt` : `om lag hver ${Math.round(s / 3600)}. time`);

/** Lite merke ved navnet i lista: viser bare at stasjonen har webkamera. */
export function camMark(s) {
  if (!s.cameras?.length) return null;
  const m = el('span', 'cam-mark', null, camIcon());
  m.title = s.cameras.length > 1 ? `${s.cameras.length} webkameraer` : 'Webkamera';
  return m;
}

function creditLine(c) {
  if (!c.credit) return null;
  const p = el('span', 'cam-credit');
  if (c.credit_url) {
    const a = el('a', null, c.credit);
    a.href = c.credit_url; a.rel = 'noopener noreferrer'; a.target = '_blank';
    p.append('Foto: ', a);
  } else p.append(`Foto: ${c.credit}`);
  return p;
}

function sourceLink(c, label) {
  if (!c.page_url) return null;
  const a = el('a', 'cam-link', null, el('span', null, label), el('span', 'cam-ext', '↗'));
  a.href = c.page_url; a.rel = 'noopener noreferrer'; a.target = '_blank';
  return a;
}

/**
 * Siste bilde gjennom tjenesten. Hentes med fetch, så tidspunktet fra kilden (Last-Modified) kan vises, og vises fra
 * en blob-adresse (CSP img-src blob:). Feiler det, står lenken til kilden igjen.
 */
function loadImage(c, fig, when) {
  const img = el('img', 'cam-img');
  img.alt = `Siste bilde fra webkameraet ${c.name}`;
  img.decoding = 'async';
  fig.prepend(el('div', 'cam-frame loading', null, img));
  fetch(c.image, { credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw new Error(String(r.status));
    const lm = Date.parse(r.headers.get('Last-Modified') || '');
    const url = URL.createObjectURL(await r.blob());
    img.addEventListener('load', () => { img.parentElement.classList.remove('loading'); }, { once: true });
    img.src = url;
    // Adressen frigjøres når arket eller siden lukkes
    fig.dataset.blob = url;
    if (Number.isFinite(lm)) when.textContent = `Bilde fra kl. ${clock(lm)} (${ageText(new Date(lm).toISOString()) === 'nå' ? 'nå nettopp' : ageText(new Date(lm).toISOString()) + ' siden'})`;
  }).catch(() => {
    img.parentElement.classList.remove('loading');
    img.parentElement.classList.add('failed');
    img.parentElement.replaceChildren(el('p', 'cam-fail', 'Fikk ikke hentet bildet nå.'));
  });
}

/** Ett kamera: bildet eller lenken, navnet, alder og takt, kreditering. */
function cameraFigure(c) {
  const fig = el('figure', `cam cam-m-${c.mode}`);
  const when = el('span', 'cam-when', every(c.refresh_s) ? `Oppdateres ${every(c.refresh_s)}` : null);
  const cap = el('figcaption', null, null, el('strong', 'cam-name', c.name), when);
  if (c.mode === 'image' && c.image) {
    fig.append(cap);
    loadImage(c, fig, when);
    const meta = el('p', 'cam-meta', null, creditLine(c), sourceLink(c, 'Kilden'));
    if (meta.childNodes.length) fig.append(meta);
  } else {
    // Bare lenke: hele raden åpner bildet hos kilden i en ny fane
    const row = el(c.page_url ? 'a' : 'div', 'cam-row', null, camIcon('cam-ico big'),
      el('span', 'cam-row-t', null, el('strong', 'cam-name', c.name), when), el('span', 'cam-ext', '↗'));
    if (c.page_url) { row.href = c.page_url; row.rel = 'noopener noreferrer'; row.target = '_blank'; }
    fig.append(row);
  }
  return fig;
}

const freeBlobs = (root) => root.querySelectorAll('[data-blob]').forEach((f) => URL.revokeObjectURL(f.dataset.blob));

/** Arket med alle kameraene for en stasjon. Lukkes med krysset, Escape eller trykk utenfor. */
export function openCameras(s, placeName = null) {
  if (!s.cameras?.length) return;
  const dlg = el('dialog', 'cam-dialog');
  dlg.setAttribute('aria-label', `Webkamera, ${placeName || s.name}`);
  const close = el('button', 'cam-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', 'Lukk');
  close.addEventListener('click', () => dlg.close());
  const head = el('div', 'cam-head', null, el('h2', null, null, camIcon(), el('span', null, placeName || s.name)), close);
  const list = el('div', 'cam-list', null, ...s.cameras.map(cameraFigure));
  const linkOnly = s.cameras.every((c) => c.mode !== 'image');
  dlg.append(head, list);
  const near = el('p', 'cam-near-p');
  dlg.append(near);
  nearbyLink(s, near, { onEmpty: () => near.remove() });
  const credits = [...new Set(s.cameras.filter((c) => c.mode !== 'image').map((c) => c.credit).filter(Boolean))];
  if (linkOnly) dlg.append(el('p', 'cam-note', [credits.length ? `Foto: ${credits.join(', ')}` : null, 'Bildene vises hos kilden og åpnes i en ny fane.'].filter(Boolean).join(' · ')));
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { freeBlobs(dlg); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  close.focus();
  return dlg;
}

/** Knappen i kortet (også i arket på kartet), ved stjerna. */
export function camButton(s) {
  if (!s.cameras?.length) return null;
  const b = el('button', 'cam-btn', null, camIcon());
  b.type = 'button';
  b.setAttribute('aria-label', s.cameras.length > 1 ? `Vis ${s.cameras.length} webkameraer ved ${s.name}` : `Vis webkamera ved ${s.name}`);
  b.title = 'Webkamera';
  b.setAttribute('aria-haspopup', 'dialog');
  b.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); openCameras(s, s.placeName); });
  return b;
}

/** På stasjonssiden: kameraene som miniatyrer (bilder) eller lenker, under kortet. */
export function cameraStrip(s) {
  if (!s.cameras?.length) {
    // Uten egne kameraer: bare lenken til kamerakartet, når det er satt opp
    const box = el('p', 'cam-strip cam-only-near');
    nearbyLink(s, box, { onEmpty: () => box.remove() });
    return box;
  }
  const box = el('section', 'cam-strip');
  box.setAttribute('aria-label', 'Webkamera');
  box.append(el('h2', 'cam-strip-h', null, camIcon(), el('span', null, s.cameras.length > 1 ? 'Webkameraer' : 'Webkamera')));
  const grid = el('div', 'cam-grid');
  for (const c of s.cameras) {
    if (c.mode === 'image' && c.image) {
      const b = el('button', 'cam-thumb');
      b.type = 'button';
      b.setAttribute('aria-label', `Vis større bilde fra ${c.name}`);
      const fig = el('figure', 'cam cam-m-image');
      const when = el('span', 'cam-when');
      fig.append(el('figcaption', null, null, el('strong', 'cam-name', c.name), when));
      loadImage(c, fig, when);
      b.append(fig);
      b.addEventListener('click', () => openCameras({ ...s, cameras: [c] }, `${s.placeName || s.name} · ${c.name}`));
      grid.append(b);
    } else if (c.page_url) {
      const a = sourceLink(c, c.name);
      a.prepend(camIcon());
      grid.append(a);
    }
  }
  box.append(grid);
  const near = el('p', 'cam-near-row');
  box.append(near);
  nearbyLink(s, near, { onEmpty: () => near.remove() });
  const credits = [...new Set(s.cameras.map((c) => c.credit).filter(Boolean))];
  const linkOnly = s.cameras.every((c) => c.mode !== 'image');
  box.append(el('p', 'cam-note', [credits.length ? `Foto: ${credits.join(', ')}` : null,
    linkOnly ? 'Bildene vises hos kilden' : null, every(s.cameras[0].refresh_s) ? `oppdateres ${every(s.cameras[0].refresh_s)}` : null].filter(Boolean).join(' · ') + '.'));
  return box;
}
