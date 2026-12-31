// Webkameraene ved stasjonene (station.cameras fra API-et, src/cameras.js). Diskret, men rett i siden:
// - En kameraknapp ved stjerna på raden og i kortet. Med mus vises en forhåndsvisning ved peking; et klikk eller trykk
//   åpner bildene rett under raden: ett om gangen med knapper for retningene når det er smalt, alle side om side når
//   det er plass. Aldri vannrett rulling. Et nytt trykk lukker.
// - Stasjonssiden har bildene åpne under kortet. Trykk på et bilde åpner det stort.
// - Bildene lastes først når de vises, bare fra egen opprinnelse, og holdes bare i minnet på siden en kort stund.
// - Kameraer som ikke viser bilder hos oss, er en lenke til kilden.
// - Kameraer med lagring har en tidslinje i det store bildet: spol, bla eller spill av bildene de siste timene.

import { el, svgEl, ageText, clock } from './lib.js';

/** Kameraikonet (strektegning, følger tekstfargen). */
export function camIcon(cls = 'cam-ico') {
  const svg = svgEl('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M4 8.5h3l1.6-2.2h6.8L17 8.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z' }),
    svgEl('circle', { cx: 12, cy: 13.4, r: 3.4 }));
  return svg;
}

const every = (s) => (s == null ? null : s < 90 ? `hvert ${Math.round(s)}. sekund` : s < 5400 ? `om lag hvert ${Math.round(s / 60)}. minutt` : `om lag hver ${Math.round(s / 3600)}. time`);
const hasImage = (c) => c.mode === 'image' && !!c.image;
/**
 * Adressene fra API-et begynner med /api/. Siden kan ligge under en sti (som /vaeret/), så de hentes fra mappen denne
 * fila ligger i. Da virker de også når visningen er lastet fra en annen side, som «I dag» på den samlede siden.
 */
