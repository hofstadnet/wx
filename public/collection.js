// Bare eieren: slå henting av og på, samlet per leverandør eller for én stasjon, ett kamera eller én henting.
// Navnene på leverandørene kommer fra databasen (GET api/admin/collection). En pause endrer aldri tillatelsen
// (feeds.enabled), lagringstiden eller det som alt er lagret.
import { $, el, fmtTime, get, send } from './lib.js';
import { traceparent } from './trace.js';

const PAGE = 40;
const OWN = '';  // Egne stasjoner og kameraer uten leverandør i databasen

export function initCollection(refreshFeeds) {
  const field = (key) => $('#fetch-' + key);
  let data = { rows: [], stations: [], sources: [] }, delta = 0, busy = false;
  const open = new Set(), limit = new Map(), local = new Map();
  let first = true;
  const now = () => Math.floor(Date.now() / 1000) + delta;
  const paused = (r) => r.pause_until === -1 || r.pause_until > now();
  const pauseText = (r) => r.pause_until === -1 ? 'Av' : 'Av til ' + fmtTime(r.pause_until);
  const say = (text, image = null) => {
    field('msg').textContent = text;
    const preview = field('preview');
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.hidden = !image;
    if (image) { preview.src = URL.createObjectURL(image); preview.alt = text; } else preview.removeAttribute('src');
  };

  // Gruppene: én per leverandør, og én for egne stasjoner og kameraer uten leverandør.
  function groups() {
    const station = new Map(data.stations.map((s) => [s.id, s]));
    const src = new Map(data.sources.map((s) => [s.id, s]));
    const out = new Map();
    const group = (key, provider) => {
      if (!out.has(key)) {
        const s = src.get(key);
        out.set(key, { key, label: key === OWN ? 'Egne stasjoner og kameraer' : s?.label || provider || key,
          local: key === OWN || !!s?.local, sort: key === OWN ? -1 : s?.sort ?? 99, feeds: [], cameras: [], stations: [] });
      }
      return out.get(key);
    };
    for (const s of data.stations) group(s.source || OWN).stations.push(s);
    for (const r of data.rows) {
      const key = r.source || station.get(r.station)?.source || OWN;
      group(key, r.provider)[r.kind].push(r);
    }
    // Egne kilder hører til stasjonen sin
    for (const g of out.values()) {
      g.shared = g.feeds.filter((f) => !station.has(f.station));
      for (const s of g.stations) s.feeds = g.feeds.filter((f) => f.station === s.id);
    }
    return [...out.values()].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, 'nb'));
  }

  // «2 stasjoner, 1 kamera og 3 hentinger»
  function count({ stations = 0, cameras = 0, feeds = 0 }) {
    const parts = [stations && stations + (stations === 1 ? ' stasjon' : ' stasjoner'),
      cameras && cameras + (cameras === 1 ? ' kamera' : ' kameraer'),
      feeds && feeds + (feeds === 1 ? ' henting' : ' hentinger')].filter(Boolean);
    return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' og ' + parts.at(-1) : parts[0] || 'ingenting';
  }

  // Det gruppebryteren gjelder: hentinger og kameraer med lov til å hente
  const fetches = (g) => [...g.feeds, ...g.cameras].filter((r) => r.enabled);
  const running = (list) => list.filter((r) => !paused(r));

  function toggle(on, label, onChange, small = false) {
    const b = el('button', 'sw' + (small ? ' sw-s' : ''));
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', String(on));
    b.setAttribute('aria-label', label);
    b.append(el('span', 'sw-knob'));
    b.onclick = () => onChange(!on);
    return b;
  }

  function nowButton(r, label = 'Hent nå') {
    const b = el('button', 'now', label);
    b.type = 'button';
    const wait = r.manual_at - now();
    b.disabled = !r.enabled || paused(r) || wait > 0;
    if (wait > 0 && r.enabled && !paused(r)) b.title = 'Vent ' + (wait < 60 ? wait + ' sek.' : Math.ceil(wait / 60) + ' min.');
    b.onclick = () => fetchNow(r);
    return b;
  }

  function status(r) {
    const info = [];
    if (!r.enabled) info.push('Ikke slått på i oppsettet');
    else if (paused(r)) info.push(pauseText(r));
    if (r.last_obs) info.push('Siste måling ' + fmtTime(r.last_obs));
    else if (r.last_at) info.push('Siste forsøk ' + fmtTime(r.last_at));
    if (r.fails) info.push(r.fails + ' feil på rad');
    return info.join(' · ');
  }

  function line(name, sub, warn, ...end) {
    const text = el('div', 'it-text', null, el('strong', null, name));
    if (sub) text.append(el('span', warn ? 'it-sub held' : 'it-sub', sub));
    return el('div', 'it', null, text, el('div', 'it-end', null, ...end.filter(Boolean)));
  }

  function feedLine(r, name) {
    return line(name, status(r), paused(r) || r.fails || !r.enabled, r.enabled ? nowButton(r) : null,
      r.enabled ? toggle(!paused(r), 'Hent ' + name, (on) => change([r], on, name), true) : null);
  }

  function stationItem(s, g) {
    const off = paused(s);
    const sub = [s.id, s.area, off ? pauseText(s) : null].filter(Boolean).join(' · ');
    const own = s.feeds.filter((f) => f.enabled);
    const wrap = el('div', 'it-wrap');
    wrap.append(line(s.name, sub, off, own.length === 1 ? nowButton(own[0]) : null,
      toggle(!off, 'Hent ' + s.name, (on) => change([{ ...s, kind: 'stations' }], on, s.name))));
    // Flere egne hentinger (for eksempel nå-verdier og timefil): hver for seg under stasjonen
    if (own.length > 1 || s.feeds.some((f) => paused(f) || !f.enabled)) {
      const sub = el('div', 'it-feeds');
      for (const f of s.feeds) sub.append(feedLine(f, f.id));
      wrap.append(sub);
    }
    if (!off && own.length === 1 && paused(own[0])) wrap.querySelector('.it-sub')?.append(' · Egen henting ' + pauseText(own[0]).toLowerCase());
    return wrap;
  }

  function cameraItem(c) {
    const name = c.name || c.id;
    if (!c.enabled) return line(name, [c.id, 'Ikke slått på i oppsettet'].join(' · '), true);
    return line(name, [c.id, c.sensor, status(c)].filter(Boolean).join(' · '), paused(c) || c.image_fails,
      nowButton(c), toggle(!paused(c), 'Hent bilder fra ' + name, (on) => change([c], on, name)));
  }

  // Navnet på et sted med flere stasjoner: det felles i navnene, uten det i parentes («Fjellet (Måler A)» → «Fjellet»)
  const placeName = (list) => (list.find((x) => x.kind === 'stations' || x.area)?.name || list[0].name || '').replace(/\s*\(.*\)\s*$/, '');

  function matches(g, q) {
    const hit = (...xs) => !q || xs.filter(Boolean).join(' ').toLowerCase().includes(q);
    return {
      cameras: g.cameras.filter((c) => hit(c.name, c.id, c.sensor)),
      stations: g.stations.filter((s) => hit(s.name, s.id, s.area)),
      shared: g.shared.filter((f) => hit(f.id, f.format, f.fetch_group)),
    };
  }

  function card(g) {
    const all = fetches(g), on = running(all), offStations = g.stations.filter(paused).length;
    const allOn = all.length > 0 && on.length === all.length;
    const meta = [g.stations.length && g.stations.length + (g.stations.length === 1 ? ' stasjon' : ' stasjoner'),
      g.cameras.length && g.cameras.length + (g.cameras.length === 1 ? ' kamera' : ' kameraer'),
      g.shared.length && g.shared.length + (g.shared.length === 1 ? ' felles henting' : ' felles hentinger')].filter(Boolean).join(' · ');
    const state = !all.length ? ['Ingen henting slått på', 'calm'] : !on.length ? [pauseText(soonest(all)), 'off']
      : on.length < all.length ? [`${on.length} av ${all.length} hentinger går`, 'part'] : ['Henter', 'on'];
    const head = el('div', 'src-head', null,
      el('div', 'src-title', null, el('h3', null, g.label), el('span', 'src-meta', meta)),
      el('div', 'src-ctl', null, el('span', 'hl-pill hl-pill-' + state[1], state[0]),
        all.length ? toggle(allOn, 'Hent alt fra ' + g.label, (v) => change(all, v, 'alt fra ' + g.label, g)) : null));
    const box = el('section', 'src-card' + (all.length && !on.length ? ' is-off' : ''), null, head);
    box.dataset.group = g.key;
    if (offStations) box.append(el('p', 'src-note held', `${offStations} ${offStations === 1 ? 'stasjon er' : 'stasjoner er'} slått av hver for seg.`));

    const q = (field('search').value.trim() || local.get(g.key) || '').toLowerCase();
    const m = matches(g, q);
    const total = m.cameras.length + m.stations.length + m.shared.length;
    if (field('search').value.trim() && !total) return null;
    const details = el('details', 'hl-list');
    details.open = open.has(g.key) || (first && g.local) || !!field('search').value.trim();
    details.ontoggle = () => { if (details.open) { open.add(g.key); fill(); } else open.delete(g.key); };
    const items = g.cameras.length + g.stations.length + g.shared.length;
    details.append(el('summary', null, 'Hver for seg (' + items + ')'));
    const body = el('div', 'src-body');
    details.append(body);
    box.append(details);
    function fill() {
      if (!details.open || body.childElementCount) return;
      if (items > 8) {
        const s = el('input', 'src-search');
        s.type = 'search';
        s.placeholder = 'Søk i ' + g.label;
        s.setAttribute('aria-label', 'Søk i ' + g.label);
        s.value = local.get(g.key) || '';
        s.oninput = () => { local.set(g.key, s.value); limit.delete(g.key); render(); $(`[data-group="${CSS.escape(g.key)}"] .src-search`)?.focus(); };
        body.append(s);
      }
      // Alle treff i kortet, også de «Vis flere» ikke har vist ennå, og de felles hentingene som står i kortet
      const hits = [...m.stations.map((s) => ({ ...s, kind: 'stations' })), ...m.cameras, ...m.shared.filter((f) => f.enabled)];
      if (hits.length > 1) {
        const what = q ? 'alle treff på «' + q + '» i ' + g.label : 'alt i ' + g.label + ' hver for seg';
        const bulk = (v) => change(hits, v, what, null, true);
        const a = el('button', null, 'Slå av alle treff'), b = el('button', null, 'Slå på alle treff');
        a.type = b.type = 'button';
        a.disabled = !hits.some((r) => !paused(r) && (r.kind === 'stations' || r.enabled));
        b.disabled = !hits.some(paused);
        a.onclick = () => bulk(false);
        b.onclick = () => bulk(true);
        const n = { stations: m.stations.length, cameras: m.cameras.length, feeds: m.shared.filter((f) => f.enabled).length };
        body.append(el('div', 'src-bulk', null, el('span', 'quiet', (q ? 'Treff: ' : 'Alle: ') + count(n)), a, b));
      }
      const placed = new Set();
      if (m.stations.length) {
        body.append(el('h4', null, 'Stasjoner'));
        const n = limit.get(g.key) || PAGE;
        // Steder med flere stasjoner eller kameraer får en egen bryter for alt på stedet
        const places = new Map();
        for (const s of m.stations.slice(0, n)) {
          const k = s.place || '#' + s.id;
          if (!places.has(k)) places.set(k, []);
          places.get(k).push(s);
        }
        for (const [k, list] of places) {
          const cams = k.startsWith('#') ? [] : m.cameras.filter((c) => c.place === k);
          // Bryteren gjelder alt på stedet i leverandøren, også det søket eller «Vis flere» skjuler
          const allSt = k.startsWith('#') ? list : g.stations.filter((s) => s.place === k);
          const allCams = k.startsWith('#') ? [] : g.cameras.filter((c) => c.place === k);
          if (allSt.length + allCams.length > 1) {
            const members = [...allSt.map((s) => ({ ...s, kind: 'stations' })), ...allCams.filter((c) => c.enabled)];
            const name = placeName(allSt);
            const allOn = members.every((r) => !paused(r));
            const hidden = allSt.length + allCams.length - list.length - cams.length;
            const place = el('div', 'hl-place', null, el('div', 'hl-place-head', null,
              el('strong', null, name), el('span', 'quiet', count({ stations: allSt.length, cameras: allCams.length }) + (hidden > 0 ? ` (${hidden} skjult av søket)` : '')),
              toggle(allOn, 'Hent alt på ' + name, (v) => change(members, v, 'alt på ' + name, null, true))));
            place.append(...list.map((s) => stationItem(s, g)), ...cams.map(cameraItem));
            for (const c of cams) placed.add(c);
            body.append(place);
          } else body.append(...list.map((s) => stationItem(s, g)));
        }
        if (m.stations.length > n) {
          const more = el('button', 'more', `Vis flere (${m.stations.length - n} til)`);
          more.type = 'button';
          more.onclick = () => { limit.set(g.key, n + PAGE); render(); };
          body.append(more);
        }
      }
      const cams = m.cameras.filter((c) => !placed.has(c));
      if (cams.length) {
        body.append(el('h4', null, 'Webkameraer'));
        body.append(...cams.map(cameraItem));
      }
      if (m.shared.length) {
        body.append(el('h4', null, 'Felles hentinger'));
        body.append(el('p', 'quiet', 'Én henting gir målinger for mange stasjoner. Slår du av én, stopper de stasjonene den gir.'));
        body.append(...m.shared.map((f) => feedLine(f, f.id + (f.fetch_group ? ' · ' + f.fetch_group : ''))));
      }
      if (!total) body.append(el('p', 'quiet', 'Ingen treff.'));
    }
    fill();
    return box;
  }

  const soonest = (list) => list.reduce((a, b) => (a.pause_until === -1 ? a : b.pause_until === -1 || b.pause_until > a.pause_until ? b : a));

  function render() {
    const gs = groups();
    const cards = gs.map(card).filter(Boolean);
    field('groups').replaceChildren(...cards);
    if (!cards.length) field('groups').append(el('p', 'quiet', 'Ingen treff.'));
    const all = gs.flatMap(fetches), on = running(all);
    const offSt = data.stations.filter(paused).length;
    field('summary').textContent = all.length
      ? `${on.length} av ${all.length} hentinger går${offSt ? ` · ${offSt} stasjoner slått av hver for seg` : ''}` : '';
    first = false;
  }

  function lock(on) {
    busy = on;
    field('groups').toggleAttribute('inert', on);
    field('groups').setAttribute('aria-busy', String(on));
    field('refresh').disabled = on;
  }
  async function reload() {
    data = await get('api/admin/collection');
    data.stations ||= [];
    data.sources ||= [];
    delta = data.at - Math.floor(Date.now() / 1000);
    render();
  }
  async function refresh() {
    if (busy) return;
    lock(true);
    try { await reload(); say(''); }
    catch { data = { rows: [], stations: [], sources: [] }; render(); say('Kunne ikke hente oversikten. Prøv å oppdatere.'); }
    finally { lock(false); }
  }

  async function fetchNow(row) {
    if (busy) return;
    const { kind, id } = row, name = row.name || row.id;
    if (row.station === '*' && !confirm('Hente nå for alle stasjonene i denne felles hentingen?')) return;
    lock(true);
    say('Henter ' + name + ' …');
    let message, image;
    try {
      const res = await fetch('api/admin/collection/now', {
        method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json', traceparent: traceparent() }, body: JSON.stringify({ kind, id }),
      });
      if (res.ok && res.headers.get('Content-Type')?.startsWith('image/')) {
        image = await res.blob();
        message = 'Bilde hentet uten arkivering.';
      } else {
        const out = await res.json();
        const labels = { new: kind === 'feeds' ? 'Nye målinger lagret.' : 'Nytt bilde arkivert.',
          same: 'Ingen nye data.', old: 'Bildet er for gammelt til å arkiveres.', error: 'Hentingen feilet. Se ventetiden.' };
        message = res.ok ? labels[out.result] : out.error;
      }
    } catch { /* Oppdater status uten å sende en ny henting. */ }
    try { await reload(); } catch { message = (message || '') + ' Oppdater oversikten for å se siste status.'; }
    say(name + ': ' + (message || 'Ukjent resultat. Kontroller siste forsøk.'), image);
    lock(false);
    render();
    if (kind === 'feeds') await refreshFeeds().catch(() => {});
  }

  // Slår av (pause med valgt lengde) eller på. Bare rader som faktisk endres, sendes.
  async function change(list, on, what, g = null, ask = false) {
    if (busy) return;
    const affected = list.filter((r) => (r.kind === 'stations' || r.enabled) && (on ? paused(r) : !paused(r)));
    if (!affected.length) return;
    const seconds = on ? 0 : Number(field('time').value);
    const shared = affected.filter((r) => r.station === '*').length;
    if (g || ask || shared || affected.length > 1) {
      const n = { stations: 0, cameras: 0, feeds: 0 };
      for (const r of affected) n[r.kind]++;
      const time = field('time').selectedOptions[0].text;
      const lines = [what[0].toUpperCase() + what.slice(1) + ':',
        on ? `Slå på ${count(n)}?` : `Sett ${count(n)} på pause ${seconds === -1 ? 'til du slår på igjen' : 'i ' + time}?`];
      const skip = list.length - affected.length;
      if (skip > 0) lines.push(`${skip} er alt ${on ? 'på' : 'av'} eller ikke slått på i oppsettet, og endres ikke.`);
      if (g && !on && g.stations.length) lines.push(`${g.stations.length} stasjoner får ingen nye målinger.`);
      if (shared) lines.push(`${shared} felles ${shared === 1 ? 'henting gjelder' : 'hentinger gjelder'} mange stasjoner.`);
      if (n.stations && !on) lines.push('En stasjon på pause får ingen målinger fra felles hentinger heller. De andre stasjonene i samme henting lagres som før.');
      lines.push('Det som alt er lagret, blir liggende.');
      if (!confirm(lines.join('\n'))) return;
    }
    lock(true);
    let saved = false;
    try {
      const items = affected.map(({ kind, id }) => ({ kind, id }));
      const result = await send('POST', 'api/admin/collection', { seconds, items });
      if (!result.ok) throw new Error('Mangler bekreftelse.');
      saved = true;
      await Promise.all([reload(), refreshFeeds()]);
      say((on ? 'Slått på: ' : 'Slått av: ') + (affected.length === 1 ? affected[0].name || affected[0].id : affected.length + ' valgte') + '.');
    } catch (e) {
      say(saved ? 'Lagret. Oppdater oversikten for å se resultatet.' : 'Ikke lagret. ' + e.message);
    } finally { lock(false); render(); }
  }

  field('search').oninput = () => { say(''); render(); };
  field('refresh').onclick = refresh;
  return refresh;
}