// Fra roten relativt (som før), ellers mappen modulen ligger i (som /vaeret/ når skallet laster den)
const HERE = new URL('./', import.meta.url).pathname;
const BASE = HERE === '/' ? '' : HERE;
export const apiPath = (u) => (typeof u === 'string' && /^\/api\//.test(u) ? `${BASE}${u.slice(1)}` : u);

// Lenken til kamerakartet rundt stasjonen (GET /api/v1/camera-map), hentet én gang når den trengs
let mapInfo = null;
const cameraMapInfo = () => (mapInfo ??= fetch(`${BASE}api/v1/camera-map`, { credentials: 'same-origin' })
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

// Bildene i minnet: id → { p (løfte om { url (blob), lm }), at }. Brukes igjen i to minutter, så oppdateringen av lista
// hvert minutt ikke henter dem på nytt. Høyst 24; de eldste frigjøres.
const IMG_MS = 2 * 60e3, MAX_IMG = 24;
const imgs = new Map();
const free = (e) => e?.p.then((o) => URL.revokeObjectURL(o.url)).catch(() => {});
function imageFor(c) {
  const hit = imgs.get(c.id);
  if (hit && Date.now() - hit.at < IMG_MS) return hit.p;
  const p = fetch(apiPath(c.image), { credentials: 'same-origin' }).then(async (r) => {
    if (!r.ok) throw new Error(String(r.status));
    const lm = Date.parse(r.headers.get('Last-Modified') || '');
    // X-Camera-Stale: kilden svarte ikke, og dette er siste lagrede bilde (src/cameras.js)
    return { url: URL.createObjectURL(await r.blob()), lm: Number.isFinite(lm) ? lm : null, stale: r.headers.get('X-Camera-Stale') === '1' };
  });
  // Det gamle bildet frigjøres først når det nye er klart, så et bilde som vises, ikke blir borte
  if (hit) p.then(() => free(hit), () => {});
  imgs.delete(c.id);
  imgs.set(c.id, { p, at: Date.now() });
  p.catch(() => { if (imgs.get(c.id)?.p === p) imgs.delete(c.id); });
  while (imgs.size > MAX_IMG) { const [k, v] = imgs.entries().next().value; imgs.delete(k); free(v); }
  return p;
}

/** «I nærheten · 4,7 km» når kameraet hører til et annet sted enn stasjonen (near_m fra API-et), ellers null. */
export function nearText(c) {
  if (!Number.isFinite(c?.near_m)) return null;
  const km = c.near_m / 1000;
  return `I nærheten · ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`;
}
const nearTag = (c) => (nearText(c) ? el('span', 'cam-near-tag', nearText(c)) : null);

const whenText = (lm) => {
  if (lm == null) return null;
  const a = ageText(new Date(lm).toISOString());
  return `kl. ${clock(lm)} (${a === 'nå' ? 'nå nettopp' : a + ' siden'})`;
};

/** Rammen med bildet. Tiden fra kilden skrives i when når bildet er hentet. */
function frame(c, when) {
  const img = el('img', 'cam-img');
  img.alt = `Siste bilde fra webkameraet ${c.name}`;
  img.decoding = 'async';
  const box = el('div', 'cam-frame loading', null, img);
  imageFor(c).then((o) => {
    img.addEventListener('load', () => box.classList.remove('loading'), { once: true });
    img.src = o.url;
    if (when && o.lm != null) when.textContent = whenText(o.lm) + (o.stale ? ' · eldre bilde, kameraet svarer ikke nå' : '');
    box.classList.toggle('stale', !!o.stale);
  }).catch((e) => {
    box.classList.remove('loading'); box.classList.add('failed');
    // 404: kameraet finnes ikke (lenger) for deg. Ellers svarte ikke kameraet.
    box.replaceChildren(el('p', 'cam-fail', e?.message === '423' ? 'Bildehenting er på pause.' :
      e?.message === '404' ? 'Fant ikke kameraet.' : 'Kameraet svarte ikke med et bilde nå. Prøv igjen om litt.'));
  });
  return box;
}

function linkRow(c) {
  const when = el('span', 'cam-when', every(c.refresh_s) ? `Oppdateres ${every(c.refresh_s)}` : null);
  const row = el(c.page_url ? 'a' : 'div', 'cam-row', null, camIcon('cam-ico big'),
    el('span', 'cam-row-t', null, el('strong', 'cam-name', c.name), nearTag(c), when), el('span', 'cam-ext', '↗'));
  if (c.page_url) { row.href = c.page_url; row.rel = 'noopener noreferrer'; row.target = '_blank'; }
  return row;
}

/** «Foto: …» med lenke til hver kilde, og en merknad når bildene bare vises hos kilden. */
function creditLine(cams) {
  const credits = new Map();
  for (const c of cams) if (c.credit && !credits.has(c.credit)) credits.set(c.credit, c.credit_url || c.page_url || null);
  const p = el('p', 'cam-note');
  let first = true;
  for (const [name, url] of credits) {
    p.append(first ? 'Foto: ' : ', ');
    first = false;
    if (url) { const a = el('a', null, name); a.href = url; a.rel = 'noopener noreferrer'; a.target = '_blank'; p.append(a); } else p.append(name);
  }
  if (cams.every((c) => !hasImage(c))) p.append(first ? '' : ' · ', 'Bildene vises hos kilden og åpnes i en ny fane.');
  return p.childNodes.length ? p : null;
}

/** Bildet stort i et ark (fra et trykk på bildet). Lukkes med krysset, Escape eller trykk utenfor. Har stedet flere
 * kameraer med bilde, byttes de med knappene over bildet, og tidspunktet i tidslinja beholdes. s.notice vises over
 * bildet, og s.retry(index) åpner på nytt når et kamera mangler opplysningene fra Været (cam.partial). */
export function openBig(s, c) {
  const dlg = el('dialog', 'cam-dialog');
  const close = el('button', 'cam-close', '×');
  close.type = 'button'; close.setAttribute('aria-label', 'Lukk');
  close.addEventListener('click', () => dlg.close());
  const cams = (s.cameras || []).filter(hasImage);
  const list = el('div', 'cam-list');
  const foot = el('div', 'cam-foot pad');
  let stop = null;
  const render = (cam, at = null) => {
    stop?.();
    dlg.setAttribute('aria-label', `Webkamera ${cam.name}`);
    const when = el('span', 'cam-when');
    const fig = el('figure', 'cam', null, frame(cam, when), el('figcaption', null, null, el('strong', 'cam-name', cam.name), nearTag(cam), when));
    list.replaceChildren(fig);
    stop = cam.shots ? timeline(cam, fig, when, list, { at }) : null;
    const src = cam.page_url ? el('a', 'cam-near', null, el('span', null, 'Kilden'), el('span', 'cam-ext', '↗')) : null;
    if (src) { src.href = cam.page_url; src.rel = 'noopener noreferrer'; src.target = '_blank'; }
    // Uten opplysningene fra Været (s.retry) vet vi ikke om bildet kan deles eller hvem som skal krediteres
    const later = cam.partial && s.retry ? el('p', 'cam-note quiet', null, 'Deling og kreditering er ikke tilgjengelig akkurat nå. ') : null;
    if (later) {
      const b = el('button', 'cam-retry', 'Prøv igjen');
      b.type = 'button';
      b.addEventListener('click', () => { const i = (s.cameras || []).indexOf(cam); dlg.close(); s.retry(i); });
      later.append(b);
    }
    foot.replaceChildren(...[creditLine([cam]), src, cam.share ? shareBox(s, cam, fig, () => stop) : null, later].filter(Boolean));
  };
  let sw = null;
  if (cams.length > 1) {
    sw = el('div', 'cam-switch');
    sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'Bytt kamera');
    const btns = shortNames(cams.map((x) => x.name)).map((n, i) => {
      const b = el('button', 'cam-switch-btn', null, camIcon(), el('span', null, n));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(cams[i] === c));
      b.addEventListener('click', () => {
        if (b.getAttribute('aria-pressed') === 'true') return;
        btns.forEach((x, j) => x.setAttribute('aria-pressed', String(j === i)));
        const all = (s.cameras || []);
        chosen.set(s.id, all.indexOf(cams[i]));
        render(cams[i], stop?.at?.() ?? null);
      });
      return b;
    });
    sw.append(...btns);
  }
  render(c);
  dlg.append(el('div', 'cam-head', null, el('h2', null, null, camIcon(), el('span', null, s.placeName || s.name)), close),
    ...(s.notice ? [el('p', 'cam-note pad', s.notice)] : []), ...(sw ? [sw] : []), list, foot);
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { stop?.(); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  close.focus();
}

// --- Del bilde (bare kameraer med share i API-et): kopier, del og last ned, og GIF av tidslinja (public/snap.js) ---
const GIF_MAX = 36;
/** Bildet med tid og kreditering rundt, som lerret. src er en blob-adresse eller bildet som vises. */
// Tiden i bildet er fast (dato og klokkeslett), fordi «7 min siden» blir feil hos den som får bildet senere
const fixedTime = (ms) => (ms == null ? '' : new Date(ms).toLocaleString('nb-NO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', ' kl.'));
async function camCanvas(s, cam, src, at, { maxW = 1600, scale = 1 } = {}) {
  const snap = await import('./snap.js');
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = Math.min(maxW, img.naturalWidth), h = Math.round((img.naturalHeight * w) / img.naturalWidth);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(img, 0, 0, w, h);
  return snap.framed(cv, {
    title: `${s.placeName || s.name} · ${cam.name}`,
    sub: fixedTime(at),
    credit: cam.credit ? `Foto: ${cam.credit}` : '',
    scale: scale * Math.max(1, w / 800),
  });
}
/** Knappen «Del bilde» under det store bildet, med panelet for kopi, deling, nedlasting og GIF. */
/** Samme ikon som «Del bilde» på kartet, termikksiden og Flyvær, så knappen ser lik ut overalt. */
export function snapIcon() {
  const svg = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M4 8h3l2-3h6l2 3h3v11H4z' }), svgEl('circle', { cx: 12, cy: 13, r: 3.5 }));
  return svg;
}
function shareBox(s, cam, fig, tl) {
  const box = el('div', 'cam-share');
  const open = el('button', 'chip-btn snap-btn cam-share-btn', null, snapIcon(), el('span', null, 'Del bilde'));
  open.type = 'button';
  open.setAttribute('aria-expanded', 'false');
  const panel = el('div', 'snap-inline cam-share-panel', null, el('p', 'snap-status'), el('div', 'snap-acts'),
    el('p', 'quiet', 'Kopier legger bildet på utklippstavlen uten å lagre det, så du kan lime det inn i en chat. GIF kan ikke kopieres: bruk «Del …» eller last den ned.'));
  panel.hidden = true;
  panel.querySelector('.snap-status').setAttribute('role', 'status');
  box.append(open, panel);
  open.addEventListener('click', async () => {
    const show = panel.hidden;
    panel.hidden = !show;
    open.setAttribute('aria-expanded', String(show));
    if (!show) return;
    const snap = await import('./snap.js');
    const img = fig.querySelector('img.cam-img');
    const t = tl()?.shots ? tl() : null;
    snap.sharePanel(panel, {
      what: `webkamera-${cam.id}`, title: `${cam.name}`,
      gifLabel: 'Lag GIF av perioden',
      make: async () => {
        const at = t?.at?.() ?? tl()?.at?.() ?? (await imageFor(cam).catch(() => null))?.lm ?? null;
        return snap.pngBlob(await camCanvas(s, cam, img.src, at));
      },
      makeGif: t && t.shots().length > 1 ? async (progress) => {
        const all = t.shots();
        // Høyst GIF_MAX bilder, jevnt fordelt over perioden, så fila holder seg liten nok til en chat
        const n = Math.min(GIF_MAX, all.length);
        const pick = [...new Set(Array.from({ length: n }, (_, i) => Math.round((i * (all.length - 1)) / Math.max(1, n - 1))))].map((i) => all[i]);
        const frames = [];
        for (const [i, x] of pick.entries()) {
          progress(i + 1, pick.length);
          const u = await t.load(x);
          if (!u) continue;
          frames.push(await camCanvas(s, cam, u, Date.parse(x.at), { maxW: 640 }));
        }
        if (!frames.length) throw new Error('fikk ikke hentet bildene');
        return snap.gifBlob(frames, { delay: 400, last: 1500 });
      } : null,
    }).run('png');
  });
  return box;
}

// Tidslinja i det store bildet (kameraer med lagring, c.shots): en glidebryter fra det eldste bildet til nå, knapper for
// forrige og neste, og avspilling. Bildene hentes når de vises, holdes bare mens arket er åpent, og frigjøres når det
// lukkes. Returnerer en funksjon som rydder opp.
/** Når et bilde i tidslinja er tatt: «kl. 14:30», «i går kl. 14:30» eller «24.12. kl. 14:30». */
export function shotTime(at, now = Date.now()) {
  const d = new Date(at), day = (x) => new Date(x).toDateString();
  if (day(at) === day(now)) return `kl. ${clock(at)}`;
  if (day(at) === day(now - 86400e3)) return `i går kl. ${clock(at)}`;
  return `${d.getDate()}.${d.getMonth() + 1}. kl. ${clock(at)}`;
}

function timeline(c, fig, when, host, { at: wantAt = null } = {}) {
  const img = fig.querySelector('img');
  const range = el('input', 'cam-range');
  range.type = 'range'; range.min = '0'; range.max = '0'; range.value = '0'; range.disabled = true;
  range.setAttribute('aria-label', `Tidslinje for ${c.name}`);
  const label = el('span', 'cam-tl-when', 'Henter tidslinja …');
  const btn = (t, aria) => { const b = el('button', 'cam-tl-btn', t); b.type = 'button'; b.setAttribute('aria-label', aria); b.disabled = true; return b; };
  const prev = btn('‹', 'Forrige bilde'), next = btn('›', 'Neste bilde'), play = btn('▶', 'Spill av');
  const bar = el('div', 'cam-tl', null, prev, range, next, play, label);
  host.append(bar);
  let shots = [], cur = -1, timer = 0, alive = true, live = img.src, liveWhen = null;
  const got = new Map();
  const load = (i) => {
    const key = shots[i].image;
    // Høyst 40 bilder i minnet; de som ble hentet først, frigjøres (ikke det som vises)
    while (!got.has(key) && got.size >= 40) {
      const [k, p] = got.entries().next().value;
      got.delete(k);
      p.then((u) => { if (u && img.src !== u) URL.revokeObjectURL(u); });
    }
    if (!got.has(key)) {
      got.set(key, fetch(apiPath(key), { credentials: 'same-origin' })
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
        .then((b) => URL.createObjectURL(b)).catch(() => { got.delete(key); return null; }));
    }
    return got.get(key);
  };
  const last = () => shots.length; // siste plass er bildet nå
  const frameBox = img.closest('.cam-frame');
  const show = async (i) => {
    i = Math.max(0, Math.min(last(), i));
    cur = i; range.value = String(i);
    prev.disabled = i <= 0; next.disabled = i >= last();
    if (i === last()) {
      if (!live) live = img.src;
      if (live) img.src = live;
      if (liveWhen != null) when.textContent = liveWhen;
      img.alt = `Siste bilde fra webkameraet ${c.name}`;
      frameBox?.classList.remove('stale');
      label.textContent = 'Nå';
      range.setAttribute('aria-valuetext', 'Nå');
      return true;
    }
    const t = shotTime(Date.parse(shots[i].at));
    // Glidebryteren viser hvor man er på vei; bildet, tiden og teksten byttes samlet når bildet er klart
    range.setAttribute('aria-valuetext', t);
    label.textContent = `${t} …`;
    if (i + 1 < last()) load(i + 1);
    const u = await load(i);
    if (!alive || cur !== i) return false;
    if (!u) {
      label.textContent = `${t}: fikk ikke hentet bildet`;
      frameBox?.classList.add('stale');
      return false;
    }
    if (!live) live = img.src;
    if (liveWhen == null) liveWhen = when.textContent;
    img.src = u; img.alt = `Bilde fra webkameraet ${c.name} ${t}`; when.textContent = t; label.textContent = t;
    frameBox?.classList.remove('stale');
    return true;
  };
  const halt = () => { clearTimeout(timer); timer = 0; play.textContent = '▶'; play.setAttribute('aria-label', 'Spill av'); };
  const step = async () => {
    if (!alive) return;
    if (cur >= last()) { halt(); return; }
    await show(cur + 1);
    if (timer) timer = setTimeout(step, 450);
  };
  play.addEventListener('click', () => {
    if (timer) { halt(); return; }
    play.textContent = '❚❚'; play.setAttribute('aria-label', 'Stopp');
    if (cur >= last()) cur = -1; // fra starten igjen
    timer = setTimeout(step, 0);
  });
  prev.addEventListener('click', () => { halt(); show(cur - 1); });
  next.addEventListener('click', () => { halt(); show(cur + 1); });
  range.addEventListener('input', () => { halt(); show(Number(range.value)); });
  fetch(apiPath(c.shots), { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!alive) return;
    const all = Array.isArray(d?.shots) ? d.shots : [];
    if (!all.length) { label.textContent = 'Ingen bilder lagret ennå'; return; }
    // Perioden: siste døgn som standard, og lengre når kameraet har det (7 og 30 dager)
    const period = (h) => {
      halt();
      const from = Date.now() - h * 3600e3;
      shots = all.filter((x) => Date.parse(x.at) >= from);
      range.max = String(last()); range.disabled = !shots.length; play.disabled = !shots.length;
      for (const b of chips.children) b.setAttribute('aria-pressed', String(Number(b.dataset.h) === h));
      bar.title = `Bildene ${h <= 24 ? 'det siste døgnet' : `de siste ${Math.round(h / 24)} dagene`}`;
      show(last());
    };
    const oldest = (Date.now() - Date.parse(all[0].at)) / 3600e3;
    const opts = [[24, '24 t'], [168, '7 d'], [720, '30 d']].filter(([h], i) => h <= d.archive_h && (i === 0 || oldest > [24, 168][i - 1]));
    const chips = el('div', 'seg cam-tl-chips');
    if (opts.length > 1) {
      for (const [h, t] of opts) {
        const b = el('button', 'cam-tl-chip', t); // knapperaden .seg fra fellespakken, som tidsrommet på stasjonssiden
        b.type = 'button'; b.dataset.h = String(h);
        b.addEventListener('click', () => period(h));
        chips.append(b);
      }
      chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Periode');
      bar.after(chips);
    }
    if (wantAt == null) { period(24); return; }
    // Fra et annet kamera: samme tidspunkt, i den korteste perioden som har det, og bildet nærmest i tid
    const ago = (Date.now() - wantAt) / 3600e3;
    period((opts.find(([h]) => h >= ago) || opts[opts.length - 1] || [24])[0]);
    let best = 0;
    shots.forEach((x, i) => { if (Math.abs(Date.parse(x.at) - wantAt) < Math.abs(Date.parse(shots[best].at) - wantAt)) best = i; });
    if (shots.length) show(best);
  }).catch(() => { if (alive) label.textContent = 'Fikk ikke hentet tidslinja'; });
  const stop = () => { alive = false; halt(); for (const p of got.values()) p.then((u) => u && URL.revokeObjectURL(u)); };
  // Tidspunktet som vises, eller null for bildet nå (brukes når kameraet byttes)
  stop.at = () => (cur >= 0 && cur < last() ? Date.parse(shots[cur].at) : null);
  // Bildene i perioden som vises (til GIF-en), og henting av ett av dem som blob-adresse
  stop.shots = () => shots.slice();
  stop.load = (x) => { const i = shots.indexOf(x); return i < 0 ? Promise.resolve(null) : load(i); };
  return stop;
}

/** Bildene ved en stasjon, uten vannrett rulling. Brukes under raden, i kortet og på stasjonssiden. */
export function camStrip(s, { big = false } = {}) {
  if (!s.cameras?.length) return null;
  const box = el('div', `cam-inline${big ? ' big' : ''}`);
  box.addEventListener('click', (e) => e.stopPropagation());
  // Smalt: ett bilde om gangen i full bredde, og knapper for de andre retningene under. Bredt (CSS, @container): alle
  // ved siden av hverandre. Aldri vannrett rulling.
  const track = el('div', 'cam-track');
  const items = [];
  for (const c of s.cameras) {
    let item;
    if (hasImage(c)) {
      const when = el('span', 'cam-when');
      item = el('button', 'cam-shot', null, frame(c, when), el('span', 'cam-cap', null, el('strong', 'cam-name', c.name), nearTag(c), when));
      item.type = 'button';
      item.setAttribute('aria-label', c.shots ? `Vis større bilde og tidslinje fra ${c.name}` : `Vis større bilde fra ${c.name}`);
      if (c.shots) item.querySelector('.cam-frame')?.append(el('span', 'cam-tl-tag', `◷ ${c.archive_h >= 48 ? `${Math.round(c.archive_h / 24)} d` : `${c.archive_h} t`}`));
      item.addEventListener('click', () => openBig(s, c));
    } else item = linkRow(c);
    items.push(item);
    track.append(item);
  }
  const pickIdx = Math.min(chosen.get(s.id) ?? 0, items.length - 1);
  items[pickIdx].classList.add('on');
  box.append(track);
  if (items.length > 1) {
    const names = shortNames(s.cameras.map((c) => c.name));
    const pick = el('div', 'cam-pick');
    pick.setAttribute('role', 'group');
    pick.setAttribute('aria-label', 'Velg kamera');
    const btns = names.map((n, i) => {
      const b = el('button', 'cam-pick-btn', null, camIcon(), el('span', null, n));
      b.type = 'button';
      b.setAttribute('aria-pressed', String(i === pickIdx));
      b.addEventListener('click', () => {
        chosen.set(s.id, i);
        items.forEach((x, j) => x.classList.toggle('on', j === i));
        btns.forEach((x, j) => x.setAttribute('aria-pressed', String(j === i)));
      });
      return b;
    });
    pick.append(...btns);
    box.append(pick);
  }
  const foot = el('div', 'cam-foot', null, creditLine(s.cameras));
  box.append(foot);
  nearbyLink(s, foot);
  return box;
}

// Valgt kamera per stasjon, så oppdateringen hvert minutt ikke bytter tilbake
const chosen = new Map();

/** Kortere navn på knappene: felles ord foran alle navnene tas bort («Sted mot nord», «Sted mot sør» → «mot nord»). */
export function shortNames(names) {
  if (names.length < 2) return names;
  const words = names.map((n) => n.split(' '));
  let k = 0;
  while (words.every((w) => w.length > k + 1 && w[k] === words[0][k])) k++;
  return words.map((w) => { const t = w.slice(k).join(' '); return t.charAt(0).toUpperCase() + t.slice(1); });
}

// Stasjonene der bildene er åpnet under raden eller i kortet. Huskes mens siden er åpen, så oppdateringen hvert
// minutt ikke lukker dem.
const open = new Set();
export const camOpen = (s) => open.has(s.id);

// Forhåndsvisningen ved peking (bare mus): første bilde og navnene på de andre, ved knappen. Ingen lenker inni.
let pop = null, popTimer = 0;
function hidePop() { clearTimeout(popTimer); pop?.remove(); pop = null; }
function showPop(btn, s) {
  hidePop();
  if (!btn.isConnected) return;
  pop = el('div', 'cam-pop');
  pop.setAttribute('role', 'tooltip');
  const img = s.cameras.find(hasImage);
  if (img) {
    const when = el('span', 'cam-when');
    pop.append(frame(img, when), el('p', 'cam-cap', null, el('strong', 'cam-name', img.name), nearTag(img), when));
  }
  const rest = s.cameras.filter((c) => c !== img);
  if (rest.length) pop.append(el('p', 'cam-pop-more', `${img ? 'Også: ' : ''}${rest.map((c) => c.name).join(', ')}${img ? '' : ' (hos kilden)'}`));
  pop.append(el('p', 'cam-pop-hint', camOpen(s) ? 'Klikk for å lukke' : 'Klikk for å vise alle her'));
  document.body.append(pop);
  const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w));
  const top = r.bottom + 8 + h < innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
  pop.style.setProperty('--cam-x', `${Math.round(left)}px`);
  pop.style.setProperty('--cam-y', `${Math.round(top)}px`);
}

/** Kameraknappen ved stjerna. host er raden eller kortet: bildene legges inn sist i den når de åpnes. */
export function camButton(s, host) {
  if (!s.cameras?.length) return null;
  const b = el('button', 'cam-btn', null, camIcon(), s.cameras.length > 1 ? el('span', 'cam-n', String(s.cameras.length)) : null);
  b.type = 'button';
  b.setAttribute('aria-label', s.cameras.length > 1 ? `Webkameraer ved ${s.name} (${s.cameras.length})` : `Webkamera ved ${s.name}`);
  b.setAttribute('aria-expanded', String(camOpen(s)));
  b.addEventListener('click', (e) => {
    e.stopPropagation(); e.preventDefault(); hidePop();
    const on = !camOpen(s);
    if (on) open.add(s.id); else open.delete(s.id);
    b.setAttribute('aria-expanded', String(on));
    host.querySelector(':scope > .cam-inline')?.remove();
    if (on) host.append(camStrip(s));
  });
  b.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse') return;
    clearTimeout(popTimer);
    popTimer = setTimeout(() => showPop(b, s), 200);
  });
  b.addEventListener('pointerleave', () => { clearTimeout(popTimer); popTimer = setTimeout(hidePop, 100); });
  b.addEventListener('blur', hidePop);
  return b;
}

/** Legger inn bildene igjen når raden eller kortet tegnes på nytt og de var åpne. */
export function camRestore(s, host) {
  if (camOpen(s) && s.cameras?.length) host.append(camStrip(s));
}

/** Stasjonssiden: overskrift og bildene åpne. Uten egne kameraer bare lenken til kamerakartet, når den finnes. */
export function cameraStrip(s) {
  if (!s.cameras?.length) {
    const box = el('p', 'cam-strip cam-only-near');
    nearbyLink(s, box, { onEmpty: () => box.remove() });
    return box;
  }
  const box = el('section', 'cam-strip');
  box.setAttribute('aria-label', 'Webkamera');
  box.append(el('h2', 'cam-strip-h', null, camIcon(), el('span', null, `${s.cameras.length > 1 ? 'Webkameraer' : 'Webkamera'}${s.cameras.every((c) => c.near_m) ? ' i nærheten' : ''}`)), camStrip(s, { big: true }));
  return box;
}
